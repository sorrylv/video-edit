import { createHash } from 'node:crypto'
import { setImmediate } from 'node:timers/promises'
import { defaultSlot, resolveMusicPool, SOURCE_FPS, type Asset, type AudioTrack, type Pool, type PoolItem, type RenderClip, type RenderPlan, type Shot, type Slot, type Template } from '../shared/model.js'
import { fpsValue, rateFor } from './config.js'
import { FINGERPRINT_FPS, FINGERPRINT_SIZE } from './media.js'

interface Entry {
  asset: Asset
  shot: Shot | null
  weight: number
}

interface PlanLibrary { assets: Asset[]; tracks: AudioTrack[]; shots: Shot[]; pools: Pool[] }
type Random = () => number

function rng(seed: string): Random {
  let state = createHash('sha256').update(seed).digest().readUInt32LE()
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = Math.imul(state ^ (state >>> 15), state | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296
  }
}

function weighted<T>(values: T[], weight: (item: T) => number, random: Random): T | undefined {
  if (!values.length) return undefined
  let position = random() * values.reduce((sum, item) => sum + weight(item), 0)
  for (const entry of values) {
    position -= weight(entry)
    if (position < 0) return entry
  }
  return values[values.length - 1]
}

function pickNumber(min: number, max: number, random: Random) {
  return min + Math.floor(random() * (max - min + 1))
}

function shuffledSlots(slots: Slot[], random: Random) {
  const order = [...slots]
  const groups = new Map<string, number[]>()
  for (const [index, slot] of slots.entries()) {
    if (!slot.group || slot.role !== 'content') continue
    const group = groups.get(slot.group) ?? []
    group.push(index)
    groups.set(slot.group, group)
  }
  for (const indices of groups.values()) {
    for (let i = indices.length - 1; i > 0; i--) {
      const a = indices[i]
      const b = indices[pickNumber(0, i, random)]
      ;[order[a], order[b]] = [order[b], order[a]]
    }
  }
  return order
}

const clipId = (entry: Entry) => entry.shot?.id ?? 'image:' + entry.asset.id

type Choice = { entry: Entry; frames: number }

// If a weighted draw strands a later slot, find a distinct shot per slot with
// maximum usable duration. Each augmenting path can reassign earlier shots.
function longestAssignment(pools: Choice[][], slots: Slot[]) {
  const assigned: Choice[] = []
  const owners = new Map<string, number>()
  for (let root = 0; root < pools.length; root++) {
    const gains = Array<number>(root + 1).fill(-Infinity)
    const via = new Map<number, { slot: number; choice: Choice }>()
    const queue = [root]
    gains[root] = 0
    let best = -Infinity
    let step: { slot: number; choice: Choice } | undefined
    for (const slot of queue) {
      const base = gains[slot] - (assigned[slot]?.frames ?? 0)
      for (const choice of pools[slot]) {
        const gain = base + choice.frames
        const owner = owners.get(clipId(choice.entry))
        if (owner === undefined) {
          if (gain > best) {
            best = gain
            step = { slot, choice }
          }
        } else if (gain > gains[owner]) {
          gains[owner] = gain
          via.set(owner, { slot, choice })
          queue.push(owner)
        }
      }
    }
    if (!step) throw new Error('分镜「' + slots[root].name + '」没有足够长且未使用的镜头')
    while (step) {
      assigned[step.slot] = step.choice
      owners.set(clipId(step.choice.entry), step.slot)
      step = via.get(step.slot)
    }
  }
  return assigned
}

export class Planner {
  private readonly assets: Map<string, Asset>
  private readonly pools: Map<string, Pool>
  private readonly tracks: Map<string, AudioTrack>
  private readonly entries: Entry[]
  private readonly musicItems: PoolItem[]
  readonly musicIssue: string | null
  readonly rate
  readonly fps
  readonly minFrames
  readonly maxFrames
  readonly targetFrames

