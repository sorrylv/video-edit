import { useRef, useState, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, Check as Done, Copy, Film, GripVertical, History, Import, Music2, Pencil, Play, Plus, Save, Send, Shuffle, SlidersHorizontal, X } from 'lucide-react'
import { defaultSlot, defaultTemplate, fpsValue, rateFor, resolveMusicPool, SOURCE_FPS, type Preview, type ProfileKind, type Slot, type Template, type Workspace } from '../shared/model.js'
import { api, Empty, ErrorNote, media, PoolSelect, time, type Run } from './common.js'

const sounds = { mute: '静音', source: '保留原声', music: '仅音乐', mix: '原声和音乐' } as const
const durations = [10, 15, 30, 60]
type Tab = 'quick' | 'timeline' | 'packaging' | 'variation'

export function Templates({ workspace, run, busy, onBatch, onLibrary }: {
  workspace: Workspace; run: Run; busy: string | null; onLibrary: () => void; onBatch: (template: Template, seed: string) => void
}) {
  const [draft, setDraft] = useState(() => workspace.templates[0] ?? defaultTemplate(crypto.randomUUID()))
  const [baseline, setBaseline] = useState<Template | null>(workspace.templates[0] ?? null)
  const [activeSlot, setActiveSlot] = useState<string | null>(null)
  const [tab, setTab] = useState<Tab>('quick')
  const [renaming, setRenaming] = useState(false)
  const menu = useRef<HTMLDetailsElement>(null)
  const [seed, setSeed] = useState('42')
  const [versions, setVersions] = useState<Template[]>([])
  const [preview, setPreview] = useState<(Preview & { slot: string | null; key: string; repeated: boolean }) | null>(null)
  const previewVideo = useRef<HTMLVideoElement>(null)
  const template = workspace.templates.find(template => template.id === draft.id)
  const dirty = JSON.stringify(baseline) !== JSON.stringify(draft)
  const previewKey = (value: string, settings = draft) => JSON.stringify([{ ...settings, name: '', version: 0 }, value, workspace.pools,
    workspace.assets.map(a => [a.id, a.missing, a.tags, a.uses]),
    workspace.shots.map(s => [s.id, s.eligible, s.video?.excluded, s.video?.state, s.sound?.excluded, s.sound?.state]),
    workspace.tracks.map(t => [t.id, t.state, t.excluded])])
  const current = !!preview && preview.key === previewKey(seed)
  const resolved = current && !preview.slot ? preview : null
  const music = resolveMusicPool(draft.audio, workspace)
  const invalidSeed = !seed.trim() || seed.trim().length > 100

  const patch = (values: Partial<Template>) => setDraft(current => ({ ...current, ...values }))
  const pick = (value: Template) => {
    setDraft(value)
    setBaseline(value.version ? value : null)
    setActiveSlot(value.slots[0]?.id ?? null)
    setPreview(null)
    setRenaming(!value.version)
    setVersions([])
  }
  const saved = (value: Template) => {
    if (current) setPreview({ ...preview, key: previewKey(seed, value) })
    setDraft(value)
    setBaseline(value)
    setRenaming(false)
    setVersions([])
  }
  const save = () => run('正在保存模板版本…', () => api().call('saveTemplate', draft), saved)
  const create = () => pick({ ...defaultTemplate(crypto.randomUUID(), '新建混剪模板'), length: 'custom' })
  const copy = () => pick({ ...draft, id: crypto.randomUUID(), version: 0, name: draft.name + ' 副本' })
  const importFromFile = () => run('正在导入模板…', async () => {
    const location = await api().chooseOpen('template')
    return location ? api().call('importTemplate', { path: location }) : null
  }, result => {
    if (result) {
      pick(result.template)
      if (result.missing.length) throw new Error('模板已导入。请补绑素材：' + result.missing.join('、'))
    }
  })
  const exportFile = () => run('正在导出模板…', async () => {
    const location = await api().chooseSave('template', template?.name ?? draft.name)
    if (location) await api().call('exportTemplate', { id: draft.id, version: draft.version, path: location })
  })
  const addSlot = () => {
    const slot = defaultSlot(crypto.randomUUID(), '分镜 ' + (draft.slots.length + 1))
    patch({ mode: 'slots', slots: [...draft.slots, slot] })
    setActiveSlot(slot.id)
  }
  const updateSlot = (id: string, values: Partial<Slot>) => {
    setDraft(current => ({ ...current, slots: current.slots.map(slot => slot.id === id ? { ...slot, ...values } : slot) }))
  }
  const moveSlot = (from: number, to: number) => {
    if (from < 0 || to < 0 || to >= draft.slots.length || from === to) return
    const values = [...draft.slots]
    const [slot] = values.splice(from, 1)
    values.splice(to, 0, slot)
    patch({ slots: values })
  }
  const selected = draft.slots.find(slot => slot.id === activeSlot) ?? draft.slots[0]
  const custom = draft.length === 'custom'
  const { kind, width, height, fps } = draft.profile
  const outputFps = kind === 'custom' ? fps : fps === 25 ? 25 : 30
  const frameStyle = kind === 'custom' && width > 0 && height > 0
    ? { aspectRatio: width + ' / ' + height, width: 'min(100%, ' + 38 * width / height + 'vh)' } : undefined
  const min = kind === 'custom' ? draft.profile.minimum : kind === 'xiaohongshu' ? 15 : 1
  const max = kind === 'custom' ? draft.profile.maximum : 180
  const lower = Math.max(min, draft.length === 'short' ? 10 : draft.length === 'general' ? 15 : draft.target - (draft.tolerance ?? 0))
  const upper = Math.min(max, draft.length === 'short' ? 15 : draft.length === 'general' ? 60 : draft.target + (draft.tolerance ?? 0))
  const shownTarget = custom ? draft.target : Math.min(upper, Math.max(lower, draft.target))
  const invalidDuration = lower > upper || shownTarget < min || shownTarget > max
  const renderDisabled = !!busy || !workspace.media.ready || !!music?.issue || invalidSeed || invalidDuration || !draft.name.trim()
  const fixed = custom && !draft.tolerance
  const setSeconds = (target: number) => patch({ length: 'custom', target, tolerance: 0 })
  const pool = workspace.pools.find(p => p.id === draft.poolId && p.kind === 'visual')
  const assets = workspace.assets.filter(a => !a.missing && (!draft.poolId || pool?.items.some(i => i.value === a.id)))
  const usable = new Set(assets.map(a => a.id))
  const images = assets.filter(a => a.kind === 'image')
  const shots = workspace.shots.filter(s => usable.has(s.assetId) && s.eligible && !s.video?.excluded && !s.video?.state)
  const available = shots.reduce((total, shot) => total + shot.end - shot.start, 0) / SOURCE_FPS
  // 每个镜头单独取整，换帧率后不能直接累加原速秒数。
  const rate = fpsValue(rateFor(outputFps))
  const capacity = shots.reduce((sum, shot) => sum + Math.floor((shot.end - shot.start) / SOURCE_FPS * rate + 1e-8), 0)
  const required = custom ? Math.round(lower * rate) : Math.ceil(lower * rate - 1e-8)
  const shortage = draft.mode === 'auto' && !images.length && !draft.rules.speed && shots.length > 0 && capacity < required
  const suggested = Math.floor(capacity * 10 / rate + 1e-8) / 10
  const source = shots[0]
  const poster = source ? (source.thumbnail ? media('shotthumb', source.id) : media('thumb', source.assetId))
    : images[0] ? media('thumb', images[0].id) : null
  const requestPreview = (slot: Slot | null, nextSeed = seed) => run('正在渲染预览…',
    () => api().call('renderPreview', { template: draft, seed: nextSeed, slot: slot?.id ?? null }),
    result => {
      setSeed(nextSeed)
      setPreview({ ...result, slot: slot?.name ?? null, key: previewKey(nextSeed),
        repeated: nextSeed !== seed && result.id === preview?.id })
    })
  const seek = (at: number, fps: number) => { if (previewVideo.current) previewVideo.current.currentTime = at / fps }
  const openBatch = () => {
    if (!dirty && draft.version) onBatch(draft, seed)
    else void run('正在保存用于渲染的版本…', () => api().call('saveTemplate', draft), value => { saved(value); onBatch(value, seed) })
  }

  return <section className="page builder">
    <header className="page-heading">
      <div className="builder-toolbar">
        <h1>模板编辑</h1>
        <div className="template-picker">
          {renaming ? <input autoFocus aria-label="模板名称" maxLength={100} value={draft.name}
            onFocus={event => event.currentTarget.select()} onChange={event => patch({ name: event.target.value })}
            onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing && draft.name.trim()) setRenaming(false) }} /> :
            <select aria-label="选择模板" disabled={!!busy} value={template ? draft.id : ''} onChange={event => {
              const chosen = workspace.templates.find(item => item.id === event.target.value)
              if (chosen) pick(chosen)
            }}>
              {!template && <option value="" disabled>{draft.name} · 新模板</option>}
              {workspace.templates.map(item => {
                const value = item.id === draft.id ? draft : item
                return <option key={item.id} value={item.id}>{value.name} · v{value.version}</option>
              })}
            </select>}
          <button className="icon-button" disabled={!!busy || (renaming && !draft.name.trim())}
            aria-label={renaming ? '完成命名' : '重命名模板'} title={renaming ? '完成命名' : '重命名模板'}
            onClick={() => setRenaming(!renaming)}>{renaming ? <Done size={16} /> : <Pencil size={15} />}</button>
        </div>
        {dirty && <span className="subtle">待保存</span>}
      </div>
      <div className="actions">
        <details className="menu" ref={menu} onBlur={event => {
          if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false
        }}><summary className="button">更多</summary><div onClick={() => { if (menu.current) menu.current.open = false }}>
          <button onClick={create}><Plus size={16} /> 新建模板</button>
          <button onClick={copy}><Copy size={16} /> 复制当前模板</button>
          <button onClick={importFromFile}><Import size={16} /> 导入模板</button>
          <button disabled={!draft.version} onClick={exportFile}><ArrowDown size={16} /> 导出已保存版本</button>
          <button disabled={!draft.version} onClick={() => void run('正在读取版本…', () => api().call('versions', { id: draft.id }), setVersions)}><History size={16} /> 历史版本</button>
        </div></details>
        <button className="button" disabled={!!busy || !dirty || !draft.name.trim()} onClick={save}><Save size={16} /> 保存版本</button>
        {music?.issue && tab !== 'packaging' ?
          <button className="button primary" onClick={() => setTab('packaging')}><Music2 size={16} /> 配置背景音乐</button> :
          <button className="button primary" disabled={renderDisabled} onClick={openBatch}><Send size={16} /> {dirty ? '保存并批量生成' : '批量生成'}</button>}
      </div>
    </header>
    {!!versions.length && <label className="version-select">历史版本<select value="" onChange={event => {
      const version = versions.find(item => item.version === Number(event.target.value))
      if (version) pick(version)
    }}><option value="">选择查看</option>{versions.map(item => <option key={item.version} value={item.version}>版本 {item.version}</option>)}</select></label>}
    <div className="editor-grid">
      <section className="panel editor-panel">
        <div className="tabs editor-tabs">
          <button aria-pressed={tab === 'quick'} onClick={() => setTab('quick')}>常用设置</button>
          <button aria-pressed={tab === 'timeline'} onClick={() => setTab('timeline')}>分镜与画布</button>
          <button aria-pressed={tab === 'packaging'} onClick={() => setTab('packaging')}>声音与包装</button>
          <button aria-pressed={tab === 'variation'} onClick={() => setTab('variation')}>组合规则</button>
        </div>
        <div className="panel-body editing">
          {tab === 'quick' && <div className="quick-settings">
            <div className="quick-row">
              <h3>画面来源</h3>
              <div>
                <label><span className="sr-only">画面来源</span>
                  <PoolSelect pools={workspace.pools} type="visual" value={draft.poolId} onChange={poolId => patch({ poolId })} empty="全部可用画面" />
                </label>
                <p className="subtle">{draft.mode === 'slots' ? '默认素材池，单独设置的分镜优先' : '自动混剪'}
                  {' · '}{shots.length} 个镜头{shots.length > 0 && '，原速共 ' + available.toFixed(1) + ' 秒'}
                  {images.length > 0 && ' · ' + images.length + ' 张图片'}</p>
              </div>
            </div>
            <div className="quick-row">
              <h3>成片时长</h3>
              <div>
                <div className="actions duration-options">
                  <label><input type="number" aria-label="成片时长（秒）" min={min} max={max} step={0.1} value={shownTarget || ''}
                    onChange={event => setSeconds(Number(event.target.value))} />秒</label>
                  {durations.map(target => <button key={target} className="button" aria-pressed={fixed && draft.target === target}
                    disabled={target < min || target > max} onClick={() => setSeconds(target)}>{target} 秒</button>)}
                </div>
                {invalidDuration ?
                  <p className="negative">当前画布允许 {min}–{max} 秒，请修改时长或切换画布。</p> :
                  <p className="subtle">{fixed ? '固定时长，可输入 ' + min + '–' + max + ' 秒' :
                    '当前允许 ' + (lower === upper ? lower : Number(lower.toFixed(2)) + '–' + Number(upper.toFixed(2))) + ' 秒，修改后固定时长'}</p>}
                {draft.mode === 'slots' && <button className="text-button" onClick={() => setTab('timeline')}>
                  调整 {draft.slots.length} 个分镜的时长
                </button>}
                {!invalidDuration && shortage && <div className="actions duration-warning">
                  <span>镜头时长不足，请缩短成片或增加素材。</span>
                  {suggested >= min && <button className="text-button" onClick={() => setSeconds(suggested)}>改为 {suggested} 秒</button>}
                </div>}
              </div>
            </div>
            <div className="quick-row">
              <h3>成片声音</h3>
              <div>
                <div className="segmented" role="group" aria-label="成片声音">
                  {(Object.keys(sounds) as (keyof typeof sounds)[]).map(mode => <button key={mode}
                    aria-pressed={draft.audio.mode === mode} onClick={() => patch({ audio: { ...draft.audio, mode } })}>{sounds[mode]}</button>)}
                </div>
                {music && <label>背景音乐池<PoolSelect pools={workspace.pools} type="music" value={draft.audio.poolId}
                  onChange={poolId => patch({ audio: { ...draft.audio, poolId } })} empty="选择背景音乐池" /></label>}
                {music?.issue && <ErrorNote text={music.issue} />}
              </div>
            </div>
            <div className="quick-row">
              <h3>画面适配</h3>
              <div className="segmented" role="group" aria-label="画面适配">
                <button aria-pressed={draft.fit === 'contain'} onClick={() => patch({ fit: 'contain' })}>完整保留，自动补边</button>
                <button aria-pressed={draft.fit === 'cover'} onClick={() => patch({ fit: 'cover' })}>居中裁切，铺满画面</button>
              </div>
            </div>
            {resolved && <div className="quick-clips">
              <div className="subheading"><h3>预览镜头</h3><span>{resolved.clips.length} 个片段 · 点击定位</span></div>
              <div className="clip-strip">{resolved.clips.map((clip, i) => {
                const image = clip.shotId.startsWith('image:')
                const shot = !image && workspace.shots.find(s => s.id === clip.shotId)
                const src = image ? media('thumb', clip.shotId.slice(6)) : shot && (shot.thumbnail ? media('shotthumb', shot.id) : media('thumb', shot.assetId))
                return <button key={clip.shotId} title={clip.assetName} aria-label={'定位到镜头 ' + (i + 1) + ' ' + clip.assetName}
                  onClick={() => seek(clip.at, resolved.fps)}>
                  {src && <img src={src} alt="" loading="lazy" />}<span>{time(clip.at / resolved.fps)}</span>
                </button>
              })}</div>
            </div>}
          </div>}
          {tab === 'timeline' && <>
            {invalidDuration && <ErrorNote text={'所选导出预设允许 ' + min + ' 至 ' + max + ' 秒，请调整时长或预设'} />}
            <div className="field-pair">
              <label>编排方式<select value={draft.mode} onChange={event => {
                const mode = event.target.value as Template['mode']
                if (mode === 'slots' && !draft.slots.length) {
                  const slots = Array.from({ length: 5 }, (_, index) => defaultSlot(crypto.randomUUID(), '分镜 ' + (index + 1)))
                  patch({ mode, slots })
                  setActiveSlot(slots[0].id)
                } else patch({ mode })
              }}><option value="auto">自动抽取镜头</option><option value="slots">按模板分镜</option></select></label>
              <label>默认画面池<PoolSelect pools={workspace.pools} type="visual" value={draft.poolId} onChange={poolId => patch({ poolId })} empty="全部可用画面" /></label>
            </div>
            <div className="field-pair">
              <label>生产时长<select value={draft.length} onChange={event => patch({ length: event.target.value as Template['length'], target: event.target.value === 'custom' ? draft.target : event.target.value === 'short' ? 12 : 20 })}>
                <option value="custom">自定义秒数</option><option value="short">短片 · 10–15 秒</option><option value="general">常规 · 15–60 秒</option></select></label>
              <Numeric label="目标时长（秒）" value={draft.target} min={custom ? 1 : draft.length === 'short' ? 10 : 15} max={custom ? 180 : draft.length === 'short' ? 15 : 60} step={0.1} update={target => patch({ target })} />
            </div>
            {custom && <div className="field-pair">
              <div><div className="actions">{[15, 30, 60, 90, 120].map(target =>
                <button key={target} className="text-button" onClick={() => patch({ target })}>{target}s</button>)}</div>
                <span className="subtle">可用视频 {available.toFixed(1)} 秒 · 原速</span></div>
              <Numeric label="允许浮动 ± 秒（0 为严格时长）" value={draft.tolerance ?? 0} min={0} max={180} step={0.1} update={tolerance => patch({ tolerance })} />
            </div>}
            <div className="field-pair">
              <label>导出预设<select value={draft.profile.kind} onChange={event => patch({ profile: { ...draft.profile, kind: event.target.value as ProfileKind } })}>
                <option value="local">本地竖屏 · 1080 × 1920</option><option value="xiaohongshu">小红书参考 · 最短 15 秒</option><option value="custom">自定义规格</option></select></label>
              <label>画面适配<select value={draft.fit} onChange={event => patch({ fit: event.target.value as Template['fit'] })}><option value="contain">等比保留 / 补边</option><option value="cover">填充 / 居中裁切</option></select></label>
            </div>
            {draft.profile.kind === 'custom' ?
              <div className="field-pair">
                <Numeric label="宽度（px）" value={draft.profile.width} min={144} max={3840} step={2} update={width => patch({ profile: { ...draft.profile, width } })} />
                <Numeric label="高度（px）" value={draft.profile.height} min={144} max={3840} step={2} update={height => patch({ profile: { ...draft.profile, height } })} />
                <Numeric label="帧率（fps）" value={draft.profile.fps} min={15} max={60} step={0.001} update={fps => patch({ profile: { ...draft.profile, fps } })} />
                <Numeric label="导出最短（秒）" value={draft.profile.minimum} min={1} max={180} step={0.1} update={minimum => patch({ profile: { ...draft.profile, minimum } })} />
                <Numeric label="导出最长（秒）" value={draft.profile.maximum} min={1} max={180} step={0.1} update={maximum => patch({ profile: { ...draft.profile, maximum } })} />
              </div> :
              <label className="half">帧率<select value={draft.profile.fps === 25 ? 25 : 30} onChange={event => patch({ profile: { ...draft.profile, fps: Number(event.target.value) } })}><option value="30">30 fps</option><option value="25">25 fps</option></select></label>}
            <div className="subpanel timeline-section">
              <div className="subheading"><h3>分镜时间轴</h3><span className="mono">{shownTarget.toFixed(1)} 秒目标</span>
                {draft.mode === 'slots' && <button className="button" onClick={addSlot}><Plus size={14} /> 添加分镜</button>}</div>
              {draft.mode === 'auto' ? resolved ? <div className="timeline">
                <div className="ruler">{Array.from({ length: 7 }, (_, index) => <span key={index} style={{ left: 100 * index / 6 + '%' }} className="mono">{(resolved.duration * index / 6).toFixed(1)}s</span>)}</div>
                <div className="resolved-track" aria-label="生成结果时间轴">{resolved.clips.map((clip, index) =>
                  <button key={clip.shotId} style={{ flexGrow: clip.length - clip.overlap }}
                    title={clip.assetName + ' · ' + time(clip.at / resolved.fps)} onClick={() => seek(clip.at, resolved.fps)}>{index + 1}</button>)}</div>
              </div> : <div className="automatic-track">
                {Array.from({ length: 7 }, (_, index) => <span key={index} style={{ left: 100 * index / 6 + '%' }} className="mono">{(shownTarget * index / 6).toFixed(1)}s</span>)}
                <div>预览后显示实际选取的镜头</div>
              </div> : <Timeline slots={draft.slots} active={selected?.id ?? null} select={setActiveSlot} move={moveSlot} />}
              {draft.mode === 'slots' && selected && <SlotForm slot={selected} draft={draft} workspace={workspace} patch={values => updateSlot(selected.id, values)}
                remove={() => { patch({ slots: draft.slots.filter(item => item.id !== selected.id) }); setActiveSlot(null) }} move={moveSlot} />}
            </div>
          </>}
          {tab === 'packaging' && <Packaging draft={draft} workspace={workspace} music={music} patch={patch} />}
          {tab === 'variation' && <Variation draft={draft} patch={patch} />}
        </div>
      </section>
      <aside className="panel preview-panel">
        <header className="panel-header"><h2>成片预览</h2>
          <div className="preview-controls">
            <button className="button" disabled={renderDisabled || (!poster && draft.mode === 'auto')}
              onClick={() => requestPreview(null)}><Play size={15} /> 预览整条</button>
            <details className="menu" onBlur={event => {
              if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false
            }}>
              <summary className="icon-button" title="设置随机种子" aria-label="设置随机种子"><SlidersHorizontal size={16} /></summary>
              <div><label>随机种子<input value={seed} disabled={!!busy} maxLength={100} onChange={event => setSeed(event.target.value)} /></label>
                <p className="subtle">相同设置和素材下，可用相同编号复现镜头组合。</p>
              </div>
            </details>
          </div>
        </header>
        <div className="preview-content">
          {invalidSeed && <ErrorNote text="请在预览设置中填写随机种子" />}
          {invalidDuration && tab !== 'quick' && tab !== 'timeline' && <ErrorNote text="请在常用设置中调整成片时长" />}
          <div className="portrait-stage">
            {preview ? <video controls ref={previewVideo} className="preview-video" style={frameStyle} aria-label="成片预览视频" src={media('preview', preview.id)} playsInline /> :
              poster && draft.mode === 'auto' ? <div className="sample-frame" style={frameStyle}>
                <img src={poster} alt="可用素材示例" style={{ objectFit: draft.fit }} /><span>素材示例</span>
              </div> : <div className="empty-viewfinder">
                <Film size={26} strokeWidth={1.4} />
                {draft.mode === 'slots' ? <span>按 {draft.slots.length} 个分镜预览</span> :
                  <><span>暂无可用画面</span><button className="button" onClick={onLibrary}>前往素材库</button></>}
              </div>}
          </div>
          <div className="preview-summary">
            <span>{kind === 'custom' ? width : 1080} × {kind === 'custom' ? height : 1920} · {outputFps} fps</span>
            <span>{sounds[draft.audio.mode]}{draft.cover.enabled && ' · 含 JPG 封面'}</span>
          </div>
          {preview && <div className="resolved-preview">
            <div className="subheading">
              <span>{preview.slot ?? '整条'} · {time(preview.duration)} · {preview.clips.length} 个片段</span>
              <button className="text-button" disabled={renderDisabled} title="重新抽取镜头并预览整条"
                onClick={() => requestPreview(null, crypto.randomUUID().slice(0, 8))}><Shuffle size={15} /> 换一版</button>
            </div>
            {current && preview.repeated && <span role="status" className="subtle">这次组合与上次相同，可增加素材后再试。</span>}
            {!current && <span className="duration-warning">设置或素材已变化，请重新预览。</span>}
            {draft.mode === 'slots' && resolved && tab !== 'quick' && <div className="resolved-track" aria-label="生成结果时间轴">
              {resolved.clips.map((clip, index) => <button key={clip.shotId} style={{ flexGrow: clip.length - clip.overlap }}
                title={clip.assetName + ' · ' + time(clip.at / resolved.fps)} onClick={() => seek(clip.at, resolved.fps)}>{index + 1}</button>)}
            </div>}
          </div>}
          {draft.mode === 'slots' && selected && <button className="button full" disabled={renderDisabled} onClick={() => requestPreview(selected)}><Play size={15} /> 预览「{selected.name}」</button>}
        </div>
      </aside>
    </div>
  </section>
}

