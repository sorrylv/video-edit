import { useCallback, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Aperture, CircleHelp, Clapperboard, DatabaseBackup, HardDrive, Layers3, ListVideo, LoaderCircle, Menu, Scissors, X } from 'lucide-react'
import type { Template, Workspace } from '../shared/model.js'
import { api, bridge, Dialog, ErrorNote, type Run } from './common.js'
import { Library } from './library.js'
import { LivePhotos } from './live-photos.js'
import { Manual } from './manual.js'
import { Templates } from './templates.js'
import { BatchDialog, Queue } from './queue.js'
import '@fontsource/ibm-plex-sans/latin-400.css'
import '@fontsource/ibm-plex-sans/latin-500.css'
import '@fontsource/ibm-plex-sans/latin-600.css'
import '@fontsource/ibm-plex-mono/latin-400.css'
import './styles.css'

type Page = 'library' | 'templates' | 'manual' | 'photos' | 'queue'
const menu = [
  { page: 'library', title: '素材库', Icon: Clapperboard },
  { page: 'templates', title: '模板编辑', Icon: Layers3 },
  { page: 'manual', title: '手动生成', Icon: Scissors },
  { page: 'photos', title: '实况照片', Icon: Aperture },
  { page: 'queue', title: '渲染队列', Icon: ListVideo },
] as const

const fallback: Workspace = { assets: [], tracks: [], shots: [], pools: [], templates: [], projects: [], jobs: [],
  livePhotoOutput: { projectId: '', directory: '', custom: false },
  media: { ready: false, message: '请在混剪工作台桌面窗口中使用媒体引擎' } }

