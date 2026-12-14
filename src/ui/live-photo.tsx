import { useEffect, useRef, useState } from 'react'
import { Download, FolderOpen, LoaderCircle } from 'lucide-react'
import { centeredLivePhoto, MIN_LIVE_PHOTO_FRAMES, SOURCE_FPS, type Asset, type LivePhotoOutput, type LivePhotoRange, type LivePhotoRequest,
  type LivePhotoResult, type Shot } from '../shared/model.js'
import { api, Dialog, ErrorNote, media, time } from './common.js'

export async function changePhotoDirectory(projectId: string, reset: boolean) {
  const directory = reset ? null : await api().chooseDirectory()
  if (!reset && !directory) return
  return api().call('setLivePhotoOutput', { projectId, directory })
}

export function PhotoDirectory({ output, disabled, change, open }: {
  output: LivePhotoOutput; disabled: boolean; change: (reset: boolean) => void; open?: () => void
}) {
  return <div className="photo-directory">
    <div className="subheading"><h3>保存目录</h3><span>{output.custom ? '自定义' : '默认'}</span></div>
    <p className="subtle live-photo-path" title={output.directory}>{output.directory}</p>
    <div className="actions">
      <button type="button" className="button" disabled={disabled} onClick={() => change(false)}>更改目录</button>
      {open && <button type="button" className="text-button" disabled={disabled} onClick={open}><FolderOpen size={15} /> 打开目录</button>}
      {output.custom && <button type="button" className="text-button" disabled={disabled} onClick={() => change(true)}>恢复默认</button>}
    </div>
  </div>
}

function CoverPreview({ id, frame }: { id: string; frame: number }) {
  const preview = useRef<HTMLVideoElement>(null)
  const at = (frame + 0.5) / SOURCE_FPS
  useEffect(() => {
    if (preview.current?.readyState) preview.current.currentTime = at
  }, [at])
  return <video ref={preview} className="source-player live-photo-preview" src={media('asset', id)}
    preload="auto" muted playsInline aria-label="封面预览" onLoadedMetadata={event => { event.currentTarget.currentTime = at }} />
}

