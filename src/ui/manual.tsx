import { useEffect, useRef, useState, type DragEvent, type PointerEvent } from 'react'
import { ArrowDownToLine, Copy, Film, Link2, Link2Off, Minus, Plus, Redo2, Save, Scissors, Trash2, Undo2 } from 'lucide-react'
import { SOURCE_FPS as fps, type AudioSegment, type EditProject, type Lane, type Segment,
  type VideoSegment, type Workspace } from '../shared/model.js'
import { available, duration, layout, linkedAudio, projectIssue, sources, type Source } from '../shared/timeline.js'
import { api, Empty, ErrorNote, media, time, type Run } from './common.js'
import { SourcePlayer, thumb, Waveform } from './materials.js'

const lanes = { source: '原声', voice: '配音', music: '音乐' }
const tracks = { video: '视频', ...lanes }
const uid = () => crypto.randomUUID()
const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v))
const newProject = (index: number): EditProject => ({
  id: uid(), name: '手动剪辑 ' + index, fit: 'contain', target: null, videos: [], audio: [],
})
const sourceKey = (row: Source) => row.kind + row.id
const isVideo = (item: Segment): item is VideoSegment => 'linked' in item

type Edit = VideoSegment | AudioSegment
type Add = (rows: Source[], at?: number, lane?: Lane) => void
type Change = (patch: Partial<EditProject>, selected?: string) => void