function App() {
  const [workspace, setWorkspace] = useState<Workspace | null>(bridge ? null : fallback)
  const [page, setPage] = useState<Page>('library')
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [batch, setBatch] = useState<{ initial?: Template; seed?: string } | null>(null)
  const [job, setJob] = useState<string | null>(null)
  const [photos, setPhotos] = useState({ key: 0, ids: [] as string[] })
  const [drawer, setDrawer] = useState(false)
  const [help, setHelp] = useState(false)

  const refresh = useCallback(async () => { if (bridge) setWorkspace(await bridge.call('snapshot', null)) }, [])
  const report = (error: unknown) => setNotice((error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': Error:\s*/, ''))
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const off = bridge?.onChange(() => {
      timer ??= setTimeout(() => { timer = undefined; void refresh().catch(report) }, 110)
    })
    void refresh().catch(report)
    return () => { clearTimeout(timer); off?.() }
  }, [refresh])

  const run: Run = async (label, operation, after) => {
    setBusy(label)
    setNotice(null)
    try {
      const value = await operation()
      after?.(value)
      return value
    } catch (error) {
      report(error)
    } finally {
      setBusy(null)
      void refresh().catch(report)
    }
  }

  function navigate(destination: Page) {
    for (const player of document.querySelectorAll<HTMLMediaElement>('video, audio')) player.pause()
    setPage(destination)
    setDrawer(false)
  }
  const pending = workspace?.jobs.filter(row => row.status === 'queued' || row.status === 'running').length ?? 0
  const pageLabel = menu.find(item => item.page === page)?.title ?? '工作台'

  return <div className="shell">
    <header className="topbar">
      <button className="icon-button menu-toggle" aria-label="打开导航" onClick={() => setDrawer(!drawer)}><Menu size={21} /></button>
      <div className="top-location"><span>本地工作区</span><span className="separator">/</span><strong>{pageLabel}</strong></div>
      <div className="top-actions">
        <details className="menu backup-menu"><summary className="button"><DatabaseBackup size={15} /><span>配置备份</span></summary>
          <div><button onClick={() => run('正在备份配置…', async () => {
            const file = await api().chooseSave('backup', '混剪工作台配置')
            if (file) await api().call('backup', { path: file })
          })}>备份模板与素材池</button>
          <button onClick={() => run('正在恢复配置…', async () => {
            const file = await api().chooseOpen('backup')
            return file ? api().call('restore', { path: file }) : null
          }, result => {
            if (result) setNotice('已恢复 ' + result.templates + ' 个模板和 ' + result.pools + ' 个素材池' +
              (result.missing.length ? '。请补绑：' + result.missing.join('、') : '。'))
          })}>从文件恢复</button></div>
        </details>
        <button className="icon-button" title="操作指引" aria-label="操作指引" onClick={() => setHelp(true)}><CircleHelp size={18} /></button>
      </div>
    </header>
    {drawer && <button className="drawer-backdrop" aria-label="关闭导航" onClick={() => setDrawer(false)} />}
    <aside className={drawer ? 'sidebar open' : 'sidebar'}>
      <div className="wordmark"><span className="mark" aria-hidden="true"><i /><i /><i /></span><strong>混剪工作台</strong></div>
      <nav aria-label="工作区导航">{menu.map(({ page: destination, title, Icon }) =>
        <button key={destination} aria-current={page === destination ? 'page' : undefined} onClick={() => navigate(destination)}>
          <Icon size={18} strokeWidth={1.7} /><span>{title}</span>{destination === 'queue' && pending > 0 && <small>{pending}</small>}
        </button>)}</nav>
      <div className="shell-footer"><HardDrive size={16} /><span title={workspace?.media.version || workspace?.media.message}>
        {workspace?.media.ready ? '本地渲染就绪' : bridge ? '本地媒体引擎' : '桌面应用'}
      </span><i className={workspace?.media.ready ? 'status-light online' : 'status-light'} /></div>
    </aside>
    <main className="sheet">
      {(busy || notice || (bridge && workspace && !workspace.media.ready)) && <div className="alerts">
        {busy && <div className="working-note" role="status"><LoaderCircle size={17} className="spinner" />{busy}</div>}
        {notice && <div className="notice"><ErrorNote text={notice} /><button className="icon-button" onClick={() => setNotice(null)} aria-label="关闭提示"><X size={17} /></button></div>}
        {bridge && workspace && !workspace.media.ready && <ErrorNote text={workspace.media.message} />}
      </div>}
      {!workspace && <div className="startup"><LoaderCircle size={23} className="spinner" /><strong>正在打开工作区</strong><button className="button" onClick={() => void refresh().catch(report)}>重试</button></div>}
      {workspace && <>
        <div hidden={page !== 'library'}><Library workspace={workspace} run={run} busy={busy} onTemplate={() => navigate('templates')}
          onPhotos={ids => { setPhotos({ key: photos.key + 1, ids }); navigate('photos') }} /></div>
        <div hidden={page !== 'templates'}><Templates workspace={workspace} run={run} busy={busy}
          onLibrary={() => navigate('library')} onBatch={(initial, seed) => setBatch({ initial, seed })} /></div>
        <div hidden={page !== 'manual'}><Manual workspace={workspace} run={run} busy={busy} active={page === 'manual'}
          onCreated={id => { setJob(id); navigate('queue') }} onImport={() => navigate('library')} /></div>
        <LivePhotos key={photos.key} initial={photos.ids} workspace={workspace} run={run} busy={busy}
          active={page === 'photos'} onImport={() => navigate('library')} />
        <div hidden={page !== 'queue'}><Queue workspace={workspace} run={run} selected={job} select={setJob} onNew={() => setBatch({})} /></div>
      </>}
    </main>
    {batch && workspace && <BatchDialog workspace={workspace}
      initial={batch.initial} initialSeed={batch.seed} busy={busy} run={run} onClose={() => setBatch(null)} onCreated={id => {
        setBatch(null)
        setJob(id)
        navigate('queue')
      }} />}
    {help && <Dialog title="从素材到成片" onClose={() => setHelp(false)}>
      <ol className="help-steps">
        <li>在素材库导入视频。工作台会提取音轨并检测画面切点。</li>
        <li>在模板编辑的常用设置中选择画面、时长和声音。要逐段安排镜头，可在分镜与画布中选择按模板分镜。</li>
        <li>也可在手动生成中双击镜头，按顺序加入时间线。拖动左右边缘可修剪，分离原声后可单独移动音频。</li>
        <li>在实况照片中勾选拆分镜头，每个镜头生成一个本地 .livp 文件。可以更改保存目录。</li>
        <li>点击预览整条，想调整镜头组合可点换一版。批量生成会沿用当前组合编号，填写条数和导出目录即可。</li>
      </ol>
    </Dialog>}
  </div>
}

createRoot(document.getElementById('root')!).render(<App />)