function Timeline({ slots, active, select, move }: { slots: Slot[]; active: string | null; select: (id: string) => void; move: (a: number, b: number) => void }) {
  const length = slots.reduce((total, slot, index) => total + slot.duration - (index && slot.transition !== 'cut' ? slot.overlap : 0), 0)
  const from = useRef<number | null>(null)
  if (!slots.length) return <Empty title="添加第一个分镜" />
  return <div className="timeline">
    <div className="ruler">{Array.from({ length: 6 }, (_, index) => <span className="mono" key={index} style={{ left: index * 20 + '%' }}>{(index * length / 5).toFixed(1)}s</span>)}</div>
    <div className="timeline-clips">
      {slots.map((slot, index) => <button key={slot.id} aria-pressed={active === slot.id} onClick={() => select(slot.id)}
        draggable title={slot.name + ' · ' + slot.duration + ' 秒'} style={{ flexGrow: Math.max(0.3, slot.duration) }}
        onDragStart={event => { from.current = index; event.dataTransfer.setData('text/plain', slot.id); event.dataTransfer.effectAllowed = 'move' }}
        onDragOver={event => { event.preventDefault(); event.stopPropagation() }}
        onDrop={event => { event.preventDefault(); event.stopPropagation(); if (from.current !== null) move(from.current, index); from.current = null }}>
        <GripVertical size={13} /><span>{slot.name}</span></button>)}
    </div>
  </div>
}

