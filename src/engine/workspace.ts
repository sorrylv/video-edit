import { createHash, randomUUID } from 'node:crypto'
import { constants, existsSync, realpathSync } from 'node:fs'
import { access, copyFile, mkdir, mkdtemp, readFile, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join } from 'node:path'
import { backup as sqliteBackup } from 'node:sqlite'
import { centeredLivePhoto, defaultTemplate, MIN_LIVE_PHOTO_FRAMES, type Asset, type AudioTrack, type CallArg, type CallResult, type EngineMethod,
  type EditProject, type ImportResult, type MaterialRequest, type Job, type JobAction, type JobCreation, type JobRequest, type JobStatus, type JobView,
  type LivePhotoOutput, type LivePhotoRequest, type LivePhotoResult, type MediaStatus, type Pool, type RenderItem, type RenderPlan, type Shot, type Template, type Workspace,
} from '../shared/model.js'
import { canMakeLivePhoto, sources } from '../shared/timeline.js'
import { finite, integer, label, fpsValue, poolFrom, templateFrom } from './config.js'
import { hashFile, MediaTools, readableError, verifyFile } from './media.js'
import { compileProject, projectFrom } from './manual.js'
import { manageMaterials, updateMaterials, writeSplit } from './splits.js'
import { Planner, planBatch } from './planner.js'
import { Renderer } from './render.js'
import { parse, Store } from './store.js'

interface RenderRow {
  data: string
  plan: string
  staging: string | null
  job_id: string
}

interface CommitFile { temp: string; path: string; hash: string; bytes: number }
interface Staging { video: CommitFile; cover: CommitFile | null }

interface Bundle {
  schemaVersion: 1
  type: 'template' | 'workspace'
  templates: Template[]
  pools: Pool[]
  media: { id: string; hash: string; stream?: number; name: string }[]
}

interface Pending { request: JobRequest; template: Template; plans: RenderPlan[]; shortage: string | null }

const activeStatuses = new Set(['rendering', 'checking', 'publishing'])
const now = () => new Date().toISOString()

