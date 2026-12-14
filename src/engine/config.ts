import { randomUUID } from 'node:crypto'
import { defaultSlot, defaultTemplate, type Pool, type Profile, type Template } from '../shared/model.js'

export function finite(value: unknown, min: number, max: number, name: string) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new Error(name + '须在 ' + min + ' 至 ' + max + ' 之间')
  }
  return value
}

export function integer(value: unknown, min: number, max: number, name: string) {
  const number = finite(value, min, max, name)
  if (!Number.isInteger(number)) throw new Error(name + '须为整数')
  return number
}

export function label(value: unknown, name: string, size = 100) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > size) {
    throw new Error(name + '须为 1 至 ' + size + ' 个字符')
  }
  return value.trim()
}

function text(value: unknown, size = 280) {
  if (typeof value !== 'string' || value.length > size) throw new Error('文本字段过长或无效')
  return value
}

function choice<T extends string>(value: unknown, values: readonly T[], name: string): T {
  if (!values.includes(value as T)) throw new Error(name + '无效')
  return value as T
}

function ref(value: unknown): string | null {
  if (value == null) return null
  return label(value, '素材或池 ID')
}

export function profile(input: Profile): Profile {
  const kind = choice(input.kind, ['local', 'xiaohongshu', 'custom'], '输出预设')
  if (kind !== 'custom') {
    return {
      kind, width: 1080, height: 1920,
      fps: input.fps === 25 ? 25 : 30,
      minimum: kind === 'local' ? 1 : 15, maximum: 180,
    }
  }
  const width = integer(input.width, 144, 3840, '输出宽度')
  const height = integer(input.height, 144, 3840, '输出高度')
  if (width % 2 || height % 2) throw new Error('H.264 画布的宽高须为偶数')
  const minimum = finite(input.minimum, 1, 180, '预设最短时长')
  return { kind, width, height, fps: finite(input.fps, 15, 60, '输出帧率'),
    minimum, maximum: finite(input.maximum, minimum, 180, '预设最长时长') }
}

export { rateFor, fpsValue } from '../shared/model.js'

export function poolFrom(input: Pool): Pool {
  const id = input.id ? label(input.id, '素材池 ID') : randomUUID()
  const name = label(input.name, '素材池名称')
  const kind = choice(input.kind, ['visual', 'music', 'sticker', 'text', 'price'], '素材池类别')
  if (!Array.isArray(input.items)) throw new Error('素材池条目无效')
  const seen = new Set<string>()
  return {
    id, name, kind,
    items: input.items.flatMap(item => {
      const value = label(item.value, '素材池条目', 280)
      if (seen.has(value)) return []
      seen.add(value)
      return [{ value, weight: finite(item.weight, 0.01, 1000, '素材权重') }]
    }),
  }
}