  constructor(readonly template: Template, library: PlanLibrary) {
    const assets = library.assets.filter(asset => !asset.missing).sort((a, b) => a.id.localeCompare(b.id))
    this.assets = new Map(assets.map(asset => [asset.id, asset]))
    this.pools = new Map(library.pools.map(pool => [pool.id, pool]))
    this.tracks = new Map(library.tracks.map(track => [track.id, track]))
    const musicPool = resolveMusicPool(template.audio, library)
    this.musicItems = musicPool?.items.sort((a, b) => a.value.localeCompare(b.value)) ?? []
    this.musicIssue = musicPool?.issue ?? null
    this.entries = []
    const byAsset = new Map<string, Shot[]>()
    for (const shot of library.shots) {
      if (!shot.eligible || shot.video?.state || shot.video?.excluded) continue
      const list = byAsset.get(shot.assetId) ?? []
      list.push(shot)
      byAsset.set(shot.assetId, list)
    }
    for (const asset of assets) {
      const weight = template.rules.favorUnused ? 1 / (1 + (asset.uses ?? 0)) : 1
      if (asset.kind === 'image') this.entries.push({ asset, shot: null, weight })
      for (const shot of (byAsset.get(asset.id) ?? []).sort((a, b) => a.start - b.start)) this.entries.push({ asset, shot, weight })
    }

    this.rate = rateFor(template.profile.fps)
    this.fps = fpsValue(this.rate)
    if (template.length === 'custom') {
      const { target, profile, tolerance = 0 } = template
      this.targetFrames = Math.round(target * this.fps)
      this.minFrames = Math.round(Math.max(profile.minimum, target - tolerance) * this.fps)
      this.maxFrames = Math.round(Math.min(profile.maximum, target + tolerance) * this.fps)
      if (this.targetFrames < this.minFrames || this.targetFrames > this.maxFrames) throw new Error('时长超出导出预设范围')
      return
    }
    const minimum = Math.max(template.length === 'short' ? 10 : 15, template.profile.minimum)
    const maximum = Math.min(template.length === 'short' ? 15 : 60, template.profile.maximum)
    this.minFrames = Math.ceil(minimum * this.fps - 1e-8)
    this.maxFrames = Math.floor(maximum * this.fps + 1e-8)
    if (this.minFrames > this.maxFrames) throw new Error('模板时长与所选导出预设没有交集')
    this.targetFrames = Math.max(this.minFrames, Math.min(this.maxFrames, Math.round(template.target * this.fps)))
  }

  private poolValue(poolId: string | null, kind: 'text' | 'price' | 'sticker', random: Random) {
    if (!poolId) return null
    const pool = this.pools.get(poolId)
    if (!pool || pool.kind !== kind || !pool.items.length) throw new Error('请补齐' + (pool?.name ?? '缺失的变量池'))
    const valid = kind === 'sticker' ? pool.items.filter(item => this.assets.get(item.value)?.kind === 'image') : pool.items
    const chosen = weighted([...valid].sort((a, b) => a.value.localeCompare(b.value)), item => item.weight, random)
    if (!chosen) throw new Error('素材池没有可用条目：' + pool.name)
    return chosen.value
  }

  private candidates(poolId: string | null) {
    if (!poolId) return this.entries
    const pool = this.pools.get(poolId)
    if (!pool || pool.kind !== 'visual') throw new Error('请绑定有效的画面素材池')
    const byAsset = new Map(pool.items.map(item => [item.value, item.weight]))
    const order = new Map(pool.items.map((item, index) => [item.value, index]))
    return this.entries.filter(entry => byAsset.has(entry.asset.id))
      .sort((a, b) => order.get(a.asset.id)! - order.get(b.asset.id)!)
      .map(entry => ({ ...entry, weight: entry.weight * byAsset.get(entry.asset.id)! }))
  }

