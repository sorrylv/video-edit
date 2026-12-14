import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rename, rm, stat } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import { SOURCE_FPS, SAMPLE_RATE, type Asset, type AssetKind, type AudioTrack,
  type LivePhotoRange, type LivePhotoRequest, type MediaStatus, type Shot } from '../shared/model.js'

type Stream = {
  index: number
  codec_type: string
  codec_name?: string
  width?: number
  height?: number
  duration?: string
  start_time?: string
  nb_frames?: string
  nb_read_frames?: string
  avg_frame_rate?: string
  pix_fmt?: string
  disposition?: { default?: number; attached_pic?: number }
  tags?: { title?: string; language?: string }
}

export interface Probe {
  streams: Stream[]
  format: { duration?: string; start_time?: string }
}

interface RunOptions {
  cwd?: string
  signal?: AbortSignal
  onLine?: (line: string) => void
}

const dimensions = 32
export const FINGERPRINT_SIZE = dimensions
export const FINGERPRINT_FPS = 2

function stagedExecutable(filename: string, resources?: string) {
  const bundled = resources && join(resources, 'bin', filename)
  if (bundled && existsSync(bundled)) return bundled
  const staged = join(process.cwd(), 'resources', 'bin', filename)
  if (existsSync(staged)) return staged
}

function executable(name: 'ffmpeg' | 'ffprobe', resources: string | undefined) {
  const override = process.env[name === 'ffmpeg' ? 'REMIX_FFMPEG' : 'REMIX_FFPROBE']
  if (override) return override
  const filename = process.platform === 'win32' ? name + '.exe' : name
  const staged = stagedExecutable(filename, resources)
  if (staged) return staged
  const installed = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'].map(directory => join(directory, filename)).find(existsSync)
  return installed ?? filename
}

function run(program: string, args: string[], options: RunOptions = {}): Promise<Buffer> {
  if (options.signal?.aborted) return Promise.reject(new Error('操作已取消'))
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { cwd: options.cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    const chunks: Buffer[] = []
    let errorText = ''
    let lineTail = ''
    let killTimer: NodeJS.Timeout | undefined
    const abort = () => {
      child.kill()
      killTimer = setTimeout(() => child.kill('SIGKILL'), 2000)
      killTimer.unref()
    }
    options.signal?.addEventListener('abort', abort, { once: true })
    const dispose = () => {
      clearTimeout(killTimer)
      options.signal?.removeEventListener('abort', abort)
    }
    child.stdout.on('data', (chunk: Buffer) => {
      if (!options.onLine) {
        chunks.push(chunk)
        return
      }
      const lines = (lineTail + chunk.toString()).split('\n')
      lineTail = lines.pop() ?? ''
      for (const line of lines) options.onLine(line.trim())
    })
    child.stderr.on('data', (chunk: Buffer) => { errorText = (errorText + chunk.toString()).slice(-9000) })
    child.once('error', error => {
      dispose()
      reject(new Error('无法启动 ' + basename(program) + '：' + error.message))
    })
    child.once('close', code => {
      dispose()
      if (options.signal?.aborted) return reject(new Error('操作已取消'))
      if (code !== 0) return reject(new Error(basename(program) + ' 处理失败：' + (errorText.trim() || String(code))))
      if (lineTail) options.onLine?.(lineTail.trim())
      resolve(Buffer.concat(chunks))
    })
  })
}

export async function hashFile(file: string) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