export function Manual({ workspace, run, busy, active, onCreated, onImport }: {
  workspace: Workspace; run: Run; busy: string | null; active: boolean; onCreated: (id: string) => void; onImport: () => void
}) {
  const [project, setProject] = useState(() => workspace.projects[0] ?? newProject(1))
  const { videos, audio, target } = project
  const { clips, frames } = layout(videos)
  const [selection, select] = useState('')
  const [cursor, setCursor] = useState(0)
  const [sampleKey, setSampleKey] = useState('')
  const audition = (row: Source | null) => setSampleKey(row ? sourceKey(row) : '')
  const [preview, setPreview] = useState<{ id: string; project: EditProject } | null>(null)
  const [history, setHistory] = useState<EditProject[]>([])
  const [future, setFuture] = useState<EditProject[]>([])
  const [status, setStatus] = useState(workspace.projects.length ? '已保存' : '新工程')
  const [saveError, setSaveError] = useState('')
  const revision = useRef(0)
  const player = useRef<HTMLVideoElement>(null)
  const items = sources(workspace)
  const sample = items.find(r => sourceKey(r) === sampleKey && available(r))
  const selected = [...videos, ...audio].find(v => v.id === selection)
  const position = clips.find(c => c.segment.id === selection)
  const source = selected && items.find(r => (r.kind === 'video') === isVideo(selected) && r.id === selected.source)
  const issue = projectIssue(project, items)
  const rendered = preview?.project === project && !issue ? preview : null
  const current = [...clips].reverse().find(c => c.at <= cursor)
  const still = items.find(r => r.kind === 'video' && r.id === current?.segment.source && available(r))
  const limit = Math.max(frames, target ?? 0)
  const sourceTime = current && still
    ? (still.offset + current.segment.start + clamp(Math.round((cursor - current.at) * current.segment.speed),
      0, current.segment.end - current.segment.start - 1)) / fps : 0
  useEffect(() => {
    if (player.current && !rendered && !sampleKey) player.current.currentTime = sourceTime
  }, [sourceTime, rendered, sampleKey])
  const overflow = audio.some(a => !a.muted && (a.at >= frames || !a.loop && a.at + duration(a) > frames))

  function save(value: EditProject) {
    const seq = ++revision.current
    setStatus('保存中…')
    setSaveError('')
    api().call('saveProject', value).then(() => {
      if (revision.current === seq) setStatus('已保存')
    }).catch(error => {
      if (revision.current === seq) { setStatus('未保存'); setSaveError(String(error.message)) }
    })
  }
  function open(value: EditProject) {
    revision.current++
    setProject(value)
    setHistory([])
    setFuture([])
    setCursor(0)
    select('')
    audition(null)
    setPreview(null)
    setStatus('已保存')
    setSaveError('')
  }
  function commit(value: EditProject, next = selection) {
    setProject(value)
    select(next)
    audition(null)
    setCursor(Math.min(cursor, Math.max(layout(value.videos).frames, value.target ?? 0)))
    save(value)
  }
  const change: Change = (patch, next) => {
    setHistory([...history.slice(-79), project])
    setFuture([])
    commit({ ...project, ...patch }, next)
  }
  function undo() {
    if (!history.length) return
    setHistory(history.slice(0, -1))
    setFuture([project, ...future])
    commit(history[history.length - 1], '')
  }
  function redo() {
    if (!future.length) return
    setFuture(future.slice(1))
    setHistory([...history, project])
    commit(future[0], '')
  }
  function seek(frame: number) {
    const at = clamp(frame, 0, limit)
    audition(null)
    setCursor(at)
    if (player.current && rendered) player.current.currentTime = at / fps
  }
  function update(item: Edit, patch: Partial<VideoSegment & AudioSegment>) {
    if (isVideo(item)) change({ videos: videos.map(v => v.id === item.id ? { ...v, ...patch } : v) }, item.id)
    else change({ audio: audio.map(a => a.id === item.id ? { ...a, ...patch } : a) }, item.id)
  }
  const add: Add = (rows, at, lane) => {
    const next = { videos: [...videos], audio: [...audio] }
    const before = at == null ? -1 : clips.findIndex(c => c.at + c.length / 2 > at)
    let index = before < 0 ? videos.length : before
    let start = at ?? cursor
    let last = ''
    for (const row of rows) {
      const item = { id: uid(), source: row.id, start: 0, end: row.frames, speed: 1, muted: false, volume: 1 }
      last = item.id
      if (row.kind === 'video') {
        next.videos.splice(index++, 0, { ...item, linked: false, transition: 'cut', overlap: 6, caption: '', sticker: null })
      } else {
        const dest = lane ?? (row.kind === 'sound' ? 'source' : 'music')
        next.audio.push({ ...item, volume: dest === 'music' ? 0.3 : 1, at: start, lane: dest, fadeIn: 0, fadeOut: 0, loop: false })
        start += row.frames
      }
    }
    change(next, last)
    if (rows[0]?.kind === 'video') setCursor(layout(next.videos).clips.find(c => c.segment.id === last)?.at ?? 0)
  }
  function remove() {
    if (selected) change({ videos: videos.filter(v => v.id !== selection), audio: audio.filter(a => a.id !== selection) }, '')
  }
  function duplicate() {
    if (!selected) return
    const id = uid()
    if (isVideo(selected)) {
      const result = [...videos]
      result.splice(videos.indexOf(selected) + 1, 0, { ...selected, id })
      change({ videos: result }, id)
    } else change({ audio: [...audio, { ...selected, at: selected.at + duration(selected), id, detachedFrom: undefined }] }, id)
  }
  const from = selected && !isVideo(selected) ? selected.at : position?.at ?? 0
  const cut = selected ? selected.start + Math.round((cursor - from) * selected.speed) : 0
  const canCut = selected && cut > selected.start && cut < selected.end
  function split() {
    if (!canCut || !selected) return
    const id = uid()
    if (isVideo(selected)) {
      const result = [...videos]
      result.splice(videos.indexOf(selected), 1, { ...selected, end: cut }, { ...selected, id, start: cut, transition: 'cut' })
      change({ videos: result }, id)
    } else {
      const result = [...audio]
      result.splice(audio.indexOf(selected), 1, { ...selected, end: cut, fadeOut: 0, loop: false },
        { ...selected, id, at: cursor, start: cut, fadeIn: 0, detachedFrom: undefined })
      change({ audio: result }, id)
    }
  }
  function trim() {
    if (!target || target >= frames) return
    const index = clips.findIndex(c => c.at + c.length >= target)
    const result = videos.slice(0, index + 1)
    const last = result[index]
    const length = target - clips[index].at
    const span = Math.max(1, Math.round(length * last.speed))
    result[index] = { ...last, end: last.start + span, speed: span / length }
    change({ videos: result }, last.id)
  }
  function link(item: VideoSegment) {
    if (item.linked && !items.some(r => r.id === item.source && r.kind === 'sound' && available(r))) {
      update(item, { linked: false })
      return
    }
    const next = audio.filter(a => a.detachedFrom !== item.id)
    if (item.linked) next.push({ ...linkedAudio(item, from), id: uid(), detachedFrom: item.id })
    change({ videos: videos.map(v => v === item ? { ...v, linked: !v.linked } : v), audio: next })
  }
  function exportVideo() {
    void run('正在提交手动工程…', async () => {
      const directory = await api().chooseDirectory()
      return directory && api().call('exportProject', { project, directory })
    }, result => { if (result && result.status === 'queued') onCreated(result.jobId) })
  }
  useEffect(() => {
    if (!active) return
    const keyboard = (e: KeyboardEvent) => {
      if (document.querySelector('dialog[open]') || (e.target as Element).closest('input,select,textarea')) return
      const mod = e.ctrlKey || e.metaKey
      if (mod && e.code === 'KeyZ') e.shiftKey ? redo() : undo()
      else if (mod && e.code === 'KeyS') save(project)
      else if (mod && e.code === 'KeyD') duplicate()
      else if (e.key === 'Delete' || e.key === 'Backspace') remove()
      else if (e.code === 'KeyS') split()
      else if (e.code === 'ArrowRight' || e.code === 'ArrowLeft') seek(cursor + (e.code === 'ArrowRight' ? 1 : -1))
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', keyboard)
    return () => window.removeEventListener('keydown', keyboard)
  })
  const disabled = !!issue || !!busy || !workspace.media.ready || !project.name.trim()
  return <section className="page manual">
    <header className="page-heading"><div><h1>手动生成</h1><p>{videos.length} 个镜头 · {time(frames / fps, 2)} · {status}</p></div>
      <div className="actions">
        <select aria-label="切换工程" value={project.id} onChange={e => {
          const next = workspace.projects.find(p => p.id === e.target.value)
          if (next) open(next)
        }}>
          {!workspace.projects.some(p => p.id === project.id) && <option value={project.id}>{project.name}</option>}
          {workspace.projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <button className="button" onClick={() => { const p = newProject(workspace.projects.length + 1); open(p); save(p) }}><Plus size={15} /> 新建</button>
        <button className="button" onClick={() => save(project)}><Save size={15} /> 保存草稿</button>
        <button className="button" disabled={disabled} onClick={() => run('正在渲染时间线预览…', () => api().call('previewProject', project),
          value => { audition(null); setPreview({ id: value.id, project }); setCursor(0) })}>预览成片</button>
        <button className="button primary" disabled={disabled} onClick={exportVideo}><ArrowDownToLine size={15} /> 导出成片</button>
      </div>
    </header>
    {saveError && <ErrorNote text={saveError} />}
    <div className="studio">
      <Bin key={project.id} rows={items.filter(available)} project={project} add={add} audition={audition} onImport={onImport} />
      <div className="monitor">
        <header><span>{sample ? '素材试听与预览' : rendered ? '成片预览' : '时间线定位'}</span>
          {sample ? <button className="text-button" onClick={() => audition(null)}>返回时间线</button> : <span className="mono">1080 × 1920 · 30 fps</span>}</header>
        <div className="screen">
          {sample ? <SourcePlayer row={sample} autoplay /> : rendered ?
            <video controls playsInline key={rendered.id} ref={player} src={media('preview', rendered.id)}
              onTimeUpdate={e => setCursor(Math.round(e.currentTarget.currentTime * fps))} /> :
            still && current ? <video muted key={current.segment.id} ref={player} src={media('asset', still.asset.id)}
              style={{ objectFit: project.fit }} onLoadedMetadata={e => { e.currentTarget.currentTime = sourceTime }} /> : <div className="screen-empty"><Film size={30} /><span>{frames ? '镜头不可用' : '双击镜头或拖入视频轨道'}</span></div>}
        </div>
        <footer><span className="mono">{time(cursor / fps, 2)} / {time(frames / fps, 2)}</span>
          <span>{sample ? sample.title : issue ?? (rendered ? '预览已生成' : '点击预览成片查看音画效果')}</span></footer>
      </div>
      <aside className="panel adjustments">
        <h3>工程设置</h3>
        <input aria-label="工程名称" maxLength={100} value={project.name} onChange={e => change({ name: e.target.value })} />
        <div className="field-pair">
          <label>成片时长<select value={target === null ? 'free' : 'fixed'} onChange={e => change({ target: e.target.value === 'free' ? null : clamp(frames || 360, fps, 5400) })}>
            <option value="free">跟随画面</option><option value="fixed">固定秒数</option>
          </select></label>
          <label>画面适配<select value={project.fit} onChange={e => change({ fit: e.target.value as EditProject['fit'] })}>
            <option value="contain">等比补边</option><option value="cover">居中填充</option>
          </select></label>
        </div>
        {target != null && <div className="field-pair">
          <NumberField label="目标秒数" value={target} max={5400} min={fps} update={target => change({ target })} />
          {target < frames && <button className="text-button" onClick={trim}>裁至目标时长</button>}
        </div>}
        {overflow && <p className="subtle">超出画面的音频在导出时截断，空白处补静音。</p>}
        {selected ? <Properties item={selected} row={source} update={patch => update(selected, patch)} workspace={workspace}
          canLink={items.some(r => r.kind === 'sound' && r.id === selected.source && available(r))}
          link={() => { if (isVideo(selected)) link(selected) }} /> : <p className="subtle">选择时间线片段，编辑入点、出点、转场或音量。</p>}
      </aside>
    </div>
    <div className="panel montage">
      <header className="actions">
        <button className="icon-button" title="撤销" aria-label="撤销" disabled={!history.length} onClick={undo}><Undo2 size={17} /></button>
        <button className="icon-button" title="重做" aria-label="重做" disabled={!future.length} onClick={redo}><Redo2 size={17} /></button>
        <button className="text-button" disabled={!canCut} onClick={split}><Scissors size={15} /> 分割</button>
        <button className="text-button" disabled={!selected} onClick={duplicate}><Copy size={15} /> 复制</button>
        <button className="text-button" disabled={!selected} onClick={remove}><Trash2 size={15} /> 移除</button>
        <span className="subtle">{overflow ? '音频将按画面时长截断' : '拖动片段排序，拖动边缘修剪'}</span>
      </header>
      <Timeline {...{ project, items, selection, select, seek, cursor, add, change, update }} />
    </div>
  </section>
}

function NumberField({ label, value, min, max, update, scale = fps }: {
  label: string; value: number; min: number; max: number; update: (value: number) => void; scale?: number
}) {
  const [text, setText] = useState<string | null>(null)
  const display = Number((value / scale).toFixed(3))
  return <label>{label}<input type="number" step="any" min={min / scale} max={max / scale}
    value={text ?? display} onChange={e => setText(e.target.value)} onBlur={() => {
      if (text && Number.isFinite(Number(text))) {
        const next = clamp(scale === 1 ? Number(text) : Math.round(Number(text) * scale), min, max)
        if (next !== value) update(next)
      }
      setText(null)
    }} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }} /></label>
}

