import assert from 'node:assert/strict'
import { mkdirSync, readdirSync, renameSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { WorkspaceEngine } from '../dist/desktop/engine/workspace.js'

const root = await mkdtemp(join(tmpdir(), 'remix-recovery-'))
let engine
let blockedFile
const state = id => engine.snapshot().jobs.find(job => job.id === id)

async function restart() {
  if (engine) {
    await engine.shutdown()
    engine.store.db.close()
  }
  engine = new WorkspaceEngine(root)
  await engine.initialize()
}

async function settle(id) {
  for (let i = 0; i < 250; i++) {
    const job = state(id)
    if (['done', 'partial'].includes(job.status)) return job
    await delay(80)
  }
  assert.fail('任务未结束 ' + JSON.stringify(state(id)))
}

try {
  // Obstruct unlink on all platforms, including tests run as root.
  engine = new WorkspaceEngine(root, undefined, () => {
    if (!engine || blockedFile) return
    const job = engine.snapshot().jobs[0]
    if (job?.items[0].status !== 'checking') return
    blockedFile = join(job.directory, readdirSync(job.directory).find(file => file.endsWith('.part.mp4')))
    renameSync(blockedFile, blockedFile + '.saved')
    mkdirSync(blockedFile)
  })
  await engine.initialize()
  const image = join(root, 'still.png')
  await engine.tools.ff(['-f', 'lavfi', '-i', 'color=blue:size=180x320', '-frames:v', '1', image])
  assert.deepEqual((await engine.import([image])).errors, [])
  const template = engine.saveTemplate({ ...engine.snapshot().templates[0],
    profile: { kind: 'custom', width: 180, height: 320, fps: 30, minimum: 10, maximum: 15 } })
  const request = { templateId: template.id, version: template.version, seed: '42', directory: root, concurrency: 1, count: 1 }
  const { jobId } = await engine.newJob(request)
  const problem = await settle(jobId)
  assert.equal(problem.status, 'partial')
  const item = problem.items[0]
  assert.equal(item.status, 'failed')
  assert.match(item.error, /清理导出文件失败/)

  // Simulate interruption of the old version before it could save the failure.
  engine.store.putItem({ ...item, status: 'checking', error: null, cleanupPending: undefined })
  await restart()
  assert.equal(state(jobId).items[0].status, 'failed')
  const other = await engine.newJob(request)
  assert.equal((await settle(other.jobId)).status, 'done')
  await rmdir(blockedFile)
  await rename(blockedFile + '.saved', blockedFile)
  await engine.jobAction(jobId, 'retry')
  const repaired = await settle(jobId)
  assert.equal(repaired.status, 'done')
  assert(!(await readdir(repaired.directory)).some(name => name.includes('.part.')))

  // A directory at the destination forces the atomic manifest rename to fail.
  const broken = await engine.newJob(request)
  const path = join(state(broken.jobId).directory, 'manifest.json')
  await mkdir(path)
  const failed = await settle(broken.jobId)
  assert.equal(failed.status, 'partial')
  assert(failed.manifestError)
  assert.equal(failed.manifest, null)
  const video = failed.items[0].video
  const before = await stat(video)
  const uses = engine.snapshot().assets[0].uses
  await rmdir(path)
  await restart()
  assert.equal(state(broken.jobId).status, 'done')
  const restored = await readFile(path, 'utf8')
  assert.equal(JSON.parse(restored).items[0].status, 'done')
  await writeFile(path, restored.replace('"status": "done"', '"status": "publishing"'))
  await restart()
  assert.equal(await readFile(path, 'utf8'), restored)
  await rm(path)
  await engine.jobAction(broken.jobId, 'manifest')
  assert.equal(await readFile(path, 'utf8'), restored)
  assert.equal((await stat(video)).mtimeMs, before.mtimeMs)
  assert.equal(engine.snapshot().assets[0].uses, uses)
  console.log('清理失败隔离、重启、独立任务、修复后重试及缺失和过期清单恢复通过')
} finally {
  await engine.shutdown()
  engine.store.db.close()
  await rm(root, { recursive: true, force: true })
}
