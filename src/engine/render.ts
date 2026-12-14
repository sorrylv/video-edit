import { mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { SAMPLE_RATE, SOURCE_FPS, type RenderClip, type RenderPlan } from '../shared/model.js'
import { fpsValue } from './config.js'
import { MediaTools, seconds } from './media.js'

type Window = { start: number; end: number }

const even = (value: number) => Math.max(2, Math.floor(value / 2) * 2)

function argTime(value: number) { return value.toFixed(9) }
function assTime(secondsValue: number) {
  const tick = Math.round(secondsValue * 100)
  const hours = Math.floor(tick / 360_000)
  const minutes = Math.floor(tick / 6000) % 60
  const seconds = Math.floor(tick / 100) % 60
  return hours + ':' + String(minutes).padStart(2, '0') + ':' + String(seconds).padStart(2, '0') + '.' + String(tick % 100).padStart(2, '0')
}

function safeText(value: string) {
  return value.replaceAll('\\', '＼').replaceAll('{', '｛').replaceAll('}', '｝').replace(/\r?\n/g, '\\N')
}

function captionText(text: string, keyword: string, color: string) {
  if (!keyword) return safeText(text)
  const red = color.slice(1, 3)
  const green = color.slice(3, 5)
  const blue = color.slice(5, 7)
  return text.split(keyword).map(safeText).join('{\\1c&H' + blue + green + red + '&}' + safeText(keyword) + '{\\1c&HFFFFFF&}')
}

function ass(plan: RenderPlan, cover = false) {
  const { width, height } = plan.profile
  const size = Math.round(height * (cover ? 0.061 : plan.subtitles.size))
  const y = Math.round(height * (cover ? 0.76 : plan.subtitles.position))
  const style = cover ? 'outline' : plan.subtitles.style ?? 'outline'
  const border = style === 'box' ? 3 : 1
  const outline = style === 'plain' ? 0 : Math.max(1.5, size * 0.07).toFixed(1)
  const font = process.platform === 'darwin' ? 'PingFang SC' : process.platform === 'win32' ? 'Microsoft YaHei' : 'sans-serif'
  const header = [
    '[Script Info]', 'ScriptType: v4.00+', 'PlayResX: ' + width, 'PlayResY: ' + height, 'WrapStyle: 0',
    '', '[V4+ Styles]',
    'Format: Name,Fontname,Fontsize,PrimaryColour,SecondaryColour,OutlineColour,BackColour,Bold,Italic,Underline,StrikeOut,ScaleX,ScaleY,Spacing,Angle,BorderStyle,Outline,Shadow,Alignment,MarginL,MarginR,MarginV,Encoding',
    'Style: Title,' + font + ',' + size + ',&H00FFFFFF,&H00FFFFFF,&H30212121,&H64000000,-1,0,0,0,100,100,0,0,' +
      border + ',' + outline + ',0,2,20,20,20,1',
    '', '[Events]', 'Format: Layer,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text',
  ]
  const fps = fpsValue(plan.rate)
  const events = cover ? [{ start: 0, end: Math.max(5 * fps, plan.frames + fps), text: safeText(plan.cover.title), layer: 0 }]
    : plan.clips.flatMap((clip, layer) => clip.caption && clip.captionEnd > clip.captionStart ? [{
      start: clip.at + clip.captionStart, end: clip.at + clip.captionEnd,
      text: captionText(clip.caption, plan.subtitles.keyword, plan.subtitles.highlight), layer,
    }] : [])
  // Both captions share one position. Split only the time they would actually overlap.
  for (let i = 1; i < events.length; i++) {
    const previous = events[i - 1]
    const current = events[i]
    const start = Math.max(previous.start, current.start)
    const end = Math.min(previous.end, current.end)
    if (start < end) previous.end = current.start = Math.round((start + end) / 2)
  }
  for (const event of events) {
    if (event.end <= event.start) continue
    header.push('Dialogue: ' + event.layer + ',' + assTime(event.start / fps) + ',' + assTime(event.end / fps) +
      ',Title,,0,0,0,,{\\an2\\pos(' + Math.round(width / 2) + ',' + y + ')}' + event.text)
  }
  return header.join('\n') + '\n'
}

export class Renderer {
  constructor(private readonly tools: MediaTools) {}

  async render(plan: RenderPlan, output: string, scratch: string, options: {
    window?: Window; preview?: boolean; signal?: AbortSignal; progress?: (value: number) => void
  } = {}) {
    await mkdir(scratch, { recursive: true })
    const { width, height } = plan.profile
    const rate = plan.rate.numerator + '/' + plan.rate.denominator
    const timebase = plan.rate.denominator + '/' + plan.rate.numerator
    const fps = fpsValue(plan.rate)
    const window = options.window ?? { start: 0, end: plan.frames }
    const outputFrames = window.end - window.start
    const inputs: string[] = []
    const graph: string[] = []
    let inputIndex = 0
    const input = (args: string[], path: string) => {
      inputs.push(...args, '-i', path)
      return inputIndex++
    }
    const sample = (frame: number) => Math.round(frame * SAMPLE_RATE / fps)
    const sourceAudio = !plan.manualAudio && (plan.audioMode === 'source' || plan.audioMode === 'mix')
    const duck = sourceAudio && plan.music && plan.duck && plan.clips.some(clip => clip.voice && clip.alignedAudio)
    const rawVideo: string[] = []
    const rawAudio: string[] = []
    const rawVoice: string[] = []
    const silence = (samples: number, name: string) => {
      graph.push('anullsrc=r=48000:cl=stereo,atrim=end_sample=' + samples + ',asetpts=N/SR/TB[' + name + ']')
    }
    for (const [index, clip] of plan.clips.entries()) {
      const image = clip.kind === 'image'
      const duration = argTime((clip.length + 2) / fps)
      const v = image ? input(['-loop', '1', '-framerate', rate, '-t', duration, '-threads', '1'], clip.path)
        : input(['-ss', seconds(clip.start), '-t', seconds(clip.sourceFrames + 2), '-threads', '2'], clip.path)
      const filters = [
        image ? 'setpts=PTS-STARTPTS' : 'trim=end_frame=' + clip.sourceFrames + ',setpts=(PTS-STARTPTS)/' + clip.speed,
        'fps=' + rate + ':start_time=0', 'setsar=1',
      ]
      if (plan.fit === 'cover') {
        filters.push('scale=' + width + ':' + height + ':force_original_aspect_ratio=increase:force_divisible_by=2',
          'crop=' + width + ':' + height)
      } else {
        filters.push('scale=' + width + ':' + height + ':force_original_aspect_ratio=decrease:force_divisible_by=2',
          'pad=' + width + ':' + height + ':(ow-iw)/2:(oh-ih)/2')
      }
      if (clip.mirror) filters.push('hflip')
      if (clip.zoom !== 1) filters.push('crop=' + even(width / clip.zoom) + ':' + even(height / clip.zoom), 'scale=' + width + ':' + height)
      if (clip.saturation !== 1) filters.push('eq=saturation=' + clip.saturation)
      if (clip.skipFrames) filters.push("select='not(mod(n," + (clip.skipStep ?? 2) + "))'", 'fps=' + rate + ':start_time=0')
      const tail = clip.skipFrames ? (clip.skipStep ?? 2) + 2 : 4
      filters.push('format=yuv420p', 'setsar=1', 'tpad=stop_mode=clone:stop=' + tail,
        'trim=end_frame=' + clip.length, 'settb=' + timebase, 'setpts=N')
      const base = 'clip' + index
      graph.push('[' + v + ':v:0]' + filters.join(',') + '[' + base + ']')
      if (clip.sticker) {
        const imageIndex = input(['-loop', '1', '-framerate', rate, '-t', duration, '-threads', '1'], clip.sticker.path)
        const sticker = 'sticker' + index
        const placed = 'placed' + index
        graph.push('[' + imageIndex + ':v:0]scale=' + even(width * 0.22) + ':-2,format=rgba[' + sticker + ']')
        graph.push('[' + base + '][' + sticker + ']overlay=x=(W-w)*' + clip.sticker.x + ':y=(H-h)*' + clip.sticker.y +
          ':shortest=1,format=yuv420p,settb=' + timebase + ',setpts=N[' + placed + ']')
        rawVideo.push(placed)
      } else rawVideo.push(base)

      if (sourceAudio) {
        const length = sample(clip.at + clip.length) - sample(clip.at)
        const voice = duck && clip.voice && clip.alignedAudio
        const track = 'audio' + index
        if (clip.alignedAudio) {
          const audioIndex = input(['-ss', seconds(clip.start), '-t', seconds(clip.sourceFrames + 2)], clip.alignedAudio)
          graph.push('[' + audioIndex + ':a:0]aformat=sample_rates=48000:channel_layouts=stereo,asetpts=PTS-STARTPTS,' +
            'atrim=end_sample=' + clip.sourceFrames * (SAMPLE_RATE / SOURCE_FPS) + ',atempo=' + clip.speed +
            ',apad,atrim=end_sample=' + length + ',asetpts=N/SR/TB[raw' + track + ']')
          if (voice) graph.push('[raw' + track + ']asplit=2[' + track + '][voice' + index + ']')
          else graph.push('[raw' + track + ']anull[' + track + ']')
        } else silence(length, track)
        rawAudio.push(track)
        if (duck) {
          if (!voice) silence(length, 'voice' + index)
          rawVoice.push('voice' + index)
        }
      }
    }

    const joinVideo = (a: string, b: string, clip: RenderClip, index: number) => {
      const target = 'videoJoin' + index
      const filter = clip.overlap
        ? 'xfade=transition=' + (clip.transition === 'push' ? 'slideleft' : 'fade') +
          ':duration=' + argTime(clip.overlap / fps) + ':offset=' + argTime(clip.at / fps)
        : 'concat=n=2:v=1:a=0'
      const total = clip.at + clip.length
      graph.push('[' + a + '][' + b + ']' + filter + ',format=yuv420p,trim=end_frame=' + total +
        ',settb=' + timebase + ',setpts=N[' + target + ']')
      return target
    }
    let video = rawVideo.reduce((joined, next, index) => joinVideo(joined, next, plan.clips[index], index))

    if (plan.clips.some(clip => clip.caption && clip.captionEnd > clip.captionStart)) {
      await writeFile(join(scratch, 'captions.ass'), ass(plan))
      graph.push('[' + video + ']ass=captions.ass[captioned]')
      video = 'captioned'
    }
    graph.push('[' + video + ']trim=start_frame=' + window.start + ':end_frame=' + window.end +
      ',settb=' + timebase + ',setpts=N[outv]')

    const joinAudio = (parts: string[], name: string) => parts.reduce((previous, next, index) => {
      const segment = plan.clips[index]
      const joined = name + index
      const overlap = sample(segment.at + segment.overlap) - sample(segment.at)
      const filter = overlap ? 'acrossfade=nb_samples=' + overlap : 'concat=n=2:v=0:a=1'
      graph.push('[' + previous + '][' + next + ']' + filter + ',asetpts=N/SR/TB[' + joined + ']')
      return joined
    })
    let audio: string | null = sourceAudio ? joinAudio(rawAudio, 'mixSource') : null
    if (plan.music) {
      const bgm = input(['-stream_loop', '-1'], plan.music.path)
      graph.push('[' + bgm + ':a:0]aformat=sample_rates=48000:channel_layouts=stereo,volume=' + plan.musicVolume +
        ',atrim=end_sample=' + sample(plan.frames) + ',asetpts=N/SR/TB[bgm]')
      if (audio) {
        let music = 'bgm'
        if (duck) {
          const voice = joinAudio(rawVoice, 'mixVoice')
          const format = 'aformat=sample_fmts=dbl:sample_rates=48000:channel_layouts=stereo'
          graph.push('[bgm]' + format + '[duckMusic]', '[' + voice + ']' + format + '[duckVoice]')
          graph.push('[duckMusic][duckVoice]sidechaincompress=threshold=0.025:ratio=8:attack=25:release=280[ducked]')
          music = 'ducked'
        }
        graph.push('[' + audio + '][' + music + ']amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95:level=0[mixed]')
        audio = 'mixed'
      } else audio = 'bgm'
    }
    if (plan.manualAudio?.length) {
      const channels = plan.manualAudio.map((item, index) => {
        const count = Math.round((item.end - item.start) * SAMPLE_RATE / SOURCE_FPS)
        const samples = sample(item.length)
        const repeat = item.loop && samples > count / item.speed
        const stream = input(['-ss', seconds(item.start), '-t', seconds(item.end - item.start)], item.path)
        const filters = ['aformat=sample_rates=48000:channel_layouts=stereo', 'atrim=end_sample=' + count, 'asetpts=N/SR/TB']
        if (repeat) filters.push('aloop=loop=-1:size=' + count)
        if (item.speed !== 1) filters.push('atempo=' + item.speed)
        filters.push('apad', 'atrim=end_sample=' + samples, 'asetpts=N/SR/TB', 'volume=' + item.volume)
        const start = Math.min(samples, sample(item.fadeIn))
        const end = Math.min(samples, sample(item.fadeOut))
        if (start) filters.push('afade=t=in:ns=' + start)
        if (end) filters.push('afade=t=out:ss=' + (samples - end) + ':ns=' + end)
        if (item.at) filters.push('adelay=' + sample(item.at) + 'S:all=1')
        const name = '[manual' + index + ']'
        graph.push('[' + stream + ':a:0]' + filters.join(',') + name)
        return name
      })
      graph.push(channels.join('') + 'amix=inputs=' + channels.length +
        ':duration=longest:normalize=0,alimiter=limit=0.95:level=0[manualMix]')
      audio = 'manualMix'
    }
    if (audio) graph.push('[' + audio + ']apad,atrim=start_sample=' + sample(window.start) + ':end_sample=' +
      sample(window.end) + ',asetpts=N/SR/TB[outa]')

    await writeFile(join(scratch, 'graph.txt'), graph.join(';\n') + '\n')
    const args = [
      ...inputs, '-filter_complex_threads', '1', '-filter_complex_script', 'graph.txt',
      '-map', '[outv]', ...(audio ? ['-map', '[outa]', '-c:a', 'aac', '-b:a', '160k', '-ar', '48000'] : ['-an']),
      '-c:v', 'libx264', '-threads', '2', '-preset', options.preview ? 'ultrafast' : 'veryfast',
      '-crf', options.preview ? '28' : '19', '-pix_fmt', 'yuv420p', '-r', rate,
      '-video_track_timescale', String(plan.rate.numerator * 100), '-movflags', '+faststart',
      '-progress', 'pipe:1', '-nostats', output,
    ]
    await this.tools.ff(args, {
      cwd: scratch, signal: options.signal,
      onLine: line => {
        if (line.startsWith('out_time_us=')) {
          const elapsed = Number(line.slice(12)) / 1_000_000
          if (Number.isFinite(elapsed)) options.progress?.(Math.max(0, Math.min(0.95, elapsed * fps / outputFrames)))
        }
      },
    })
    return outputFrames
  }

  async check(plan: RenderPlan, path: string, frames = plan.frames, fps = fpsValue(plan.rate)) {
    let info = await this.tools.probe(path)
    let video = info.streams.find(stream => stream.codec_type === 'video')
    if (video && !video.nb_frames) {
      info = await this.tools.probe(path, true)
      video = info.streams.find(stream => stream.codec_type === 'video')
    }
    if (!video || video.codec_name !== 'h264' || video.width !== plan.profile.width || video.height !== plan.profile.height
      || Number(video.nb_frames ?? video.nb_read_frames) !== frames) {
      throw new Error('成片帧数或画布校验失败，预计 ' + frames + ' 帧，实际 ' + (video?.nb_frames ?? video?.nb_read_frames ?? '无视频'))
    }
    const [numerator, denominator] = (video.avg_frame_rate ?? '0/1').split('/').map(Number)
    if (Math.abs(numerator / denominator - fps) > 0.002) throw new Error('成片帧率与预设不一致')
    const audio = info.streams.find(stream => stream.codec_type === 'audio')
    if (plan.audioMode !== 'mute') {
      const length = frames / fps
      const audioDuration = Number(audio?.duration)
      if (!audio || audio.codec_name !== 'aac' || !Number.isFinite(audioDuration) || Math.abs(audioDuration - length) > 1 / fps + 0.003) {
        throw new Error('成片音画时长校验失败')
      }
    }
  }

  private async selectCover(plan: RenderPlan, file: string, signal?: AbortSignal) {
    const fps = fpsValue(plan.rate)
    if (plan.cover.at != null) return Math.min(plan.frames - 1, Math.round(plan.cover.at * fps))
    const candidates = [...new Set(plan.clips.map((clip, index) => {
      const first = clip.at + clip.overlap
      const last = clip.at + clip.length - (plan.clips[index + 1]?.overlap ?? 0) - 1
      return Math.min(plan.frames - 1, Math.floor((first + Math.max(first, last)) / 2))
    }))].sort((a, b) => a - b)
    const size = 40
    const expression = candidates.map(frame => 'eq(n,' + frame + ')').join('+')
    const data = await this.tools.ff(['-threads', '2', '-i', file, '-an', '-filter_threads', '1',
      '-vf', "select='" + expression + "',scale=40:40,format=gray", '-vsync', '0', '-threads', '1',
      '-f', 'rawvideo', '-'], { signal })
    let score = -Infinity
    let selected = candidates[0] ?? 0
    for (const [index, frame] of candidates.entries()) {
      const slice = data.subarray(index * size * size, (index + 1) * size * size)
      if (slice.length < size * size) break
      let brightness = 0
      let edge = 0
      for (let i = 0; i < slice.length; i++) {
        brightness += slice[i]
        if (i % size) edge += Math.abs(slice[i] - slice[i - 1])
        if (i >= size) edge += Math.abs(slice[i] - slice[i - size])
      }
      const luma = brightness / slice.length
      const quality = edge / slice.length - Math.abs(125 - luma) * 0.1 - (luma < 28 ? 100 : 0)
      if (quality > score) { score = quality; selected = frame }
    }
    return selected
  }

  async makeCover(plan: RenderPlan, video: string, output: string, scratch: string, signal?: AbortSignal) {
    const frame = await this.selectCover(plan, video, signal)
    const filters = plan.cover.title ? ['-vf', 'ass=cover.ass'] : []
    if (plan.cover.title) await writeFile(join(scratch, 'cover.ass'), ass(plan, true))
    await mkdir(dirname(output), { recursive: true })
    await this.tools.ff(['-ss', argTime(frame / fpsValue(plan.rate)), '-i', video, ...filters,
      '-frames:v', '1', '-q:v', '2', '-threads', '1', output], { cwd: scratch, signal })
  }

  async cleanup(scratch: string) { await rm(scratch, { force: true, recursive: true }) }
}
