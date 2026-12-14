export type AssetKind = 'video' | 'image' | 'audio'
export type PoolKind = 'visual' | 'music' | 'sticker' | 'text' | 'price'
export type Transition = 'cut' | 'fade' | 'push'
export type AudioMode = 'mute' | 'source' | 'music' | 'mix'
export type ProfileKind = 'local' | 'xiaohongshu' | 'custom'
export type Fit = 'contain' | 'cover'
export type ClipRole = 'intro' | 'content' | 'outro'

export const SOURCE_FPS = 30
export const SAMPLE_RATE = 48_000
export const MIN_LIVE_PHOTO_FRAMES = 2

export interface MaterialState {
  excluded?: boolean
  state?: 'trash' | 'purged'
  file?: { path: string; hash: string }
  waveform?: number[]
}

export interface AudioTrack extends MaterialState {
  duration?: number
  id: string
  assetId: string
  streamIndex: number
  name: string
  primary: boolean
  offsetSamples: number
  archive: string
  playable: string
}

export interface Asset {
  id: string
  kind: AssetKind
  name: string
  path: string
  hash: string
  createdAt: string
  width: number
  height: number
  duration: number
  frames: number
  tags: string[]
  thumbnail: string | null
  working: string
  alignedAudio: string | null
  fingerprint: string | null
  scan: { id: string; threshold: number; minimum: number } | null
  split?: { directory: string; status: 'writing' | 'ready' | 'failed'; done: number; total: number; error?: string }
  missing?: boolean
  uses?: number
  lastUsed?: string
}

export interface Shot {
  id: string
  assetId: string
  scanId: string
  start: number
  end: number
  eligible: boolean
  thumbnail?: string
  video?: MaterialState
  sound?: MaterialState
}

export interface LivePhotoRange {
  start: number
  end: number
  cover: number
}

export function centeredLivePhoto(frames: number, limit = 3 * SOURCE_FPS): LivePhotoRange {
  const length = Math.min(frames, limit)
  const start = Math.floor((frames - length) / 2)
  return { start, end: start + length, cover: start + Math.floor(length / 2) }
}

export interface LivePhotoOutput {
  projectId: string
  directory: string
  custom: boolean
}

export interface LivePhotoRequest {
  assetId: string
  shots: (LivePhotoRange & { id: string })[]
  directory: string
  format: 'livp' | 'pair'
  audio: boolean
}

export interface LivePhotoResult {
  directory: string | null
  exported: number
  errors: { name: string; message: string }[]
}

export interface PoolItem { value: string; weight: number }
export interface Pool { id: string; name: string; kind: PoolKind; items: PoolItem[] }

export interface Slot {
  id: string
  name: string
  role: ClipRole
  poolId: string | null
  group: string
  duration: number
  jitter: number
  transition: Transition
  overlap: number
  caption: string
  captionPoolId: string | null
  captionStart: number
  captionEnd: number | null
  pricePoolId: string | null
  stickerPoolId: string | null
  stickerX: number
  stickerY: number
  voice: boolean
}

export interface Profile {
  kind: ProfileKind
  width: number
  height: number
  fps: number
  minimum: number
  maximum: number
}

export interface Template {
  id: string
  version: number
  name: string
  mode: 'auto' | 'slots'
  length: 'short' | 'general' | 'custom'
  tolerance?: number
  target: number
  poolId: string | null
  profile: Profile
  fit: Fit
  slots: Slot[]
  audio: {
    mode: AudioMode
    poolId: string | null
    volume: number
    duck: boolean
    beats: number[]
  }
  subtitles: { size: number; position: number; keyword: string; highlight: string; style: 'outline' | 'box' | 'plain' }
  cover: { enabled: boolean; title: string; at: number | null }
  rules: {
    mirror: boolean
    mirrorChance: number
    speed: boolean
    speedMin: number
    speedMax: number
    crop: boolean
    zoomMax: number
    grade: boolean
    saturationMin: number
    saturationMax: number
    skipFrames: boolean
    skipStep: number
    randomIntro: boolean
    randomOutro: boolean
    favorUnused: boolean
    variety: boolean
    similarFrames: number
    distance: number
  }
}

export function defaultSlot(id: string, name = '商品镜头'): Slot {
  return {
    id, name, role: 'content', poolId: null, group: '', duration: 2.4, jitter: 0.2,
    transition: 'cut', overlap: 0.24, caption: '', captionPoolId: null,
    captionStart: 0, captionEnd: null, pricePoolId: null, stickerPoolId: null,
    stickerX: 0.72, stickerY: 0.12, voice: false,
  }
}