  private capacity(entry: Entry, slot?: Slot) {
    if (!entry.shot) return this.maxFrames
    const speed = this.template.rules.speed ? this.template.rules.speedMin : 1
    const duration = (entry.shot.end - entry.shot.start) / (SOURCE_FPS * speed)
    // A whole 2.5 s source can fill either half of a 63/62-frame pair at 25 fps.
    if (slot?.jitter === 0 && duration + 1e-8 >= slot.duration) return Math.ceil(slot.duration * this.fps)
    return Math.floor(duration * this.fps + 1e-8)
  }

  private clip(entry: Entry, slot: Slot, at: number, length: number, overlap: number, random: Random): RenderClip {
    const rules = this.template.rules
    const minSpeed = entry.shot && rules.speed ? rules.speedMin : 1
    const maxSpeed = entry.shot && rules.speed
      ? Math.min(rules.speedMax, (entry.shot.end - entry.shot.start) * this.fps / (SOURCE_FPS * length)) : 1
    const sampled = Math.round((minSpeed + Math.max(0, maxSpeed - minSpeed) * random()) * 1000) / 1000
    const speed = Math.max(minSpeed, Math.min(maxSpeed, sampled))
    const sourceFrames = entry.shot
      ? Math.min(entry.shot.end - entry.shot.start, Math.ceil(length * speed * SOURCE_FPS / this.fps - 1e-8)) : 1
    const start = entry.shot ? pickNumber(entry.shot.start, entry.shot.end - sourceFrames, random) : 0
    const caption = this.poolValue(slot.captionPoolId, 'text', random) ?? slot.caption
    const price = this.poolValue(slot.pricePoolId, 'price', random)
    const stickerId = this.poolValue(slot.stickerPoolId, 'sticker', random)
    const stickerAsset = stickerId ? this.assets.get(stickerId) : null
    const captionStart = Math.min(length, Math.round(slot.captionStart * this.fps))
    const captionEnd = slot.captionEnd == null ? length : Math.min(length, Math.round(slot.captionEnd * this.fps))
    return {
      slotId: slot.id, shotId: clipId(entry), assetId: entry.asset.id, assetName: entry.asset.name, sourceHash: entry.asset.hash,
      kind: entry.shot ? 'video' : 'image', path: entry.asset.working, fingerprint: entry.asset.fingerprint,
      alignedAudio: entry.shot?.sound?.state || entry.shot?.sound?.excluded ? null : entry.asset.alignedAudio, start, sourceFrames, at, length,
      transition: overlap ? slot.transition : 'cut', overlap, speed,
      mirror: rules.mirror && random() < rules.mirrorChance,
      zoom: rules.crop ? 1 + pickNumber(0, Math.round((rules.zoomMax - 1) * 100), random) / 100 : 1,
      saturation: rules.grade ? Math.round((rules.saturationMin + random() * (rules.saturationMax - rules.saturationMin)) * 1000) / 1000 : 1,
      skipFrames: rules.skipFrames && random() < 0.5, skipStep: rules.skipStep,
      voice: slot.voice || entry.asset.tags.includes('口播'),
      caption: [caption, price ? (price.startsWith('¥') ? price : '¥' + price) : ''].filter(Boolean).join('\n'),
      captionStart, captionEnd,
      sticker: stickerAsset ? { assetId: stickerAsset.id, path: stickerAsset.working, x: slot.stickerX, y: slot.stickerY } : null,
    }
  }

