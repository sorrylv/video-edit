import { useRef, useState } from 'react'
import { Aperture, Download, Pause, Play, Search } from 'lucide-react'
import { centeredLivePhoto, SOURCE_FPS, type LivePhotoResult, type Workspace } from '../shared/model.js'
import { canMakeLivePhoto, sources, type Source } from '../shared/timeline.js'
import { api, Empty, ErrorNote, media, time, type Run } from './common.js'
import { changePhotoDirectory, PhotoDirectory } from './live-photo.js'
import { thumb } from './materials.js'

function PhotoPreview({ row }: { row: Source }) {
  const ref = useRef<HTMLVideoElement>(null)
  const [playing, setPlaying] = useState(false)
  const [error, setError] = useState(false)
  const range = centeredLivePhoto(row.frames)
  const cover = (row.offset + range.cover + 0.5) / SOURCE_FPS
  const end = (row.offset + range.end) / SOURCE_FPS

  function toggle() {
    const video = ref.current
    if (!video) return
    if (!video.paused) return video.pause()
    video.currentTime = (row.offset + range.start) / SOURCE_FPS
    void video.play().catch(() => setError(true))
  }

  function watchFrame() {
    const video = ref.current
    if (!video || video.paused) return
    if (video.currentTime >= end - 0.5 / SOURCE_FPS) video.pause()
    else video.requestVideoFrameCallback(watchFrame)
  }

  return <div className="photo-preview">
    <button className="photo-player" onClick={toggle} aria-label={playing ? '暂停预览' : '播放实况预览'}>
      <video ref={ref} className="source-player" src={media('asset', row.asset.id)} muted playsInline preload="auto"
        onLoadedMetadata={e => { e.currentTarget.currentTime = cover }}
        onPlay={() => { setPlaying(true); watchFrame() }}
        onPause={e => { setPlaying(false); e.currentTarget.currentTime = cover }} onError={() => setError(true)} />
      <span>{playing ? <Pause size={15} /> : <Play size={15} />}{((range.end - range.start) / SOURCE_FPS).toFixed(2)} 秒</span>
    </button>
    <div className="subtle">{row.asset.name} · {row.title}</div>
    {error && <ErrorNote text="暂时无法预览，请检查源文件或重新定位素材" />}
  </div>
}