export function defaultTemplate(id: string, name = '竖屏商品混剪'): Template {
  return {
    id, version: 0, name, mode: 'auto', length: 'short', target: 12,
    poolId: null, profile: { kind: 'local', width: 1080, height: 1920, fps: 30, minimum: 10, maximum: 60 },
    fit: 'contain', slots: [],
    audio: { mode: 'mute', poolId: null, volume: 0.3, duck: true, beats: [] },
    subtitles: { size: 0.041, position: 0.83, keyword: '', highlight: '#ffc047', style: 'outline' },
    cover: { enabled: true, title: '', at: null },
    rules: {
      mirror: false, mirrorChance: 0.5, speed: false, speedMin: 0.9, speedMax: 1.12,
      crop: false, zoomMax: 1.12, grade: false, saturationMin: 0.9, saturationMax: 1.13,
      skipFrames: false, skipStep: 2, randomIntro: true, randomOutro: true,
      favorUnused: true, variety: true, similarFrames: 6, distance: 8,
    },
  }
}

export interface FrameRate { numerator: number; denominator: number }

export function rateFor(fps: number): FrameRate {
  for (const numerator of [24000, 30000, 60000]) {
    if (Math.abs(fps - numerator / 1001) < 0.001) return { numerator, denominator: 1001 }
  }
  let a = Math.round(fps * 1000)
  let b = 1000
  while (b) [a, b] = [b, a % b]
  return { numerator: Math.round(fps * 1000) / a, denominator: 1000 / a }
}

export function fpsValue(rate: FrameRate) { return rate.numerator / rate.denominator }

export interface RenderClip {
  slotId: string
  shotId: string
  assetId: string
  assetName: string
  sourceHash: string
  kind: 'video' | 'image'
  path: string
  fingerprint: string | null
  alignedAudio: string | null
  start: number
  sourceFrames: number
  at: number
  length: number
  transition: Transition
  overlap: number
  speed: number
  mirror: boolean
  zoom: number
  saturation: number
  skipFrames: boolean
  skipStep?: number
  voice: boolean
  caption: string
  captionStart: number
  captionEnd: number
  sticker: { assetId: string; path: string; x: number; y: number } | null
}

export type MaterialKind = 'video' | 'sound' | 'track'
export type MaterialAction = 'exclude' | 'include' | 'trash' | 'restore' | 'purge'
export interface MaterialRequest {
  items: { kind: MaterialKind; id: string }[]
  action: MaterialAction
}

export interface Segment {
  id: string
  source: string
  start: number
  end: number
  speed: number
  volume: number
  muted: boolean
}

export interface VideoSegment extends Segment {
  linked: boolean
  transition: Transition
  overlap: number
  caption: string
  sticker: string | null
}

export type Lane = 'source' | 'voice' | 'music'
export interface AudioSegment extends Segment {
  detachedFrom?: string
  lane: Lane
  at: number
  fadeIn: number
  fadeOut: number
  loop: boolean
}

export interface EditProject {
  id: string
  name: string
  fit: Fit
  target: number | null
  videos: VideoSegment[]
  audio: AudioSegment[]
}

export interface RenderAudio extends AudioSegment {
  path: string
  assetId: string
  length: number
}

export interface RenderPlan {
  manualAudio?: RenderAudio[]
  hash: string
  templateId: string
  templateName: string
  version: number
  seed: string
  profile: Profile
  rate: FrameRate
  frames: number
  fit: Fit
  clips: RenderClip[]
  audioMode: AudioMode
  music: { assetId: string; path: string } | null
  musicVolume: number
  duck: boolean
  subtitles: Template['subtitles']
  cover: Template['cover']
  similarity?: { sampleFrames: number; closestFrames: number }
}

export interface Preview {
  id: string
  duration: number
  clips: Pick<RenderClip, 'shotId' | 'assetName' | 'at' | 'length' | 'overlap'>[]
  fps: number
}

export type ItemStatus = 'queued' | 'rendering' | 'checking' | 'publishing' | 'done' | 'failed' | 'canceled'
export type JobIntent = 'active' | 'paused' | 'canceled'
export type JobStatus = 'queued' | 'running' | 'pausing' | 'paused' | 'done' | 'partial' | 'canceled'
export type JobAction = 'pause' | 'resume' | 'cancel' | 'retry' | 'manifest'

export interface RenderItem {
  id: string
  ordinal: number
  status: ItemStatus
  attempts: number
  progress: number
  error: string | null
  video: string | null
  cover: string | null
  seconds: number
  seed: string
  runToken?: string
  cleanupPending?: boolean
}

export interface Job {
  id: string
  createdAt: string
  templateId: string
  templateName: string
  version: number
  seed: string
  target: number
  concurrency: number
  directory: string
  planningNote: string | null
  duration?: { target: number; tolerance: number }
  profile: Profile
  intent: JobIntent
}

export interface JobView extends Job {
  status: JobStatus
  items: RenderItem[]
  manifest: string | null
  manifestError?: string
  eta: number | null
}

