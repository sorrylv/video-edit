import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WorkspaceEngine } from '../dist/desktop/engine/workspace.js'

const root = await mkdtemp(join(tmpdir(), 'remix-photos-'))
const data = join(root, '工作区')
const custom = join(root, '自定义 文件夹')
const progress = []
let engine = new WorkspaceEngine(data)
const output = (projectId, directory) => engine.dispatch('setLivePhotoOutput', { projectId, directory })
const generate = (...shotIds) => engine.dispatch('generateLivePhotos', { shotIds })
const ff = args => engine.tools.ff(args)

async function finish() {
  await engine.shutdown()
  engine.store.db.close()
}

async function inspect(directory, name, frames, width, height) {
  const folder = await mkdtemp(join(root, 'pair-'))
  execFileSync('/usr/bin/unzip', ['-q', join(directory, name + '.livp'), '-d', folder])
  const files = (await readdir(folder)).sort()
  assert.equal(files.length, 2)
  assert.match(files[0], /\.jpg$/)
  assert.equal(files[1], files[0].replace(/\.jpg$/, '.mov'))
  const image = join(folder, files[0])
  const movie = join(folder, files[1])
  const { streams, format } = await engine.tools.probe(movie)
  const video = streams.find(s => s.codec_type === 'video')
  assert.deepEqual([Number(video.nb_frames), video.width, video.height], [frames, width, height])
  assert(!streams.some(s => s.codec_type === 'audio'))
  const marker = streams.find(s => s.codec_type === 'data')
  assert.equal(Math.round(Number(marker.start_time) * 30), Math.floor(frames / 2))
  assert((await readFile(movie)).includes('com.apple.quicktime.still-image-time'))
  const identifier = format.tags['com.apple.quicktime.content.identifier']
  assert(identifier && (await readFile(image)).includes(identifier))
  return { image, movie, identifier }
}

async function verifyExports() {
  const first = join(root, '样例.mov')
  const second = join(custom, '样例.mov')
  await ff(['-f', 'lavfi', '-i', 'sine=f=440:r=48000:d=5', '-filter_complex',
    'color=black:s=160x240:r=30:d=1[a];color=red:s=160x240:r=30:d=1[b];color=white:s=160x240:r=30:d=1[c];' +
    'color=blue:s=160x240:r=30:d=1[d];color=black:s=160x240:r=30:d=1[e];[a][b][c][d][e]concat=n=5:v=1:a=0[v]',
    '-map', '[v]', '-map', '0:a', '-c:v', 'libx264', '-c:a', 'pcm_s16le', first])
  await ff(['-filter_complex', 'color=blue:s=240x160:r=30:d=1.5[a];color=white:s=240x160:r=30:d=1.5[b];[a][b]concat=n=2:v=1:a=0[v]',
    '-map', '[v]', '-c:v', 'libx264', second])
  const long = await engine.import([first], true)
  const split = await engine.import([second])
  assert.deepEqual([...long.errors, ...split.errors], [])
  const { shots } = engine.snapshot()
  const a = shots.find(s => s.assetId === long.added[0])
  const [b, c] = shots.filter(s => s.assetId === split.added[0])
  assert.deepEqual([a.end, b.end, c.start, c.end], [150, 45, 45, 90])

  const dir = join(data, '实况照片')
  assert(!existsSync(dir))
  await assert.rejects(generate(), /请选择/)
  const task = generate(a.id, b.id, c.id, a.id)
  await assert.rejects(generate(a.id), /正在导出/)
  await assert.rejects(output('A'), /导出完成/)
  assert.deepEqual(await task, { directory: dir, exported: 3, errors: [] })
  assert(progress.some(p => p.total === 3 && p.exported === 2 && p.failed === 0))
  assert.equal(engine.snapshot().livePhotoProgress, undefined)
  assert.equal((await readdir(dir)).length, 3)
  const x = await inspect(dir, '样例-镜头-001', 90, 160, 240)
  const y = await inspect(dir, '样例-镜头-001-2', 45, 240, 160)
  const z = await inspect(dir, '样例-镜头-002', 45, 240, 160)
  assert.equal(new Set([x.identifier, y.identifier, z.identifier]).size, 3)
  const rgb = async (file, time = 0) => {
    const pixel = await ff([...(time ? ['-ss', String(time)] : []), '-i', file, '-frames:v', '1',
      '-vf', 'scale=1:1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'])
    assert.equal(pixel.length, 3)
    return pixel
  }
  assert((await rgb(x.movie))[0] > 230 && (await rgb(x.movie, 2.9))[2] > 230)
  assert((await rgb(x.image)).every(n => n > 230))
  assert((await rgb(y.image))[0] < 20 && (await rgb(z.image))[0] > 230)

  await output('A', custom)
  const existing = join(custom, '样例-镜头-001.livp')
  await writeFile(existing, '保留')
  await engine.materials({ action: 'exclude', items: [{ kind: 'video', id: b.id }] })
  await engine.materials({ action: 'trash', items: [{ kind: 'video', id: c.id }, { kind: 'sound', id: a.id }] })
  const partial = await generate(b.id, 'missing', a.id, c.id)
  assert.equal(partial.exported, 1)
  assert.equal(partial.errors.length, 3)
  assert.equal(await readFile(existing, 'utf8'), '保留')
  await inspect(custom, '样例-镜头-001-2', 90, 160, 240)
  assert(!(await readdir(custom)).some(file => file.startsWith('.live-photo-')))
  const advanced = await engine.exportLivePhotos({ assetId: a.assetId, shots: [{ id: a.id, start: 0, end: 15, cover: 5 }],
    directory: custom, format: 'pair', audio: false })
  assert.equal(advanced.exported, 1)
  assert.equal((await readdir(join(advanced.directory, '样例-镜头-001'))).length, 2)
  console.log('实况照片跨来源、居中截取、封面配对、静音、重名、部分失败及原有高级导出通过')
}

try {
  await mkdir(custom)
  for (const id of ['A', 'B']) engine.saveProject({ id, name: id, fit: 'contain', target: null, videos: [], audio: [] })
  assert.equal(engine.snapshot().livePhotoOutput.directory, join(data, '实况照片'))
  assert.equal((await output('B')).directory, join(data, '项目', 'B', '实况照片'))
  await output('A', custom)
  await assert.rejects(output('A', join(data, 'workbench.sqlite')), /更改目录/)
  await assert.rejects(output('A', 'relative'), /更改目录/)
  await assert.rejects(output('../outside'), /已有工程/)
  await finish()
  engine = new WorkspaceEngine(data, undefined, () => {
    const state = engine.snapshot().livePhotoProgress
    if (state) progress.push({ ...state })
  })
  await engine.initialize()
  assert.deepEqual(engine.snapshot().livePhotoOutput, { projectId: 'A', directory: custom, custom: true })
  assert(!(await output('B')).custom)
  assert.equal((await output('A')).directory, custom)
  await rm(custom, { recursive: true })
  await assert.rejects(engine.livePhotoDirectory(), /更改目录/)
  assert(!existsSync(custom))
  assert(!(await output('A', null)).custom)
  assert.equal(await engine.livePhotoDirectory(), join(data, '项目', 'A', '实况照片'))
  assert(!(await output('')).custom)
  console.log('实况照片默认目录、自定义目录、跨工程切换、重启记忆、无效目录与恢复默认通过')
  if (process.platform === 'darwin') {
    await mkdir(custom)
    await verifyExports()
  } else {
    await assert.rejects(generate('shot'), /macOS/)
  }
} finally {
  await finish()
  await rm(root, { recursive: true, force: true })
}
