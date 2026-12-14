import { useEffect, useRef, useState, type DragEvent } from 'react'
import { ArrowUpRight, Clapperboard, FolderOpen, Import, Layers3, ListFilter, Plus, Search, SlidersHorizontal, X } from 'lucide-react'
import { MIN_LIVE_PHOTO_FRAMES, SOURCE_FPS, type Asset, type AssetKind, type ImportResult, type Pool, type PoolKind, type Shot, type Workspace } from '../shared/model.js'
import { api, Empty, MediaIcon, media, names, poolNames, time, type Run } from './common.js'
import { Materials, SplitStatus } from './materials.js'
import { LivePhotoDialog } from './live-photo.js'

type Filter = AssetKind | 'all'
const filters: [Filter, string][] = [['all', '全部'], ['video', '视频'], ['image', '图片'], ['audio', '音频']]

export function Library({ workspace, run, busy, onTemplate, onPhotos }: {
  workspace: Workspace; run: Run; busy: string | null; onTemplate: () => void; onPhotos: (ids: string[]) => void
}) {
  const [tab, setTab] = useState<'assets' | 'pools' | 'materials' | 'trash'>('assets')
  const [single, setSingle] = useState(false)
  const [source, setSource] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState('recent')
  const [selected, select] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)

  const asset = workspace.assets.find(entry => entry.id === selected)
  const usable = workspace.shots.filter(shot => !shot.video?.state && !shot.video?.excluded && shot.eligible && !workspace.assets.find(asset => asset.id === shot.assetId)?.missing).length
  const shown = workspace.assets.filter(entry => (filter === 'all' || entry.kind === filter) &&
    [entry.name, ...entry.tags].join(' ').toLowerCase().includes(query.trim().toLowerCase()))
  if (sort === 'usage') shown.sort((a,b) => (a.uses ?? 0) - (b.uses ?? 0) || a.name.localeCompare(b.name))
  const finish = (result: ImportResult) => {
    setTab('assets')
    setFilter('all')
    if (result.added[0] || result.existing[0]) select(result.added[0] ?? result.existing[0])
    if (result.errors.length) throw new Error('已导入 ' + result.added.length + ' 个文件\n' +
      result.errors.map(error => error.name + '：' + error.message).join('\n'))
  }
  const choose = () => run('正在分轨与分析素材…', async () => {
    const paths = await api().chooseFiles()
    if (paths.length) return api().call('import', { paths, single })
    return null
  }, result => { if (result) finish(result) })
  const drop = (event: DragEvent) => {
    event.preventDefault()
    setDragging(false)
    if (busy) return
    const files = Array.from(event.dataTransfer.files)
    if (files.length) void run('正在分轨与分析素材…', () => api().drop(files, single), finish)
  }

  return <section className="page" onDragOver={event => {
    if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); setDragging(true) }
  }} onDragLeave={event => {
    if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragging(false)
  }} onDrop={drop}>
    <header className="page-heading">
      <div><h1>素材库</h1><p>{workspace.assets.length} 个源素材<span className="separator">/</span>{usable} 个可用镜头<span className="separator">/</span>{workspace.tracks.filter(t => !t.state && !t.excluded).length} 条独立音轨</p></div>
      <div className="actions">
        <label className="check" title="每个视频作为一个镜头入库，跳过检测与落盘"><input type="checkbox" checked={single} onChange={event => setSingle(event.target.checked)} /> 已拆分，直接入库</label>
        <button className="button" onClick={onTemplate}>编辑模板 <ArrowUpRight size={15} /></button>
        <button className="button primary" disabled={!!busy || !workspace.media.ready} onClick={choose}><Import size={16} /> 导入素材</button>
      </div>
    </header>
    <div className="tabs">
      <button aria-pressed={tab === 'assets'} onClick={() => setTab('assets')}><Clapperboard size={15} /> 素材与镜头</button>
      <button aria-pressed={tab === 'materials'} onClick={() => { setSource(''); setTab('materials') }}>拆分素材</button>
      <button aria-pressed={tab === 'trash'} onClick={() => setTab('trash')}>回收站</button>
      <button aria-pressed={tab === 'pools'} onClick={() => setTab('pools')}><Layers3 size={15} /> 素材池</button>
    </div>
    {workspace.assets.filter(a => a.split?.status === 'writing').map(a => <div className="split-progress" key={a.id}>
      <span>{a.name} · 正在写入 {a.split!.done} / {a.split!.total}</span><progress value={a.split!.done} max={a.split!.total} /></div>)}
    {tab === 'materials' || tab === 'trash' ? <Materials key={tab} workspace={workspace} onPhotos={onPhotos} run={run} busy={busy} bin={tab === 'trash'} initial={tab === 'trash' ? '' : source} /> :
      tab === 'pools' ? <PoolManager workspace={workspace} run={run} /> :
      <div className="library-grid">
        <div className="panel library-panel">
          <header className="panel-header"><div><h2>全部素材</h2><span className="subtle">{shown.length} 项</span></div>
            <label className="select-icon"><ListFilter size={15} /><select value={sort} aria-label="素材排序" onChange={e => setSort(e.target.value)}><option value="recent">最近导入</option><option value="usage">优先看低频素材</option></select></label>
          </header>
          <div className="library-tools">
            <div className="segmented" aria-label="素材类型">{filters.map(([id, name]) =>
              <button key={id} aria-pressed={filter === id} onClick={() => setFilter(id)}>{name}</button>)}</div>
            <label className="search"><Search size={16} /><input value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索素材或标签" aria-label="搜索素材或标签" /></label>
          </div>
          {shown.length ? <div className="asset-grid">{shown.map(entry => {
            const shots = workspace.shots.filter(shot => shot.assetId === entry.id && shot.eligible && !shot.video?.state && !shot.video?.excluded).length
            return <button className="asset-card" key={entry.id} aria-pressed={entry.id === selected} onClick={() => select(entry.id)}>
              <div className="asset-thumb">
                {entry.thumbnail ? <img src={media('thumb', entry.id)} alt="" loading="lazy" /> : <MediaIcon kind={entry.kind} size={29} />}
                {entry.duration > 0 && <span className="duration-tag">{time(entry.duration, 0)}</span>}
              </div>
              <div className="asset-copy"><strong title={entry.name}>{entry.name}</strong><span>
                {entry.missing ? '需重新定位' : entry.kind === 'video' ? shots + ' 个镜头' : names[entry.kind]}
                <span className="separator">/</span>使用 {entry.uses ?? 0} 次
              </span></div>
            </button>
          })}</div> : <Empty title={workspace.assets.length ? '没有匹配的素材' : '拖入源素材，开始拆镜'} icon={<Clapperboard size={30} strokeWidth={1.4} />}>
            {workspace.assets.length ? <button className="button" onClick={() => { setQuery(''); setFilter('all') }}>清除筛选</button> :
              <><p>支持 MP4、MOV、JPG、PNG、MP3 与 WAV</p><button className="button" disabled={!!busy || !workspace.media.ready} onClick={choose}><FolderOpen size={16} /> 选择本地文件</button></>}
          </Empty>}
        </div>
        <aside className="panel inspector">
          {asset ? <Inspector onBrowse={() => { setSource(asset.id); setTab('materials') }} key={asset.id} asset={asset} workspace={workspace} run={run} busy={busy} /> :
            <><header className="panel-header"><h2>素材检查器</h2></header><div className="inspector-idle"><FilmWell /><p>选中素材后可预览画面、查看镜头和音轨。</p></div></>}
        </aside>
      </div>}
    {dragging && <div className="drop-overlay"><Import size={28} /><strong>松开鼠标导入素材</strong></div>}
  </section>
}

