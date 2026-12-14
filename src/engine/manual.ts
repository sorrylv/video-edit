import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { defaultTemplate, SOURCE_FPS, type AudioSegment, type EditProject, type RenderAudio, type RenderClip,
  type RenderPlan, type Segment, type Workspace } from '../shared/model.js'
import { duration, layout, linkedAudio, projectIssue, sources } from '../shared/timeline.js'
import { finite, integer, label, profile, rateFor } from './config.js'

export function projectFrom(input: EditProject): EditProject {
  if (!Array.isArray(input.videos) || !Array.isArray(input.audio) || !['cover', 'contain'].includes(input.fit)) {
    throw new Error('手动工程结构无效')
  }
  const seen = new Set<string>()
  const segment = (item: Segment) => {
    const id = label(item.id, '片段编号')
    if (seen.has(id)) throw new Error('片段编号重复')
    seen.add(id)
    const start = integer(item.start, 0, Number.MAX_SAFE_INTEGER, '入点')
    return { id, source: label(item.source, '素材编号'), start,
      end: integer(item.end, start + 1, Number.MAX_SAFE_INTEGER, '出点'),
      volume: finite(item.volume, 0, 2, '音量'), muted: Boolean(item.muted), speed: finite(item.speed, 0.5, 2, '倍速') }
  }
  return {
    id: label(input.id, '工程编号'), name: label(input.name, '工程名称'), fit: input.fit,
    target: input.target == null ? null : integer(input.target, SOURCE_FPS, 180 * SOURCE_FPS, '目标帧数'),
    videos: input.videos.map(item => {
      if (!['cut', 'push', 'fade'].includes(item.transition) || typeof item.caption !== 'string' || item.caption.length > 280) {
        throw new Error('转场或字幕无效')
      }
      return { ...segment(item), linked: Boolean(item.linked), transition: item.transition,
        overlap: integer(item.overlap, 1, 90, '转场帧数'), caption: item.caption,
        sticker: item.sticker == null ? null : label(item.sticker, '贴纸编号') }
    }),
    audio: input.audio.map(item => {
      if (!['source', 'voice', 'music'].includes(item.lane)) throw new Error('未知音轨')
      return { ...segment(item), detachedFrom: item.detachedFrom && label(item.detachedFrom, '原镜头编号'), lane: item.lane, loop: Boolean(item.loop),
        at: integer(item.at, 0, Number.MAX_SAFE_INTEGER, '音频位置'),
        fadeIn: integer(item.fadeIn, 0, 5400, '淡入'), fadeOut: integer(item.fadeOut, 0, 5400, '淡出') }
    }),
  }
}

export function compileProject(project: EditProject, library: Pick<Workspace, 'assets' | 'shots' | 'tracks'>): RenderPlan {
  const rows = sources(library)
  const issue = projectIssue(project, rows)
  if (issue) throw new Error(issue)
  const template = defaultTemplate(project.id, '手动生成 · ' + project.name)
  const { clips, frames } = layout(project.videos)
  const manualAudio: RenderAudio[] = []
  function addAudio(item: AudioSegment) {
    if (item.muted || !item.volume || item.at >= frames) return
    const source = rows.find(row => row.kind !== 'video' && row.id === item.source)!
    const path = source.kind === 'track' ? library.tracks.find(t => t.id === source.id)?.playable : source.asset.alignedAudio
    if (!path || !existsSync(path)) throw new Error('缺少音频文件，请检查 ' + source.asset.name)
    const length = Math.min(frames - item.at, item.loop ? frames : duration(item))
    manualAudio.push({ ...item, path, assetId: source.asset.id, length,
      start: item.start + source.offset, end: item.end + source.offset })
  }
  const video: RenderClip[] = clips.map(({ segment: item, at, length, overlap }, index) => {
    const source = rows.find(row => row.kind === 'video' && row.id === item.source)!
    const asset = source.asset
    if (item.linked) addAudio({ ...linkedAudio(item, at), fadeIn: overlap, fadeOut: clips[index + 1]?.overlap ?? 0 })
    const sticker = library.assets.find(a => a.id === item.sticker && a.kind === 'image' && !a.missing)
    if (item.sticker && !sticker) throw new Error('贴纸已缺失，请更换贴纸')
    return {
      slotId: item.id, shotId: source.id, assetId: asset.id, assetName: asset.name, sourceHash: asset.hash,
      kind: 'video', path: asset.working, fingerprint: asset.fingerprint, alignedAudio: null, start: source.offset + item.start,
      sourceFrames: item.end - item.start, at, length, transition: overlap ? item.transition : 'cut', overlap, speed: item.speed,
      mirror: false, zoom: 1, saturation: 1, skipFrames: false, voice: false,
      caption: item.caption, captionStart: 0, captionEnd: length,
      sticker: sticker ? { assetId: sticker.id, path: sticker.working, x: 0.72, y: 0.12 } : null,
    }
  })
  for (const item of project.audio) addAudio(item)
  const hash = createHash('sha256').update(JSON.stringify([project, video, manualAudio])).digest('hex')
  return { hash, templateId: project.id, templateName: template.name, version: 1, seed: hash.slice(0, 12),
    profile: profile(template.profile), rate: rateFor(SOURCE_FPS), frames, fit: project.fit, clips: video, manualAudio,
    audioMode: manualAudio.length ? 'source' : 'mute', music: null, musicVolume: 0, duck: false,
    subtitles: template.subtitles, cover: template.cover }
}