function Properties({ item, row, update, workspace, canLink, link }: {
  item: Edit; row?: Source; update: (patch: Partial<VideoSegment & AudioSegment>) => void
  workspace: Workspace; canLink: boolean; link: () => void
}) {
  const video = isVideo(item)
  return <>
    <h3>{row && available(row) ? row.title : '素材不可用'} · {time(duration(item) / fps, 2)}</h3>
    <div className="field-pair">
      <NumberField label="入点（秒）" min={0} max={item.end - 1} value={item.start} update={start => update({ start })} />
      <NumberField label="出点（秒）" min={item.start + 1} max={row?.frames ?? item.end} value={item.end} update={end => update({ end })} />
    </div>
    {video ? <>
      <div className="field-pair">
        <NumberField label="播放倍速" scale={1} value={item.speed} min={0.5} max={2} update={speed => update({ speed })} />
        <label>入场转场<select value={item.transition} onChange={e => update({ transition: e.target.value as VideoSegment['transition'] })}>
          <option value="cut">硬切</option><option value="fade">叠化</option><option value="push">推拉</option>
        </select></label>
      </div>
      {item.transition !== 'cut' && <NumberField label="转场秒数（按镜头长度限制）" min={1} max={90} value={item.overlap} update={overlap => update({ overlap })} />}
      {(canLink || item.linked) && <button className="button" onClick={link}>
        {item.linked ? <><Link2Off size={15} /> {canLink ? '分离原声' : '解除关联'}</> : <><Link2 size={15} /> 关联原声</>}</button>}
    </> : <>
      <div className="field-pair">
        <label>所在轨道<select value={item.lane} onChange={e => update({ lane: e.target.value as Lane })}>
          {Object.entries(lanes).map(([id, title]) => <option key={id} value={id}>{title}</option>)}
        </select></label>
        <NumberField label="开始（秒）" min={0} max={5400} value={item.at} update={at => update({ at })} />
        <NumberField label="淡入（秒）" min={0} max={5400} value={item.fadeIn} update={fadeIn => update({ fadeIn })} />
        <NumberField label="淡出（秒）" min={0} max={5400} value={item.fadeOut} update={fadeOut => update({ fadeOut })} />
      </div>
      <label className="check"><input type="checkbox" checked={item.loop} onChange={e => update({ loop: e.target.checked })} /> 循环至画面结束</label>
    </>}
    {(!video || item.linked) && <div className="field-pair">
      <NumberField label="音量（%）" scale={1} value={Math.round(item.volume * 100)} min={0} max={200} update={v => update({ volume: v / 100 })} />
      <label className="check"><input type="checkbox" checked={item.muted} onChange={e => update({ muted: e.target.checked })} /> 静音</label>
    </div>}
    {video && <>
      <label>镜头字幕<input value={item.caption} maxLength={280} onChange={e => update({ caption: e.target.value })} /></label>
      <label>贴纸<select value={item.sticker ?? ''} onChange={e => update({ sticker: e.target.value || null })}>
        <option value="">无</option>{workspace.assets.filter(a => a.kind === 'image' && !a.missing).map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
      </select></label>
    </>}
  </>
}

function Bin({ rows, project, add, audition, onImport }: {
  rows: Source[]; project: EditProject; add: Add; audition: (row: Source) => void; onImport: () => void
}) {
  const [video, setVideo] = useState(true)
  const [asset, setAsset] = useState('')
  const [lane, setLane] = useState<Lane>('music')
  const [chosen, check] = useState<string[]>([])
  const visible = rows.filter(row => video === (row.kind === 'video') && (!asset || row.asset.id === asset))
  const selected = visible.filter(row => chosen.includes(sourceKey(row)))
  function insert(items: Source[]) {
    add(items, undefined, lane)
    check([])
  }
  return <section className="panel edit-bin">
    <div className="actions">
      <div className="segmented">{['视频', '音频'].map((label, i) => <button key={label} aria-pressed={video === !i}
        onClick={() => { setVideo(!i); setAsset(''); check([]) }}>{label}</button>)}</div>
      <button className="text-button" disabled={!selected.length} onClick={() => insert(selected)}>添加所选 {selected.length || ''}</button>
    </div>
    <div className="actions">
      <select aria-label="来源" value={asset} onChange={e => { setAsset(e.target.value); check([]) }}>
        <option value="">全部来源</option>
        {[...new Map(rows.filter(r => video === (r.kind === 'video')).map(r => [r.asset.id, r.asset.name])).entries()].map(([id, title]) => <option key={id} value={id}>{title}</option>)}
      </select>
      {!video && <select aria-label="添加至音轨" value={lane} onChange={e => setLane(e.target.value as Lane)}>
        {Object.entries(lanes).map(([id, title]) => <option key={id} value={id}>{title}轨</option>)}
      </select>}
    </div>
    <div className="bin-list">
      {!visible.length && <Empty title={video ? '没有可用镜头' : '没有可用音频'}>
        <button className="button" onClick={onImport}>前往素材库</button></Empty>}
      {visible.map(row => {
        const id = sourceKey(row)
        const used = video ? project.videos.some(v => v.source === row.id) :
          project.audio.some(a => a.source === row.id) || project.videos.some(v => v.linked && v.source === row.id)
        return <div className="bin-item" key={id} draggable onDragStart={e => {
          e.dataTransfer.setData('material', JSON.stringify(chosen.includes(id) ? selected.map(sourceKey) : [id]))
        }}>
          <input type="checkbox" aria-label={'选择' + row.title} checked={chosen.includes(id)} onChange={e =>
            check(e.target.checked ? [...chosen, id] : chosen.filter(k => k !== id))} />
          <button className="bin-preview" onClick={() => audition(row)} onDoubleClick={() => insert([row])} title={row.asset.name}>
            <span>{video ? <img src={thumb(row)} draggable={false} alt="" loading="lazy" /> : <Waveform values={row.state?.waveform} />}</span>
            <div><strong>{row.title}{used && <span> · 已用</span>}</strong><small>{time(row.frames / fps, 2)} · {row.asset.name}</small></div>
          </button>
          <button className="icon-button" aria-label={'添加' + row.title} onClick={() => insert([row])}><Plus size={16} /></button>
        </div>
      })}
    </div>
  </section>
}

interface Bar {
  item: Edit
  at: number
  length: number
  lane: keyof typeof tracks
  linked?: boolean
}

function Timeline({ project, items, selection, select, cursor, seek, change, add, update }: {
  project: EditProject; items: Source[]; selection: string; select: (id: string) => void; cursor: number
  seek: (frame: number) => void; change: Change; add: Add; update: (item: Edit, patch: Partial<Edit>) => void
}) {
  const [zoom, setZoom] = useState(1)
  const [drag, setDrag] = useState<{ id: string; start: number; end: number; at?: number } | null>(null)
  const { frames, clips } = layout(project.videos)
  const scroll = useRef<HTMLDivElement>(null)
  const bars: Bar[] = []
  for (const { segment: item, at, length } of clips) {
    bars.push({ item, at, length, lane: 'video' })
    if (item.linked) bars.push({ item, at, length, lane: 'source', linked: true })
  }
  for (const item of project.audio) bars.push({ item, at: item.at, lane: item.lane,
    length: item.loop && item.at < frames ? frames - item.at : duration(item) })
  const span = Math.max(5 * fps, frames, project.target ?? 0, ...bars.map(b => b.at + b.length))
  const percent = (n: number) => n * 100 / span + '%'
  const ticks = Math.min(60, 6 * zoom)
  const dragOffset = useRef(0)
  const frame = (x: number) => {
    const rect = scroll.current!.getBoundingClientRect()
    return clamp(Math.round((x - rect.left) / rect.width * span), 0, span)
  }
  function drop(e: DragEvent, lane: keyof typeof tracks) {
    e.preventDefault()
    const at = frame(e.clientX)
    const data = e.dataTransfer.getData('material')
    if (data) {
      let keys: unknown
      try { keys = JSON.parse(data) } catch { return }
      if (!Array.isArray(keys)) return
      const rows = items.filter(r => (lane === 'video') === (r.kind === 'video') && available(r) && keys.includes(sourceKey(r)))
      if (rows.length) add(rows, at, lane === 'video' ? undefined : lane)
      return
    }
    const id = e.dataTransfer.getData('segment')
    if (lane === 'video') {
      const moving = project.videos.find(v => v.id === id)
      if (!moving) return
      const videos = clips.filter(c => c.segment !== moving)
      const index = videos.filter(c => c.at + c.length / 2 <= at).length
      videos.splice(index, 0, clips.find(c => c.segment === moving)!)
      change({ videos: videos.map(c => c.segment) }, id)
    } else {
      const moving = project.audio.find(a => a.id === id)
      if (moving) update(moving, { at: Math.max(0, at - dragOffset.current), lane })
    }
  }
  function trim(e: PointerEvent, item: Edit, side: 'start' | 'end', max: number) {
    e.stopPropagation()
    e.preventDefault()
    const x = e.clientX
    select(item.id)
    const patch = (clientX: number) => {
      const delta = Math.round((clientX - x) * span * item.speed / scroll.current!.getBoundingClientRect().width)
      const start = side === 'start' ? clamp(item.start + delta, 0, item.end - 1) : item.start
      const end = side === 'end' ? clamp(item.end + delta, start + 1, max) : item.end
      return { start, end, ...(!isVideo(item) ? { at: Math.max(0, item.at + Math.round((start - item.start) / item.speed)) } : {}) }
    }
    const paint = (event: globalThis.PointerEvent) => setDrag({ ...patch(event.clientX), id: item.id })
    const finish = (event: globalThis.PointerEvent) => {
      window.removeEventListener('pointermove', paint)
      setDrag(null)
      if (event.clientX !== x) update(item, patch(event.clientX))
    }
    window.addEventListener('pointermove', paint)
    window.addEventListener('pointerup', finish, { once: true })
  }
  function bar({ item, at, length, lane, linked }: Bar, level: number) {
    const source = items.find(r => r.id === item.source && (lane === 'video') === (r.kind === 'video'))
    const ok = source && available(source)
    const title = ok ? source.title : '素材不可用'
    const resize = drag?.id === item.id ? drag : null
    const size = resize ? duration({ ...item, ...resize }) : length
    const left = resize?.at ?? (resize ? at + Math.round((resize.start - item.start) / item.speed) : at)
    return <button key={item.id} className={'bar ' + lane + (ok ? '' : ' lost')} aria-pressed={selection === item.id}
      title={title + ' · ' + time(size / fps, 2) + (linked ? ' · 跟随画面' : '')}
      style={{ left: percent(left), width: percent(size), top: 3 + level * 35 }}
      draggable={!linked} onDragStart={e => {
        dragOffset.current = frame(e.clientX) - at
        e.dataTransfer.setData('segment', item.id)
      }} onClick={e => { e.stopPropagation(); select(item.id); seek(frame(e.clientX)) }}>
      {lane === 'video' && ok ? <img src={thumb(source)} alt="" draggable={false} /> : <Waveform values={source?.state?.waveform} />}
      <span>{linked && <Link2 size={12} />} {item.muted && lane !== 'video' ? '静音' : title}</span>
      {!linked && ok && (['start', 'end'] as const).map(side => <i key={side} className={side}
        draggable onDragStart={e => { e.preventDefault(); e.stopPropagation() }}
        onPointerDown={e => trim(e, item, side, source.frames)} onClick={e => e.stopPropagation()} />)}
    </button>
  }
  return <>
    <div className="zoom actions"><button className="icon-button" aria-label="缩小时间线" disabled={zoom === 1} onClick={() => setZoom(zoom / 2)}><Minus size={15} /></button>
      <span className="mono">{zoom}×</span><button className="icon-button" aria-label="放大时间线" disabled={zoom === 16} onClick={() => setZoom(zoom * 2)}><Plus size={15} /></button>
    </div>
    <div className="timeline-scroll">
      <div className="rails" ref={scroll} style={{ width: 'calc(' + zoom * 100 + '% - 70px)' }}>
        <div className="ruler" onPointerDown={e => {
          e.currentTarget.setPointerCapture(e.pointerId)
          seek(frame(e.clientX))
        }} onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) seek(frame(e.clientX)) }}>
          {Array.from({ length: ticks + 1 }, (_, i) => <span className="mono" key={i} style={{ left: percent(i * span / ticks) }}>{(i * span / ticks / fps).toFixed(1)}s</span>)}
        </div>
        {Object.entries(tracks).map(([key, title]) => {
          const lane = key as keyof typeof tracks
          const levels: number[] = []
          const segments = bars.filter(b => b.lane === lane).sort((a, b) => a.at - b.at).map(b => {
            const used = levels.findIndex((end, i) => (i > 0 || lane !== 'source') && end <= b.at)
            let level = lane === 'video' || b.linked ? 0 : used
            if (level === -1) level = Math.max(lane === 'source' && bars.some(bar => bar.linked) ? 1 : 0, levels.length)
            levels[level] = b.at + b.length
            return bar(b, level)
          })
          return <div key={key} className={'rail ' + key} style={{ minHeight: lane === 'video' ? 51 : Math.max(levels.length, 1) * 35 + 3 }}
            onDragOver={e => e.preventDefault()} onDrop={e => drop(e, lane)} onClick={e => { select(''); seek(frame(e.clientX)) }}>
            <strong>{title}</strong>{segments}
          </div>
        })}
        <div className="playhead" style={{ left: percent(cursor) }} />
        {project.target && <div className="target-line" style={{ left: percent(project.target) }} />}
      </div>
    </div>
  </>
}
