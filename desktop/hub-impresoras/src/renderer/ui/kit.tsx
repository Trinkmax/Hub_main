/**
 * Las piezas de la ventana: botones, hojas laterales, cuadros de diálogo, interruptores y avisos.
 */
import { Check, LoaderCircle, X } from 'lucide-react'
import {
  type ButtonHTMLAttributes,
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react'
import { StationIcon } from '@/components/pos/ui/station-icon'
import { stationIcon } from '@/lib/pos/kitchen/station-kind'
import type { StationView } from '../../shared/api'

// ─── Botones ─────────────────────────────────────────────────────────────────

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'quiet' | 'ghost' | 'danger' | 'paper'
  size?: 'sm' | 'md' | 'lg'
  busy?: boolean
  icon?: ReactNode
}

export function Button({
  variant = 'quiet',
  size = 'md',
  busy = false,
  icon,
  children,
  className,
  disabled,
  type = 'button',
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      className={['btn', `btn-${variant}`, `btn-${size}`, busy ? 'is-busy' : '', className ?? '']
        .filter(Boolean)
        .join(' ')}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      {...rest}
    >
      {busy ? <LoaderCircle className="spin" aria-hidden /> : icon}
      {children ? <span>{children}</span> : null}
    </button>
  )
}

export function IconButton({
  label,
  children,
  className,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button
      type="button"
      className={['icon-btn', className ?? ''].filter(Boolean).join(' ')}
      aria-label={label}
      title={label}
      {...rest}
    >
      {children}
    </button>
  )
}

export function Spinner({ label }: { label?: string }) {
  return (
    <span className="spinner" role="status">
      <LoaderCircle className="spin" aria-hidden />
      {label ? <span>{label}</span> : <span className="sr-only">Cargando</span>}
    </span>
  )
}

// ─── Formularios ─────────────────────────────────────────────────────────────

export function Switch({
  checked,
  onChange,
  label,
  hint,
  disabled,
}: {
  checked: boolean
  onChange: (value: boolean) => void
  label: ReactNode
  hint?: ReactNode
  disabled?: boolean
}) {
  const id = useId()
  return (
    <label className={['switch-row', disabled ? 'is-disabled' : ''].join(' ')} htmlFor={id}>
      <span className="switch-text">
        <span className="switch-label">{label}</span>
        {hint ? <span className="switch-hint">{hint}</span> : null}
      </span>
      <span className="switch">
        <input
          id={id}
          type="checkbox"
          role="switch"
          aria-checked={checked}
          checked={checked}
          disabled={disabled}
          onChange={(event) => onChange(event.target.checked)}
        />
        <span className="switch-track" aria-hidden>
          <span className="switch-thumb" />
        </span>
      </span>
    </label>
  )
}

export function Segmented<T extends string | number>({
  value,
  options,
  onChange,
  label,
}: {
  value: T
  options: { value: T; label: ReactNode }[]
  onChange: (value: T) => void
  label: string
}) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: un grupo de botones, no un fieldset de formulario
    <div className="segmented" role="group" aria-label={label}>
      {options.map((option) => (
        <button
          key={String(option.value)}
          type="button"
          aria-pressed={option.value === value}
          className={option.value === value ? 'is-on' : ''}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}

export function Field({
  label,
  hint,
  error,
  children,
}: {
  label: ReactNode
  hint?: ReactNode
  error?: string | null
  children: (id: string) => ReactNode
}) {
  const id = useId()
  return (
    <div className={['field', error ? 'has-error' : ''].join(' ')}>
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      {children(id)}
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : hint ? (
        <p className="field-hint">{hint}</p>
      ) : null}
    </div>
  )
}

/** Una estación como píldora: con su dibujo y su color; la elegida, rellena. */
export function StationChip({
  station,
  on,
  onToggle,
  size = 'md',
}: {
  station: StationView
  on?: boolean
  onToggle?: () => void
  size?: 'sm' | 'md'
}) {
  const style = { '--station': station.color } as React.CSSProperties
  const body = (
    <>
      <span className="chip-dot" aria-hidden>
        <StationIcon icon={stationIcon(station)} />
      </span>
      <span>{station.name}</span>
      {onToggle && on ? <Check className="chip-check" aria-hidden /> : null}
    </>
  )
  if (!onToggle) {
    return (
      <span className={`chip chip-${size} is-static`} style={style}>
        {body}
      </span>
    )
  }
  return (
    <button
      type="button"
      className={`chip chip-${size} ${on ? 'is-on' : ''}`}
      style={style}
      aria-pressed={on}
      onClick={onToggle}
    >
      {body}
    </button>
  )
}

// ─── Hojas y diálogos ────────────────────────────────────────────────────────

/** Tab no se escapa del panel abierto, y Escape lo cierra. */
function useTrap(open: boolean, onClose: () => void) {
  const ref = useRef<HTMLDivElement | null>(null)
  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    if (!open) return
    const previous = document.activeElement as HTMLElement | null
    const node = ref.current
    const focusables = () =>
      node
        ? [
            ...node.querySelectorAll<HTMLElement>(
              'button:not([disabled]), [href], input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])',
            ),
          ].filter((element) => element.offsetParent !== null)
        : []
    const first = node?.querySelector<HTMLElement>('[data-autofocus]') ?? focusables()[0]
    first?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        close.current()
        return
      }
      if (event.key !== 'Tab') return
      const list = focusables()
      if (list.length === 0) return
      const head = list[0] as HTMLElement
      const tail = list[list.length - 1] as HTMLElement
      if (event.shiftKey && document.activeElement === head) {
        event.preventDefault()
        tail.focus()
      } else if (!event.shiftKey && document.activeElement === tail) {
        event.preventDefault()
        head.focus()
      }
    }
    node?.addEventListener('keydown', onKey)
    return () => {
      node?.removeEventListener('keydown', onKey)
      previous?.focus?.()
    }
  }, [open])
  return ref
}