export function LivePhotoDialog({ asset, shots, initial, output, onClose }: {
  asset: Asset; shots: Shot[]; initial?: string; output: LivePhotoOutput; onClose: () => void
}) {
  const available = shots.filter(shot => !shot.video?.state && !shot.video?.excluded && shot.end - shot.start >= MIN_LIVE_PHOTO_FRAMES)
  const [checked, setChecked] = useState(() => {
    const current = available.find(shot => shot.id === initial)
    const eligible = available.filter(shot => shot.eligible)
    return new Set((current ? [current] : eligible.length ? eligible : available).map(shot => shot.id))
  })
  const [duration, setDuration] = useState(3)
  const [custom, setCustom] = useState<{ id: string; range: LivePhotoRange } | null>(null)
  const [format, setFormat] = useState<LivePhotoRequest['format']>('livp')
  const [audio, setAudio] = useState(false)
  const [pending, setPending] = useState<'directory' | 'export' | null>(null)
  const [error, setError] = useState('')
  const [result, setResult] = useState<LivePhotoResult | null>(null)

  const selected = available.filter(shot => checked.has(shot.id))
  const hasSound = !selected.some(shot => shot.sound?.excluded || shot.sound?.state)
  const single = selected.length === 1 ? selected[0] : null
  const limit = Math.round((Number.isFinite(duration) && duration >= 0.1 ? duration : 3) * SOURCE_FPS)
  const range = single ? custom?.id === single.id ? custom.range : centeredLivePhoto(single.end - single.start, limit) : null
  const updateRange = (next: LivePhotoRange) => {
    if (single) setCustom({ id: single.id, range: { ...next, cover: Math.max(next.start, Math.min(next.cover, next.end - 1)) } })
  }

  function report(cause: unknown) {
    setError((cause instanceof Error ? cause.message : String(cause)).replace(/^Error invoking remote method '[^']+': Error:\s*/, ''))
  }

  async function chooseDirectory(reset: boolean) {
    setPending('directory')
    setError('')
    try {
      await changePhotoDirectory(output.projectId, reset)
    } catch (cause) { report(cause) } finally { setPending(null) }
  }

  async function submit() {
    if (pending || !selected.length) return
    setPending('export')
    setError('')
    try {
      const directory = await api().call('livePhotoDirectory', null)
      const response = await api().call('exportLivePhotos', {
        assetId: asset.id, directory, format, audio: audio && hasSound,
        shots: selected.map(shot => ({ id: shot.id, ...(range ?? centeredLivePhoto(shot.end - shot.start, limit)) })),
      })
      if (response.exported) setResult(response)
      else setError(response.errors.map(item => item.name + '：' + item.message).join('\n'))
    } catch (cause) { report(cause) } finally { setPending(null) }
  }

  return <Dialog title="导出实况照片" closeDisabled={!!pending} onClose={onClose}>
    {result ? <div className="batch-form">
      <p role="status">已导出 {result.exported} 张实况照片</p>
      <p className="subtle live-photo-path">{result.directory}</p>
      {result.errors.length > 0 && <ErrorNote text={result.errors.length + ' 个镜头导出失败\n' +
        result.errors.map(item => item.name + '：' + item.message).join('\n')} />}
      <div className="dialog-actions"><button type="button" className="button primary" onClick={onClose}>完成</button></div>
    </div> : <form className="batch-form" onSubmit={event => { event.preventDefault(); void submit() }}>
      <div className="subheading"><span>镜头 · 已选 {selected.length} 段</span>
        <button type="button" className="text-button" disabled={!!pending} onClick={() =>
          setChecked(new Set(selected.length === available.length ? [] : available.map(shot => shot.id)))}>
          {selected.length === available.length ? '清空' : '全选'}
        </button>
      </div>
      <div className="live-photo-shots" role="group" aria-label="选择导出的镜头">
        {shots.map((shot, index) => {
          if (shot.video?.state || shot.video?.excluded) return null
          const frames = shot.end - shot.start
          const tooShort = frames < MIN_LIVE_PHOTO_FRAMES
          return <label className="check" key={shot.id}>
            <input type="checkbox" disabled={!!pending || tooShort} checked={checked.has(shot.id)} onChange={event => {
              const enabled = event.target.checked
              setChecked(previous => {
                const next = new Set(previous)
                if (enabled) next.add(shot.id)
                else next.delete(shot.id)
                return next
              })
            }} />
            镜头 {index + 1} <span className="subtle">{(frames / SOURCE_FPS).toFixed(2)} 秒{tooShort && ' · 不足两帧'}</span>
          </label>
        })}
      </div>
      {single && range ? <>
        <CoverPreview id={asset.id} frame={single.start + range.cover} />
        <div className="field-pair live-photo-trim">
          <label><span>镜头内起点 <output>{time(range.start / SOURCE_FPS, 2)}</output></span>
            <input type="range" min="0" max={range.end - MIN_LIVE_PHOTO_FRAMES} value={range.start} disabled={!!pending}
              onChange={event => updateRange({ ...range, start: event.target.valueAsNumber })} /></label>
          <label><span>镜头内终点 <output>{time(range.end / SOURCE_FPS, 2)}</output></span>
            <input type="range" min={range.start + MIN_LIVE_PHOTO_FRAMES} max={single.end - single.start} value={range.end} disabled={!!pending}
              onChange={event => updateRange({ ...range, end: event.target.valueAsNumber })} /></label>
        </div>
        <label className="live-photo-trim"><span>封面位置 <output>{time(range.cover / SOURCE_FPS, 2)}</output></span>
          <input type="range" min={range.start} max={range.end - 1} value={range.cover} disabled={!!pending}
            onChange={event => updateRange({ ...range, cover: event.target.valueAsNumber })} /></label>
      </> : selected.length > 1 && <>
        <label>每段时长上限（秒）<input type="number" min="0.1" step="any" required disabled={!!pending}
          value={Number.isNaN(duration) ? '' : duration} onChange={event => setDuration(event.target.valueAsNumber)} /></label>
        <p className="subtle">从镜头中间截取，短镜头保留全段，封面取中间帧。</p>
      </>}
      <div className="field-pair">
        <label>文件格式<select value={format} disabled={!!pending} onChange={event => setFormat(event.target.value === 'pair' ? 'pair' : 'livp')}>
          <option value="livp">单个文件（.livp）</option><option value="pair">配对文件（JPG + MOV）</option>
        </select></label>
        <label>声音<select value={audio && hasSound ? 'source' : 'mute'} disabled={!!pending || !hasSound} onChange={event => setAudio(event.target.value === 'source')}>
          <option value="mute">静音</option>{asset.alignedAudio && <option value="source">保留原声</option>}
        </select></label>
      </div>
      {!hasSound && <p className="subtle">所选镜头有原声被删除或排除，本次将静音导出。</p>}
      <PhotoDirectory output={output} disabled={!!pending} change={chooseDirectory} />
      {error && <ErrorNote text={error} />}
      {pending === 'export' && <p className="working-note" role="status"><LoaderCircle size={16} className="spinner" />正在导出 {selected.length} 张实况照片…</p>}
      <div className="dialog-actions">
        <button type="button" className="button" disabled={!!pending} onClick={onClose}>关闭</button>
        <button type="submit" className="button primary" disabled={!!pending || !selected.length}><Download size={15} /> 开始导出</button>
      </div>
    </form>}
  </Dialog>
}