function SlotForm({ slot, draft, workspace, patch, remove, move }: {
  slot: Slot; draft: Template; workspace: Workspace; patch: (values: Partial<Slot>) => void; remove: () => void; move: (a: number, b: number) => void
}) {
  const index = draft.slots.indexOf(slot)
  return <div className="slot-edit">
    <div className="subheading"><h3>{slot.name}</h3><div className="actions">
      <button className="icon-button" disabled={index <= 0} onClick={() => move(index, index - 1)} aria-label="向前移动分镜"><ArrowUp size={16} /></button>
      <button className="icon-button" disabled={index >= draft.slots.length - 1} onClick={() => move(index, index + 1)} aria-label="向后移动分镜"><ArrowDown size={16} /></button>
      <button className="icon-button" aria-label="删除分镜" onClick={remove}><X size={16} /></button>
    </div></div>
    <div className="field-pair">
      <label>分镜名称<input value={slot.name} onChange={event => patch({ name: event.target.value })} /></label>
      <label>指定画面池<PoolSelect pools={workspace.pools} type="visual" value={slot.poolId} onChange={poolId => patch({ poolId })} empty="沿用模板画面池" /></label>
      <Numeric label="时长（秒）" value={slot.duration} min={0.15} max={60} step={0.1} update={duration => patch({ duration })} />
      <Numeric label="时长浮动（±秒）" value={slot.jitter} min={0} max={20} step={0.1} update={jitter => patch({ jitter })} />
      <label>入场转场<select value={slot.transition} onChange={event => patch({ transition: event.target.value as Slot['transition'] })}><option value="cut">硬切</option><option value="fade">叠化</option><option value="push">推拉</option></select></label>
      {slot.transition !== 'cut' && <Numeric label="转场重叠（秒）" value={slot.overlap} min={0.04} max={3} step={0.04} update={overlap => patch({ overlap })} />}
      <label>分镜位置<select value={slot.role} onChange={event => patch({ role: event.target.value as Slot['role'] })}>
        <option value="content">内容</option><option value="intro">片头（保留位置）</option><option value="outro">片尾（保留位置）</option></select></label>
      <label>乱序分组<input value={slot.group} onChange={event => patch({ group: event.target.value })} placeholder="留空表示保留位置" /></label>
    </div>
    <details className="settings"><summary>字幕、变量与贴纸</summary><div className="field-pair">
      <label>固定字幕<input value={slot.caption} onChange={event => patch({ caption: event.target.value })} /></label>
      <label>文案变量<PoolSelect pools={workspace.pools} type="text" value={slot.captionPoolId} onChange={captionPoolId => patch({ captionPoolId })} /></label>
      <Numeric label="字幕入点（秒）" value={slot.captionStart} min={0} max={60} step={0.05} update={captionStart => patch({ captionStart })} />
      <Numeric label="字幕出点（秒）" value={slot.captionEnd} min={0} max={60} step={0.05} update={captionEnd => patch({ captionEnd })} empty="分镜结束" />
      <label>价格变量<PoolSelect pools={workspace.pools} type="price" value={slot.pricePoolId} onChange={pricePoolId => patch({ pricePoolId })} /></label>
      <label>贴纸变量<PoolSelect pools={workspace.pools} type="sticker" value={slot.stickerPoolId} onChange={stickerPoolId => patch({ stickerPoolId })} /></label>
      {slot.stickerPoolId && <>
        <Numeric label="贴纸横向比例" value={slot.stickerX} min={0} max={1} step={0.01} update={stickerX => patch({ stickerX })} />
        <Numeric label="贴纸纵向比例" value={slot.stickerY} min={0} max={1} step={0.01} update={stickerY => patch({ stickerY })} />
      </>}
      <Check checked={slot.voice} update={voice => patch({ voice })}>用此分镜原声触发音乐闪避</Check>
    </div></details>
  </div>
}