function livePhotoStem(name: string) {
  return Array.from(basename(name, extname(name)).replace(/[\\/:"*?<>|\p{Cc}]/gu, '-').trim().replace(/^\.+/, ''))
    .slice(0, 48).join('') || '素材'
}

async function checkPhotoDirectory(path: string, create: boolean) {
  try {
    if (isAbsolute(path)) {
      if (create) await mkdir(path, { recursive: true })
      if ((await stat(path)).isDirectory()) {
        await access(path, constants.W_OK | constants.X_OK)
        return path
      }
    }
  } catch {
    // Report the same recovery options for missing and read-only folders.
  }
  throw new Error('实况照片目录不存在或无法写入，请更改目录或恢复默认')
}

async function savePhotoFile(file: string, directory: string, name: string) {
  for (let index = 1; ; index++) {
    const filename = name + (index === 1 ? '' : '-' + index) + '.livp'
    try {
      await copyFile(file, join(directory, filename), constants.COPYFILE_EXCL)
      return
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
}

async function atomicText(path: string, value: unknown, skipUnchanged = false) {
  const content = JSON.stringify(value, null, 2) + '\n'
  if (skipUnchanged && existsSync(path) && await readFile(path, 'utf8') === content) return
  const temp = join(dirname(path), '.' + randomUUID() + '.json')
  try {
    await writeFile(temp, content, { flag: 'wx' })
    await rename(temp, path)
  } finally {
    await rm(temp, { force: true })
  }
}

export class WorkspaceEngine {
  readonly store: Store
  readonly tools: MediaTools
  private readonly renderer: Renderer
  private media: MediaStatus = { ready: false, message: '正在检查媒体组件' }
  private readonly pending = new Map<string, Pending>()
  private readonly running = new Map<string, { jobId: string; abort: AbortController; task: Promise<void> }>()
  private livePhotoExport?: { abort: AbortController; task: Promise<LivePhotoResult> }
  private livePhotoProgress?: Workspace['livePhotoProgress']
  private importTail = Promise.resolve()
  private libraryVersion = 0
  private backupTimer?: NodeJS.Timeout
  private scheduling = false
  private closed = false

  constructor(readonly root: string, resources?: string, private readonly changed: () => void = () => {}) {
    this.store = new Store(root)
    this.tools = new MediaTools(resources)
    this.renderer = new Renderer(this.tools)
    if (!this.store.read('SELECT id FROM templates LIMIT 1')) this.saveTemplate(defaultTemplate(randomUUID()))
  }

  async initialize() {
    for (const asset of this.store.jsonRows<Asset>('SELECT data FROM assets')) {
      if (asset.split?.status === 'writing') {
        asset.split.status = 'failed'
        asset.split.error = '上次拆分被中断，请重试'
        this.store.putAsset(asset)
      }
    }
    this.media = await this.tools.info()
    await this.recover()
    this.changed()
    this.pump()
    const save = () => { void this.dailyBackup().catch(error => console.error('配置备份失败', error)) }
    save()
    this.backupTimer = setInterval(save, 3600_000)
    this.backupTimer.unref()
  }

  private async dailyBackup() {
    const directory = join(this.root, 'backups')
    await mkdir(directory, { recursive: true })
    const target = join(directory, new Date().toISOString().slice(0, 10) + '.sqlite')
    if (existsSync(target)) return
    const temporary = target + '.part'
    await rm(temporary, { force: true })
    await sqliteBackup(this.store.db, temporary)
    await rename(temporary, target)
    await atomicText(join(directory, 'templates.json'), this.bundle(undefined))
  }

  private requireMedia() {
    if (!this.media.ready) throw new Error(this.media.message)
  }

  private findAsset(id: string) {
    const asset = this.store.json<Asset>('SELECT data FROM assets WHERE id=?', id)
    if (!asset) throw new Error('素材不存在')
    return asset
  }

  private library() {
    const assets = this.store.assets().map(asset => {
      if (asset.split?.status === 'ready' && !existsSync(asset.split.directory)) {
        asset.split = { ...asset.split, status: 'failed', error: '拆分目录不可用，可重新生成或另选目录' }
      }
      return { ...asset, missing: !existsSync(asset.path) || !existsSync(asset.working) }
    })
    const byId = new Map(assets.map(asset => [asset.id, asset.scan?.id]))
    return {
      assets,
      tracks: this.store.jsonRows<AudioTrack>('SELECT data FROM audio_tracks ORDER BY stream'),
      shots: this.store.jsonRows<Shot>('SELECT data FROM shots ORDER BY asset_id, start_frame')
        .filter(shot => byId.get(shot.assetId) === shot.scanId),
      pools: this.store.jsonRows<Pool>('SELECT data FROM pools ORDER BY rowid'),
    }
  }

  private jobViews(): JobView[] {
    const jobs = this.store.jsonRows<Job>('SELECT data FROM jobs ORDER BY created_at DESC')
    return jobs.map(job => {
      const items = this.store.jsonRows<RenderItem>('SELECT data FROM render_items WHERE job_id=? ORDER BY ordinal', job.id)
      const has = (state: RenderItem['status']) => items.some(item => item.status === state)
      const running = items.filter(item => activeStatuses.has(item.status)).length
      const queued = items.filter(item => item.status === 'queued').length
      const successes = items.filter(item => item.status === 'done')
      const manifest = join(job.directory, 'manifest.json')
      const writing = this.manifestWrites.has(job.id)
      const exists = existsSync(manifest)
      const manifestError = this.manifestErrors.get(job.id) ??
        (!writing && !exists && !running && !queued ? '清单文件缺失' : undefined)
      const incomplete = has('failed') || items.length < job.target || !!manifestError
      const status: JobStatus = job.intent === 'canceled' ? 'canceled'
        : !running && !queued ? (writing ? 'running' : incomplete ? 'partial' : 'done')
        : job.intent === 'paused' ? running ? 'pausing' : 'paused'
        : running ? 'running' : 'queued'
      const typical = successes.length ? successes.reduce((sum, item) => sum + item.seconds, 0) / successes.length : null
      return { ...job, items, status, manifest: exists && !manifestError ? manifest : null, manifestError,
        eta: typical != null && job.intent === 'active' && (queued + running) ? typical * (queued + running) / job.concurrency : null }
    })
  }

  snapshot(): Workspace {
    return { ...this.library(), templates: this.store.jsonRows<Template>('SELECT data FROM templates ORDER BY rowid').map(templateFrom),
      projects: this.store.jsonRows<EditProject>('SELECT data FROM edit_projects ORDER BY rowid DESC'),
      livePhotoOutput: this.livePhotoOutput(), livePhotoProgress: this.livePhotoProgress,
      jobs: this.jobViews(), media: this.media }
  }

  private mutateLibrary<T>(work: () => Promise<T>) {
    const task = this.importTail.then(work)
    this.importTail = task.then(() => undefined, () => undefined)
    return task
  }

  import(paths: string[], single = false): Promise<ImportResult> {
    return this.mutateLibrary(() => this.ingest(paths, single))
  }

  private async ingest(paths: string[], single: boolean) {
    this.requireMedia()
    if (!Array.isArray(paths) || !paths.length) throw new Error('请选择本地素材文件')
    const result: ImportResult = { added: [], existing: [], errors: [] }
    for (const path of new Set(paths)) {
      if (this.closed) break
      try {
        if (typeof path !== 'string' || !isAbsolute(path) || !(await stat(path)).isFile()) throw new Error('请选择本地文件')
        if (['视频镜头', '音频素材', '.回收站'].includes(basename(dirname(path))) &&
            basename(dirname(dirname(dirname(path)))) === '混剪素材') {
          throw new Error('这是工作台拆分件，请在「拆分素材」中选用，避免重复拆分')
        }
        const digest = await hashFile(path)
        const existing = this.store.json<Asset>('SELECT data FROM assets WHERE hash=?', digest)
        if (existing) {
          if (!existsSync(existing.path)) this.store.putAsset({ ...existing, path, name: basename(path) })
          result.existing.push(existing.id)
          continue
        }
        const { asset, tracks, shots } = await this.tools.ingest(path, digest, randomUUID(), this.root, single)
        this.store.transaction(() => {
          this.store.putAsset(asset)
          for (const track of tracks) this.store.run('INSERT INTO audio_tracks VALUES (?, ?, ?, ?)',
            track.id, asset.id, track.streamIndex, JSON.stringify(track))
          this.addShots(shots)
        })
        result.added.push(asset.id)
        this.changed()
        if (asset.kind === 'video' && !single) await this.materialize(asset.id)
      } catch (error) {
        result.errors.push({ name: typeof path === 'string' ? basename(path) : '未知文件', message: readableError(error) })
      }
    }
    this.changed()
    return result
  }

  private addShots(shots: Shot[]) {
    for (const shot of shots) this.store.run('INSERT INTO shots VALUES (?, ?, ?, ?, ?, ?)',
      shot.id, shot.assetId, shot.scanId, shot.start, shot.end, JSON.stringify(shot))
  }

  private invalidatePlans() {
    this.pending.clear()
    this.libraryVersion++
    this.changed()
  }

  materials(request: MaterialRequest) {
    return this.mutateLibrary(async () => {
      await manageMaterials(this.store, request)
      this.invalidatePlans()
    })
  }

  split(id: string, directory?: string) {
    return this.mutateLibrary(() => this.materialize(id, directory))
  }

  private async materialize(id: string, directory?: string) {
    this.requireMedia()
    const asset = this.findAsset(id)
    if (!asset.scan || asset.kind !== 'video') throw new Error('请先拆镜')
    if (asset.split?.status === 'ready' && existsSync(asset.split.directory)) return
    const parent = directory ?? dirname(asset.path)
    if (!isAbsolute(parent)) throw new Error('请选择本地目录')
    const shots = this.store.jsonRows<Shot>('SELECT data FROM shots WHERE asset_id=? AND scan_id=? ORDER BY start_frame', id, asset.scan.id)
    const tracks = this.store.jsonRows<AudioTrack>('SELECT data FROM audio_tracks WHERE asset_id=? ORDER BY stream', id)
    const split: NonNullable<Asset['split']> = { directory: '', status: 'writing', done: 0, total: shots.length + tracks.length }
    const save = () => {
      this.store.putAsset({ ...this.findAsset(id), split })
      this.changed()
    }
    save()
    try {
      await writeSplit(this.tools, asset, shots, tracks, parent, (folder, done) => {
        if (this.closed) throw new Error('拆分被中断')
        split.directory = folder
        split.done = done
        save()
      })
      this.store.transaction(() => {
        updateMaterials(this.store, shots, tracks)
        split.status = 'ready'
        save()
      })
    } catch (error) {
      split.status = 'failed'
      split.error = readableError(error)
      save()
      throw new Error('镜头已入库，文件写入失败，可重试或另选目录。' + split.error)
    }
  }

  scan(id: string, threshold: number, minimum: number) {
    return this.mutateLibrary(async () => {
      this.requireMedia()
      const asset = this.findAsset(id)
      const analysis = await this.tools.scan(asset, finite(threshold, 0.1, 100, '检测阈值'), finite(minimum, 0, 15, '最短镜头'))
      const old = this.store.jsonRows<Shot>('SELECT data FROM shots WHERE asset_id=? AND scan_id=? ORDER BY start_frame',
        id, asset.scan?.id ?? '')
      const reused = new Set<string>()
      for (const shot of analysis.shots) {
        const overlaps = old.filter(s => s.start < shot.end && shot.start < s.end)
        const same = overlaps.find(s => s.start === shot.start && s.end === shot.end)
        if (same) {
          reused.add(same.id)
          Object.assign(shot, { id: same.id, video: same.video, sound: same.sound, thumbnail: same.thumbnail })
        } else {
          for (const kind of ['video', 'sound'] as const) {
            if (overlaps.some(s => s[kind]?.state === 'trash')) throw new Error('切点会改变回收站中的镜头，请先恢复或彻底删除相关素材')
            if (overlaps.some(s => s[kind]?.excluded || s[kind]?.state)) shot[kind] = { excluded: true }
          }
        }
      }
      const unchanged = old.length === analysis.shots.length && old.length === reused.size
      this.store.transaction(() => {
        for (const shotId of reused) this.store.run('DELETE FROM shots WHERE id=?', shotId)
        this.addShots(analysis.shots)
        this.store.putAsset({ ...this.findAsset(id), scan: analysis.scan, split: unchanged ? asset.split : undefined })
      })
      this.invalidatePlans()
      await this.materialize(id)
    })
  }

  async relink(id: string, path: string) {
    const asset = this.findAsset(id)
    if (!isAbsolute(path) || await hashFile(path) !== asset.hash) throw new Error('文件内容已变化，请作为新素材导入')
    this.store.putAsset({ ...this.findAsset(id), path, name: basename(path) })
    this.changed()
  }

  tags(id: string, values: string[]) {
    if (!Array.isArray(values)) throw new Error('标签列表无效')
    const names = [...new Set(values.map(value => label(value, '标签', 40)))]
    const asset = this.findAsset(id)
    this.store.transaction(() => {
      this.store.run('DELETE FROM asset_tags WHERE asset_id=?', id)
      for (const name of names) this.store.run('INSERT INTO asset_tags VALUES (?, ?)', id, name)
      this.store.putAsset({ ...asset, tags: names })
    })
    this.changed()
  }

  savePool(value: Pool) {
    const pool = poolFrom(value)
    this.store.run('INSERT INTO pools VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data=excluded.data',
      pool.id, JSON.stringify(pool))
    this.changed()
    return pool
  }

  saveTemplate(value: Template) {
    const template = templateFrom(value)
    const current = this.store.json<Template>('SELECT data FROM templates WHERE id=?', template.id)
    template.version = (current?.version ?? 0) + 1
    this.store.transaction(() => {
      const data = JSON.stringify(template)
      this.store.run('INSERT INTO templates VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data=excluded.data', template.id, data)
      this.store.run('INSERT INTO template_versions VALUES (?, ?, ?)', template.id, template.version, data)
    })
    this.changed()
    return template
  }

  private version(id: string, version: number) {
    const value = this.store.json<Template>('SELECT data FROM template_versions WHERE id=? AND version=?', id, version)
    if (!value) throw new Error('找不到该模板版本')
    return templateFrom(value)
  }

  versions(id: string) {
    return this.store.jsonRows<Template>('SELECT data FROM template_versions WHERE id=? ORDER BY version DESC', id).map(templateFrom)
  }

  private bundle(template?: Template): Bundle {
    const library = this.library()
    const references = new Set<string>()
    if (template) {
      for (const id of [template.poolId, template.audio.poolId, ...template.slots.flatMap(slot =>
        [slot.poolId, slot.captionPoolId, slot.pricePoolId, slot.stickerPoolId])]) {
        if (id) references.add(id)
      }
    }
    const pools = template ? library.pools.filter(pool => references.has(pool.id)) : library.pools
    const ids = new Set(pools.flatMap(pool => pool.kind === 'text' || pool.kind === 'price' ? [] : pool.items.map(item => item.value)))
    const media: Bundle['media'] = []
    for (const asset of library.assets) {
      if (ids.has(asset.id)) media.push({ id: asset.id, name: asset.name, hash: asset.hash })
      for (const track of library.tracks) {
        if (track.assetId === asset.id && ids.has(track.id)) {
          media.push({ id: track.id, name: asset.name + ' ' + track.name, hash: asset.hash, stream: track.streamIndex })
        }
      }
    }
    return { schemaVersion: 1, type: template ? 'template' : 'workspace', pools, media,
      templates: template ? [template] : this.store.jsonRows<Template>('SELECT data FROM template_versions ORDER BY id, version') }
  }

  async exportTemplate(id: string, version: number, path: string) {
    await atomicText(path, this.bundle(this.version(id, version)))
  }

  async backup(path: string) { await atomicText(path, this.bundle()) }

  private async readBundle(path: string, type: Bundle['type']) {
    if ((await stat(path)).size > 25_000_000) throw new Error('配置文件过大')
    const bundle = parse<Bundle>(await readFile(path, 'utf8'))
    if (bundle?.schemaVersion !== 1 || bundle.type !== type || !Array.isArray(bundle.templates)
      || !Array.isArray(bundle.pools) || !Array.isArray(bundle.media) || !bundle.templates.length) {
      throw new Error('配置格式或版本不受支持')
    }
    const library = this.library()
    const assetsByHash = new Map(library.assets.filter(asset => !asset.missing).map(asset => [asset.hash, asset]))
    const mediaMap = new Map<string, string>()
    const missing: string[] = []
    for (const reference of bundle.media) {
      const asset = assetsByHash.get(reference.hash)
      const id = asset && (reference.stream == null ? asset.id :
        library.tracks.find(track => track.assetId === asset.id && track.streamIndex === reference.stream)?.id)
      if (id) mediaMap.set(reference.id, id)
      else missing.push(reference.name)
    }
    const poolMap = new Map<string, string>()
    const pools = bundle.pools.map(value => {
      const pool = poolFrom(value)
      const id = randomUUID()
      poolMap.set(pool.id, id)
      return { ...pool, id, items: pool.items.flatMap(item => {
        if (pool.kind === 'text' || pool.kind === 'price') return [item]
        const mapped = mediaMap.get(item.value)
        return mapped ? [{ ...item, value: mapped }] : []
      }) }
    })
    const templateMap = new Map<string, string>()
    const resolve = (id: string | null) => id && (poolMap.get(id) ?? null)
    const templates = bundle.templates.map(value => {
      const template = templateFrom(value)
      const id = templateMap.get(template.id) ?? randomUUID()
      templateMap.set(template.id, id)
      return { ...template, id, poolId: resolve(template.poolId), audio: { ...template.audio, poolId: resolve(template.audio.poolId) },
        slots: template.slots.map(slot => ({ ...slot, poolId: resolve(slot.poolId), captionPoolId: resolve(slot.captionPoolId),
          pricePoolId: resolve(slot.pricePoolId), stickerPoolId: resolve(slot.stickerPoolId) })) }
    })
    this.store.transaction(() => {
      for (const pool of pools) this.store.run('INSERT INTO pools VALUES (?, ?)', pool.id, JSON.stringify(pool))
      const counters = new Map<string, number>()
      for (const template of templates) {
        template.version = (counters.get(template.id) ?? 0) + 1
        counters.set(template.id, template.version)
        const data = JSON.stringify(template)
        this.store.run('INSERT INTO templates VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data=excluded.data', template.id, data)
        this.store.run('INSERT INTO template_versions VALUES (?, ?, ?)', template.id, template.version, data)
      }
    })
    this.changed()
    return { templates, pools, missing: [...new Set(missing)] }
  }

  async importTemplate(path: string) {
    const result = await this.readBundle(path, 'template')
    return { template: result.templates.at(-1)!, missing: result.missing }
  }

  async restore(path: string) {
    const result = await this.readBundle(path, 'workspace')
    return { templates: new Set(result.templates.map(template => template.id)).size, pools: result.pools.length, missing: result.missing }
  }

  async renderPreview(value: Template, seed: string, slot: string | number | null) {
    this.requireMedia()
    const template = templateFrom(value)
    const planner = new Planner(template, this.library())
    const { plans, shortage } = await planBatch(planner, 1, label(seed, '随机种子'), new Map())
    const plan = plans[0]
    if (!plan) throw new Error(shortage ?? '无法编排预览')
    return this.previewPlan(plan, slot)
  }

  saveProject(value: EditProject) {
    const project = projectFrom(value)
    this.store.run('INSERT OR REPLACE INTO edit_projects(id, data) VALUES(?, ?)', project.id, JSON.stringify(project))
    this.changed()
    return project
  }

  async previewProject(value: EditProject) {
    this.requireMedia()
    return this.previewPlan(compileProject(projectFrom(value), this.library()), null)
  }

  async exportProject(value: EditProject, directory: string) {
    this.requireMedia()
    if (!isAbsolute(directory) || !(await stat(directory)).isDirectory()) throw new Error('请选择导出目录')
    const project = this.saveProject(value)
    const plan = compileProject(project, this.library())
    const template = { ...defaultTemplate(project.id, plan.templateName), version: plan.version, profile: plan.profile }
    return this.enqueue({ template, plans: [plan], shortage: null, request: {
      templateId: project.id, version: plan.version, count: 1, concurrency: 1, seed: plan.seed, directory,
    } })
  }

  private async previewPlan(plan: RenderPlan, slot: string | number | null) {
    const selected = typeof slot === 'string' ? plan.clips.find(clip => clip.slotId === slot) : slot == null ? null : plan.clips[slot]
    if (slot != null && !selected) throw new Error('预览分镜超出范围')
    const window = selected ? { start: selected.at, end: selected.at + selected.length } : undefined
    const frames = window ? window.end - window.start : plan.frames
    const id = createHash('sha256').update(JSON.stringify([plan.hash, window ?? null])).digest('hex')
    const dir = join(this.root, 'previews', id)
    const file = join(dir, 'preview.mp4')
    if (!existsSync(file)) {
      const scratch = join(this.root, 'work', 'preview-' + randomUUID())
      const candidate = join(scratch, 'preview.mp4')
      try {
        await this.renderer.render(plan, candidate, scratch, { window, preview: true })
        await this.renderer.check(plan, candidate, frames)
        await mkdir(dir, { recursive: true })
        await rename(candidate, file)
      } finally {
        await this.renderer.cleanup(scratch)
      }
    }
    return {
      id, duration: frames / fpsValue(plan.rate), fps: fpsValue(plan.rate),
      clips: plan.clips.map(({ shotId, assetName, at, length, overlap }) => ({ shotId, assetName, at, length, overlap })),
    }
  }

  async exportShot(id: string, path: string) {
    this.requireMedia()
    const shot = this.store.json<Shot>('SELECT data FROM shots WHERE id=?', id)
    if (!shot || shot.video?.state || shot.scanId !== this.findAsset(shot.assetId).scan?.id) throw new Error('镜头不存在')
    if (existsSync(path) && this.store.assets().some(asset => existsSync(asset.path) && realpathSync(asset.path) === realpathSync(path))) {
      throw new Error('不能覆盖源文件，请另选文件名')
    }
    await this.tools.exportShot(this.findAsset(shot.assetId), shot, path)
  }

  private livePhotoOutput(): LivePhotoOutput {
    const saved = this.store.read<{ project_id: string; directory: string | null }>(
      'SELECT project_id, directory FROM live_photo_output ORDER BY rowid DESC LIMIT 1')
    const projectId = saved?.project_id ?? ''
    const base = projectId ? join(this.root, '项目', projectId) : this.root
    return { projectId, directory: saved?.directory ?? join(base, '实况照片'), custom: !!saved?.directory }
  }

  async setLivePhotoOutput(projectId: string, directory?: string | null) {
    if (this.livePhotoExport) throw new Error('请在实况照片导出完成后更改目录')
    if (typeof projectId !== 'string' || (projectId && (!/^[a-zA-Z0-9_-]{1,100}$/.test(projectId) ||
      !this.store.read('SELECT id FROM edit_projects WHERE id=?', projectId)))) throw new Error('请选择已有工程')
    if (directory === undefined) {
      directory = this.store.read<{ directory: string | null }>(
        'SELECT directory FROM live_photo_output WHERE project_id=?', projectId)?.directory ?? null
    } else if (directory !== null) await checkPhotoDirectory(directory, false)
    // REPLACE gives the active project the newest rowid, including after a reset.
    this.store.run('INSERT OR REPLACE INTO live_photo_output(project_id, directory) VALUES(?, ?)', projectId, directory)
    this.changed()
    return this.livePhotoOutput()
  }

  livePhotoDirectory() {
    const output = this.livePhotoOutput()
    return checkPhotoDirectory(output.directory, !output.custom)
  }

  private startLivePhotoExport(work: (signal: AbortSignal) => Promise<LivePhotoResult>) {
    if (this.closed) throw new Error('工作台正在关闭')
    if (this.livePhotoExport) throw new Error('已有实况照片正在导出')
    this.requireMedia()
    if (!this.media.livePhoto) throw new Error('实况照片导出需要包含导出组件的 macOS 版本')
    const abort = new AbortController()
    const task = work(abort.signal).finally(() => {
      this.livePhotoExport = undefined
      this.livePhotoProgress = undefined
      this.changed()
    })
    this.livePhotoExport = { abort, task }
    return task
  }

  generateLivePhotos(shotIds: string[]) {
    return this.startLivePhotoExport(async signal => {
      if (!Array.isArray(shotIds) || !shotIds.length || shotIds.some(id => typeof id !== 'string' || !id)) {
        throw new Error('请选择要生成实况照片的视频镜头')
      }
      const ids = new Set(shotIds)
      const directory = await this.livePhotoDirectory()
      const staging = await mkdtemp(join(directory, '.live-photo-'))
      const result: LivePhotoResult = { directory: null, exported: 0, errors: [] }
      const prepared = join(staging, 'exports')
      const progress = { total: ids.size, exported: 0, failed: 0 }
      this.livePhotoProgress = progress
      this.changed()
      try {
        await mkdir(prepared)
        const index = () => new Map(sources(this.library()).filter(canMakeLivePhoto).map(row => [row.id, row]))
        let rows = index()
        let version = this.libraryVersion
        for (const id of ids) {
          signal.throwIfAborted()
          if (version !== this.libraryVersion) {
            rows = index()
            version = this.libraryVersion
          }
          const row = rows.get(id)
          const name = row ? livePhotoStem(row.asset.name) + '-' + row.title.replace(' ', '-') : id
          try {
            if (!row || !existsSync(row.asset.path) || !existsSync(row.asset.working)) throw new Error('镜头已变更、不可用或已排除')
            const range = centeredLivePhoto(row.frames)
            await this.tools.exportLivePhoto(row.asset, {
              start: row.offset + range.start, end: row.offset + range.end, cover: row.offset + range.cover,
            }, prepared, 'output', 'livp', false, signal)
            signal.throwIfAborted()
            await savePhotoFile(join(prepared, 'output.livp'), directory, name)
            result.directory = directory
            result.exported++
          } catch (error) {
            signal.throwIfAborted()
            result.errors.push({ name, message: readableError(error) })
          }
          progress.exported = result.exported
          progress.failed = result.errors.length
          this.changed()
        }
        return result
      } finally {
        await rm(staging, { recursive: true, force: true })
      }
    })
  }

  exportLivePhotos(request: LivePhotoRequest) {
    return this.startLivePhotoExport(signal => this.writeLivePhotos(request, signal))
  }

  private async writeLivePhotos(request: LivePhotoRequest, signal: AbortSignal): Promise<LivePhotoResult> {
    if (!request || !['livp', 'pair'].includes(request.format) || typeof request.audio !== 'boolean') {
      throw new Error('实况照片导出选项无效')
    }
    if (typeof request.directory !== 'string' || !isAbsolute(request.directory) ||
        !(await stat(request.directory).catch(() => null))?.isDirectory()) throw new Error('请选择导出目录')
    if (!Array.isArray(request.shots) || !request.shots.length) throw new Error('请选择要导出的镜头')

    const asset = this.findAsset(label(request.assetId, '素材 ID'))
    if (asset.kind !== 'video' || !asset.scan || !existsSync(asset.working)) throw new Error('找不到可导出的拆镜视频')
    const shots = this.store.jsonRows<Shot>('SELECT data FROM shots WHERE asset_id=? AND scan_id=? ORDER BY start_frame',
      asset.id, asset.scan.id)
    const byId = new Map(shots.map((shot, index) => [shot.id, { shot, index }]))
    const ids = new Set<string>()
    const stem = livePhotoStem(asset.name)
    const selections = request.shots.map(selection => {
      const entry = byId.get(selection?.id)
      if (!entry) throw new Error('镜头已变化，请重新选择')
      if (ids.has(selection.id)) throw new Error('镜头重复')
      ids.add(selection.id)
      const { shot, index } = entry
      if (shot.video?.state || shot.video?.excluded) throw new Error('镜头已删除或排除')
      if (request.audio && (shot.sound?.state || shot.sound?.excluded)) throw new Error('原声已删除或排除，请取消勾选原声')
      const name = stem + '-镜头-' + String(index + 1).padStart(3, '0')
      const frames = shot.end - shot.start
      if (frames < MIN_LIVE_PHOTO_FRAMES) throw new Error(name + '至少需要两帧')
      const start = integer(selection.start, 0, frames - MIN_LIVE_PHOTO_FRAMES, '起始帧')
      const end = integer(selection.end, start + MIN_LIVE_PHOTO_FRAMES, frames, '结束帧')
      const cover = integer(selection.cover, start, end - 1, '封面帧')
      return { name, range: { start: shot.start + start, end: shot.start + end, cover: shot.start + cover } }
    })

    signal.throwIfAborted()
    const staging = await mkdtemp(join(request.directory, '.live-photo-'))
    const prepared = join(staging, 'exports')
    const result: LivePhotoResult = { directory: null, exported: 0, errors: [] }
    try {
      await mkdir(prepared)
      for (const { name, range } of selections) {
        signal.throwIfAborted()
        try {
          await this.tools.exportLivePhoto(asset, range, prepared, name, request.format, request.audio, signal)
          result.exported++
        } catch (error) {
          signal.throwIfAborted()
          result.errors.push({ name, message: readableError(error) })
        }
      }
      if (result.exported) {
        signal.throwIfAborted()
        const base = join(request.directory, stem + '-实况照片')
        for (let index = 1; ; index++) {
          signal.throwIfAborted()
          const directory = index === 1 ? base : base + '-' + index
          try {
            await mkdir(directory)
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue
            throw error
          }
          try {
            await rename(prepared, directory)
          } catch (error) {
            await rmdir(directory).catch(() => {})
            throw error
          }
          result.directory = directory
          break
        }
      }
      return result
    } finally {
      await rm(staging, { recursive: true, force: true })
    }
  }

  async newJob(request: JobRequest): Promise<JobCreation> {
    this.requireMedia()
    if (!isAbsolute(request.directory) || !(await stat(request.directory)).isDirectory()) throw new Error('请选择导出目录')
    const saved = this.version(request.templateId, request.version)
    const template = request.duration ? templateFrom({ ...saved, length: 'custom',
      target: request.duration.target, tolerance: request.duration.tolerance }) : saved
    const count = integer(request.count, 1, 1000, '成片数量')
    integer(request.concurrency, 1, 8, '渲染并发')
    const seed = label(request.seed, '随机种子')
    const version = this.libraryVersion
    const library = this.library()
    const planner = new Planner(template, library)
    const fingerprints = template.rules.variety && !planner.musicIssue
      ? await this.tools.fingerprints(library.assets.filter(asset => !asset.missing)) : new Map()
    const { plans, shortage } = await planBatch(planner, count, seed, fingerprints)
    if (version !== this.libraryVersion) throw new Error('素材已变化，请重新规划')
    const pending = { request: { ...request, seed }, template, plans, shortage }
    if (!plans.length || (shortage && !request.allowPartial)) {
      const id = plans.length ? randomUUID() : null
      if (id) {
        if (this.pending.size >= 8) this.pending.delete(this.pending.keys().next().value!)
        this.pending.set(id, pending)
      }
      return { status: 'shortage', planned: plans.length, message: shortage ?? '没有可用组合', draftId: id }
    }
    return this.enqueue(pending)
  }

  async confirmJob(id: string): Promise<JobCreation> {
    const pending = this.pending.get(id)
    if (!pending) throw new Error('预排结果已失效，请重新规划')
    this.pending.delete(id)
    return this.enqueue(pending)
  }

  private async enqueue(pending: Pending): Promise<JobCreation> {
    const id = randomUUID()
    const { request, template, shortage, plans } = pending
    const directory = join(request.directory, 'mix-' + id)
    const version = this.libraryVersion
    await mkdir(directory)
    if (version !== this.libraryVersion) {
      await rmdir(directory)
      throw new Error('素材已变化，请重新规划')
    }
    const job: Job = {
      id, createdAt: now(), templateId: template.id, templateName: template.name, version: template.version,
      target: request.count, seed: request.seed, concurrency: request.concurrency, directory,
      duration: template.length === 'custom' ? { target: template.target, tolerance: template.tolerance ?? 0 } : undefined,
      planningNote: shortage, profile: template.profile, intent: 'active',
    }
    this.store.transaction(() => {
      this.store.run('INSERT INTO jobs VALUES (?, ?, ?, ?)', id, job.intent, job.createdAt, JSON.stringify(job))
      for (const [index, plan] of plans.entries()) {
        const item: RenderItem = {
          id: randomUUID(), ordinal: index + 1, status: 'queued', attempts: 0, progress: 0, error: null,
          video: null, cover: null, seconds: 0, seed: plan.seed,
        }
        this.store.run('INSERT INTO render_items VALUES (?, ?, ?, ?, ?, ?, NULL)', item.id, id, item.ordinal,
          item.status, JSON.stringify(item), JSON.stringify(plan))
      }
    })
    this.changed()
    this.pump()
    return { status: 'queued', jobId: id, planned: plans.length, warning: shortage }
  }

  private getJob(id: string) {
    const job = this.store.json<Job>('SELECT data FROM jobs WHERE id=?', id)
    if (!job) throw new Error('批次不存在')
    return job
  }

  async jobAction(id: string, action: JobAction) {
    const job = this.getJob(id)
    if (action === 'manifest') {
      await this.updateManifest(id)
      this.changed()
      return
    }
    if (!['pause', 'resume', 'cancel', 'retry'].includes(action)) throw new Error('未知的批次操作')
    if (job.intent === 'canceled' && action !== 'retry') return
    if (action === 'retry') {
      const rows = this.store.rows<RenderRow>("SELECT * FROM render_items WHERE job_id=? AND status IN ('failed','canceled')", id)
      for (const row of rows) {
        const item = parse<RenderItem>(row.data)
        if (item.cleanupPending) {
          await this.discardAttempt(job, item, parse<RenderPlan>(row.plan), row.staging ? parse<Staging>(row.staging) : null)
        }
      }
    }
    this.store.transaction(() => {
      job.intent = action === 'pause' ? 'paused' : action === 'cancel' ? 'canceled' : 'active'
      this.store.run('UPDATE jobs SET intent=?, data=? WHERE id=?', job.intent, JSON.stringify(job), job.id)
      if (action === 'cancel' || action === 'retry') {
        const states = action === 'cancel' ? ['queued'] : ['failed', 'canceled']
        for (const item of this.store.jsonRows<RenderItem>('SELECT data FROM render_items WHERE job_id=?', id)) {
          if (!states.includes(item.status)) continue
          if (item.cleanupPending) this.store.run('UPDATE render_items SET staging=NULL WHERE id=?', item.id)
          this.store.putItem({
            ...item, status: action === 'cancel' ? 'canceled' : 'queued',
            attempts: action === 'retry' ? 0 : item.attempts, progress: 0, error: null, cleanupPending: undefined,
          })
        }
      }
    })
    if (action === 'cancel') {
      for (const [itemId, process] of this.running) {
        if (process.jobId !== id) continue
        const item = this.store.json<RenderItem>('SELECT data FROM render_items WHERE id=?', itemId)
        if (item?.status !== 'publishing') process.abort.abort()
      }
    }
    this.changed()
    await this.updateManifest(id)
    this.pump()
  }

  private pump() {
    if (this.scheduling || this.closed || !this.media.ready) return
    this.scheduling = true
    setImmediate(() => {
      this.scheduling = false
      if (this.closed) return
      const active = this.store.jsonRows<Job>("SELECT data FROM jobs WHERE intent='active' ORDER BY created_at")
      for (const job of active) {
        let activeCount = [...this.running.values()].filter(entry => entry.jobId === job.id).length
        while (activeCount < job.concurrency && this.running.size < 8) {
          const row = this.store.read<RenderRow>("SELECT * FROM render_items WHERE job_id=? AND status='queued' ORDER BY ordinal LIMIT 1", job.id)
          if (!row) break
          const item = parse<RenderItem>(row.data)
          if (this.running.has(item.id)) break
          const plan = parse<RenderPlan>(row.plan)
          const abort = new AbortController()
          const activeItem: RenderItem = { ...item, status: 'rendering', attempts: item.attempts + 1, progress: 0,
            error: null, runToken: randomUUID() }
          this.store.putItem(activeItem)
          const task = this.runItem(job, activeItem, plan, abort.signal)
            .catch(error => console.error('条目恢复失败', error))
            .finally(() => { this.running.delete(item.id); this.changed(); this.pump() })
          this.running.set(item.id, { jobId: job.id, abort, task })
          activeCount++
        }
      }
      this.changed()
    })
  }

  private paths(job: Job, item: RenderItem, cover: boolean) {
    const name = String(item.ordinal).padStart(4, '0') + '-' + job.id.slice(0, 8)
    const attempt = item.runToken ? '-' + item.runToken : ''
    const paths = (suffix: string) => ({ temp: join(job.directory, '.' + name + attempt + '.part.' + suffix),
      path: join(job.directory, name + '.' + suffix) })
    return { video: paths('mp4'), cover: cover ? paths('jpg') : null }
  }

  private async metadata(temp: string, path: string): Promise<CommitFile> {
    return { temp, path, bytes: (await stat(temp)).size, hash: await hashFile(temp) }
  }

  private async commit(job: Job, item: RenderItem, plan: RenderPlan, staging: Staging) {
    for (const file of [staging.video, staging.cover]) {
      if (!file) continue
      if (existsSync(file.path)) {
        if (!await verifyFile(file.path, file.bytes, file.hash)) throw new Error('导出目录中存在不同内容的同名文件')
        await rm(file.temp, { force: true })
        continue
      }
      if (!await verifyFile(file.temp, file.bytes, file.hash)) throw new Error('中断的临时文件未通过校验')
      await rename(file.temp, file.path)
    }
    const result: RenderItem = { ...item, status: 'done', progress: 1, error: null,
      video: staging.video.path, cover: staging.cover?.path ?? null }
    const assets = new Set(plan.clips.flatMap(clip => clip.sticker ? [clip.assetId, clip.sticker.assetId] : [clip.assetId]))
    if (plan.music) assets.add(plan.music.assetId)
    for (const audio of plan.manualAudio ?? []) assets.add(audio.assetId)
    this.store.transaction(() => {
      this.store.putItem(result)
      this.store.run('UPDATE render_items SET staging=NULL WHERE id=?', item.id)
      for (const asset of assets) this.store.run('INSERT OR IGNORE INTO asset_use VALUES (?, ?, ?)', item.id, asset, now())
    })
    await this.updateManifest(job.id)
  }

  private async discardAttempt(job: Job, item: RenderItem, plan: RenderPlan, staging: Staging | null) {
    const files = staging ?? this.paths(job, item, plan.cover.enabled)
    for (const file of [files.video, files.cover]) {
      if (!file) continue
      await rm(file.temp, { force: true })
    }
    if (staging) {
      for (const file of [staging.video, staging.cover]) {
        if (file && await verifyFile(file.path, file.bytes, file.hash)) await rm(file.path, { force: true })
      }
    }
  }

  private async resetAttempt(job: Job, item: RenderItem, plan: RenderPlan, staging: Staging | null,
    error: string | null, interrupted: boolean) {
    let cleanupPending = false
    try {
      await this.discardAttempt(job, item, plan, staging)
    } catch (cause) {
      // Keep the original attempt paths for a manual retry after access is restored.
      cleanupPending = true
      error = [error, '清理导出文件失败，请检查目录权限后重试。' + readableError(cause)].filter(Boolean).join('\n')
    }
    const canceled = this.getJob(job.id).intent === 'canceled'
    const attempts = interrupted ? Math.max(0, item.attempts - 1) : item.attempts
    const status = canceled ? 'canceled' : cleanupPending || attempts >= 3 ? 'failed' : 'queued'
    this.store.transaction(() => {
      this.store.putItem({ ...item, status, attempts, progress: 0, error, cleanupPending: cleanupPending || undefined })
      if (!cleanupPending) this.store.run('UPDATE render_items SET staging=NULL WHERE id=?', item.id)
    })
  }

  private async runItem(job: Job, item: RenderItem, plan: RenderPlan, signal: AbortSignal) {
    const scratch = this.scratch(item)
    const targets = this.paths(job, item, plan.cover.enabled)
    let staging: Staging | null = null
    const started = Date.now()
    let last = 0
    try {
      await this.renderer.render(plan, targets.video.temp, scratch, {
        signal, progress: progress => {
          if (Date.now() - last < 450) return
          last = Date.now()
          item.progress = progress
          this.store.putItem(item)
          this.changed()
        },
      })
      item.status = 'checking'
      item.progress = 0.96
      this.store.putItem(item)
      this.changed()
      await this.renderer.check(plan, targets.video.temp)
      if (targets.cover) await this.renderer.makeCover(plan, targets.video.temp, targets.cover.temp, scratch, signal)
      if (signal.aborted) throw new Error('操作已取消')
      staging = {
        video: await this.metadata(targets.video.temp, targets.video.path),
        cover: targets.cover ? await this.metadata(targets.cover.temp, targets.cover.path) : null,
      }
      if (signal.aborted) throw new Error('操作已取消')
      item.status = 'publishing'
      item.seconds += (Date.now() - started) / 1000
      this.store.transaction(() => {
        this.store.putItem(item)
        this.store.run('UPDATE render_items SET staging=? WHERE id=?', JSON.stringify(staging), item.id)
      })
      await this.commit(job, item, plan, staging)
    } catch (error) {
      if (item.status !== 'publishing') item.seconds += (Date.now() - started) / 1000
      const message = readableError(error)
      await this.resetAttempt(job, item, plan, staging, message, this.closed && signal.aborted)
      await this.updateManifest(job.id)
      if (!signal.aborted) {
        await mkdir(join(this.root, 'logs'), { recursive: true })
        await writeFile(join(this.root, 'logs', item.id + '-' + item.attempts + '.txt'), message)
      }
    } finally {
      await this.renderer.cleanup(scratch)
    }
  }

  private scratch(item: RenderItem) {
    return join(this.root, 'work', item.id + (item.runToken ? '-' + item.runToken : ''))
  }

  private async recover() {
    const rows = this.store.rows<RenderRow>("SELECT * FROM render_items WHERE status IN ('rendering','checking','publishing')")
    for (const row of rows) {
      const job = this.getJob(row.job_id)
      const item = parse<RenderItem>(row.data)
      const plan = parse<RenderPlan>(row.plan)
      const staging = row.staging ? parse<Staging>(row.staging) : null
      if (staging) {
        try { await this.commit(job, item, plan, staging) }
        catch (error) { await this.resetAttempt(job, item, plan, staging, readableError(error), true) }
      } else {
        await this.resetAttempt(job, item, plan, null, null, true)
      }
      await this.renderer.cleanup(this.scratch(item)).catch(error => console.error('清理工作目录失败', error))
    }
    // A crash may occur after the final SQLite commit but before the manifest rename.
    for (const { id } of this.store.rows<{ id: string }>('SELECT id FROM jobs')) {
      await this.updateManifest(id, true)
    }
  }

  private readonly manifestWrites = new Map<string, Promise<void>>()
  private readonly manifestErrors = new Map<string, string>()

  private async updateManifest(id: string, skipUnchanged = false) {
    const previous = this.manifestWrites.get(id) ?? Promise.resolve()
    const next = previous.catch(() => {}).then(async () => {
      const job = this.getJob(id)
      const rows = this.store.rows<RenderRow>('SELECT * FROM render_items WHERE job_id=? ORDER BY ordinal', id)
      await atomicText(join(job.directory, 'manifest.json'), {
        schemaVersion: 1, ...job, items: rows.map(row => {
          const item = parse<RenderItem>(row.data)
          const plan = parse<RenderPlan>(row.plan)
          return { id: item.id, ordinal: item.ordinal, status: item.status, attempts: item.attempts, seconds: item.seconds,
            error: item.error, seed: item.seed, video: item.video && basename(item.video), cover: item.cover && basename(item.cover),
            planHash: plan.hash, similarity: plan.similarity,
            audio: plan.manualAudio?.map(({ path, ...item }) => item),
            duration: plan.frames / fpsValue(plan.rate), shots: plan.clips.map(clip => ({
              id: clip.shotId, source: clip.assetName, sourceFrame: clip.start, outputFrame: clip.at, frames: clip.length,
            })) }
        }),
      }, skipUnchanged)
    })
    this.manifestWrites.set(id, next)
    try {
      await next
      this.manifestErrors.delete(id)
    } catch (error) {
      this.manifestErrors.set(id, readableError(error))
    } finally {
      if (this.manifestWrites.get(id) === next) this.manifestWrites.delete(id)
    }
  }

  mediaPath(kind: string, id: string) {
    if (!/^[a-zA-Z0-9-]{1,100}$/.test(id)) return null
    if (kind === 'preview') {
      const path = join(this.root, 'previews', id, 'preview.mp4')
      return existsSync(path) ? path : null
    }
    if (kind === 'shotvideo' || kind === 'shotsound') {
      const shot = this.store.json<Shot>('SELECT data FROM shots WHERE id=?', id)
      const state = kind === 'shotvideo' ? shot?.video : shot?.sound
      const path = state?.file?.path
      if (!path || state?.state || !existsSync(path) || realpathSync(path) !== path) return null
      return path
    }
    if (kind === 'shotthumb') return this.store.json<Shot>('SELECT data FROM shots WHERE id=?', id)?.thumbnail ?? null
    if (kind === 'aligned') return this.findAsset(id).alignedAudio
    if (kind === 'split') return this.findAsset(id).split?.directory ?? null
    if (kind === 'asset' || kind === 'thumb') {
      const asset = this.store.json<Asset>('SELECT data FROM assets WHERE id=?', id)
      return (kind === 'asset' ? asset?.working : asset?.thumbnail) ?? null
    }
    if (kind === 'track' || kind === 'trackFile') {
      const track = this.store.json<AudioTrack>('SELECT data FROM audio_tracks WHERE id=?', id)
      return (kind === 'track' ? track?.playable : track?.archive) ?? null
    }
    if (kind === 'job' || kind === 'manifest') {
      const job = this.store.json<Job>('SELECT data FROM jobs WHERE id=?', id)
      return job ? kind === 'job' ? job.directory : join(job.directory, 'manifest.json') : null
    }
    if (kind === 'video' || kind === 'cover') {
      const item = this.store.json<RenderItem>('SELECT data FROM render_items WHERE id=? AND status=?', id, 'done')
      return item?.[kind] ?? null
    }
    return null
  }

  async dispatch<K extends EngineMethod>(method: K, arg: CallArg<K>): Promise<CallResult<K>> {
    const handlers: { [M in EngineMethod]: (argument: CallArg<M>) => CallResult<M> | Promise<CallResult<M>> } = {
      snapshot: () => this.snapshot(), import: p => this.import(p.paths, p.single),
      split: p => this.split(p.id, p.directory), materials: p => this.materials(p),
      saveProject: p => this.saveProject(p), previewProject: p => this.previewProject(p),
      exportProject: p => this.exportProject(p.project, p.directory),
      relink: p => this.relink(p.id, p.path), tags: p => this.tags(p.id, p.tags),
      scan: p => this.scan(p.id, p.threshold, p.minimum), savePool: p => this.savePool(p),
      saveTemplate: p => this.saveTemplate(p), versions: p => this.versions(p.id),
      exportTemplate: p => this.exportTemplate(p.id, p.version, p.path), importTemplate: p => this.importTemplate(p.path),
      renderPreview: p => this.renderPreview(p.template, p.seed, p.slot), exportShot: p => this.exportShot(p.id, p.path),
      exportLivePhotos: p => this.exportLivePhotos(p),
      setLivePhotoOutput: p => this.setLivePhotoOutput(p.projectId, p.directory),
      livePhotoDirectory: () => this.livePhotoDirectory(), generateLivePhotos: p => this.generateLivePhotos(p.shotIds),
      newJob: p => this.newJob(p), confirmJob: p => this.confirmJob(p.id),
      jobAction: p => this.jobAction(p.id, p.action), backup: p => this.backup(p.path),
      restore: p => this.restore(p.path), mediaPath: p => this.mediaPath(p.kind, p.id),
    }
    if (!Object.hasOwn(handlers, method)) throw new Error('不支持的操作')
    return handlers[method](arg)
  }

  async shutdown() {
    this.closed = true
    clearInterval(this.backupTimer)
    const livePhoto = this.livePhotoExport
    livePhoto?.abort.abort()
    for (const [id, task] of this.running) {
      const item = this.store.json<RenderItem>('SELECT data FROM render_items WHERE id=?', id)
      if (item?.status !== 'publishing') task.abort.abort()
    }
    await Promise.allSettled([...Array.from(this.running.values(), task => task.task), livePhoto?.task, ...this.manifestWrites.values(), this.importTail])
  }
}
