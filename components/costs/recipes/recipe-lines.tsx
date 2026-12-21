'use client'

import {
  ArrowDown,
  ArrowUp,
  CookingPot,
  Ellipsis,
  Link2,
  Package,
  Plus,
  Trash2,
} from 'lucide-react'
import { type KeyboardEvent, useMemo, useRef, useState, useTransition } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { saveEquiv } from '@/lib/costs/actions'
import type { LineCost, LineIssue } from '@/lib/costs/engine'
import { formatCost, formatCostFine, formatUnitCost } from '@/lib/costs/format'
import { labelKey, suggestTargets } from '@/lib/costs/suggest'
import type { Unit } from '@/lib/costs/types'
import type { EquivField } from '@/lib/costs/units'
import type { TargetOption } from '@/lib/costs/view'
import { cn } from '@/lib/utils'
import { CELL_INPUT, QtyInput, UnitSelect } from '../shared'
import { type PickedTarget, TargetPicker } from '../target-picker'
import { blankLine, type DraftLine, defaultUnitFor } from './draft'

const ISSUE_TEXT: Record<LineIssue, string> = {
  unlinked: 'Sin vincular',
  missing: 'Ya no existe',
  no_qty: 'Falta la cantidad',
  no_price: 'Sin precio',
  unit_mismatch: 'Falta una equivalencia',
  sub_empty: 'Preparación sin receta',
  sub_incomplete: 'Preparación incompleta',
  cycle: 'Se lleva a sí misma',
}

const EQUIV_ASK: Record<EquivField, { text: (name: string) => string; unit: string }> = {
  gPerU: { text: (name) => `¿Cuánto pesa una unidad de ${name}?`, unit: 'g' },
  mlPerU: { text: (name) => `¿Cuántos mililitros trae una unidad de ${name}?`, unit: 'ml' },
  kgPerL: { text: (name) => `¿Cuánto pesa un litro de ${name}?`, unit: 'kg' },
}

/**
 * Los ingredientes de la ficha, como una planilla: qué es, cuánto lleva y lo que cuesta ese renglón. Se carga sin
 * soltar el teclado: nombre, Enter (toma el parecido), cantidad, Enter (renglón nuevo).
 */
export function RecipeLines({
  slug,
  lines,
  costs,
  totalCents,
  options,
  optionByKey,
  blocked,
  onChange,
}: {
  slug: string
  lines: DraftLine[]
  /** El costo de cada renglón, por `uid`. */
  costs: ReadonlyMap<string, LineCost>
  totalCents: number
  options: ReadonlyArray<TargetOption>
  optionByKey: ReadonlyMap<string, TargetOption>
  blocked: ReadonlySet<string>
  onChange: (lines: DraftLine[]) => void
}) {
  const refs = useRef(new Map<string, HTMLElement>())
  const focus = (key: string) => {
    // Después de que React dibuje el renglón nuevo.
    requestAnimationFrame(() => refs.current.get(key)?.focus())
  }
  const register = (key: string) => (node: HTMLElement | null) => {
    if (node) refs.current.set(key, node)
    else refs.current.delete(key)
  }

  const patch = (uid: string, change: Partial<DraftLine>) =>
    onChange(lines.map((line) => (line.uid === uid ? { ...line, ...change } : line)))
  const remove = (uid: string) => {
    const next = lines.filter((line) => line.uid !== uid)
    onChange(next.length > 0 ? next : [blankLine()])
  }
  const move = (uid: string, delta: -1 | 1) => {
    const index = lines.findIndex((line) => line.uid === uid)
    const to = index + delta
    if (index < 0 || to < 0 || to >= lines.length) return
    const next = [...lines]
    const [line] = next.splice(index, 1)
    if (line) next.splice(to, 0, line)
    onChange(next)
  }
  const addAfter = (uid: string | null) => {
    const line = blankLine()
    const index = uid === null ? lines.length - 1 : lines.findIndex((l) => l.uid === uid)
    const next = [...lines]
    next.splice(index + 1, 0, line)
    onChange(next)
    focus(`label:${line.uid}`)
  }

  const pick = (line: DraftLine, picked: PickedTarget) => {
    if (picked === 'free') {
      patch(line.uid, { target: null, noCost: true })
      return
    }
    if (picked === 'none') {
      patch(line.uid, { target: null, noCost: false })
      return
    }
    patch(line.uid, {
      target: picked.key,
      noCost: false,
      label: line.label.trim() === '' ? picked.name : line.label,
      unit: line.unit ?? defaultUnitFor(picked),
    })
    focus(`qty:${line.uid}`)
  }

  return (
    <div>
      <div className="hidden grid-cols-[minmax(0,1fr)_5rem_4rem_6.25rem_2.25rem] items-center gap-2 border-b border-border/70 px-1 pb-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-muted-foreground md:grid">
        <span className="pl-1.5">Ingrediente</span>
        <span className="text-right">Cantidad</span>
        <span>Unidad</span>
        <span className="text-right">Cuesta</span>
        <span />
      </div>
      <ul className="divide-y divide-border/60">
        {lines.map((line, index) => (
          <LineRow
            key={line.uid}
            slug={slug}
            line={line}
            cost={costs.get(line.uid)}
            share={totalCents > 0 ? (costs.get(line.uid)?.cents ?? 0) / totalCents : 0}
            option={line.target ? optionByKey.get(line.target) : undefined}
            options={options}
            blocked={blocked}
            first={index === 0}
            last={index === lines.length - 1}
            register={register}
            onPatch={(change) => patch(line.uid, change)}
            onPick={(picked) => pick(line, picked)}
            onRemove={() => remove(line.uid)}
            onMove={(delta) => move(line.uid, delta)}
            onEnterQty={() => {
              const next = lines[index + 1]
              if (next) focus(`label:${next.uid}`)
              else addAfter(line.uid)
            }}
          />
        ))}
      </ul>
      <button
        type="button"
        onClick={() => addAfter(null)}
        className="mt-2 inline-flex h-10 items-center gap-2 rounded-lg px-2 text-sm font-medium text-primary outline-none transition-colors hover:bg-primary/8 focus-visible:ring-[3px] focus-visible:ring-ring/40"
      >
        <Plus className="size-4" aria-hidden />
        Agregar ingrediente
      </button>
    </div>
  )
}