export interface MediaStatus { ready: boolean; message: string; version?: string; livePhoto?: boolean }

export interface Workspace {
  assets: Asset[]
  tracks: AudioTrack[]
  shots: Shot[]
  pools: Pool[]
  templates: Template[]
  projects: EditProject[]
  livePhotoOutput: LivePhotoOutput
  livePhotoProgress?: { total: number; exported: number; failed: number }
  jobs: JobView[]
  media: MediaStatus
}

export function resolveMusicPool(audio: Template['audio'], library: Pick<Workspace, 'assets' | 'tracks' | 'pools'>) {
  if (audio.mode !== 'music' && audio.mode !== 'mix') return null
  const pool = library.pools.find(pool => pool.id === audio.poolId && pool.kind === 'music')
  if (!pool) {
    const reason = audio.poolId ? '绑定的背景音乐池已不可用。' : '当前音频模式需要背景音乐池。'
    return { items: [], issue: reason + '请在「模板编辑 → 声音与包装」选择背景音乐池。可在「素材库 → 素材池」创建音乐池并加入音频。' }
  }

  const assets = new Map(library.assets.filter(asset => !asset.missing).map(asset => [asset.id, asset]))
  for (const track of library.tracks) {
    if (track.primary && (track.state || track.excluded) && assets.get(track.assetId)?.kind === 'audio') assets.delete(track.assetId)
  }
  const tracks = new Map(library.tracks.filter(track => !track.state && !track.excluded).map(track => [track.id, track.assetId]))
  const items = pool.items.filter(({ value }) => assets.get(value)?.kind === 'audio' || assets.has(tracks.get(value) ?? ''))
  const issue = items.length ? null
    : '背景音乐池「' + pool.name + '」没有可用音频。请在「素材库 → 素材池」补充音频，或在「声音与包装」更换背景音乐池。'
  return { items, issue }
}

export interface ImportResult {
  added: string[]
  existing: string[]
  errors: { name: string; message: string }[]
}

export interface JobRequest {
  templateId: string
  version: number
  count: number
  seed: string
  concurrency: number
  directory: string
  allowPartial?: boolean
  duration?: { target: number; tolerance: number }
}

export type JobCreation =
  | { status: 'queued'; jobId: string; planned: number; warning: string | null }
  | { status: 'shortage'; planned: number; message: string; draftId: string | null }

export interface EngineCalls {
  snapshot: [null, Workspace]
  import: [{ paths: string[]; single?: boolean }, ImportResult]
  split: [{ id: string; directory?: string }, void]
  materials: [MaterialRequest, void]
  saveProject: [EditProject, EditProject]
  previewProject: [EditProject, Preview]
  exportProject: [{ project: EditProject; directory: string }, JobCreation]
  relink: [{ id: string; path: string }, void]
  tags: [{ id: string; tags: string[] }, void]
  scan: [{ id: string; threshold: number; minimum: number }, void]
  savePool: [Pool, Pool]
  saveTemplate: [Template, Template]
  versions: [{ id: string }, Template[]]
  exportTemplate: [{ id: string; version: number; path: string }, void]
  importTemplate: [{ path: string }, { template: Template; missing: string[] }]
  renderPreview: [{ template: Template; seed: string; slot: string | number | null }, Preview]
  exportShot: [{ id: string; path: string }, void]
  exportLivePhotos: [LivePhotoRequest, LivePhotoResult]
  setLivePhotoOutput: [{ projectId: string; directory?: string | null }, LivePhotoOutput]
  livePhotoDirectory: [null, string]
  generateLivePhotos: [{ shotIds: string[] }, LivePhotoResult]
  newJob: [JobRequest, JobCreation]
  confirmJob: [{ id: string }, JobCreation]
  jobAction: [{ id: string; action: JobAction }, void]
  backup: [{ path: string }, void]
  restore: [{ path: string }, { templates: number; pools: number; missing: string[] }]
  mediaPath: [{ kind: string; id: string }, string | null]
}

export type EngineMethod = keyof EngineCalls
export type CallArg<K extends EngineMethod> = EngineCalls[K][0]
export type CallResult<K extends EngineMethod> = EngineCalls[K][1]

export interface WorkbenchBridge {
  call<K extends EngineMethod>(method: K, argument: CallArg<K>): Promise<CallResult<K>>
  chooseFiles(): Promise<string[]>
  chooseDirectory(): Promise<string | null>
  chooseOpen(kind: 'media' | 'template' | 'backup'): Promise<string | null>
  chooseSave(kind: 'shot' | 'template' | 'backup', name: string): Promise<string | null>
  drop(files: File[], single?: boolean): Promise<ImportResult>
  reveal(kind: 'job' | 'video' | 'cover' | 'manifest' | 'track' | 'split' | 'livePhotos', id: string): Promise<void>
  onChange(listener: () => void): () => void
}
