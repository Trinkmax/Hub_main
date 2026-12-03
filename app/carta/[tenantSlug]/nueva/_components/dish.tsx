'use client'

import { Star } from 'lucide-react'
import { Fragment } from 'react'
import type { ItemTag } from '@/lib/item-tags/queries'
import { describe } from '@/lib/menu/carta'
import type { ArtKey, ArtTone } from '@/lib/menu/carta-art'
import type { MenuItem } from '@/lib/menu/queries'
import { cn } from '@/lib/utils'
import { formatARS } from '../../_components/format'
import { Art } from './art'

/**
 * Abrir la ficha de un producto: cuál es y desde qué renglón. La ficha crece desde ese renglón y, al
 * cerrarse, vuelve a él.
 */
export type OpenDish = (item: MenuItem, from: HTMLElement) => void

/**
 * Las etiquetas del producto: un punto con el color que eligió el bar y el nombre en la tinta de la
 * carta. El color avisa sin pintar un cartel de otro color sobre el papel.
 */
export function DishTags({
  tags,
  className,
}: {
  tags: ItemTag[]
  className?: string
}): React.JSX.Element | null {
  if (tags.length === 0) return null
  return (
    <ul className={cn('flex flex-wrap gap-x-3 gap-y-1', className)}>
      {tags.map((tag) => (
        <li
          key={tag.id}
          className="flex items-center gap-1.5 text-[0.75rem] font-medium leading-none"
        >
          <span
            aria-hidden
            className="size-[0.4375rem] rounded-full"
            style={{ backgroundColor: tag.color }}
          />
          {tag.name}
        </li>
      ))}
    </ul>
  )
}

/** El nombre con los tramos que coinciden con lo buscado marcados. */
function Highlighted({ text, ranges }: { text: string; ranges: Array<[number, number]> }) {
  if (ranges.length === 0) return text
  const parts: React.ReactNode[] = []
  let cursor = 0
  for (const [from, to] of ranges) {
    if (from > cursor)
      parts.push(<Fragment key={`t${cursor}`}>{text.slice(cursor, from)}</Fragment>)
    parts.push(<mark key={`m${from}`}>{text.slice(from, to)}</mark>)
    cursor = to
  }
  if (cursor < text.length) parts.push(<Fragment key={`t${cursor}`}>{text.slice(cursor)}</Fragment>)
  return parts
}

/**
 * La descripción, entera: sin foto, lo que se lee es el plato, y tener que tocarlo para terminar de leer
 * qué trae es un paso de más.
 */
function RowDescription({ text }: { text: string | null }): React.JSX.Element | null {
  const { lead, body } = describe(text)
  if (!lead && !body) return null
  return (
    <div className="mt-1.5 max-w-[34rem] text-[0.875rem] leading-[1.5] text-(--carta-soft)">
      {lead ? <p className="font-medium text-foreground/85">{lead}</p> : null}
      {body ? <p className="line-clamp-6 whitespace-pre-line text-pretty">{body}</p> : null}
    </div>
  )
}

/** Un producto en la lista de su sección o entre los resultados del buscador. */
export function DishRow({
  item,
  onOpen,
  ranges,
  where,
  art,
  tone = 'butter',
}: {
  item: MenuItem
  onOpen: OpenDish
  /** En el buscador: qué parte del nombre coincide. */
  ranges?: Array<[number, number]>
  /** En el buscador: en qué lugar de la carta está. */
  where?: string
  /** En el buscador: su dibujo, en chico, para distinguir de un vistazo una cosa de otra. */
  art?: ArtKey
  tone?: ArtTone
}): React.JSX.Element {
  return (
    <button
      type="button"
      data-dish={item.id}
      onClick={(event) => onOpen(item, event.currentTarget)}
      className="carta-press carta-focus flex w-full items-start gap-3.5 rounded-xl py-[1.125rem] text-left"
    >
      {art ? (
        <span
          data-tone={tone}
          className="flex size-12 shrink-0 items-center justify-center rounded-2xl"
        >
          <Art art={art} play={false} className="size-9" />
        </span>
      ) : null}
      <div className="min-w-0 flex-1">
        {item.featured ? (
          <p className="mb-1.5 flex items-center gap-1.5 text-[0.8125rem] font-semibold text-(--warning-text)">
            <Star className="size-3.5 fill-current" aria-hidden />
            Recomendado
          </p>
        ) : null}
        <div className="flex items-baseline justify-between gap-5">
          <h3 className="text-[1.0625rem] font-semibold leading-[1.25] tracking-[-0.014em] text-pretty">
            <Highlighted text={item.name} ranges={ranges ?? []} />
          </h3>
          <p className="shrink-0 text-[1rem] font-semibold tracking-[-0.01em] text-(--carta-green)">
            {formatARS(item.price_cents)}
          </p>
        </div>
        {where ? (
          <p className="mt-1 text-[0.8125rem] leading-snug text-(--carta-soft)">{where}</p>
        ) : (
          <RowDescription text={item.description} />
        )}
        <DishTags tags={item.tags} className="mt-2.5" />
      </div>
    </button>
  )
}