export function Sheet({
  open,
  onClose,
  title,
  subtitle,
  children,
  footer,
  width = 460,
}: {
  open: boolean
  onClose: () => void
  title: ReactNode
  subtitle?: ReactNode
  children: ReactNode
  footer?: ReactNode
  width?: number
}) {
  const ref = useTrap(open, onClose)
  const titleId = useId()
  if (!open) return null
  return (
    <div className="overlay sheet-overlay">
      <button
        type="button"
        className="overlay-hit"
        aria-label="Cerrar"
        tabIndex={-1}
        onClick={onClose}
      />
      <div
        ref={ref}
        className="sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        style={{ width }}
      >
        <header className="sheet-head">
          <div>
            <h2 id={titleId} className="sheet-title">
              {title}
            </h2>
            {subtitle ? <p className="sheet-subtitle">{subtitle}</p> : null}
          </div>
          <IconButton label="Cerrar" onClick={onClose}>
            <X aria-hidden />
          </IconButton>
        </header>
        <div className="sheet-body">{children}</div>
        {footer ? <footer className="sheet-foot">{footer}</footer> : null}
      </div>
    </div>
  )
}

export function Dialog({
  open,
  onClose,
  title,
  children,
  actions,
  tone = 'plain',
  wide = false,
}: {
  open: boolean
  onClose: () => void
  title: ReactNode
  children?: ReactNode
  actions?: ReactNode
  tone?: 'plain' | 'danger'
  wide?: boolean
}) {
  const ref = useTrap(open, onClose)
  const titleId = useId()
  if (!open) return null
  return (
    <div className="overlay dialog-overlay">
      <button
        type="button"
        className="overlay-hit"
        aria-label="Cerrar"
        tabIndex={-1}
        onClick={onClose}
      />
      <div
        ref={ref}
        className={['dialog', `dialog-${tone}`, wide ? 'dialog-wide' : ''].join(' ')}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <h2 id={titleId} className="dialog-title">
          {title}
        </h2>
        {children ? <div className="dialog-body">{children}</div> : null}
        {actions ? <div className="dialog-actions">{actions}</div> : null}
      </div>
    </div>
  )
}

// ─── Avisos ──────────────────────────────────────────────────────────────────

type Toast = { id: number; tone: 'ok' | 'bad' | 'info'; text: string }
type ToastApi = {
  ok: (text: string) => void
  bad: (text: string) => void
  info: (text: string) => void
}

const ToastContext = createContext<ToastApi>({ ok: () => {}, bad: () => {}, info: () => {} })

export function useToast() {
  return useContext(ToastContext)
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([])
  const next = useRef(1)
  const push = useCallback((tone: Toast['tone'], text: string) => {
    const id = next.current++
    setToasts((list) => [...list.slice(-3), { id, tone, text }])
    setTimeout(
      () => setToasts((list) => list.filter((toast) => toast.id !== id)),
      tone === 'bad' ? 7000 : 3800,
    )
  }, [])
  const api = useMemo<ToastApi>(
    () => ({
      ok: (text) => push('ok', text),
      bad: (text) => push('bad', text),
      info: (text) => push('info', text),
    }),
    [push],
  )
  return (
    <ToastContext.Provider value={api}>
      {children}
      <div className="toasts" aria-live="polite">
        {toasts.map((toast) => (
          <div
            key={toast.id}
            className={`toast toast-${toast.tone}`}
            role={toast.tone === 'bad' ? 'alert' : 'status'}
          >
            {toast.tone === 'ok' ? <Check aria-hidden /> : null}
            <span>{toast.text}</span>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  )
}
