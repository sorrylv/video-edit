import { useRef, useState } from 'react'
import { Aperture, ArrowUpRight, FolderOpen, Music2, Trash2, Undo2 } from 'lucide-react'
import { SOURCE_FPS, type Asset, type MaterialAction, type Workspace } from '../shared/model.js'
import { canMakeLivePhoto, sources, type Source } from '../shared/timeline.js'
import { api, Dialog, Empty, ErrorNote, media, time, type Run } from './common.js'

export function SplitStatus({ asset, run, busy, onBrowse }: {
  asset: Asset; run: Run; busy: string | null; onBrowse: () => void
}) {
  const split = asset.split
  const build = (choose: boolean) => run('正在生成拆分文件…', async () => {
    const directory = choose ? await api().chooseDirectory() : undefined
    if (directory !== null) await api().call('split', { id: asset.id, directory })
  })
  return <div className="subpanel">
    <div className="subheading"><h3>拆分素材</h3><button className="text-button" onClick={onBrowse}>查看与筛选 <ArrowUpRight size={14} /></button></div>
    {split?.error && <ErrorNote text={split.error} />}
    {split?.status === 'ready' ? <button className="button" title={split.directory}
      onClick={() => run('正在打开目录…', () => api().reveal('split', asset.id))}><FolderOpen size={15} /> 打开拆分目录</button> :
      <div className="actions"><button className="button" disabled={!!busy} onClick={() => build(false)}>
        {split?.status === 'writing' ? '正在写入' : split ? '重新生成' : '补生成文件'}</button>
        <button className="text-button" disabled={!!busy} onClick={() => build(true)}>另选目录</button></div>}
  </div>
}

export function Waveform({ values }: { values?: number[] }) {
  if (!values?.length) return <Music2 size={19} />
  return <svg className="wave" preserveAspectRatio="none" aria-hidden="true" viewBox={'0 0 ' + values.length * 2 + ' 100'}>
    <path stroke="currentColor" strokeWidth="1.3" d={values.map((peak, i) =>
      'M' + (i * 2 + 1) + ' ' + (50 - Math.max(1, peak / 2)) + 'v' + Math.max(2, peak)).join(' ')} />
  </svg>
}

export function thumb(row: Source) {
  return row.thumbnail ? media('shotthumb', row.id) : media('thumb', row.asset.id)
}

export function SourcePlayer({ row, autoplay = false }: { row: Source; autoplay?: boolean }) {
  const [unavailable, fallback] = useState('')
  const split = !!row.state?.file && row.kind !== 'track' && !row.state.state && unavailable !== key(row)
  const start = split ? 0 : row.offset / SOURCE_FPS
  const end = start + row.frames / SOURCE_FPS
  const src = row.kind === 'track' ? media('track', row.id) : media(row.kind === 'sound' ? 'aligned' : 'asset', row.asset.id)
  const Tag = row.kind === 'video' ? 'video' : 'audio'
  return <Tag key={row.kind + row.id} controls playsInline autoPlay={autoplay} preload="metadata"
    src={split ? media('shot' + row.kind, row.id) : src + '#t=' + start + ',' + end}
    onError={() => { if (split) fallback(key(row)) }} className={row.kind === 'video' ? 'source-player' : 'audio-player'}
    onPlay={({ currentTarget: player }) => {
      if (player.currentTime < start || player.currentTime >= end - 0.001) player.currentTime = start
    }} onTimeUpdate={({ currentTarget: player }) => {
      if (player.currentTime >= end) player.pause()
    }} />
}

const key = (row: Source) => row.kind + row.id
const audioKinds = { audio: '全部音频', sound: '分段原声', track: '完整音轨' }