export function readableError(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

export function seconds(frames: number, fps = SOURCE_FPS) {
  return (frames / fps).toFixed(9)
}

const audioExtensions = new Set(['.mp3', '.wav', '.aac', '.m4a', '.flac', '.ogg', '.opus', '.mka'])
const imageExtensions = new Set(['.jpg', '.jpeg', '.png', '.webp', '.bmp', '.tif', '.tiff'])

export class MediaTools {
  readonly ffmpeg: string
  readonly ffprobe: string
  private readonly livePhotoWriter?: string

  constructor(resources?: string) {
    this.ffmpeg = executable('ffmpeg', resources)
    this.ffprobe = executable('ffprobe', resources)
    if (process.platform === 'darwin') this.livePhotoWriter = stagedExecutable('live-photo', resources)
  }

  ff(args: string[], options?: RunOptions) {
    return run(this.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', ...(args.includes('-n') ? [] : ['-y']), ...args], options)
  }

  async info(): Promise<MediaStatus> {
    try {
      const [version, , filters, encoder] = await Promise.all([
        run(this.ffmpeg, ['-version']), run(this.ffprobe, ['-version']),
        run(this.ffmpeg, ['-hide_banner', '-filters']), run(this.ffmpeg, ['-hide_banner', '-encoders']),
      ])
      const missing = ['scdet', 'ass', 'xfade', 'sidechaincompress'].filter(name => !new RegExp('\\b' + name + '\\b').test(filters.toString()))
      if (!/\blibx264\b/.test(encoder.toString())) missing.push('libx264')
      if (!/\baac\b/.test(encoder.toString())) missing.push('AAC')
      if (missing.length) return { ready: false, message: '媒体组件缺少：' + missing.join('、') }
      return { ready: true, message: '本地媒体引擎就绪', version: version.toString().split('\n')[0], livePhoto: !!this.livePhotoWriter }
    } catch (error) {
      return { ready: false, message: '请安装 FFmpeg 与 ffprobe，或设置 REMIX_FFMPEG / REMIX_FFPROBE。' + readableError(error) }
    }
  }

  async probe(file: string, countFrames = false): Promise<Probe> {
    const count = countFrames ? ['-count_frames'] : []
    const output = await run(this.ffprobe, ['-v', 'error', ...count, '-show_streams', '-show_format', '-of', 'json', '-i', file])
    return JSON.parse(output.toString()) as Probe
  }

  async firstVideoTime(file: string, stream: Stream) {
    const output = await run(this.ffprobe, [
      '-v', 'error', '-select_streams', String(stream.index), '-read_intervals', '%+#64',
      '-show_entries', 'frame=best_effort_timestamp_time', '-of', 'json', '-i', file,
    ])
    const frames = (JSON.parse(output.toString()) as { frames?: { best_effort_timestamp_time?: string }[] }).frames
    return Number(frames?.[0]?.best_effort_timestamp_time ?? stream.start_time) || 0
  }

  async scan(asset: Asset, threshold: number, minimum: number): Promise<{ scan: NonNullable<Asset['scan']>; shots: Shot[] }> {
    if (asset.kind !== 'video') throw new Error('只能对视频检测切点')
    const output = await this.ff([
      '-threads', '2', '-i', asset.working, '-map', '0:v:0', '-filter_threads', '1',
      '-vf', 'scale=360:-2,format=rgb24,scdet=t=' + threshold + ',metadata=print:key=lavfi.scd.time:file=-',
      '-an', '-f', 'null', '-',
    ])
    const positions = [0]
    for (const match of output.toString().matchAll(/lavfi\.scd\.time=(-?\d+(?:\.\d+)?)/g)) {
      const frame = Math.round(Number(match[1]) * SOURCE_FPS)
      if (frame > positions[positions.length - 1] && frame < asset.frames) positions.push(frame)
    }
    positions.push(asset.frames)
    const scan = { id: randomUUID(), threshold, minimum }
    const shots = positions.slice(0, -1).map((start, index) => ({
      id: randomUUID(), assetId: asset.id, scanId: scan.id, start, end: positions[index + 1],
      eligible: positions[index + 1] - start >= Math.max(1, Math.ceil(minimum * SOURCE_FPS)),
    }))
    return { scan, shots }
  }

  async ingest(file: string, hash: string, id: string, root: string, single = false) {
    const metadata = await this.probe(file)
    const video = metadata.streams.find(stream => stream.codec_type === 'video' && !stream.disposition?.attached_pic)
    const audio = metadata.streams.filter(stream => stream.codec_type === 'audio')
    const extension = extname(file).toLowerCase()
    const kind: AssetKind = imageExtensions.has(extension) && video ? 'image'
      : video && !audioExtensions.has(extension) ? 'video' : 'audio'
    if ((kind === 'audio' && !audio.length) || (kind !== 'audio' && !video)) throw new Error('文件内没有可读取的媒体轨道')

    const folder = join(root, 'media', id)
    await mkdir(folder, { recursive: true })
    const asset: Asset = {
      id, kind, path: file, hash, name: basename(file), createdAt: new Date().toISOString(),
      width: video?.width ?? 0, height: video?.height ?? 0, duration: Number(metadata.format.duration) || 0,
      frames: 0, tags: [], thumbnail: null, working: '', alignedAudio: null, fingerprint: null, scan: null,
    }
    const tracks: AudioTrack[] = []
    let shots: Shot[] = []
    try {
      if (kind === 'image' && video) {
        asset.working = join(folder, 'image.png')
        asset.thumbnail = join(folder, 'thumb.jpg')
        await this.ff(['-i', file, '-map', '0:' + video.index, '-frames:v', '1', '-threads', '1', asset.working])
        await this.makeThumbnail(asset.working, asset.thumbnail, 0)
      }
      if (kind === 'video' && video) {
        asset.working = join(folder, 'video.mp4')
        const flags = [
          'setpts=PTS-STARTPTS', 'fps=30:start_time=0',
          "scale=w='max(2,trunc(iw*if(gt(sar,0),sar,1)/2)*2)':h='max(2,trunc(ih/2)*2)'", 'setsar=1',
        ].join(',')
        await this.ff([
          '-threads', '2', '-i', file, '-map', '0:' + video.index, '-an', '-vf', flags, '-filter_threads', '2',
          '-c:v', 'libx264', '-crf', '18', '-preset', 'veryfast', '-threads', '2', '-pix_fmt', 'yuv420p',
          '-movflags', '+faststart', asset.working,
        ])
        const working = (await this.probe(asset.working)).streams[0]
        asset.frames = Number(working.nb_frames)
        if (!Number.isInteger(asset.frames) || asset.frames < 1) throw new Error('视频没有可用画帧')
        asset.duration = asset.frames / SOURCE_FPS
        asset.width = working.width ?? asset.width
        asset.height = working.height ?? asset.height
        if (single) {
          asset.scan = { id: randomUUID(), threshold: 10, minimum: 0 }
          shots = [{ id: randomUUID(), assetId: id, scanId: asset.scan.id, start: 0, end: asset.frames, eligible: true }]
        } else {
          const analysis = await this.scan(asset, 10, 0.5)
          asset.scan = analysis.scan
          shots = analysis.shots
        }
        asset.thumbnail = join(folder, 'thumb.jpg')
        await this.makeThumbnail(asset.working, asset.thumbnail, Math.min(Math.floor(asset.frames / 4), 30))
      }

      const primary = audio.find(stream => stream.disposition?.default) ?? audio[0]
      const origin = kind === 'video' && video && audio.length ? await this.firstVideoTime(file, video) : 0
      if (kind !== 'image') {
        for (const stream of audio) {
          const name = 'audio-' + stream.index
          let archive = join(folder, name + '.mka')
          const playable = join(folder, name + '-play.wav')
          try {
            await this.ff(['-i', file, '-map', '0:' + stream.index, '-c:a', 'copy', archive])
          } catch {
            await rm(archive, { force: true })
            archive = join(folder, name + '.wav')
            await this.ff(['-i', file, '-map', '0:' + stream.index, '-c:a', 'pcm_s24le', archive])
          }
          await this.ff(['-i', archive, '-map', '0:a:0', '-ac', '2', '-ar', String(SAMPLE_RATE), '-c:a', 'pcm_s16le', playable])
          const firstAudioTime = Number(stream.start_time ?? metadata.format.start_time) || 0
          tracks.push({
            id: randomUUID(), assetId: id, streamIndex: stream.index,
            duration: Number((await this.probe(playable)).format.duration) || asset.duration,
            waveform: await this.waveform(playable),
            name: stream.tags?.title || stream.tags?.language || '音轨 ' + (tracks.length + 1),
            primary: stream === primary, offsetSamples: Math.round((firstAudioTime - origin) * SAMPLE_RATE), archive, playable,
          })
        }
      }
      if (kind === 'audio' && primary) {
        asset.working = tracks.find(track => track.primary)!.playable
        const work = await this.probe(asset.working)
        asset.duration = Number(work.format.duration) || asset.duration
      }
      if (kind === 'video' && primary) {
        const fileName = join(folder, 'aligned.wav')
        const length = asset.frames * (SAMPLE_RATE / SOURCE_FPS)
        const aligned = 'asetpts=PTS-(' + origin + ')/TB,aresample=48000:async=1:first_pts=0,apad,atrim=end_sample=' + length
        await this.ff(['-copyts', '-i', file, '-map', '0:' + primary.index, '-af', aligned,
          '-ac', '2', '-ar', '48000', '-c:a', 'pcm_s16le', fileName])
        const audioInfo = await this.probe(fileName)
        if (!(Number(audioInfo.format.duration) > 0)) {
          await this.ff(['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-t', seconds(asset.frames),
            '-c:a', 'pcm_s16le', fileName])
        }
        asset.alignedAudio = fileName
      }
      if (kind !== 'audio') {
        const size = dimensions + ':' + dimensions
        asset.fingerprint = join(folder, 'frames.gray')
        const filter = (kind === 'video' ? 'fps=2:start_time=0,' : '') + 'scale=' + size + ':flags=area,format=gray'
        await this.ff(['-threads', '2', '-i', asset.working, '-an', '-filter_threads', '1',
          '-vf', filter, '-threads', '1', '-f', 'rawvideo', asset.fingerprint])
      }
      return { asset, tracks, shots }
    } catch (error) {
      await rm(folder, { recursive: true, force: true })
      throw error
    }
  }

  async waveform(file: string) {
    const samples = await this.ff(['-i', file, '-ac', '1', '-ar', '1000', '-f', 's16le', '-'])
    const peaks = Array<number>(64).fill(0)
    for (let i = 0; i < samples.length - 1; i += 2) {
      const bin = Math.floor(i * peaks.length / samples.length)
      peaks[bin] = Math.max(peaks[bin], Math.abs(samples.readInt16LE(i)))
    }
    const scale = Math.max(1, ...peaks)
    return peaks.map(value => Math.round(value * 100 / scale))
  }

  makeThumbnail(file: string, output: string, frame: number) {
    return this.ff(['-ss', seconds(frame), '-threads', '2', '-i', file, '-map', '0:v:0',
      '-vf', 'scale=480:-2:force_original_aspect_ratio=decrease', '-frames:v', '1', '-threads', '1', '-q:v', '4', output])
  }

  private writeShotClip(asset: Asset, range: Pick<Shot, 'start' | 'end'>, output: string,
    livePhoto?: { audio: boolean; signal: AbortSignal }) {
    const start = seconds(range.start)
    const frames = range.end - range.start
    const audio = livePhoto?.audio && asset.alignedAudio
    const args = ['-ss', start, '-i', asset.working]
    if (audio) args.push('-ss', start, '-i', audio)
    args.push('-map', '0:v:0')
    if (audio) {
      const samples = frames * (SAMPLE_RATE / SOURCE_FPS)
      args.push('-map', '1:a:0', '-af', 'atrim=end_sample=' + samples + ',asetpts=PTS-STARTPTS', '-c:a', 'aac', '-b:a', '128k')
    } else args.push('-an')
    if (livePhoto) {
      const filters = ['trim=end_frame=' + frames, 'setpts=PTS-STARTPTS']
      if (Math.max(asset.width, asset.height) > 1920) {
        const factor = '1920/max(iw,ih)'
        filters.push(`scale=w='max(2,trunc(iw*${factor}/2)*2)':h='max(2,trunc(ih*${factor}/2)*2)'`, 'setsar=1')
      }
      args.push('-vf', filters.join(','), '-crf', '18', '-bf', '0', '-video_track_timescale', String(SOURCE_FPS * 1000))
    } else args.push('-frames:v', String(frames))
    return this.ff([...args, '-c:v', 'libx264', '-preset', 'veryfast', '-threads', '2',
      '-pix_fmt', 'yuv420p', '-movflags', '+faststart', output], { signal: livePhoto?.signal })
  }

  async exportShot(asset: Asset, shot: Shot, output: string) {
    const temp = join(dirname(output), '.' + randomUUID() + '.mp4')
    try {
      await this.writeShotClip(asset, shot, temp)
      await rename(temp, output)
    } finally {
      await rm(temp, { force: true })
    }
  }

  async exportLivePhoto(asset: Asset, range: LivePhotoRange, directory: string, name: string,
    format: LivePhotoRequest['format'], audio: boolean, signal: AbortSignal) {
    if (!this.livePhotoWriter) throw new Error('实况照片导出组件不可用')
    const scratch = await mkdtemp(join(dirname(directory), 'shot-'))
    const pair = join(scratch, 'pair')
    const clip = join(scratch, 'clip.mov')
    const fileStem = format === 'livp' ? 'IMG_' + randomUUID() : name
    const image = fileStem + '.jpg'
    const movie = fileStem + '.mov'
    try {
      await mkdir(pair)
      await this.writeShotClip(asset, range, clip, { audio, signal })
      await run(this.livePhotoWriter, [clip, join(pair, image), join(pair, movie), String(range.cover - range.start), String(SOURCE_FPS)], { signal })
      if (format === 'livp') {
        const filename = name + '.livp'
        const archive = join(scratch, filename)
        await run('/usr/bin/zip', ['-q', '-0', '-nw', archive, '--', image, movie], { cwd: pair, signal })
        await rename(archive, join(directory, filename))
      } else {
        await rename(pair, join(directory, name))
      }
    } finally {
      await rm(scratch, { force: true, recursive: true })
    }
  }

  async fingerprints(assets: Asset[]) {
    const samples = new Map<string, Buffer>()
    for (const asset of assets) {
      if (asset.fingerprint) samples.set(asset.id, await readFile(asset.fingerprint))
    }
    return samples
  }
}

export async function verifyFile(path: string, bytes: number, hash: string) {
  try {
    return (await stat(path)).size === bytes && (await hashFile(path)) === hash
  } catch {
    return false
  }
}