function FilmWell() {
  return <div className="film-well"><Clapperboard size={24} strokeWidth={1.35} /></div>
}

function Inspector({ asset, workspace, run, busy, onBrowse }: { onBrowse: () => void; asset: Asset; workspace: Workspace; run: Run; busy: string | null }) {
  const [tags, setTags] = useState(asset.tags.join('、'))
  const [minimum, setMinimum] = useState(asset.scan?.minimum ?? 0.5)
  const [threshold, setThreshold] = useState(asset.scan?.threshold ?? 10)
  const [chosen, setChosen] = useState<string | null>(null)
  const [livePhotoOpen, setLivePhotoOpen] = useState(false)
  const video = useRef<HTMLVideoElement>(null)
  const shots = workspace.shots.filter(shot => shot.assetId === asset.id)
  const shot = shots.find(row => row.id === chosen && !row.video?.state)
  const start = shot?.start
  const tracks = workspace.tracks.filter(track => track.assetId === asset.id && !track.state)
  useEffect(() => {
    if (video.current && start !== undefined) {
      video.current.pause()
      video.current.currentTime = start / SOURCE_FPS
    }
  }, [start])
  const playShot = (row: Shot) => setChosen(row.id)
  return <>
    <header className="panel-header"><h2>素材检查器</h2><MediaIcon kind={asset.kind} /></header>
    <div className="inspector-content">
      <div className="asset-title"><strong title={asset.name}>{asset.name}</strong><span className="subtle">{names[asset.kind]}
        {asset.width > 0 ? ' · ' + asset.width + ' × ' + asset.height : ''}
        {asset.duration > 0 ? ' · ' + time(asset.duration) : ''}</span></div>
      {asset.missing && <button className="button" onClick={() => void run('正在定位源文件…', async () => {
        const path = await api().chooseOpen('media')
        if (path) await api().call('relink', { id: asset.id, path })
      })}><FolderOpen size={15} /> 重新定位原文件</button>}
      {asset.kind === 'video' && <video ref={video} className="source-player" controls preload="metadata" playsInline src={media('asset', asset.id)}
        onPlay={() => { if (shot && video.current && (video.current.currentTime >= shot.end / SOURCE_FPS || video.current.currentTime < shot.start / SOURCE_FPS)) video.current.currentTime = shot.start / SOURCE_FPS }}
        onTimeUpdate={() => { if (shot && video.current && video.current.currentTime >= shot.end / SOURCE_FPS) video.current.pause() }} />}
      {asset.kind === 'image' && <img className="source-player" src={media('asset', asset.id)} alt={asset.name} />}
      {asset.kind === 'audio' && <audio className="audio-player" controls src={media('asset', asset.id)} />}
      <form className="tag-form" onSubmit={event => {
        event.preventDefault()
        void run('正在保存标签…', () => api().call('tags', { id: asset.id, tags: tags.split(/[,，、\n]/).map(tag => tag.trim()).filter(Boolean) }))
      }}>
        <label>标签<input value={tags} onChange={e => setTags(e.target.value)} placeholder="品类、卖点、口播" /></label>
        <button className="button" type="submit" disabled={!!busy}>保存</button>
      </form>
      {asset.kind === 'video' && <SplitStatus asset={asset} run={run} busy={busy} onBrowse={onBrowse} />}
      {asset.kind === 'video' && <div className="subpanel">
        <div className="subheading"><h3>镜头</h3><span>{shots.filter(row => row.eligible && !row.video?.excluded && !row.video?.state).length} 可用 / {shots.length} 段</span></div>
        {shots.length > 0 && <div className="shot-strip" aria-label="镜头时间轴">
          {shots.map((row, index) => <button key={row.id} disabled={!!row.video?.state} aria-pressed={row.id === chosen} className={row.eligible && !row.video?.state && !row.video?.excluded ? '' : 'excluded'}
            style={{ flexGrow: row.end - row.start }} title={'镜头 ' + (index + 1) + ' · ' + time((row.end-row.start)/SOURCE_FPS)}
            onClick={() => playShot(row)}>{index + 1}</button>)}</div>}
        {shot && <div className="shot-actions"><span className="mono">{time(shot.start / SOURCE_FPS)}–{time(shot.end / SOURCE_FPS)}</span>
          <button className="text-button" disabled={!!busy} onClick={() => void run('正在导出镜头…', async () => {
            const file = await api().chooseSave('shot', asset.name.replace(/\.[^.]+$/, '') + '-镜头-' + (shots.indexOf(shot) + 1))
            if (file) await api().call('exportShot', { id: shot.id, path: file })
          })}>另存 MP4 <ArrowUpRight size={14} /></button></div>}
        {workspace.media.livePhoto && shots.some(row => !row.video?.state && !row.video?.excluded && row.end - row.start >= MIN_LIVE_PHOTO_FRAMES) &&
          <button className="button" disabled={!!busy} onClick={() => { video.current?.pause(); setLivePhotoOpen(true) }}>导出实况照片</button>}
        <details className="settings">
          <summary><SlidersHorizontal size={15} /> 拆镜设置</summary>
          <form onSubmit={event => { event.preventDefault(); void run('正在重新检测镜头…', () => api().call('scan', { id: asset.id, threshold, minimum }), () => setChosen(null)) }}>
            <div className="field-pair">
              <label>切点阈值<input type="number" step="0.1" min="0.1" max="100" value={threshold} onChange={event => setThreshold(event.target.valueAsNumber)} /></label>
              <label>最短镜头（秒）<input type="number" step="0.1" min="0" max="15" value={minimum} onChange={event => setMinimum(event.target.valueAsNumber)} /></label>
            </div>
            <button className="button" type="submit" disabled={!!busy}>重新拆镜</button>
          </form>
        </details>
      </div>}
      {asset.kind !== 'image' && <div className="subpanel">
        <div className="subheading"><h3>分轨音频</h3><span>{tracks.length} 条</span></div>
        {tracks.length ? tracks.map(track => <div className="track" key={track.id}>
          <div><span>{track.name}{track.primary ? ' · 主轨' : ''}</span><button className="text-button" onClick={() => void run('正在定位音轨…', () => api().reveal('track', track.id))}>文件 <ArrowUpRight size={13} /></button></div>
          <audio className="audio-player" controls preload="none" src={media('track', track.id)} /></div>) : <p className="subtle">无源音轨</p>}
      </div>}
    </div>
    {livePhotoOpen && <LivePhotoDialog output={workspace.livePhotoOutput} asset={asset} shots={shots} initial={shot?.id} onClose={() => setLivePhotoOpen(false)} />}
  </>
}