  private auto(random: Random, desired: number, batchUses?: ReadonlyMap<string, number>): RenderClip[] {
    const candidates = this.candidates(this.template.poolId)
    const total = candidates.reduce((sum, entry) => sum + this.capacity(entry), 0)
    const target = Math.min(desired, total)
    if (target < this.minFrames) throw new Error('合格镜头可用时长不足，当前最多 ' + (total / this.fps).toFixed(2) + ' 秒，至少需要 ' + (this.minFrames / this.fps).toFixed(1) + ' 秒')
    const unused = new Set(candidates.map(clipId))
    const uses = (entry: Entry) => batchUses?.get(clipId(entry)) ?? 0
    const slot = defaultSlot('auto')
    const clips: RenderClip[] = []
    let at = 0
    let available = total
    while (at < target) {
      const remaining = target - at
      let list = candidates.filter(entry => unused.has(clipId(entry)) && this.capacity(entry) > 0)
      if (batchUses?.size) {
        const least = list.reduce((min, entry) => Math.min(min, uses(entry)), Infinity)
        list = list.filter(entry => uses(entry) === least)
        // 只按这一组的可用帧数裁剪，避免提前剪短镜头后又要复用其他素材。
        available = list.reduce((sum, entry) => sum + this.capacity(entry), 0)
      }
      const different = list.filter(entry => entry.asset.id !== clips.at(-1)?.assetId)
      const entry = weighted(different.length ? different : list, item => item.weight, random)
      if (!entry) throw new Error('合格镜头不足')
      const cap = this.capacity(entry)
      available -= cap
      const min = Math.max(1, Math.min(cap, remaining - available))
      const preferred = Math.round((1.2 + random() * 1.5) * this.fps)
      const length = Math.min(cap, remaining, Math.max(min, preferred))
      clips.push(this.clip(entry, slot, at, length, 0, random))
      unused.delete(clipId(entry))
      at += length
    }
    return clips
  }

  private fixed(random: Random, desired: number): RenderClip[] {
    const slots = shuffledSlots(this.template.slots, random)
    if (!slots.length) throw new Error('请添加分镜，或选择自动抽取模式')
    const overlaps = slots.map((slot, index) => index && slot.transition !== 'cut' ? Math.max(1, Math.round(slot.overlap * this.fps)) : 0)
    const minimums: number[] = []
    const maximums: number[] = []
    let remainder = 0
    for (const [i, slot] of slots.entries()) {
      let low = Math.ceil(Math.max(0.15, slot.duration - slot.jitter) * this.fps - 1e-8)
      let high = Math.floor((slot.duration + slot.jitter) * this.fps + 1e-8)
      // Carry fractional frames across fixed slots (e.g. four times 62.5 frames).
      if (low > high) {
        const exact = slot.duration * this.fps + remainder
        low = high = Math.round(exact)
        remainder = exact - low
      }
      minimums.push(Math.max(overlaps[i] + (overlaps[i + 1] ?? 0) + 1, low))
      maximums.push(high)
    }
    const sum = (numbers: number[]) => numbers.reduce((total, number) => total + number, 0)
    const totalOverlap = sum(overlaps)
    const min = Math.max(this.minFrames, sum(minimums) - totalOverlap)
    const max = Math.min(this.maxFrames, sum(maximums) - totalOverlap)
    if (minimums.some((number, i) => number > maximums[i]) || min > max) {
      throw new Error('分镜时长或转场重叠超出模板允许的总时长，请调整时长或抖动')
    }

    const target = Math.max(min, Math.min(max, desired)) + totalOverlap
    const used = new Set<string>()
    const drawn: Choice[] = []
    let capacity = 0
    const pools = slots.map((slot, i) => {
      const pool = this.candidates(slot.poolId ?? this.template.poolId)
        .map(entry => ({ entry, frames: Math.min(maximums[i], this.capacity(entry, slot)) }))
        .filter(choice => choice.frames >= minimums[i])
      const available = pool.filter(choice => !used.has(clipId(choice.entry)))
      const other = available.filter(choice => choice.entry.asset.id !== drawn.at(-1)?.entry.asset.id)
      const fixed = (slot.role === 'intro' && !this.template.rules.randomIntro) || (slot.role === 'outro' && !this.template.rules.randomOutro)
      const pick = fixed ? available[0] : weighted(other.length ? other : available, choice => choice.entry.weight, random)
      if (pick) {
        drawn.push(pick)
        capacity += pick.frames
        used.add(clipId(pick.entry))
        // Preserve the weighted choice when several reassignments are equally long.
        pool.splice(pool.indexOf(pick), 1)
        pool.unshift(pick)
      }
      return pool
    })
    const assigned = drawn.length === slots.length && capacity >= target ? drawn : longestAssignment(pools, slots)
    const limits = assigned.map(choice => choice.frames)
    let left = Math.min(target, sum(limits))
    if (left < min + totalOverlap) throw new Error('可用镜头总时长不足，无法满足分镜与转场要求')

    let at = 0
    const clips: RenderClip[] = []
    const beats = this.template.audio.beats.map(beat => Math.round(beat * this.fps))
    for (const [i, slot] of slots.entries()) {
      const minNow = Math.max(minimums[i], left - sum(limits.slice(i + 1)))
      const maxLength = Math.min(limits[i], left - sum(minimums.slice(i + 1)))
      let length = pickNumber(minNow, maxLength, random)
      const nextOverlap = overlaps[i + 1] ?? 0
      const eligibleBeats = i < slots.length - 1
        ? beats.map(beat => beat - at + nextOverlap).filter(candidate => candidate >= minNow && candidate <= maxLength) : []
      if (eligibleBeats.length) {
        length = eligibleBeats.reduce((best, item) => Math.abs(item - length) < Math.abs(best - length) ? item : best)
      }
      clips.push(this.clip(assigned[i].entry, slot, at, length, overlaps[i], random))
      left -= length
      at += length - nextOverlap
    }
    return clips
  }

