import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FINGERPRINT_SIZE } from '../dist/desktop/engine/media.js'
import { Planner, planBatch } from '../dist/desktop/engine/planner.js'
import { Renderer } from '../dist/desktop/engine/render.js'
import { WorkspaceEngine } from '../dist/desktop/engine/workspace.js'
import { defaultSlot, defaultTemplate } from '../dist/desktop/shared/model.js'

const root = await mkdtemp(join(tmpdir(), 'remix-planner-'))
const engine = new WorkspaceEngine(root)
const renderer = new Renderer(engine.tools)

async function musicLevel(id) {
  const samples = await engine.tools.ff(['-i', engine.mediaPath('preview', id), '-ss', '1', '-t', '1',
    '-map', '0:a', '-ac', '1', '-ar', '48000', '-f', 's16le', '-'])
  let x = 0
  let y = 0
  for (let i = 0; i < samples.length / 2; i++) {
    const angle = 2 * Math.PI * 970 * i / 48000
    x += samples.readInt16LE(i * 2) * Math.cos(angle)
    y += samples.readInt16LE(i * 2) * Math.sin(angle)
  }
  return Math.hypot(x, y)
}

async function verifyBatchSelection() {
  const template = defaultTemplate('batch')
  template.target = 10
  const assets = Array.from({ length: 10 }, (_, i) => ({ id: 'file-' + i, hash: 'h' + i, kind: 'video', tags: [] }))
  const shots = assets.flatMap(asset => Array.from({ length: 5 }, (_, i) => ({
    id: asset.id + '-' + i, assetId: asset.id, start: 30 * i, end: 30 * (i + 1), eligible: true,
  })))
  const library = { assets, shots, tracks: [], pools: [] }
  const planner = new Planner(template, library)
  const run = instance => planBatch(instance, 5, '42', new Map())
  const { plans, shortage } = await run(planner)
  assert.equal(shortage, null)
  assert.equal(plans.length, 5)
  assert(plans.every(plan => plan.frames === 300 && plan.clips.length === 10))
  const ids = plans => plans.flatMap(plan => plan.clips.map(clip => clip.shotId))
  assert.equal(new Set(ids(plans)).size, 50)
  assert.equal(plans[0].hash, planner.make('42/1').hash)
  assert.deepEqual((await run(planner)).plans, plans)

  const limited = shots.map((shot, i) => ({ ...shot, video: { excluded: i >= 17 } }))
  const reused = await run(new Planner(template, { ...library, shots: limited }))
  assert.equal(reused.plans.length, 5, reused.shortage)
  assert(reused.plans.every(plan => new Set(ids([plan])).size === 10))
  const order = ids(reused.plans)
  const allowed = new Set(shots.slice(0, 17).map(shot => shot.id))
  assert.deepEqual(new Set(order.slice(0, 17)), allowed)
  assert.deepEqual(new Set(order.slice(17, 34)), allowed)
  assert.equal(new Set(order.slice(34)).size, 16)
  assert(order.every(id => allowed.has(id)))

  const original = new Planner({ ...template, rules: { ...template.rules, favorUnused: false } }, library)
  const independent = await run(original)
  assert.equal(independent.plans.length, 5)
  assert(independent.plans.every(plan => plan.hash === original.make(plan.seed).hash))
  // 未用的短镜头与首条画面相同，只有长镜头的后半段能通过相似度检查。
  const short = { ...template, length: 'custom', target: 1, profile: { ...template.profile, minimum: 1 } }
  const pair = new Planner(short, { ...library, shots: [{ ...shots[0], end: 180 }, shots[5]] })
  const frame = FINGERPRINT_SIZE ** 2
  const prints = new Map([[assets[0].id, Buffer.alloc(12 * frame).fill(220, 6 * frame)], [assets[1].id, Buffer.alloc(frame)]])
  const fallback = await planBatch(pair, 2, '4', prints)
  assert.deepEqual(ids(fallback.plans), [shots[0].id, shots[0].id])
  assert(fallback.plans[1].similarity.closestFrames < template.rules.similarFrames)
  prints.get(assets[0].id).fill(0)
  const identical = await planBatch(pair, 2, '4', prints)
  assert.equal(identical.plans.length, 1)
  assert.match(identical.shortage, /重复或相似/)
  console.log('50 个镜头跨 5 条视频不重复、素材不足时轮换、排除、复现、相似画面回退和关闭优先规则通过')
}