function PoolManager({ workspace, run }: { workspace: Workspace; run: Run }) {
  const [pool, setPool] = useState<Pool | null>(null)
  const [value, setValue] = useState('')
  const [sorted, setSorted] = useState(false)
  const isText = pool?.kind === 'text' || pool?.kind === 'price'
  const assets = workspace.assets.filter(asset => pool?.kind === 'visual' ? asset.kind !== 'audio' :
    pool?.kind === 'sticker' ? asset.kind === 'image' : asset.kind === 'audio' && workspace.tracks.some(t => t.assetId === asset.id && t.primary && !t.state && !t.excluded))
  const options = [...assets.map(asset => ({ value: asset.id, label: asset.name, uses: asset.uses ?? 0 })),
    ...(pool?.kind === 'music' ? workspace.tracks.filter(track => !track.state && !track.excluded && workspace.assets.find(a => a.id === track.assetId)?.kind === 'video')
      .map(track => ({ value: track.id, label: (workspace.assets.find(asset => asset.id === track.assetId)?.name ?? '') + ' / ' + track.name, uses: 0 })) : [])]
  if (sorted) options.sort((a, b) => a.uses - b.uses)
  function add() {
    if (!pool || !value.trim() || pool.items.some(item => item.value === value.trim())) return
    setPool({ ...pool, items: [...pool.items, { value: value.trim(), weight: 1 }] })
    setValue('')
  }
  return <div className="library-grid pool-grid">
    <div className="panel">
      <header className="panel-header"><h2>素材池</h2><button className="button" onClick={() => { setPool({ id: '', name: '', kind: 'visual', items: [] }); setValue('') }}><Plus size={15} /> 新建</button></header>
      {workspace.pools.length ? <div className="pool-list">{workspace.pools.map(row =>
        <button key={row.id} aria-pressed={row.id === pool?.id} onClick={() => { setPool(row); setValue('') }}>
          <Layers3 size={18} /><span><strong>{row.name}</strong><small>{poolNames[row.kind]} · {row.items.length} 条</small></span>
        </button>)}</div> : <Empty title="还没有素材池"><p>为同一卖点集中管理可替换的镜头、文字或音乐。</p></Empty>}
    </div>
    <div className="panel">
      <header className="panel-header"><h2>{pool?.id ? '编辑素材池' : '素材池配置'}</h2></header>
      {pool ? <form className="panel-body pool-form" onSubmit={event => {
        event.preventDefault()
        void run('正在保存素材池…', () => api().call('savePool', pool), setPool)
      }}>
        <div className="field-pair">
          <label>名称<input required maxLength={100} value={pool.name} onChange={e => setPool({ ...pool, name: e.target.value })} placeholder="例如：产品特写" /></label>
          <label>类型<select value={pool.kind} disabled={!!pool.id} onChange={e => { setValue(''); setPool({ ...pool, kind: e.target.value as PoolKind, items: [] }) }}>
            {Object.entries(poolNames).map(([key, name]) => <option key={key} value={key}>{name}</option>)}</select></label>
        </div>
        <div className="inline-fields">
          {isText ? <input value={value} onChange={e => setValue(e.target.value)} aria-label="新条目" placeholder={pool.kind === 'price' ? '例如：39.90' : '输入可替换的文案'} /> :
            <select value={value} aria-label="可选素材" onChange={e => setValue(e.target.value)}><option value="">选择已导入的素材</option>
              {options.filter(item => !pool.items.some(entry => entry.value === item.value)).map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select>}
          <button type="button" className="button" disabled={!value} onClick={add}><Plus size={15} /> 添加</button>
        </div>
        {!isText && <label className="check"><input type="checkbox" checked={sorted} onChange={e => setSorted(e.target.checked)} /> 按使用频次排序</label>}
        <div className="pool-items">
          {pool.items.map((item, index) => <div key={item.value}>
            <span title={item.value}>{options.find(option => option.value === item.value)?.label ?? (isText ? item.value : '需重新绑定素材')}</span>
            <label>权重<input type="number" min="0.01" max="1000" step="any" value={item.weight} aria-label={'条目 ' + (index + 1) + ' 权重'} onChange={e =>
              setPool({ ...pool, items: pool.items.map(entry => entry.value === item.value ? { ...entry, weight: e.target.valueAsNumber } : entry) })} /></label>
            <button type="button" className="icon-button" aria-label="移除条目" onClick={() => setPool({ ...pool, items: pool.items.filter(entry => entry.value !== item.value) })}><X size={15} /></button>
          </div>)}
        </div>
        <button type="submit" className="button primary">保存素材池</button>
      </form> : <Empty title="选择或创建素材池" />}
    </div>
  </div>
}