function LineRow({
  slug,
  line,
  cost,
  share,
  option,
  options,
  blocked,
  first,
  last,
  register,
  onPatch,
  onPick,
  onRemove,
  onMove,
  onEnterQty,
}: {
  slug: string
  line: DraftLine
  cost: LineCost | undefined
  share: number
  option: TargetOption | undefined
  options: ReadonlyArray<TargetOption>
  blocked: ReadonlySet<string>
  first: boolean
  last: boolean
  register: (key: string) => (node: HTMLElement | null) => void
  onPatch: (change: Partial<DraftLine>) => void
  onPick: (picked: PickedTarget) => void
  onRemove: () => void
  onMove: (delta: -1 | 1) => void
  onEnterQty: () => void
}) {
  const [noteOpen, setNoteOpen] = useState(line.note !== null)
  const empty = line.label.trim() === '' && line.target === null && line.qty === null
  // El parecido más cercano a lo que se está escribiendo: Enter lo toma.
  const guess = useMemo(() => {
    if (line.target !== null || line.noCost || line.label.trim().length < 3) return null
    const best = suggestTargets(
      line.label,
      options
        .filter((o) => !blocked.has(o.key) && (o.kind === 'item' || o.recipeKind === 'prep'))
        .map((o) => ({ target: { kind: o.kind, id: o.id }, name: o.name })),
      1,
      0.6,
    )[0]
    if (!best) return null
    return options.find((o) => o.kind === best.target.kind && o.id === best.target.id) ?? null
  }, [line.label, line.target, line.noCost, options, blocked])

  const onLabelKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter') return
    event.preventDefault()
    if (guess) onPick(guess)
    else
      (
        event.currentTarget.closest('li')?.querySelector('[data-qty]') as HTMLElement | null
      )?.focus()
  }

  const issue = empty ? null : (cost?.issue ?? null)
  const needs = issue === 'unit_mismatch' ? (cost?.needs ?? null) : null

  // Si el renglón se llama igual que aquello a lo que apunta, la ficha de abajo no repite el nombre: muestra su precio.
  const sameName = option ? labelKey(option.name) === labelKey(line.label) : false
  const unitPrice =
    option && option.unitCents !== null ? formatUnitCost(option.unitCents, option.base) : null

  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 px-1 py-2.5 md:grid-cols-[minmax(0,1fr)_5rem_4rem_6.25rem_2.25rem] md:py-2">
      <input
        ref={register(`label:${line.uid}`)}
        value={line.label}
        onChange={(event) => onPatch({ label: event.target.value })}
        onKeyDown={onLabelKey}
        placeholder="Qué lleva (escribí y Enter)"
        aria-label="Ingrediente"
        maxLength={120}
        title={line.label}
        className={cn(
          CELL_INPUT,
          'col-start-1 row-start-1 border-transparent bg-transparent px-1.5 font-medium hover:border-input focus-visible:bg-background',
        )}
      />

      <div className="col-start-2 row-start-1 flex justify-end md:col-start-5">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-9 text-muted-foreground pointer-coarse:size-11"
              aria-label="Más opciones del ingrediente"
            >
              <Ellipsis className="size-4" aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52">
            <DropdownMenuCheckboxItem
              checked={noteOpen}
              onCheckedChange={(checked) => {
                setNoteOpen(checked === true)
                if (checked !== true) onPatch({ note: null })
              }}
            >
              Con una nota
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem
              checked={line.noCost}
              onCheckedChange={(checked) =>
                onPatch({ noCost: checked === true, target: checked === true ? null : line.target })
              }
            >
              No suma costo
            </DropdownMenuCheckboxItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem disabled={first} onSelect={() => onMove(-1)}>
              <ArrowUp className="size-4" aria-hidden />
              Subir
            </DropdownMenuItem>
            <DropdownMenuItem disabled={last} onSelect={() => onMove(1)}>
              <ArrowDown className="size-4" aria-hidden />
              Bajar
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={onRemove}
              className="text-destructive focus:text-destructive"
            >
              <Trash2 className="size-4" aria-hidden />
              Quitar
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {/* En el celular, cantidad, unidad y costo van en una fila abajo del nombre; en compu, cada uno en su columna. */}
      <div className="col-span-2 flex items-center gap-2 md:contents">
        <QtyInput
          ref={register(`qty:${line.uid}`)}
          data-qty
          value={line.qty}
          onValue={(qty) => onPatch({ qty })}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              onEnterQty()
            }
          }}
          disabled={line.noCost}
          aria-label="Cantidad"
          placeholder="0"
          invalid={issue === 'no_qty'}
          className="w-24 md:col-start-2 md:row-start-1 md:w-full"
        />
        <UnitSelect
          value={line.unit}
          onValue={(unit: Unit | null) => onPatch({ unit })}
          disabled={line.noCost}
          aria-label="Unidad"
          className="w-20 md:col-start-3 md:row-start-1 md:w-full"
        />
        <div className="ml-auto min-w-0 text-right md:col-start-4 md:row-start-1 md:ml-0">
          {line.noCost || empty ? (
            <span className="text-sm text-muted-foreground">—</span>
          ) : (
            <>
              <p
                className={cn(
                  'text-sm font-semibold tabular-nums',
                  cost?.cents === null ? 'text-muted-foreground' : '',
                )}
              >
                {cost?.cents === null || cost === undefined
                  ? '—'
                  : cost.cents < 10_000
                    ? formatCostFine(cost.cents)
                    : formatCost(cost.cents)}
              </p>
              {issue ? (
                needs && option ? (
                  <EquivFix slug={slug} option={option} field={needs.field} />
                ) : (
                  <p className="text-xs leading-tight font-medium text-warning-text">
                    {ISSUE_TEXT[issue]}
                  </p>
                )
              ) : share > 0.005 ? (
                <span
                  className="mt-1 ml-auto hidden h-1 w-full max-w-20 overflow-hidden rounded-full bg-secondary md:block"
                  aria-hidden
                  title={`${Math.round(share * 100)} % del costo de la ficha`}
                >
                  <span
                    className="block h-full rounded-full bg-warning/80"
                    style={{ width: `${Math.min(share * 100, 100)}%` }}
                  />
                </span>
              ) : null}
            </>
          )}
        </div>
      </div>

      {/* Abajo, en UNA línea: a qué insumo o preparación apunta (y lo que cuesta), cómo lo dice el papel y la nota. */}
      {empty && !noteOpen ? null : (
        <div className="col-span-2 flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 pl-1.5 md:col-span-4 md:col-start-1 md:-mt-1">
          {line.noCost ? (
            <TargetPicker
              options={options}
              value={null}
              label={line.label}
              blocked={blocked}
              onPick={onPick}
            >
              <button
                type="button"
                className="rounded-md bg-secondary px-1.5 py-0.5 text-xs font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              >
                No suma costo
              </button>
            </TargetPicker>
          ) : option ? (
            <TargetPicker
              options={options}
              value={line.target}
              label={line.label}
              blocked={blocked}
              onPick={onPick}
            >
              <button
                type="button"
                title={`${option.kind === 'recipe' ? 'Preparación' : 'Insumo de Compras'}: ${option.name}. Tocá para cambiarlo.`}
                className="inline-flex max-w-full items-center gap-1 rounded-md py-0.5 pr-1 text-xs text-muted-foreground outline-none transition-colors hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              >
                {option.kind === 'recipe' ? (
                  <CookingPot className="size-3.5 shrink-0 text-primary" aria-hidden />
                ) : (
                  <Package className="size-3.5 shrink-0" aria-hidden />
                )}
                <span className="truncate">
                  {sameName
                    ? (unitPrice ??
                      (option.kind === 'recipe' ? 'Preparación' : 'Insumo de Compras'))
                    : `${option.name}${unitPrice ? ` · ${unitPrice}` : ''}`}
                </span>
              </button>
            </TargetPicker>
          ) : empty ? null : (
            <>
              <TargetPicker
                options={options}
                value={null}
                label={line.label}
                blocked={blocked}
                onPick={onPick}
              >
                <button
                  type="button"
                  className="inline-flex items-center gap-1 rounded-md border border-dashed border-warning px-1.5 py-0.5 text-xs font-semibold text-warning-text outline-none transition-colors hover:bg-warning/12 focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <Link2 className="size-3.5" aria-hidden />
                  Vincular
                </button>
              </TargetPicker>
              {guess ? (
                <button
                  type="button"
                  onClick={() => onPick(guess)}
                  className="rounded-md px-1 py-0.5 text-xs text-muted-foreground underline decoration-dotted underline-offset-4 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                >
                  ¿{guess.name}?
                </button>
              ) : null}
            </>
          )}
          {line.qtyText && line.qtyText !== '' ? (
            <span
              className="shrink-0 text-xs text-muted-foreground/80"
              title="Como lo dice la ficha de papel"
            >
              «{line.qtyText}»
            </span>
          ) : null}
          {noteOpen ? (
            <input
              value={line.note ?? ''}
              onChange={(event) =>
                onPatch({ note: event.target.value === '' ? null : event.target.value })
              }
              placeholder="Nota para quien cocina (tostado, en pluma fina…)"
              aria-label="Nota del ingrediente"
              maxLength={300}
              title={line.note ?? undefined}
              className="h-7 min-w-32 flex-1 rounded-md border border-transparent bg-transparent px-1.5 text-xs text-muted-foreground italic outline-none transition-colors placeholder:not-italic hover:border-input focus-visible:border-ring focus-visible:bg-background focus-visible:text-foreground focus-visible:not-italic focus-visible:ring-[3px] focus-visible:ring-ring/40 pointer-coarse:h-10 pointer-coarse:text-base"
            />
          ) : null}
        </div>
      )}
    </li>
  )
}