export function LivePhotos({ workspace, active, busy, run, initial, onImport }: {
  workspace: Workspace; active: boolean; busy: string | null; run: Run; initial: string[]; onImport: () => void
}) {
  const [source, setSource] = useState('')
  const [query, setQuery] = useState('')
  const [focus, setFocus] = useState(initial[0])
  const [checked, setChecked] = useState(() => new Set(initial))
  const [result, setResult] = useState<LivePhotoResult | null>(null)
  if (!active) return null

  const { livePhotoOutput: output, livePhotoProgress: progress } = workspace
  const all = sources(workspace).filter(canMakeLivePhoto)
  const assets = new Map(all.map(row => [row.asset.id, row.asset]))
  const filter = assets.has(source) ? source : ''
  const text = query.trim().toLowerCase()
  const rows = all.filter(row => (!filter || row.asset.id === filter) &&
    [row.asset.name, row.title, ...row.asset.tags].some(value => value.toLowerCase().includes(text)))
  const selected = all.filter(row => checked.has(row.id))
  const hidden = selected.length - rows.filter(row => checked.has(row.id)).length
  const current = rows.find(row => row.id === focus) ?? rows[0]
  const disabled = !!busy || !!progress
  const supported = workspace.media.ready && workspace.media.livePhoto

  function select(items: Source[], invert: boolean) {
    const next = new Set(selected.map(row => row.id))
    for (const { id } of items) {
      if (invert && next.has(id)) next.delete(id)
      else next.add(id)
    }
    setChecked(next)
    if (items.length === 1) setFocus(items[0].id)
  }

  function generate() {
    setResult(null)
    void run('正在生成 ' + selected.length + ' 张实况照片…',
      () => api().call('generateLivePhotos', { shotIds: selected.map(row => row.id) }), setResult)
  }

  return <div className="page photos">
    <header className="page-heading">
      <div><h1>实况照片</h1><p>每个镜头生成一个静音 .livp 文件。超过 3 秒取中间 3 秒，短镜头保留全段，封面取中间帧。</p></div>
    </header>
    {workspace.media.ready && !supported && <ErrorNote text="此功能需要带实况照片导出组件的 macOS 版本" />}
    <div className="library-grid">
      <section className="panel library-panel">
        <div className="material-tools actions">
          <select aria-label="按源视频筛选" value={filter} onChange={e => setSource(e.target.value)}>
            <option value="">全部源视频</option>
            {Array.from(assets.values(), asset => <option key={asset.id} value={asset.id} title={asset.path}>{asset.name}</option>)}
          </select>
          <label className="search"><Search size={16} /><input type="search" value={query} onChange={e => setQuery(e.target.value)}
            placeholder="搜索文件名、镜头或标签" aria-label="搜索文件名、镜头或标签" /></label>
        </div>
        <div className="material-tools actions">
          <button className="text-button" disabled={disabled || !rows.length} onClick={() => select(rows, false)}>全选</button>
          <button className="text-button" disabled={disabled || !rows.length} onClick={() => select(rows, true)}>反选</button>
          <button className="text-button" disabled={disabled || !selected.length} onClick={() => setChecked(new Set())}>清空选择</button>
          <span className="subtle">当前 {rows.length} 个镜头 · 已选 {selected.length} 个{hidden > 0 && '（含筛选外 ' + hidden + ' 个）'}</span>
        </div>
        {rows.length ? <div className="asset-grid">{rows.map(row => <label className="part" key={row.id}>
          <input type="checkbox" aria-label={'选择 ' + row.asset.name + ' ' + row.title} checked={checked.has(row.id)}
            disabled={disabled} onChange={() => select([row], true)} />
          <span className="asset-card">
            <span className="asset-thumb"><img src={thumb(row)} alt="" loading="lazy" />
              <span className="duration-tag">{time(row.frames / SOURCE_FPS, 2)}</span></span>
            <span className="asset-copy"><strong>{row.title}</strong><span title={row.asset.path}>{row.asset.name}</span></span>
          </span>
        </label>)}</div> : <Empty icon={<Aperture size={27} />} title={all.length ? '没有匹配的镜头' : '暂无可用的视频镜头'}>
          {all.length ? <button className="button" onClick={() => { setQuery(''); setSource('') }}>清除筛选</button> :
            <><p>在素材库导入视频，拆分后即可选择镜头。</p><button className="button" onClick={onImport}>前往素材库</button></>}
        </Empty>}
      </section>
      <aside className="panel inspector">
        {current && <><header className="panel-header"><h2>实况预览</h2><span className="subtle">静音 · 原比例</span></header>
          <PhotoPreview key={current.id} row={current} /></>}
        <div className="inspector-content">
          {workspace.projects.length > 0 && <label>保存到工程<select disabled={disabled} value={output.projectId} onChange={e => {
            const projectId = e.target.value
            void run('正在切换保存目录…', () => api().call('setLivePhotoOutput', { projectId }), () => setResult(null))
          }}>
            <option value="">本地工作区</option>
            {workspace.projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
          </select></label>}
          <PhotoDirectory output={output} disabled={disabled}
            change={reset => run('正在设置保存目录…', () => changePhotoDirectory(output.projectId, reset), next => { if (next) setResult(null) })}
            open={() => run('正在打开目录…', () => api().reveal('livePhotos', 'current'))} />
          <button className="button primary" disabled={disabled || !selected.length || !supported} onClick={generate}>
            <Download size={16} />生成实况照片{selected.length > 0 && '（' + selected.length + ' 张）'}
          </button>
          {progress ? <div role="status" className="subtle">
            已处理 {progress.exported + progress.failed} / {progress.total} 张 · 成功 {progress.exported} 张 · 失败 {progress.failed} 张
            <progress max={progress.total} value={progress.exported + progress.failed} />
          </div> : result && (!result.directory || result.directory === output.directory) && <div className="photo-result" role="status">
            <strong>生成完成 · 成功 {result.exported} 张 · 失败 {result.errors.length} 张</strong>
            {result.errors.map(({ name, message }, i) => <ErrorNote key={i} text={name + ' · ' + message} />)}
          </div>}
        </div>
      </aside>
    </div>
  </div>
}