try {
  await verifyBatchSelection()
  await engine.initialize()
  const files = []
  for (const color of ['red', 'blue', 'green', 'black', 'yellow']) {
    const file = join(root, color + '.mov')
    await engine.tools.ff(['-f', 'lavfi', '-i', 'color=' + color + ':size=160x240:r=30:d=2.4',
      '-f', 'lavfi', '-i', 'sine=f=335:r=48000:d=2.4', '-c:v', 'libx264', '-threads', '2', '-c:a', 'pcm_s16le', file])
    files.push(file)
  }
  const music = join(root, 'music.wav')
  await engine.tools.ff(['-f', 'lavfi', '-i', 'sine=f=970:r=48000:d=12', music])
  const imported = await engine.import([...files, music])
  assert.deepEqual(imported.errors, [])
  const lib = engine.snapshot()
  const draft = lib.templates[0]
  draft.mode = 'slots'
  draft.profile = { kind: 'custom', width: 240, height: 360, fps: 30, minimum: 10, maximum: 15 }
  draft.slots = files.map((_, i) => defaultSlot(String(i)))
  const first = await engine.renderPreview(draft, '42', null)
  assert.equal(first.duration, 12)
  assert.deepEqual(first.clips.map(c => c.length), [72, 72, 72, 72, 72])
  const batch = await planBatch(new Planner(draft, lib), 100, '42', new Map())
  assert.equal(batch.plans.length, 100, batch.shortage)
  assert(batch.plans.every(plan => new Set(plan.clips.map(c => c.shotId)).size === 5))

  const shorter = { ...lib, shots: lib.shots.map(shot => ({ ...shot, end: 66 })) }
  assert.equal(new Planner(draft, shorter).make('42').frames, 330)
  assert.throws(() => new Planner(draft, { ...lib, shots: lib.shots.slice(1) }).make('42'), /未使用/)
  const constrained = structuredClone(draft)
  const assetId = lib.shots.map(shot => shot.assetId).sort()[0]
  const pool = engine.savePool({ id: '', name: '指定镜头', kind: 'visual', items: [{ value: assetId, weight: 1 }] })
  constrained.slots[0].role = 'intro'
  constrained.rules.randomIntro = false
  constrained.slots[4].poolId = pool.id
  const rerouted = new Planner(constrained, engine.snapshot()).make('42')
  assert.equal(rerouted.clips[4].assetId, assetId)
  assert.equal(new Set(rerouted.clips.map(c => c.shotId)).size, 5)

  const unbound = engine.saveTemplate({ ...draft, audio: { ...draft.audio, mode: 'music', poolId: null } })
  const blocked = await engine.newJob({
    templateId: unbound.id, version: unbound.version, count: 1, seed: '42', concurrency: 1, directory: root,
  })
  assert.equal(blocked.status, 'shortage')
  assert.equal(blocked.planned, 0)
  assert.equal(blocked.draftId, null)
  assert.match(blocked.message, /声音与包装/)
  assert.doesNotMatch(blocked.message, /分镜|相似度/)
  await assert.rejects(engine.renderPreview(unbound, '42', null), /当前音频模式需要背景音乐池/)

  const bgm = engine.savePool({ id: '', name: '音乐', kind: 'music', items: [{ value: imported.added[5], weight: 1 }] })
  draft.audio = { ...draft.audio, mode: 'mix', poolId: bgm.id, volume: 0.9, duck: true }
  const normal = await engine.renderPreview(draft, '42', null)
  for (const slot of draft.slots) slot.voice = true
  const ducked = await engine.renderPreview(draft, '42', null)
  assert.notEqual(ducked.id, normal.id)
  assert.equal((await engine.renderPreview(draft, '42', null)).id, ducked.id)
  assert(await musicLevel(ducked.id) < 0.8 * await musicLevel(normal.id))

  draft.audio.mode = 'mute'
  draft.slots.forEach((slot, i) => {
    slot.jitter = 0
    slot.caption = '字幕' + i
    slot.transition = i === 1 ? 'fade' : i === 3 ? 'push' : 'cut'
    slot.overlap = 0.6
  })
  draft.slots[4].captionStart = 0.4
  const plan = new Planner(draft, engine.snapshot()).make('42')
  const output = join(root, 'transitions.mp4')
  await renderer.render(plan, output, root)
  await renderer.check(plan, output)
  const ass = await readFile(join(root, 'captions.ass'), 'utf8')
  const times = ass.split('\n').filter(line => line.startsWith('Dialogue:')).map(line => line.split(',').slice(1, 3))
  assert.deepEqual(times, [['0:00:00.00','0:00:02.10'], ['0:00:02.10','0:00:04.20'],
    ['0:00:04.20','0:00:06.30'], ['0:00:06.30','0:00:08.40'], ['0:00:08.80','0:00:10.80']])

  const exact = join(root, 'exact.mp4')
  await engine.tools.ff(['-filter_complex', ['red', 'white', 'blue', 'yellow'].map((color, i) =>
    'color=' + color + ':size=160x240:r=30:d=2.5[c' + i + ']').join(';') +
    ';[c0][c1][c2][c3]concat=n=4:v=1:a=0[v]', '-map', '[v]', '-c:v', 'libx264', exact])
  const exactInput = await engine.import([exact])
  assert.deepEqual(exactInput.errors, [])
  draft.poolId = engine.savePool({ ...pool, items: [{ value: exactInput.added[0], weight: 1 }] }).id
  draft.profile.fps = 25
  draft.target = 10
  draft.slots = Array.from({ length: 4 }, (_, i) => ({ ...defaultSlot(String(i)), duration: 2.5, jitter: 0 }))
  draft.audio.mode = 'source'
  const fixed = await engine.renderPreview(draft, '42', null)
  assert.equal(fixed.duration, 10)
  assert.deepEqual(fixed.clips.map(c => c.length), [63, 62, 63, 62])
  console.log('镜头容量、受限素材池、25 fps 取整、转场字幕、口播闪避及预览缓存通过')
} finally {
  await engine.shutdown()
  engine.store.db.close()
  await rm(root, { recursive: true, force: true })
}