/** «Falta una equivalencia»: se pregunta acá mismo y destraba todas las fichas que usan eso en esa medida. */
function EquivFix({
  slug,
  option,
  field,
}: {
  slug: string
  option: TargetOption
  field: EquivField
}) {
  const [open, setOpen] = useState(false)
  const [value, setValue] = useState<number | null>(null)
  const [pending, startTransition] = useTransition()
  const ask = EQUIV_ASK[field]
  const save = () => {
    if (value === null || value <= 0) return
    startTransition(async () => {
      const result = await saveEquiv({
        slug,
        target: { kind: option.kind, id: option.id },
        field,
        value,
      })
      if (!result.ok) {
        toast.error(result.message)
        return
      }
      toast.success('Listo: ya se puede calcular.')
      setOpen(false)
    })
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="text-xs font-semibold text-warning-text underline decoration-dotted underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          Falta una equivalencia
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 space-y-3">
        <p className="text-sm font-medium text-pretty">{ask.text(option.name)}</p>
        <p className="text-xs text-muted-foreground text-pretty">
          La ficha lo pide en una medida y se compra en otra. Con este dato se calculan todas las
          fichas que lo usan así.
        </p>
        <div className="flex items-center gap-2">
          <QtyInput
            value={value}
            onValue={setValue}
            aria-label={ask.text(option.name)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                save()
              }
            }}
          />
          <span className="text-sm text-muted-foreground">{ask.unit}</span>
          <Button
            type="button"
            size="sm"
            className="h-9"
            disabled={pending || value === null || value <= 0}
            onClick={save}
          >
            Guardar
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}