function Packaging({ draft, workspace, music, patch }: {
  draft: Template; workspace: Workspace; music: ReturnType<typeof resolveMusicPool>; patch: (values: Partial<Template>) => void
}) {
  const player = useRef<HTMLAudioElement>(null)
  const sound = draft.audio
  const audio = (values: Partial<Template['audio']>) => patch({ audio: { ...sound, ...values } })
  const first = music?.items[0]?.value
  const track = first && workspace.tracks.some(track => track.id === first)
  const soundUrl = first ? media(track ? 'track' : 'asset', first) : null
  return <>
    <div className="subheading"><h3>声音</h3></div>
    <div className="field-pair">
      <label>成片音频<select value={sound.mode} onChange={event => audio({ mode: event.target.value as Template['audio']['mode'] })}>
        <option value="mute">静音</option><option value="source">原声按画面拼接</option><option value="music">仅背景音乐</option><option value="mix">原声与背景音乐</option></select></label>
      {music && <label>背景音乐池<PoolSelect pools={workspace.pools} type="music" value={sound.poolId} onChange={poolId => audio({ poolId })} /></label>}
      {music && <Numeric label="背景音乐音量" value={sound.volume} min={0} max={1} step={0.05} update={volume => audio({ volume })} />}
      {sound.mode === 'mix' && <Check checked={sound.duck} update={duck => audio({ duck })}>口播时自动压低背景音乐</Check>}
    </div>
    {music?.issue && <ErrorNote text={music.issue} />}
    {soundUrl && <div className="beat-player">
      <audio controls preload="metadata" ref={player} src={soundUrl} />
      <button className="button" onClick={() => {
        const marker = Math.round((player.current?.currentTime ?? 0) * 100) / 100
        audio({ beats: [...new Set([...sound.beats, marker])].sort((a,b) => a-b) })
      }}><Plus size={15} /> 标记当前卡点</button>
      <div className="beat-list" aria-label="音乐卡点">{sound.beats.map(beat => <button className="button" key={beat} onClick={() => audio({ beats: sound.beats.filter(value => value !== beat) })} title="移除此卡点">{beat.toFixed(2)}s <X size={12} /></button>)}</div>
    </div>}
    <div className="subpanel">
      <div className="subheading"><h3>字幕样式</h3></div>
      <div className="field-pair">
        <label>字幕样式<select value={draft.subtitles.style} onChange={event => patch({ subtitles: { ...draft.subtitles,
          style: event.target.value as Template['subtitles']['style'] } })}>
          <option value="outline">描边白字</option><option value="box">暗底白字</option><option value="plain">简洁白字</option></select></label>
        <Numeric label="字号 / 画面高度" value={draft.subtitles.size} min={0.012} max={0.12} step={0.001} update={size => patch({ subtitles: { ...draft.subtitles, size } })} />
        <Numeric label="纵坐标比例" value={draft.subtitles.position} min={0.08} max={0.95} step={0.01} update={position => patch({ subtitles: { ...draft.subtitles, position } })} />
        <label>高亮关键词<input value={draft.subtitles.keyword} onChange={event => patch({ subtitles: { ...draft.subtitles, keyword: event.target.value } })} /></label>
        <label>高亮颜色<input type="color" value={draft.subtitles.highlight} onChange={event => patch({ subtitles: { ...draft.subtitles, highlight: event.target.value } })} /></label>
      </div>
    </div>
    <div className="subpanel">
      <div className="subheading"><h3>封面</h3></div>
      <Check checked={draft.cover.enabled} update={enabled => patch({ cover: { ...draft.cover, enabled } })}>导出 JPG 封面</Check>
      {draft.cover.enabled && <div className="field-pair">
        <label>封面文字<input value={draft.cover.title} onChange={event => patch({ cover: { ...draft.cover, title: event.target.value } })} /></label>
        <Numeric label="指定封面位置（秒）" value={draft.cover.at} min={0} max={180} step={0.1} update={at => patch({ cover: { ...draft.cover, at } })} empty="自动选帧" />
      </div>}
    </div>
  </>
}

