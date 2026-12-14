import { constants } from 'node:fs'
import { copyFile, lstat, mkdir, realpath, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import { SAMPLE_RATE, SOURCE_FPS, type Asset, type AudioTrack, type MaterialRequest, type MaterialState, type Shot } from '../shared/model.js'
import { hashFile, type MediaTools, seconds } from './media.js'
import type { Store } from './store.js'

const number = (n: number) => String(n + 1).padStart(3, '0')

async function reserve(parent: string, name: string) {
  const base = join(await realpath(parent), '混剪素材')
  await mkdir(base, { recursive: true })
  if ((await lstat(base)).isSymbolicLink()) throw new Error('拆分目录为符号链接，请另选目录')
  const stem = Array.from(basename(name, extname(name)).replace(/[\\/:"*?<>|\p{Cc}]/gu, '-').replace(/^\.+/, ''))
    .slice(0, 60).join('').trim() || '素材'
  for (let n = 1; ; n++) {
    const folder = join(base, n === 1 ? stem : stem + '-' + n)
    try {
      await mkdir(folder)
      return folder
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
}

export async function writeSplit(tools: MediaTools, asset: Asset, shots: Shot[], tracks: AudioTrack[],
  parent: string, progress: (directory: string, done: number) => void) {
  const directory = await reserve(parent, asset.name)
  const video = join(directory, '视频镜头')
  const sound = join(directory, '音频素材')
  progress(directory, 0)
  await mkdir(video)
  if (tracks.length) await mkdir(sound)
  let done = 0
  for (const [index, track] of tracks.entries()) {
    if (!track.state) {
      const path = join(sound, track.primary ? '完整原声.wav' : '完整音轨-' + number(index) + '.wav')
      await copyFile(track.playable, path, constants.COPYFILE_EXCL)
      track.file = { path, hash: await hashFile(path) }
      track.duration ??= Number((await tools.probe(path)).format.duration)
      track.waveform ??= await tools.waveform(path)
    }
    progress(directory, ++done)
  }
  for (const [index, shot] of shots.entries()) {
    if (!shot.video?.state) {
      const path = join(video, number(index) + '.mp4')
      await tools.exportShot(asset, shot, path)
      shot.video = { ...shot.video, file: { path, hash: await hashFile(path) } }
      shot.thumbnail = join(dirname(asset.working), shot.id + '.jpg')
      await tools.makeThumbnail(path, shot.thumbnail, Math.floor((shot.end - shot.start) / 2))
    }
    if (asset.alignedAudio && !shot.sound?.state) {
      const path = join(sound, number(index) + '.wav')
      await tools.ff(['-n', '-ss', seconds(shot.start), '-i', asset.alignedAudio,
        '-af', 'atrim=end_sample=' + (shot.end - shot.start) * SAMPLE_RATE / SOURCE_FPS,
        '-c:a', 'pcm_s16le', path])
      shot.sound = { ...shot.sound, file: { path, hash: await hashFile(path) }, waveform: await tools.waveform(path) }
    }
    progress(directory, ++done)
  }

  const fileName = (state?: MaterialState) => !state?.state && state?.file ? basename(state.file.path) : null
  await writeFile(join(directory, '素材信息.json'), JSON.stringify({
    source: asset.name, sha256: asset.hash, fps: SOURCE_FPS, scan: asset.scan,
    tracks: tracks.map(track => ({ name: track.name, stream: track.streamIndex, audio: fileName(track) })),
    shots: shots.map(({ start, end, video, sound }, index) => ({
      number: number(index), start, end, video: fileName(video), audio: fileName(sound),
    })),
  }, null, 2) + '\n', { flag: 'wx' })
}

async function move(from: string, to: string) {
  await copyFile(from, to, constants.COPYFILE_EXCL)
  try {
    await unlink(from)
  } catch (error) {
    await unlink(to)
    throw error
  }
}

export async function manageMaterials(store: Store, { action, items }: MaterialRequest) {
  if (!['exclude', 'include', 'trash', 'restore', 'purge'].includes(action) || !Array.isArray(items) || !items.length) {
    throw new Error('请选择素材和操作')
  }
  const shots = new Map<string, Shot>()
  const tracks = new Map<string, AudioTrack>()
  const changes: { from: string; to?: string }[] = []
  const seen = new Set<string>()
  for (const { kind, id } of items) {
    if (seen.has(kind + id)) continue
    seen.add(kind + id)
    let item: MaterialState
    if (kind === 'track') {
      const track = store.json<AudioTrack>('SELECT data FROM audio_tracks WHERE id=?', id)
      if (!track) throw new Error('音轨不存在')
      tracks.set(id, track)
      item = track
    } else if (kind === 'video' || kind === 'sound') {
      const shot = shots.get(id) ?? store.json<Shot>('SELECT data FROM shots WHERE id=?', id)
      const asset = shot && store.json<Asset>('SELECT data FROM assets WHERE id=?', shot.assetId)
      if (!shot || !asset || shot.scanId !== asset.scan?.id || (kind === 'sound' && !asset.alignedAudio)) {
        throw new Error('拆分结果已变化，请重新选择')
      }
      shots.set(id, shot)
      item = shot[kind] ??= {}
    } else throw new Error('素材类型无效')
    if (item.state === 'purged' || (item.state === 'trash') !== (action === 'restore' || action === 'purge')) {
      throw new Error('素材状态已变化，请重新选择')
    }
    if (action === 'include' || action === 'exclude') {
      item.excluded = action === 'exclude'
      continue
    }

    if (item.file) {
      const { path, hash } = item.file
      const directory = dirname(path)
      const bin = join(dirname(directory), '.回收站')
      const trashPath = join(bin, basename(path))
      const from = action === 'trash' ? path : trashPath
      const info = await lstat(from).catch(error => {
        if (error.code !== 'ENOENT') throw error
      })
      if (info) {
        if (!info.isFile() || await realpath(from) !== from || await hashFile(from) !== hash) {
          throw new Error('文件已被替换或修改，已停止操作以保护文件：' + from)
        }
        if (action === 'trash') await mkdir(bin, { recursive: true })
        const to = action === 'purge' ? undefined : action === 'trash' ? trashPath : path
        if (to && await realpath(dirname(to)) !== dirname(to)) throw new Error('目标目录已被替换，无法移动')
        changes.push({ from, to })
      } else if (action === 'restore') throw new Error('回收站文件已丢失：' + from)
      else if (action === 'trash') delete item.file
    }
    if (action === 'purge') delete item.file
    item.state = action === 'trash' ? 'trash' : action === 'purge' ? 'purged' : undefined
  }
  const moved: { from: string; to: string }[] = []
  try {
    for (const { from, to } of changes) {
      if (!to) await unlink(from)
      else {
        await move(from, to)
        moved.push({ from, to })
      }
    }
    store.transaction(() => updateMaterials(store, [...shots.values()], [...tracks.values()]))
  } catch (error) {
    for (const { from, to } of moved.reverse()) await move(to, from)
    throw error
  }
}

export function updateMaterials(store: Store, shots: Shot[], tracks: AudioTrack[]) {
  for (const shot of shots) store.run('UPDATE shots SET data=? WHERE id=?', JSON.stringify(shot), shot.id)
  for (const track of tracks) store.run('UPDATE audio_tracks SET data=? WHERE id=?', JSON.stringify(track), track.id)
}
