'use client'

import { FileText, Image as ImageIcon, Link2, UsersRound } from 'lucide-react'
import {
  type ReactNode,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react'
import type { TeamMember } from '@/lib/marketing/board'
import { checkTaskFile, TASK_FILE_ACCEPT, taskFileKind } from '@/lib/marketing/files'
import {
  type MentionOption,
  mentionLabel,
  mentionOptions,
  mentionQuery,
} from '@/lib/marketing/rich'
import { cn } from '@/lib/utils'
import { Avatar } from './avatar'
import { useBoard } from './board-context'
import type { Say } from './commands'
import {
  type Draft,
  type DraftAttachment,
  type DraftImage,
  hasUploads,
  isEmptyDraft,
  linkAttachment,
} from './draft'
import {
  caretAtPoint,
  caretOf,
  fillEditor,
  insertImage,
  insertMention,
  placeCaret,
  readEditor,
  textBeforeCaret,
  typeText,
} from './editor-dom'
import { FileIcon } from './file-icon'

export type ComposerHandle = {
  focus: () => void
  /** Sumar archivos; con `point`, las imágenes caen en ese lugar del texto. */
  addFiles: (files: readonly File[], point?: { x: number; y: number }) => void
}

type Mentioning = {
  options: MentionOption[]
  index: number
  /** El «@por» que se está escribiendo. */
  typed: Range
  left: number
  top: number
}

/**
 * Donde se escribe: texto con etiquetas (@), imágenes en el medio y, abajo, los archivos y links.
 * Sirve para una actualización nueva, una respuesta y para editar.
 */
export function Composer({
  ref,
  variant,
  people,
  label,
  placeholder,
  action,
  busyLabel,
  initial,
  autoFocus,
  say,
  onChange,
  onSubmit,
  onCancel,
}: {
  ref?: React.Ref<ComposerHandle>
  variant: 'main' | 'rc' | 'edt'
  /** A quiénes se puede etiquetar: los que ven la tarea. */
  people: readonly TeamMember[]
  label: string
  placeholder: string
  action: string
  busyLabel: string
  initial?: Draft | null
  autoFocus?: boolean
  say: Say
  /** Lo que hay escrito (`null`: nada). Para no perderlo si se cierra el panel. */
  onChange?: (draft: Draft | null) => void
  onSubmit: (draft: Draft) => Promise<boolean>
  onCancel?: () => void
}) {
  const { me, nameOf, ui } = useBoard()
  const editor = useRef<HTMLDivElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const caret = useRef<Range | null>(null)
  const images = useRef(new Map<string, DraftImage>())
  const [attachments, setAttachments] = useState<DraftAttachment[]>(initial?.attachments ?? [])
  const [mentioning, setMentioning] = useState<Mentioning | null>(null)
  const [busy, setBusy] = useState(false)

  const read = useCallback(
    (files: DraftAttachment[]): Draft => ({
      segments: editor.current ? readEditor(editor.current) : [],
      images: [...images.current.values()],
      attachments: files,
    }),
    [],
  )

  const changed = useCallback(
    (files: DraftAttachment[]) => {
      if (!editor.current) return
      const draft = read(files)
      // Un renglón vacío que deja el navegador taparía el texto de ayuda.
      if (draft.segments.length === 0 && !editor.current.textContent) {
        editor.current.replaceChildren()
      }
      onChange?.(isEmptyDraft(draft) ? null : draft)
    },
    [onChange, read],
  )

  const show = useCallback(
    (draft: Draft) => {
      if (!editor.current) return
      images.current = new Map(draft.images.map((image) => [image.id, image]))
      fillEditor(
        editor.current,
        draft.segments,
        (mention) => mentionLabel(mention, nameOf),
        (id) => images.current.get(id),
      )
      setAttachments(draft.attachments)
    },
    [nameOf],
  )

  // Al montarse, lo que había; después lo maneja quien escribe.
  // biome-ignore lint/correctness/useExhaustiveDependencies: solo la primera vez
  useEffect(() => {
    if (initial) show(initial)
    if (autoFocus && editor.current) {
      placeCaret(editor.current, caretOf(editor.current, null))
      if (variant !== 'main') editor.current.scrollIntoView({ block: 'nearest' })
    }
  }, [])

  const addFiles = useCallback(
    (files: readonly File[], point?: { x: number; y: number }) => {
      const target = editor.current
      if (!target) return
      let at = point ? caretAtPoint(target, point.x, point.y) : null
      const below: DraftAttachment[] = []
      let problem = ''
      for (const file of files) {
        const check = checkTaskFile(file)
        if (!check.ok) {
          problem = `${file.name}: ${check.message}`
          continue
        }
        const id = crypto.randomUUID()
        const kind = taskFileKind('file', check.mimeType)
        if (kind !== 'image') {
          below.push({ id, name: file.name, kind, file })
          continue
        }
        const image = { id, name: file.name, src: URL.createObjectURL(file), file }
        images.current.set(id, image)
        insertImage(target, at ?? caretOf(target, caret.current), image)
        // La próxima va atrás de esta.
        at = window.getSelection()?.getRangeAt(0).cloneRange() ?? null
        caret.current = at
      }
      const next = [...attachments, ...below]
      setAttachments(next)
      changed(next)
      if (problem) say(problem)
    },
    [attachments, changed, say],
  )

  useImperativeHandle(
    ref,
    () => ({
      focus: () => {
        if (editor.current) placeCaret(editor.current, caretOf(editor.current, caret.current))
      },
      addFiles,
    }),
    [addFiles],
  )

  /** ¿Se está escribiendo una etiqueta? Abre la lista pegada a la @. */
  const lookForMention = useCallback(() => {
    const target = editor.current
    const before = target && textBeforeCaret(target)
    const query = before ? mentionQuery(before.text) : null
    const options = query === null ? [] : mentionOptions(people, me, query)
    if (!before || query === null || options.length === 0) {
      setMentioning(null)
      return
    }
    const typed = document.createRange()
    typed.setStart(before.node, before.offset - query.length - 1)
    typed.setEnd(before.node, before.offset)
    const box = typed.getBoundingClientRect()
    const height = Math.min(260, options.length * 44 + 12)
    const bottom = window.visualViewport?.height ?? window.innerHeight
    setMentioning({
      options,
      index: 0,
      typed,
      left: Math.max(8, Math.min(box.left, window.innerWidth - 258)),
      top: box.bottom + 6 + height > bottom ? Math.max(8, box.top - height - 6) : box.bottom + 6,
    })
  }, [people, me])

  useEffect(() => {
    const onSelection = () => {
      const selection = window.getSelection()
      const inside =
        selection && selection.rangeCount > 0 && editor.current?.contains(selection.anchorNode)
      if (!inside) {
        setMentioning(null)
        return
      }
      caret.current = selection.getRangeAt(0).cloneRange()
      lookForMention()
    }
    document.addEventListener('selectionchange', onSelection)
    return () => document.removeEventListener('selectionchange', onSelection)
  }, [lookForMention])

  function mention(option: MentionOption) {
    if (!mentioning || !editor.current) return
    insertMention(editor.current, mentioning.typed, option.id, option.label)
    setMentioning(null)
    changed(attachments)
  }

  function startMention() {
    const target = editor.current
    if (!target) return
    placeCaret(target, caretOf(target, caret.current))
    const before = textBeforeCaret(target)?.text ?? ''
    typeText(before && !/[\s\u200B]$/.test(before) ? ' @' : '@')
    lookForMention()
  }

  function clear() {
    editor.current?.replaceChildren()
    caret.current = null
    images.current = new Map()
    setAttachments([])
    onChange?.(null)
  }

  async function submit() {
    if (busy) return
    const draft = read(attachments)
    if (isEmptyDraft(draft)) {
      if (variant === 'edt') say('Quedó vacío. Si no lo querés más, cancelá y después borralo.')
      editor.current?.focus()
      return
    }
    setMentioning(null)
    // Sin nada que subir se publica al toque: el campo se vacía ya y, si no sale, vuelve lo escrito.
    const instant = variant !== 'edt' && !hasUploads(draft)
    if (instant) clear()
    else setBusy(true)
    const ok = await onSubmit(draft)
    setBusy(false)
    if (ok && !instant && variant !== 'edt') clear()
    if (!ok && instant && editor.current && !editor.current.textContent) {
      show(draft)
      onChange?.(draft)
    }
  }

  return (
    <div className={cn('cmp', variant)} data-composer="">
      {/* biome-ignore lint/a11y/useSemanticElements: un <textarea> no puede llevar etiquetas ni fotos adentro */}
      <div
        ref={editor}
        className="ed"
        role="textbox"
        aria-multiline="true"
        aria-label={label}
        tabIndex={0}
        contentEditable={!busy}
        data-ph={placeholder}
        onInput={() => {
          changed(attachments)
          lookForMention()
        }}
        onBeforeInput={(event) => {
          // Negrita y cursiva con el teclado: el mensaje es texto.
          if (/^format/.test((event.nativeEvent as InputEvent).inputType)) event.preventDefault()
        }}
        onClick={(event) => {
          const remove = (event.target as HTMLElement).closest('[data-remove]')
          if (!remove) return
          remove.closest('.pi')?.remove()
          changed(attachments)
        }}
        onPaste={(event) => {
          event.preventDefault()
          const text = event.clipboardData.getData('text/plain')
          if (text) typeText(text)
          else addFiles([...event.clipboardData.files])
        }}
        onKeyDown={(event) => {
          if (mentioning) {
            const count = mentioning.options.length
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              const step = event.key === 'ArrowDown' ? 1 : count - 1
              setMentioning({ ...mentioning, index: (mentioning.index + step) % count })
            } else if (event.key === 'Enter' || event.key === 'Tab') {
              const option = mentioning.options[mentioning.index]
              if (option) mention(option)
            } else if (event.key === 'Escape') {
              event.stopPropagation()
              setMentioning(null)
            } else return
            event.preventDefault()
            return
          }
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault()
            void submit()
          }
          if (event.key === 'Escape' && onCancel) {
            event.stopPropagation()
            onCancel()
          }
        }}
      />

      {mentioning ? (
        <div className="men" style={{ left: mentioning.left, top: mentioning.top }}>
          {mentioning.options.map((option, index) => (
            <button
              key={option.id}
              type="button"
              tabIndex={-1}
              ref={(node) => {
                if (index === mentioning.index) node?.scrollIntoView({ block: 'nearest' })
              }}
              className={index === mentioning.index ? 'on' : undefined}
              // Sin esto el editor pierde el foco (y el cursor) antes del clic.
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => mention(option)}
            >
              {option.id.startsWith('*') ? (
                <span className="av" style={{ background: 'var(--soft)' }}>
                  <UsersRound aria-hidden />
                </span>
              ) : (
                <Avatar id={option.id} />
              )}
              {option.label}
            </button>
          ))}
        </div>
      ) : null}

      {attachments.length > 0 ? (
        <div className="pd">
          {attachments.map((attachment) => (
            <div key={attachment.id}>
              <FileIcon kind={attachment.kind} />
              <span className="clip">{attachment.name}</span>
              <button
                type="button"
                className="x"
                aria-label={`Quitar ${attachment.name}`}
                onClick={() => {
                  const next = attachments.filter((item) => item.id !== attachment.id)
                  setAttachments(next)
                  changed(next)
                }}
              >
                Quitar
              </button>
            </div>
          ))}
        </div>
      ) : null}

      <div className="act">
        <ToolButton label="Etiquetar a alguien" onClick={startMention} disabled={busy}>
          @
        </ToolButton>
        <ToolButton
          label="Adjuntar un archivo"
          disabled={busy}
          onClick={() => picker.current?.click()}
        >
          {variant === 'main' ? <FileText aria-hidden /> : <ImageIcon aria-hidden />}
          {variant === 'main' ? 'Archivo' : null}
        </ToolButton>
        <ToolButton
          label="Agregar un link"
          disabled={busy}
          onClick={() =>
            ui.dialog({
              kind: 'link',
              add: (url, name) => {
                const next = [...attachments, linkAttachment(url, name)]
                setAttachments(next)
                changed(next)
              },
            })
          }
        >
          <Link2 aria-hidden />
          {variant === 'main' ? 'Link' : null}
        </ToolButton>
        <button type="button" className="btn k" disabled={busy} onClick={() => void submit()}>
          {busy ? busyLabel : action}
        </button>
        {onCancel ? (
          <button type="button" className="btn" disabled={busy} onClick={onCancel}>
            Cancelar
          </button>
        ) : null}
      </div>

      <input
        ref={picker}
        type="file"
        hidden
        multiple
        accept={TASK_FILE_ACCEPT}
        aria-label="Elegir archivos"
        onChange={(event) => {
          addFiles([...(event.target.files ?? [])])
          event.target.value = ''
        }}
      />
    </div>
  )
}

function ToolButton({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string
  disabled: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      className="btn ib"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </button>
  )
}