  make(seed: string, batchUses?: ReadonlyMap<string, number>): RenderPlan {
    if (this.musicIssue) throw new Error(this.musicIssue)
    const random = rng(seed)
    const template = this.template
    const desired = template.length === 'custom' && template.tolerance
      ? pickNumber(this.minFrames, this.maxFrames, random) : this.targetFrames
    const clips = template.mode === 'auto' ? this.auto(random, desired, batchUses) : this.fixed(random, desired)
    const end = clips.at(-1)!
    const frames = end.at + end.length
    if (frames < this.minFrames || frames > this.maxFrames) throw new Error('编排结果超出允许时长')

    const trackId = weighted(this.musicItems, item => item.weight, random)?.value ?? null
    const audioTrack = trackId ? this.tracks.get(trackId) : null
    const musicAsset = trackId ? this.assets.get(audioTrack?.assetId ?? trackId) : null
    const music = musicAsset ? { assetId: musicAsset.id, path: audioTrack?.playable ?? musicAsset.working } : null
    const visual = clips.map(clip => [
      clip.sourceHash, clip.start, clip.sourceFrames, clip.at, clip.length, clip.transition, clip.overlap,
      clip.mirror, clip.speed, clip.zoom, clip.saturation, clip.skipFrames ? clip.skipStep : 0, clip.caption,
      clip.captionStart, clip.captionEnd, clip.sticker?.assetId, clip.sticker?.x, clip.sticker?.y, clip.voice, !!clip.alignedAudio,
    ])
    const hash = createHash('sha256').update(JSON.stringify([
      template.id, template.version, template.profile, visual, template.fit, template.audio.mode,
      trackId, template.audio.volume, template.audio.duck, template.subtitles, template.cover,
    ])).digest('hex')
    return {
      hash, templateId: template.id, templateName: template.name, version: template.version, seed,
      profile: template.profile, rate: this.rate, frames, fit: template.fit, clips,
      audioMode: template.audio.mode, music, musicVolume: template.audio.volume, duck: template.audio.duck,
      subtitles: template.subtitles, cover: template.cover,
    }
  }
}

interface VisualSample { bits: bigint; luminance: number }

