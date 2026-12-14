import { MIN_LIVE_PHOTO_FRAMES, SOURCE_FPS, type Asset, type AudioSegment, type EditProject, type MaterialKind, type MaterialState,
  type Segment, type VideoSegment, type Workspace } from './model.js'

export interface Source {
  kind: MaterialKind
  id: string
  asset: Asset
  title: string
  frames: number
  offset: number
  state?: MaterialState
  thumbnail?: string
  short?: boolean
}

export function sources(library: Pick<Workspace, 'assets' | 'shots' | 'tracks'>) {
  const rows: Source[] = []
  for (const asset of library.assets) {
    const shots = library.shots.filter(s => s.assetId === asset.id)
    for (const [i, shot] of shots.entries()) {
      const base = { id: shot.id, asset, title: '镜头 ' + String(i + 1).padStart(3, '0'), frames: shot.end - shot.start,
        offset: shot.start, thumbnail: shot.thumbnail }
      rows.push({ ...base, kind: 'video', state: shot.video, short: !shot.eligible })
      if (asset.alignedAudio) rows.push({ ...base, title: '原声 ' + String(i + 1).padStart(3, '0'), kind: 'sound', state: shot.sound })
    }
    for (const track of library.tracks.filter(t => t.assetId === asset.id)) {
      rows.push({ kind: 'track', id: track.id, asset, title: (track.primary ? '完整原声 · ' : '') + track.name,
        frames: Math.max(1, Math.round((track.duration ?? asset.duration) * SOURCE_FPS)), offset: 0, state: track })
    }
  }
  return rows
}

export function available(row: Source) {
  return !row.asset.missing && !row.state?.state && !row.state?.excluded
}

export function canMakeLivePhoto(row: Source) {
  return row.kind === 'video' && available(row) && row.frames >= MIN_LIVE_PHOTO_FRAMES
}

export function duration(segment: Segment) {
  return Math.max(1, Math.round((segment.end - segment.start) / segment.speed))
}

export function layout(videos: VideoSegment[]) {
  let frames = 0
  let free = 0
  const clips = videos.map(segment => {
    const length = duration(segment)
    const overlap = segment.transition === 'cut' ? 0 : Math.min(segment.overlap, length - 1, Math.max(0, free - 1))
    const at = frames - overlap
    frames = at + length
    free = length - overlap
    return { segment, at, length, overlap }
  })
  return { clips, frames }
}

export function linkedAudio(segment: VideoSegment, at: number): AudioSegment {
  const { id, source, start, end, speed, volume, muted } = segment
  return { id, source, start, end, speed, volume, muted, at, lane: 'source', loop: false, fadeIn: 0, fadeOut: 0 }
}

export function projectIssue(project: EditProject, rows: Source[]) {
  const { frames } = layout(project.videos)
  if (!frames) return '请先添加视频镜头'
  if (project.target != null && frames !== project.target) {
    return (frames > project.target ? '超出目标 ' : '还差 ') + (Math.abs(frames - project.target) / SOURCE_FPS).toFixed(2) + ' 秒'
  }
  if (frames > 180 * SOURCE_FPS) return '成片最长 180 秒，请缩短时间线'
  const video = new Map(rows.filter(r => r.kind === 'video' && available(r)).map(r => [r.id, r]))
  const audio = new Map(rows.filter(r => r.kind !== 'video' && available(r)).map(r => [r.id, r]))
  for (const item of project.videos) {
    const source = video.get(item.source)
    if (!source || item.end > source.frames) return '视频不可用，请恢复素材或替换时间线中的镜头'
    if (item.linked && !audio.has(item.source)) return '关联原声不可用，请恢复原声或解除关联'
  }
  for (const item of project.audio) {
    const source = audio.get(item.source)
    if (!source || item.end > source.frames) return '音频不可用，请恢复素材或移除时间线中的音频'
  }
  return null
}