export function Materials({ workspace, run, busy, bin, initial, onPhotos }: {
  workspace: Workspace; run: Run; busy: string | null; bin: boolean; initial: string; onPhotos: (ids: string[]) => void
}) {
  const [source, setSource] = useState(initial)
  const [filter, setFilter] = useState('all')
  const [selected, select] = useState<string[]>([])
  const [focus, setFocus] = useState('')
  const [confirm, setConfirm] = useState<MaterialAction | null>(null)
  const anchor = useRef(-1)
  const all = sources(workspace).filter(r => bin ? r.state?.state === 'trash' : !r.state?.state)
  const filtered = all.filter(r => (!source || r.asset.id === source)
    && (filter === 'all' || (filter === 'excluded') === !!r.state?.excluded))
  const videos = filtered.filter(r => r.kind === 'video')
  const audio = filtered.filter(r => r.kind !== 'video')
  const [kind, setKind] = useState<'video' | keyof typeof audioKinds>(() => !videos.length && audio.length ? 'audio' : 'video')
  const video = kind === 'video'
  const rows = video ? videos : kind === 'audio' ? audio : audio.filter(r => r.kind === kind)
  const current = rows.find(r => key(r) === focus) ?? rows[0]
  const chosen = new Set(selected)
  const checked = rows.filter(r => chosen.has(key(r)))
  const photos = checked.filter(canMakeLivePhoto)
  const reset = () => { select([]); setFocus(''); anchor.current = -1 }
  const toggle = (index: number, range: boolean) => {
    const id = key(rows[index])
    if (range && anchor.current >= 0) {
      const extra = rows.slice(Math.min(index, anchor.current), Math.max(index, anchor.current) + 1).map(key)
      select([...new Set([...selected, ...extra])])
    } else select(selected.includes(id) ? selected.filter(i => i !== id) : [...selected, id])
    anchor.current = index
    setFocus(id)
  }
  const drafts = workspace.projects.filter(p => checked.some(row => row.kind === 'video' ?
    p.videos.some(v => v.source === row.id) : p.audio.some(a => a.source === row.id) || p.videos.some(v => v.linked && v.source === row.id)))
  const apply = (action: MaterialAction, items = checked) => {
    setConfirm(null)
    void run('正在更新素材…', () => api().call('materials', {
      action, items: items.map(({ kind, id }) => ({ kind, id })),
    }), reset)
  }
  const ask = (action: MaterialAction, single?: Source) => {
    if (single) select([key(single)])
    setConfirm(action)
  }
  const remove = bin ? 'purge' : 'trash'
  const playable = rows.filter(r => !r.short && !r.asset.missing && !r.state?.excluded)
  const segments = playable.filter(r => r.kind === 'sound').length
  return <div className="library-grid" onKeyDown={event => {
    if (confirm || busy || event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement) return
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault()
      if (checked.length || current) ask(remove, checked.length ? undefined : current)
    }
    if ((event.metaKey || event.ctrlKey) && event.key === 'a') { event.preventDefault(); select(rows.map(key)) }
  }}>
    <section className="panel">
      <div className="material-tools actions">
        <div className="segmented" role="group" aria-label="素材类型">
          <button aria-pressed={video} aria-label="视频" onClick={() => { setKind('video'); reset() }}>视频 {videos.length}</button>
          <button aria-pressed={!video} aria-label="音频" onClick={() => { setKind('audio'); reset() }}>音频 {audio.length}</button>
        </div>
        <select aria-label="按源文件筛选" value={source} onChange={e => { setSource(e.target.value); reset() }}>
          <option value="">全部源文件</option>{workspace.assets.filter(a => a.kind !== 'image').map(a =>
            <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
        {!video && <select aria-label="按音频类型筛选" value={kind} onChange={e => { setKind(e.target.value as keyof typeof audioKinds); reset() }}>
          {Object.entries(audioKinds).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>}
        {!bin && <select aria-label="按状态筛选" value={filter} onChange={e => { setFilter(e.target.value); reset() }}>
          <option value="all">全部状态</option><option value="active">未排除</option><option value="excluded">已排除</option>
        </select>}
      </div>
      <div className="material-tools actions">
        <button className="text-button" onClick={() => select(rows.map(key))}>全选</button>
        <button className="text-button" onClick={() => select(rows.map(key).filter(id => !selected.includes(id)))}>反选</button>
        <button className="text-button" disabled={!checked.length} onClick={reset}>取消选择</button>
        <span className="subtle">已选 {checked.length} / {rows.length}</span>
        <div className="actions">
          {!bin && video && workspace.media.livePhoto && <button className="button" disabled={!!busy || !photos.length}
            onClick={() => onPhotos(photos.map(row => row.id))}><Aperture size={14} /> 生成实况照片{photos.length > 0 && '（' + photos.length + '）'}</button>}
          {bin ? <button className="button" disabled={!!busy || !checked.length} onClick={() => ask('restore')}><Undo2 size={14} /> 恢复</button> :
            <><button className="button" disabled={!!busy || !checked.some(c => !c.state?.excluded)} onClick={() => apply('exclude')}>排除</button>
              <button className="button" disabled={!!busy || !checked.some(c => c.state?.excluded)} onClick={() => apply('include')}>取消排除</button></>}
          <button className="button negative" disabled={!!busy || !checked.length} onClick={() => ask(remove)}>
            <Trash2 size={14} />{bin ? '彻底删除' : '移入回收站'}</button>
        </div>
      </div>
      {rows.length ? <div className="asset-grid">{rows.map((row, i) => <article className="part" key={key(row)}>
        <input type="checkbox" aria-label={'选择' + row.title} checked={chosen.has(key(row))}
          onChange={e => toggle(i, (e.nativeEvent as MouseEvent).shiftKey)} />
        <button className="asset-card" aria-pressed={row === current} onClick={e => {
          if (e.shiftKey || e.metaKey || e.ctrlKey) toggle(i, e.shiftKey)
          else setFocus(key(row))
        }}>
          <div className="asset-thumb">{row.kind === 'video' ? <img src={thumb(row)} alt="" loading="lazy" /> : <Waveform values={row.state?.waveform} />}
            <span className="duration-tag">{time(row.frames / SOURCE_FPS, 2)}</span></div>
          <div className="asset-copy"><strong>{row.title}{row.state?.excluded ? ' · 已排除' : row.short ? ' · 短镜头' : ''}</strong>
            <span title={row.asset.name}>{row.asset.name}</span></div>
        </button>
      </article>)}</div> : <Empty title={(bin ? '回收站中' : '') + '没有匹配的' + (video ? '视频' : '音频')} />}
    </section>
    <aside className="panel inspector">
      <header className="panel-header"><h2>{video ? '视频预览' : '音频试听'}</h2><span className="subtle">{bin ? rows.length + ' 项' :
        video ? playable.length + ' 个可用镜头 · ' + time(playable.reduce((n, r) => n + r.frames, 0) / SOURCE_FPS)
          : segments + ' 段原声 · ' + (playable.length - segments) + ' 条完整音轨'}</span></header>
      {current && <div className="inspector-content"><h3>{current.title}</h3>
        <SourcePlayer row={current} />
        <span className="subtle">{current.asset.name}<br />{time(current.offset / SOURCE_FPS, 2)} – {time((current.offset + current.frames) / SOURCE_FPS, 2)}</span>
        <div className="actions">
          {bin && <button className="button" disabled={!!busy} onClick={() => ask('restore', current)}>恢复此项</button>}
          {!bin && <button className="button" disabled={!!busy} onClick={() => apply(current.state?.excluded ? 'include' : 'exclude', [current])}>
            {current.state?.excluded ? '取消排除' : '排除此项'}</button>}
          <button className="button negative" disabled={!!busy} onClick={() => ask(remove, current)}>{bin ? '彻底删除此项' : '删除此项'}</button>
        </div>
        <p className="subtle">{bin ? '恢复后可重新用于剪辑。彻底删除只清理拆分副本，保留原文件。' : '排除后保留文件，自动编排与手动生成都会跳过该素材。'}</p>
      </div>}
    </aside>
    {confirm && <Dialog title={confirm === 'restore' ? '恢复素材' : confirm === 'purge' ? '彻底删除素材' : '移入回收站'} onClose={() => setConfirm(null)}>
      <div className="batch-form">
        <p>本次只处理 {checked.length} {video ? '个视频镜头，音频保持不变。' : '项音频，视频保持不变。'}</p>
        {confirm === 'purge' && <ErrorNote text="拆分文件将从磁盘永久删除，此操作无法撤销。" />}
        {confirm !== 'restore' && !!drafts.length && <ErrorNote text={'以下手动工程引用了这些素材，导出前需要恢复或替换。' + drafts.map(p => p.name).join('、')} />}
        <p className="subtle">原始文件、已导出成片和已入队任务不受影响。{confirm === 'trash' && '可在回收站恢复。'}</p>
        <div className="dialog-actions"><button className="button" onClick={() => setConfirm(null)}>取消</button>
          <button className="button primary" disabled={!!busy || !checked.length} onClick={() => apply(confirm)}>
            {confirm === 'purge' ? '确认彻底删除' : confirm === 'restore' ? '确认恢复' : '确认移入回收站'}</button>
        </div>
      </div>
    </Dialog>}
  </div>
}
