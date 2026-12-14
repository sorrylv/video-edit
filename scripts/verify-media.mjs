import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { WorkspaceEngine } from '../dist/desktop/engine/workspace.js'
import { defaultSlot } from '../dist/desktop/shared/model.js'

const root = await mkdtemp(join(tmpdir(), 'remix-pipeline-'))
const engine = new WorkspaceEngine(join(root, 'workspace'))

try {
  await engine.initialize()
  const state = engine.snapshot()
  assert.equal(state.media.ready, true, state.media.message)
  const inputs = []
  for (const [i, color] of ['red', 'white', 'green', 'blue', 'magenta'].entries()) {
    const file = join(root, '素材 ' + i + '.mov')
    const size = i % 2 ? '120x160' : '160x120'
    const graph = 'color=' + color + ':s=' + size + ':r=25:d=3.4[a];' +
      'color=yellow:s=' + size + ':r=25:d=3.4[b];[a][b]concat=n=2:v=1:a=0[v]'
    const audio = i === 4 ? [] : ['-itsoffset', i === 0 ? '0.25' : '0', '-f', 'lavfi', '-i',
      'sine=f=' + (330 + 85 * i) + ':r=48000:d=6.5']
    await engine.tools.ff([...audio, '-filter_complex', graph, '-map', '[v]',
      ...(audio.length ? ['-map', '0:a:0', '-c:a', 'pcm_s16le'] : []),
      '-c:v', 'libx264', '-threads', '2', '-pix_fmt', 'yuv420p', file])
    inputs.push(file)
  }
  const imported = await engine.import(inputs)
  assert.deepEqual(imported.errors, [])
  const library = engine.snapshot()
  assert.equal(library.assets.length, 5)
  assert.equal(library.tracks.length, 4)
  assert.equal(library.shots.filter(shot => shot.eligible).length, 10)

  const bgm = engine.savePool({ id: '', name: '测试音乐', kind: 'music', items: [{ value: library.tracks[0].id, weight: 1 }] })
  const draft = library.templates[0]
  const slots = Array.from({ length: 5 }, (_, i) => ({
    ...defaultSlot('slot-' + i), duration: 2.5, voice: true, caption: '商品细节',
    transition: i === 1 ? 'fade' : i === 3 ? 'push' : 'cut', overlap: 0.2,
  }))
  const template = engine.saveTemplate({
    ...draft, mode: 'slots', slots,
    profile: { kind: 'custom', width: 360, height: 640, fps: 25, minimum: 10, maximum: 15 },
    rules: { ...draft.rules, variety: false, speed: true, skipFrames: true, skipStep: 8 },
    audio: { ...draft.audio, mode: 'mix', poolId: bgm.id, duck: true, beats: [2.2, 4.8] },
  })
  const preview = await engine.renderPreview(template, '验收', slots[1].id)
  assert(preview.duration >= 2 && preview.duration <= 3)
  assert.equal((await engine.renderPreview(template, '验收', slots[1].id)).id, preview.id)

  const directory = join(root, 'exports')
  await mkdir(directory)
  const job = await engine.newJob({ templateId: template.id, version: template.version,
    seed: '验收', count: 2, concurrency: 2, directory })
  assert.equal(job.status, 'queued')
  await engine.jobAction(job.jobId, 'pause')
  assert.equal(engine.snapshot().jobs[0].status, 'paused')
  await engine.jobAction(job.jobId, 'resume')
  let result = engine.snapshot().jobs[0]
  for (let i = 0; i < 120 && !['done', 'partial'].includes(result.status); i++) {
    await setTimeout(250)
    result = engine.snapshot().jobs[0]
  }
  assert.equal(result.status, 'done', JSON.stringify(result.items))
  assert(result.items.every(item => item.attempts === 1 && item.video && item.cover))
  const manifest = JSON.parse(await readFile(result.manifest, 'utf8'))
  assert.equal(manifest.items.length, 2)
  assert.equal(new Set(manifest.items.map(item => item.planHash)).size, 2)
  assert(manifest.items.every(item => item.duration >= 10 && item.duration <= 15))
  console.log('素材分轨、拆镜、逐段预览、混音与双转场、暂停续跑及批量导出通过')
} finally {
  await engine.shutdown()
  engine.store.db.close()
  await rm(root, { force: true, recursive: true })
}