function samplePlan(plan: RenderPlan, frames: Map<string, Buffer>): VisualSample[] {
  const fps = fpsValue(plan.rate)
  const edge = FINGERPRINT_SIZE
  const frameBytes = edge * edge
  return Array.from({ length: 8 }, (_, index) => {
    const timeline = Math.min(plan.frames - 1, Math.floor((index + 0.5) * plan.frames / 8))
    const clip = [...plan.clips].reverse().find(segment => segment.at <= timeline && timeline >= segment.at + segment.overlap / 2)
      ?? plan.clips[0]
    const source = clip.start / SOURCE_FPS + (timeline - clip.at) * clip.speed / fps
    const data = frames.get(clip.assetId)
    const count = data ? Math.floor(data.length / frameBytes) : 0
    if (!data || count < 1) return { bits: 0n, luminance: -1 }
    const zero = Math.min(count - 1, Math.max(0, Math.round(source * FINGERPRINT_FPS))) * frameBytes
    let bits = 0n
    let luminance = 0
    const read = (x: number, y: number) => {
      const row = Math.round(((y / 7 - 0.5) / clip.zoom + 0.5) * (edge - 1))
      const column = ((clip.mirror ? 8 - x : x) / 8 - 0.5) / clip.zoom + 0.5
      return data[zero + row * edge + Math.round(column * (edge - 1))]
    }
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        const value = read(x, y)
        luminance += value
        bits = (bits << 1n) | BigInt(value > read(x + 1, y))
      }
    }
    return { bits, luminance: luminance / 64 }
  })
}

function hamming(a: bigint, b: bigint) {
  let delta = a ^ b
  let distance = 0
  while (delta) {
    delta &= delta - 1n
    distance++
  }
  return distance
}

export async function planBatch(planner: Planner, count: number, seed: string, fingerprints: Map<string, Buffer>) {
  const accepted: RenderPlan[] = []
  if (planner.musicIssue) return { plans: accepted, shortage: planner.musicIssue }
  const hashes = new Set<string>()
  const samples: VisualSample[][] = []
  const rules = planner.template.rules
  let rejected = 0
  let issue = ''
  const batchUses = count > 1 && planner.template.mode === 'auto' && rules.favorUnused ? new Map<string, number>() : undefined
  const attemptsPerVideo = 20
  const budget = Math.max(24, count * attemptsPerVideo)
  let attemptsForNext = 0
  for (let attempt = 0; attempt < budget && accepted.length < count; attempt++) {
    if (attempt % 25 === 0) await setImmediate()
    let candidate: RenderPlan
    try {
      // 低频镜头组合反复被判相似时，放宽抽取范围，仍执行成片去重。
      const preferUnused = attemptsForNext < attemptsPerVideo / 2
      attemptsForNext++
      candidate = planner.make(seed + '/' + (attempt + 1), preferUnused ? batchUses : undefined)
    } catch (error) {
      issue = error instanceof Error ? error.message : String(error)
      continue
    }
    if (hashes.has(candidate.hash)) { rejected++; continue }
    const sample = rules.variety ? samplePlan(candidate, fingerprints) : []
    let matches = 0
    for (const existing of samples) {
      let same = 0
      for (const [i, frame] of sample.entries()) {
        const other = existing[i]
        if (frame.luminance >= 0 && other.luminance >= 0 && Math.abs(frame.luminance - other.luminance) <= 14
          && hamming(frame.bits, other.bits) <= rules.distance) same++
      }
      matches = Math.max(matches, same)
      if (matches >= rules.similarFrames) break
    }
    if (matches >= rules.similarFrames) { rejected++; continue }
    hashes.add(candidate.hash)
    if (sample.length) {
      samples.push(sample)
      candidate.similarity = { sampleFrames: sample.length, closestFrames: matches }
    }
    accepted.push(candidate)
    attemptsForNext = 0
    if (batchUses) {
      for (const clip of candidate.clips) {
        batchUses.set(clip.shotId, (batchUses.get(clip.shotId) ?? 0) + 1)
      }
    }
  }
  const shortage = accepted.length < count
    ? '已规划 ' + accepted.length + '/' + count + ' 条。' +
      (issue ? issue + '。' : '') + (rejected ? '已排除 ' + rejected + ' 个重复或相似组合。' : '') +
      '可补充素材、缩短分镜或调整相似度。'
    : null
  return { plans: accepted, shortage }
}