function Variation({ draft, patch }: { draft: Template; patch: (values: Partial<Template>) => void }) {
  const rules = draft.rules
  const update = (values: Partial<Template['rules']>) => patch({ rules: { ...rules, ...values } })
  const fields = [['mirror', '水平镜像'], ['speed', '轻微变速'], ['crop', '裁切缩放'], ['grade', '饱和度微调'],
    ['skipFrames', '间隔抽帧'], ['randomIntro', '从片头池随机抽取'], ['randomOutro', '从片尾池随机抽取'],
    ['favorUnused', draft.mode === 'auto' ? '优先使用低频素材，同批尽量不重复镜头' : '优先使用低频素材'],
    ['variety', '检查批内画面相似度']] as const
  return <>
    <div className="subheading"><h3>画面与抽取</h3></div>
    <div className="settings-list">{fields.map(([key, text]) => <Check key={key} checked={rules[key]} update={value => update({ [key]: value })}>{text}</Check>)}</div>
    <div className="field-pair">
      {rules.mirror && <Numeric label="镜像概率" value={rules.mirrorChance} min={0} max={1} step={0.05} update={mirrorChance => update({ mirrorChance })} />}
      {rules.grade && <>
        <Numeric label="最低饱和度" value={rules.saturationMin} min={0} max={2} step={0.01} update={saturationMin => update({ saturationMin })} />
        <Numeric label="最高饱和度" value={rules.saturationMax} min={0} max={2} step={0.01} update={saturationMax => update({ saturationMax })} />
      </>}
      {rules.skipFrames && <Numeric label="保留一帧的采样间隔" value={rules.skipStep} min={2} max={8} step={1} update={skipStep => update({ skipStep })} />}
      {rules.speed && <>
        <Numeric label="最慢倍速" value={rules.speedMin} min={0.5} max={2} step={0.01} update={speedMin => update({ speedMin })} />
        <Numeric label="最快倍速" value={rules.speedMax} min={0.5} max={2} step={0.01} update={speedMax => update({ speedMax })} />
      </>}
      {rules.crop && <Numeric label="最大裁切倍率" value={rules.zoomMax} min={1} max={1.5} step={0.01} update={zoomMax => update({ zoomMax })} />}
      {rules.variety && <>
        <Numeric label="相似帧阈值（共 8 帧）" value={rules.similarFrames} min={1} max={8} step={1} update={similarFrames => update({ similarFrames })} />
        <Numeric label="画面哈希距离" value={rules.distance} min={0} max={64} step={1} update={distance => update({ distance })} />
      </>}
    </div>
  </>
}

function Numeric<T extends number | null>({ label, value, min, max, step, update, empty }: {
  label: string; value: T; min: number; max: number; step: number; update: (value: T) => void; empty?: string
}) {
  return <label>{label}<input type="number" min={min} max={max} step={step} value={value ?? ''} placeholder={empty}
    onChange={event => { const next = event.target.value; if (next || empty) update((next ? Number(next) : null) as T) }} /></label>
}

function Check({ children, checked, update }: { children: ReactNode; checked: boolean; update: (value: boolean) => void }) {
  return <label className="check"><input type="checkbox" checked={checked} onChange={event => update(event.target.checked)} /> {children}</label>
}
