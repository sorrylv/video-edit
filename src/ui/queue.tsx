import { useState } from 'react'
import { ArrowUpRight, Clapperboard, FileJson, FolderOpen, ListVideo, Pause, Play, Plus, RotateCw, Square } from 'lucide-react'
import { resolveMusicPool, type JobAction, type JobCreation, type JobStatus, type JobView, type RenderItem, type Template, type Workspace } from '../shared/model.js'
import { api, Dialog, Empty, ErrorNote, media, shortDate, type Run } from './common.js'

const batchStates: Record<JobStatus, string> = {
  queued: '待开始', running: '渲染中', pausing: '暂停中', paused: '已暂停',
  done: '已完成', partial: '部分完成', canceled: '已取消',
}
const itemStates: Record<RenderItem['status'], string> = {
  queued: '排队', rendering: '渲染', checking: '校验', publishing: '导出',
  done: '完成', failed: '失败', canceled: '已取消',
}
const pad = (n: number) => String(n).padStart(3, '0')

export function Queue({ workspace, selected, select, run, onNew }: {
  workspace: Workspace; selected: string | null; select: (id: string) => void; run: Run; onNew: () => void
}) {
  const job = workspace.jobs.find(batch => batch.id === selected) ?? workspace.jobs[0]
  const [review, setReview] = useState<RenderItem | null>(null)
  const active = workspace.jobs.filter(batch => ['running','queued','pausing','paused'].includes(batch.status)).length
  const onAction = (action: JobAction) => job
    ? run('正在更新批次…', () => api().call('jobAction', { id: job.id, action })) : undefined
  return <section className="page">
    <header className="page-heading">
      <div><h1>渲染队列</h1><p>{workspace.jobs.length} 个批次<span className="separator">/</span>{active} 个待处理或运行中</p></div>
      <button className="button primary" disabled={!workspace.media.ready} onClick={onNew}><Plus size={17} /> 新建批次</button>
    </header>
    <div className="queue-grid">
      <div className="panel batch-panel">
        <header className="panel-header"><h2>批次</h2><ListVideo size={18} /></header>
        {workspace.jobs.length ? <div className="batch-list">{workspace.jobs.map(batch => <button key={batch.id} onClick={() => select(batch.id)} aria-pressed={batch.id === job.id}>
          <div><strong>{batch.templateName}</strong><span className={'state state-' + batch.status}>{batchStates[batch.status]}</span></div>
          <progress aria-label="批次完成进度" max={batch.target} value={batch.items.filter(item => item.status === 'done').length} />
          <div className="subtle"><span>{shortDate(batch.createdAt)}</span><span className="mono">{batch.items.filter(item => item.status === 'done').length} / {batch.target}</span></div>
        </button>)}</div> : <Empty title="还没有批次" icon={<ListVideo size={28} strokeWidth={1.4} />}><p>选一个已保存的模板开始生成。</p></Empty>}
      </div>
      <div className="panel job-panel">
        <header className="panel-header"><div><h2>{job?.templateName ?? '批次明细'}</h2>{job && <span className="subtle">模板 v{job.version} · {job.profile.width} × {job.profile.height}</span>}</div>
          {job && <button className="button" onClick={() => run('正在打开导出目录…', () => api().reveal('job', job.id))}><FolderOpen size={16} /> 目录</button>}
        </header>
        {job ? <>
          <BatchSummary job={job} />
          {job.planningNote && <div className="panel-body planning-note">{job.planningNote}</div>}
          {job.manifestError && <ErrorNote text={'导出清单未更新，请检查目录权限或磁盘空间后重建。' + job.manifestError} />}
          <div className="job-controls">
            {['queued','running'].includes(job.status) && <button className="button" onClick={() => onAction('pause')}><Pause size={15} /> 暂停</button>}
            {['paused','pausing'].includes(job.status) && <button className="button" onClick={() => onAction('resume')}><Play size={15} /> 恢复</button>}
            {['queued','running','paused','pausing'].includes(job.status) && <button className="button" onClick={() => onAction('cancel')}><Square size={14} /> 取消</button>}
            {job.items.some(item => item.status === 'failed' || item.status === 'canceled') && <button className="button" onClick={() => onAction('retry')}><RotateCw size={14} /> 重试未完成</button>}
            {job.manifestError && <button className="button" onClick={() => onAction('manifest')}><RotateCw size={14} /> 重建清单</button>}
            {job.manifest && <button className="button" onClick={() => run('正在定位导出清单…', () => api().reveal('manifest', job.id))}><FileJson size={15} /> 导出清单</button>}
          </div>
          <div className="item-table"><table><thead><tr><th scope="col">成片</th><th scope="col">状态</th><th scope="col" className="num">尝试</th><th scope="col" className="num">耗时</th><th scope="col"><span className="sr-only">查看</span></th></tr></thead>
            <tbody>{job.items.map(item => <tr key={item.id}>
              <td><div className="item-name">{item.cover ? <img src={media('cover', item.id)} alt="" /> : <Clapperboard size={17} />}<span>成片 {pad(item.ordinal)}</span></div></td>
              <td><span className={'state state-' + item.status}>{itemStates[item.status]}</span>
                {item.status === 'rendering' && <span className="mono item-progress">{Math.round(item.progress * 100)}%</span>}</td>
              <td className="num">{item.attempts}</td><td className="num">{item.seconds ? item.seconds.toFixed(1) + ' s' : '—'}</td>
              <td>{item.video || item.error ? <button className="text-button" onClick={() => setReview(item)}>{item.video ? '预览' : '详情'} <ArrowUpRight size={13} /></button> : null}</td>
            </tr>)}</tbody>
          </table></div>
        </> : <Empty title="任务状态和成片会显示在这里" />}
      </div>
    </div>
    {review && <Dialog title={'成片 ' + pad(review.ordinal)} onClose={() => setReview(null)}>
      {review.error && <ErrorNote text={review.error} />}
      {review.video && <><video className="result-player" src={media('video', review.id)} controls playsInline />
        <div className="dialog-actions"><button className="button" onClick={() => run('正在定位视频…', () => api().reveal('video', review.id))}><FolderOpen size={15} /> 定位文件</button></div></>}
    </Dialog>}
  </section>
}

