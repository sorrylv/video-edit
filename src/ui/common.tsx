import { useEffect, useRef, type ReactNode } from 'react'
import { AlertCircle, Archive, Film, Image, Music2, X } from 'lucide-react'
import type { AssetKind, Pool, PoolKind, WorkbenchBridge } from '../shared/model.js'

declare global {
  interface Window { workbench?: WorkbenchBridge }
}

export const bridge = window.workbench
export type Run = <T>(label: string, operation: () => Promise<T>, after?: (value: T) => void) => Promise<T | undefined>

export function api() {
  if (!bridge) throw new Error('请在混剪工作台桌面窗口中使用此功能')
  return bridge
}

export function media(kind: string, id: string) {
  return 'workbench-media://' + kind + '/' + encodeURIComponent(id)
}

export const names: Record<AssetKind, string> = { video: '视频', image: '图片', audio: '音频' }
export const poolNames: Record<PoolKind, string> = { visual: '画面', music: '音乐', sticker: '贴纸', text: '文案', price: '价格' }

export function MediaIcon({ kind, size = 18 }: { kind: AssetKind; size?: number }) {
  const Icon = kind === 'video' ? Film : kind === 'image' ? Image : Music2
  return <Icon size={size} />
}

export function time(seconds: number, decimals = 1) {
  const unit = 10 ** decimals
  const ticks = Math.max(0, Math.round(seconds * unit))
  const minutes = Math.floor(ticks / (60 * unit))
  const rest = (ticks % (60 * unit) / unit).toFixed(decimals).padStart(decimals ? decimals + 3 : 2, '0')
  return String(minutes).padStart(2, '0') + ':' + rest
}

export function shortDate(value: string) {
  return new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(value))
}

export function Empty({ title, children, icon }: { title: string; children?: ReactNode; icon?: ReactNode }) {
  return <div className="empty">
    {icon ?? <Archive size={26} strokeWidth={1.35} />}
    <strong>{title}</strong>
    {children}
  </div>
}

export function PoolSelect({ pools, type, value, onChange, empty = '未绑定' }: {
  pools: Pool[]; type: PoolKind; value: string | null; onChange: (value: string | null) => void; empty?: string
}) {
  const choices = pools.filter(pool => pool.kind === type)
  return <select value={value ?? ''} onChange={event => onChange(event.target.value || null)}>
    <option value="">{empty}</option>
    {value && !choices.some(pool => pool.id === value) && <option value={value}>已缺失的素材池</option>}
    {choices.map(pool => <option key={pool.id} value={pool.id}>{pool.name}（{pool.items.length}）</option>)}
  </select>
}

export function Dialog({ title, onClose, closeDisabled, children }: {
  title: string; onClose: () => void; closeDisabled?: boolean; children: ReactNode
}) {
  const element = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = element.current
    dialog?.showModal()
    return () => { dialog?.close() }
  }, [])
  return <dialog ref={element} className="dialog" aria-label={title} onCancel={event => { event.preventDefault(); if (!closeDisabled) onClose() }}>
    <header><h2>{title}</h2><button className="icon-button" title="关闭" aria-label="关闭" disabled={closeDisabled} onClick={onClose}><X size={19} /></button></header>
    {children}
  </dialog>
}

export function ErrorNote({ text }: { text: string }) {
  return <div className="error-note" role="status"><AlertCircle size={17} /><span>{text}</span></div>
}