export function templateFrom(input: Template): Template {
  if (!input || typeof input !== 'object') throw new Error('模板结构无效')
  const id = input.id ? label(input.id, '模板 ID') : randomUUID()
  const name = label(input.name, '模板名称')
  const defaults = defaultTemplate(id, name)
  const mode = choice(input.mode, ['auto', 'slots'], '编排模式')
  const length = choice(input.length, ['short', 'general', 'custom'], '模板时长区间')
  const output = profile(input.profile)
  const target = finite(input.target, 1, 180, '目标时长')
  const tolerance = length === 'custom' ? finite(input.tolerance ?? 0, 0, 180, '时长浮动') : undefined
  if (length === 'custom' && (target < output.minimum || target > output.maximum)) {
    throw new Error('所选导出预设允许 ' + output.minimum + ' 至 ' + output.maximum + ' 秒，请调整目标时长或预设')
  }
  if (!Array.isArray(input.slots) || input.slots.length > 60) throw new Error('分镜总数最多为 60')
  const slots = input.slots.map(raw => {
    const slot = { ...defaultSlot(randomUUID()), ...raw }
    const captionStart = finite(slot.captionStart, 0, 60, '字幕入点')
    return {
      id: label(slot.id, '分镜 ID'), name: label(slot.name, '分镜名称'),
      role: choice(slot.role, ['intro', 'content', 'outro'], '分镜类型'),
      poolId: ref(slot.poolId), group: text(slot.group, 40),
      duration: finite(slot.duration, 0.15, 60, '分镜时长'),
      jitter: finite(slot.jitter, 0, 20, '时长抖动'),
      transition: choice(slot.transition, ['cut', 'fade', 'push'], '转场方式'),
      overlap: finite(slot.overlap, 0.04, 3, '转场时长'),
      caption: text(slot.caption), captionPoolId: ref(slot.captionPoolId), captionStart,
      captionEnd: slot.captionEnd == null ? null : finite(slot.captionEnd, captionStart, 60, '字幕出点'),
      pricePoolId: ref(slot.pricePoolId), stickerPoolId: ref(slot.stickerPoolId),
      stickerX: finite(slot.stickerX, 0, 1, '贴纸横坐标'),
      stickerY: finite(slot.stickerY, 0, 1, '贴纸纵坐标'),
      voice: Boolean(slot.voice),
    }
  })
  const audio = { ...defaults.audio, ...input.audio }
  if (!Array.isArray(audio.beats) || audio.beats.length > 200) throw new Error('卡点无效')
  const subtitles = { ...defaults.subtitles, ...input.subtitles }
  if (!/^#[0-9a-f]{6}$/i.test(subtitles.highlight)) throw new Error('高亮颜色无效')
  const cover = { ...defaults.cover, ...input.cover }
  const rules = { ...defaults.rules, ...input.rules }
  const minSpeed = finite(rules.speedMin, 0.5, 2, '最慢倍速')
  const minSaturation = finite(rules.saturationMin, 0, 2, '最低饱和度')
  return {
    id, name, version: Number.isSafeInteger(input.version) && input.version >= 0 ? input.version : 0,
    mode, length, target, tolerance, poolId: ref(input.poolId),
    profile: output, fit: choice(input.fit, ['contain', 'cover'], '画面适配'),
    slots,
    audio: {
      mode: choice(audio.mode, ['mute', 'source', 'music', 'mix'], '成片音频模式'),
      poolId: ref(audio.poolId), volume: finite(audio.volume, 0, 1, '音乐音量'),
      duck: Boolean(audio.duck),
      beats: [...new Set(audio.beats.map(beat => finite(beat, 0, 180, '音乐卡点')))].sort((a, b) => a - b),
    },
    subtitles: {
      size: finite(subtitles.size, 0.012, 0.12, '字幕字号'),
      position: finite(subtitles.position, 0.08, 0.95, '字幕纵坐标'),
      keyword: text(subtitles.keyword, 60), highlight: subtitles.highlight,
      style: choice(subtitles.style, ['outline', 'box', 'plain'], '字幕样式'),
    },
    cover: { enabled: Boolean(cover.enabled), title: text(cover.title, 100),
      at: cover.at == null ? null : finite(cover.at, 0, 180, '封面时间') },
    rules: {
      mirror: Boolean(rules.mirror), speed: Boolean(rules.speed),
      mirrorChance: finite(rules.mirrorChance, 0, 1, '镜像概率'),
      speedMin: minSpeed, speedMax: finite(rules.speedMax, minSpeed, 2, '最快倍速'),
      crop: Boolean(rules.crop), zoomMax: finite(rules.zoomMax, 1, 1.5, '最大裁切倍率'),
      grade: Boolean(rules.grade), saturationMin: minSaturation,
      saturationMax: finite(rules.saturationMax, minSaturation, 2, '最高饱和度'),
      skipFrames: Boolean(rules.skipFrames), skipStep: integer(rules.skipStep, 2, 8, '抽帧间隔'),
      randomIntro: Boolean(rules.randomIntro), randomOutro: Boolean(rules.randomOutro), favorUnused: Boolean(rules.favorUnused),
      variety: Boolean(rules.variety), similarFrames: integer(rules.similarFrames, 1, 8, '相似采样帧数'),
      distance: integer(rules.distance, 0, 64, '汉明距离'),
    },
  }
}