function BatchSummary({ job }: { job: JobView }) {
  const completed = job.items.filter(item => item.status === 'done').length
  const errors = job.items.filter(item => item.status === 'failed').length
  const queued = job.items.filter(item => item.status === 'queued').length
  const eta = job.eta == null ? '—' : job.eta < 60 ? Math.max(1, Math.ceil(job.eta)) + ' 秒' : Math.ceil(job.eta / 60) + ' 分钟'
  return <div className="job-stats">
    <div><strong className="mono">{completed}<small> / {job.target}</small></strong><span>已导出</span></div>
    <div><strong className="mono">{queued}</strong><span>排队</span></div>
    <div><strong className={errors ? 'mono negative' : 'mono'}>{errors}</strong><span>失败</span></div>
    <div><strong className="mono eta">{eta}</strong><span>预计剩余</span></div>
  </div>
}

export function BatchDialog({ workspace, initial, initialSeed, busy, run, onClose, onCreated }: {
  workspace: Workspace; initial?: Template; initialSeed?: string; busy: string | null; run: Run; onClose: () => void; onCreated: (id: string) => void
}) {
  const templates = initial ? [initial, ...workspace.templates.filter(value => value.id !== initial.id)] : workspace.templates
  const [template, select] = useState(initial?.id ?? templates[0]?.id ?? '')
  const [seed, setSeed] = useState(initialSeed ?? '42')
  const [duration, setDuration] = useState<{ target: number; tolerance: number }>()
  const [count, setCount] = useState(10)
  const [concurrency, setConcurrency] = useState(2)
  const [directory, setDirectory] = useState('')
  const [shortage, setShortage] = useState<Extract<JobCreation, { status: 'shortage' }> | null>(null)
  const chosen = templates.find(value => value.id === template)
  const musicIssue = chosen && resolveMusicPool(chosen.audio, workspace)?.issue
  const submitted = (value: JobCreation) => {
    if (value.status === 'queued') onCreated(value.jobId)
    else setShortage(value)
  }
  const options = <div className="batch-options">
    <div className="field-pair">
      <label>渲染并发<input type="number" required min="1" max="8" step="1" value={concurrency} onChange={e => { setConcurrency(Number(e.target.value)); setShortage(null) }} /></label>
      <label>随机种子<input required maxLength={100} pattern=".*\S.*" value={seed} onChange={e => { setSeed(e.target.value); setShortage(null) }} /></label>
    </div>
    {chosen && <label className="check"><input type="checkbox" checked={!!duration} onChange={e => {
      setDuration(e.target.checked ? { target: Math.max(chosen.profile.minimum, Math.min(chosen.profile.maximum, chosen.target)), tolerance: chosen.tolerance ?? 0 } : undefined)
      setShortage(null)
    }} /> 仅本批次自定义时长</label>}
    {duration && <div className="field-pair">
      <label>目标秒数<input type="number" required min={chosen?.profile.minimum ?? 1} max={chosen?.profile.maximum ?? 180} step="0.1"
        value={duration.target || ''} onChange={e => { setDuration({ ...duration, target: Number(e.target.value) }); setShortage(null) }} /></label>
      <label>允许浮动 ± 秒<input type="number" required min={0} max={180} step="0.1"
        value={duration.tolerance} onChange={e => { setDuration({ ...duration, tolerance: Number(e.target.value) }); setShortage(null) }} /></label>
    </div>}
  </div>
  const timing = duration ?? (chosen?.length === 'custom' ? chosen : null)
  return <Dialog title="新建渲染批次" onClose={onClose}>
    <form className="batch-form" onSubmit={event => {
      event.preventDefault()
      if (!chosen || musicIssue) return
      setShortage(null)
      void run('正在检查并编排批次…', () => api().call('newJob', {
        templateId: chosen.id, version: chosen.version, seed, count, concurrency, directory, duration,
      }), submitted)
    }}>
      <label>模板版本<select value={template} onChange={event => { select(event.target.value); setShortage(null); setDuration(undefined) }}>
        {templates.map(item => <option key={item.id} value={item.id}>{item.name} · v{item.version}</option>)}
      </select></label>
      {timing && <p className="subtle">{duration ? '仅本批次' : '目标'} {timing.target} 秒 · {timing.tolerance ? '允许浮动 ±' + timing.tolerance + ' 秒' : '严格时长'}</p>}
      {musicIssue && <ErrorNote text={musicIssue} />}
      <label>目标条数<input type="number" required min="1" max="1000" step="1" value={count} onChange={e => { setCount(Number(e.target.value)); setShortage(null) }} /></label>
      {count > 1 && chosen?.mode === 'auto' && chosen.rules.favorUnused &&
        <p className="subtle">同批优先选用不同镜头，素材不足时轮换复用。</p>}
      <label>导出目录<div className="inline-fields"><input readOnly value={directory} placeholder="选择本地文件夹" />
        <button type="button" className="button" onClick={() => run('正在选择导出目录…', () => api().chooseDirectory(), path => {
          if (path) { setDirectory(path); setShortage(null) }
        })}><FolderOpen size={15} /> 选择</button></div></label>
      {initial ? <details className="settings" onInvalid={event => { event.currentTarget.open = true }}>
        <summary>更多设置</summary>{options}
      </details> : options}
      {!musicIssue && shortage && <ErrorNote text={shortage.message} />}
      <div className="dialog-actions">
        <button type="button" className="button" onClick={onClose}>关闭</button>
        {shortage?.draftId ? <button type="button" className="button" onClick={() => run('正在保存已规划的批次…',
          () => api().call('confirmJob', { id: shortage.draftId! }), submitted)}>仅生成 {shortage.planned} 条</button> : null}
        <button type="submit" className="button primary" disabled={!directory || !chosen || !!busy || !!musicIssue}><Play size={15} /> {shortage ? '重新规划' : '开始生成'}</button>
      </div>
    </form>
  </Dialog>
}
