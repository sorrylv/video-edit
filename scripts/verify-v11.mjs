import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { WorkspaceEngine } from '../dist/desktop/engine/workspace.js'
import { hashFile } from '../dist/desktop/engine/media.js'
import { Planner } from '../dist/desktop/engine/planner.js'
import { compileProject } from '../dist/desktop/engine/manual.js'
import { defaultSlot, resolveMusicPool } from '../dist/desktop/shared/model.js'
import { layout } from '../dist/desktop/shared/timeline.js'

const root = await mkdtemp(join(tmpdir(), 'remix-v11-'))
const data = join(root, 'workspace')
let engine = new WorkspaceEngine(data)
const ff = args => engine.tools.ff(args)
const probe = async path => (await engine.tools.probe(path)).streams
async function finish() {
  await engine.shutdown()
  engine.store.db.close()
}
function tone(pcm, start, frequency) {
  let a = 0, b = 0
  for (let i = 0; i < 4800; i++) {
    const sample = pcm.readInt16LE(2 * (i + Math.round(start * 48000)))
    const phase = 2 * Math.PI * frequency * i / 48000
    a += sample * Math.cos(phase)
    b += sample * Math.sin(phase)
  }
  return Math.hypot(a, b) / 2400
}

try {
  await engine.initialize()
  const src = join(root, '商品.mov')
  const graph = 'color=red:s=160x240:r=30:d=1.5[a];color=white:s=160x240:r=30:d=1.5[b];[a][b]concat=n=2:v=1:a=0[v]'
  await ff(['-f', 'lavfi', '-i', 'sine=f=440:r=48000:d=3', '-filter_complex', graph, '-map', '[v]', '-map', '0:a',
    '-c:a', 'pcm_s16le', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', src])
  const original = await hashFile(src)
  const other = join(root, '另一个目录')
  await mkdir(other)
  const silent = join(other, '商品.mov')
  await ff(['-i', src, '-an', '-c:v', 'copy', silent])
  const voice = join(root, '配音.wav')
  const music = join(root, '音乐.wav')
  await ff(['-f', 'lavfi', '-i', 'sine=f=980:r=48000:d=0.5', voice])
  await ff(['-f', 'lavfi', '-i', 'sine=f=1500:r=48000:d=0.4', music])
  const collision = join(root, '混剪素材', '商品')
  await mkdir(collision, { recursive: true })
  const imported = await engine.import([src, silent, voice, music])
  assert.deepEqual(imported.errors, [])
  const lib = engine.snapshot()
  const [videoId, silentId, voiceId, musicId] = imported.added
  const asset = lib.assets.find(a => a.id === videoId)
  const shots = lib.shots.filter(s => s.assetId === videoId)
  const [one, two] = shots
  assert.equal(shots.length, 2)
  assert.equal(asset.split.status, 'ready')
  assert.equal(asset.split.done, asset.split.total)
  assert(asset.split.directory.endsWith('商品-2'))
  assert(lib.assets.find(a => a.id === silentId).split.directory.endsWith('另一个目录/混剪素材/商品'))
  assert(lib.shots.filter(s => s.assetId === silentId).every(s => !s.sound))
  assert.equal(JSON.parse(await readFile(join(asset.split.directory, '素材信息.json'), 'utf8')).sha256, original)
  for (const shot of shots) {
    const [v, extra] = await probe(shot.video.file.path)
    assert(!extra)
    assert.equal(Number(v.nb_frames), shot.end - shot.start)
    assert.equal(Number((await probe(shot.sound.file.path))[0].duration), (shot.end - shot.start) / 30)
    assert(existsSync(shot.thumbnail))
    assert(shot.sound.waveform.some(n => n > 0))
  }
  assert.deepEqual((await engine.import([src])).existing, [videoId])
  assert.equal((await engine.import([one.video.file.path])).errors.length, 1)
  const ready = join(other, '已拆分.mov')
  await ff(['-i', src, '-t', '2.4', '-c:v', 'copy', '-an', ready])
  const single = (await engine.import([ready], true)).added[0]
  assert.equal(engine.snapshot().shots.filter(s => s.assetId === single).length, 1)
  assert(!engine.snapshot().assets.find(a => a.id === single).split)
  await assert.rejects(engine.split(single, src))
  assert.equal(engine.snapshot().assets.find(a => a.id === single).split.status, 'failed')
  await engine.split(single, other)
  assert.equal(engine.snapshot().assets.find(a => a.id === single).split.status, 'ready')
  console.log('按来源落盘、同名避让、精确音画切分、无声素材、直接入库及失败重试通过')

  await assert.rejects(engine.exportShot(one.id, src), /覆盖源文件/)
  assert.equal(engine.mediaPath('shotvideo', one.id), one.video.file.path)
  assert.equal(engine.mediaPath('shotsound', two.id), two.sound.file.path)
  const pool = engine.savePool({ id: '', kind: 'visual', name: '原视频', items: [{ value: videoId, weight: 1 }] })
  const template = engine.saveTemplate({ ...lib.templates[0], poolId: pool.id, length: 'custom', target: 2.7 })
  const automatic = () => new Planner(template, engine.snapshot()).make('11')
  assert.equal(automatic().frames, 81)
  assert.equal((await engine.renderPreview(template, '11', null)).duration, 2.7)
  assert.throws(() => engine.saveTemplate({ ...template, profile: { ...template.profile, kind: 'xiaohongshu' } }), /预设/)
  assert.throws(() => engine.saveTemplate({ ...template, target: 181 }), /目标时长/)
  const override = await engine.newJob({ templateId: template.id, version: template.version, count: 1, seed: '77',
    directory: root, concurrency: 1, duration: { target: 3.5, tolerance: 0 } })
  assert.equal(override.status, 'shortage')
  assert.equal(engine.snapshot().templates[0].target, 2.7)
  const bundle = join(root, '自定义模板.json')
  await engine.exportTemplate(template.id, template.version, bundle)
  assert.equal((await engine.importTemplate(bundle)).template.target, 2.7)
  const jitter = new Planner({ ...template, target: 2, tolerance: 0.4 }, engine.snapshot())
  const durations = Array.from({ length: 10 }, (_, i) => jitter.make(String(i)).frames)
  assert(durations.every(n => n >= 48 && n <= 72) && new Set(durations).size > 1)
  const fixed = new Planner({ ...template, mode: 'slots', slots: [0, 1].map(i =>
    ({ ...defaultSlot(String(i)), duration: 1.4, jitter: 0.2 })) }, engine.snapshot())
  assert.equal(fixed.make('11').frames, 81)
  const action = (action, ...items) => engine.materials({ action, items })
  const visual = { id: one.id, kind: 'video' }
  const sound = { id: one.id, kind: 'sound' }
  await action('exclude', visual)
  assert.throws(automatic, /可用时长不足/)
  await engine.scan(videoId, 10, 0.5)
  assert.throws(automatic, /可用时长不足/)
  await action('include', visual)
  await action('trash', sound)
  assert(existsSync(one.video.file.path) && !existsSync(one.sound.file.path))
  assert.equal(automatic().clips.find(c => c.shotId === one.id).alignedAudio, null)
  await action('restore', sound)
  assert(existsSync(one.sound.file.path))
  const sourceTrack = lib.tracks.find(t => t.assetId === videoId)
  const track = { id: sourceTrack.id, kind: 'track' }
  const bgm = engine.savePool({ id: '', name: '完整音轨', kind: 'music', items: [{ value: track.id, weight: 1 }] })
  const audioSettings = { ...template.audio, mode: 'music', poolId: bgm.id }
  await action('trash', track)
  assert(resolveMusicPool(audioSettings, engine.snapshot()).issue)
  assert(existsSync(one.sound.file.path) && !existsSync(sourceTrack.file.path))
  await action('restore', track)
  assert.equal(resolveMusicPool(audioSettings, engine.snapshot()).issue, null)
  console.log('严格时长、允许浮动、预设冲突、分镜、排除继承、单独删除音频及素材池过滤通过')

  const base = { start: 0, end: 30, speed: 1, muted: false, volume: 1 }
  const project = {
    id: 'manual', name: '回归工程', fit: 'cover', target: 54,
    videos: shots.map((s, index) => ({ ...base, id: 'v' + index, source: s.id, linked: !index,
      transition: 'fade', overlap: 6, caption: '手动镜头', sticker: null })),
    audio: [
      { ...base, id: 'a', lane: 'voice', source: lib.tracks.find(t => t.assetId === voiceId).id, at: 15, end: 15,
        fadeIn: 2, fadeOut: 2, loop: false },
      { ...base, id: 'b', lane: 'music', source: lib.tracks.find(t => t.assetId === musicId).id, at: 0, end: 12,
        fadeIn: 0, fadeOut: 3, loop: true, volume: 0.3 },
      { ...base, id: 'c', lane: 'source', source: two.id, at: 39, end: 18, speed: 1.5,
        fadeIn: 0, fadeOut: 0, loop: false },
    ],
  }
  assert.equal(layout(project.videos).frames, 54)
  engine.saveProject(project)
  await finish()
  engine = new WorkspaceEngine(data)
  await engine.initialize()
  assert.equal(engine.snapshot().projects[0].name, project.name)
  assert.equal(compileProject(project, engine.snapshot()).manualAudio.length, 4)
  assert.throws(() => engine.saveProject({ ...project, audio: [{ ...project.audio[0], volume: -1 }] }), /音量/)
  await assert.rejects(engine.previewProject({ ...project, target: 60 }), /还差/)
  await assert.rejects(engine.previewProject({ ...project, target: 30 }), /超出/)
  const preview = await engine.previewProject(project)
  assert.equal(preview.duration, 1.8)
  assert.equal((await engine.previewProject(project)).id, preview.id)
  const job = await engine.exportProject(project, root)
  await action('trash', visual, sound)
  await assert.rejects(engine.previewProject(project), /恢复素材/)
  assert(!existsSync(one.video.file.path) && !existsSync(one.sound.file.path))
  await writeFile(one.video.file.path, '不得覆盖')
  await assert.rejects(action('restore', sound, visual))
  assert.equal(await readFile(one.video.file.path, 'utf8'), '不得覆盖')
  assert(!existsSync(one.sound.file.path))
  await rm(one.video.file.path)
  await action('restore', visual, sound)
  assert.equal(await hashFile(one.video.file.path), one.video.file.hash)
  let result
  for (let i = 0; i < 240; i++) {
    result = engine.snapshot().jobs.find(j => j.id === job.jobId)
    if (['done', 'partial'].includes(result.status)) break
    await delay(250)
  }
  assert.equal(result.status, 'done', JSON.stringify(result.items))
  const [output] = result.items
  const [v, a] = await probe(output.video)
  assert.equal(Number(v.nb_frames), 54)
  assert.equal(a.codec_name, 'aac')
  assert.equal(JSON.parse(await readFile(result.manifest, 'utf8')).items[0].audio.length, 4)
  const pcm = await ff(['-i', output.video, '-vn', '-ac', '1', '-ar', '48000', '-f', 's16le', '-'])
  assert(tone(pcm, 0.2, 440) > 800 && tone(pcm, 1.1, 440) < 80 && tone(pcm, 1.42, 440) > 800)
  assert(tone(pcm, 0.2, 980) < 80 && tone(pcm, 0.7, 980) > 800 && tone(pcm, 1.1, 980) < 80)
  assert(tone(pcm, 1.55, 1500) > 200)
  console.log('手动草稿重启、关联原声、三轨定位混音、变速、循环、预览与队列导出通过')

  await action('trash', visual, sound)
  await action('purge', visual, sound)
  await assert.rejects(action('restore', visual))
  await engine.scan(videoId, 10, 0.5)
  assert.throws(automatic, /可用时长不足/)
  const modified = two.video.file.path
  await copyFile(src, modified)
  await assert.rejects(action('trash', { kind: 'video', id: two.id }), /替换或修改/)
  assert.equal(await hashFile(modified), original)
  assert.equal(await hashFile(src), original)
  assert(existsSync(output.video))
  console.log('批量回收、恢复冲突回滚、彻底删除、原片保护及历史成片保留通过')
} finally {
  await finish()
  await rm(root, { force: true, recursive: true })
}
