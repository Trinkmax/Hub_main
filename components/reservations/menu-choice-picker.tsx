'use client'

import { Check, Minus, Plus, Settings2, UtensilsCrossed } from 'lucide-react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import Link from 'next/link'
import { useId, useRef } from 'react'
import { Switch } from '@/components/ui/switch'
import {
  addOne,
  courseNoun,
  type EventMenu,
  type EventMenuCourse,
  type MenuCounts,
  menuProgress,
  progressSentence,
  removeOne,
  setAll,
} from '@/lib/salon/event-menu'
import { cn } from '@/lib/utils'
import { dishTone } from './dish-tone'

/**
 * «Qué come cada uno»: el menú a elegir de un evento (Navidad, Año Nuevo) en el alta y la edición de la reserva.
 *
 * Se elige paso por paso, como lo dicta el cliente por teléfono: «somos 5, tres Vitel y dos tofu; de principal dos
 * arrollado, un bife y dos zucchini». Cada plato es una tarjeta: tocarla suma una persona, «−» la saca y «Los 5» pone a
 * todos. Con el paso completo, un toque en otro plato le saca el lugar al grueso (el plato que hace más que nadie
 * tocaron): «Los 5» en Vitel y dos toques en tofu = 3 y 2, sin bajar primero.
 *
 * Arriba de cada paso, un punto por comensal: se van llenando con el color de su plato y los que faltan quedan vacíos.
 * Así se ve «cada comensal» sin tener que cargar a cada uno por separado.
 *
 * Que falte alguno se puede (la reserva entra hoy y deciden después), pero hay que decirlo: «Lo eligen más adelante».
 * Lo que sobra (la mesa bajó de gente) no se guarda.
 */

export function MenuChoicePicker({
  menu,
  eventName,
  guests,
  counts,
  onChange,
  later,
  onLaterChange,
  manageHref,
  error,
  className,
}: {
  menu: EventMenu
  /** «Cena de Navidad»: de qué evento es el menú. */
  eventName: string
  /** La gente de la reserva: cada paso se completa con esa cantidad. */
  guests: number
  counts: MenuCounts
  onChange: (next: MenuCounts) => void
  /** «Lo eligen más adelante»: deja guardar con platos por elegir. */
  later: boolean
  onLaterChange: (later: boolean) => void
  /** Dónde se edita el menú. Solo para quien puede (permiso de formatos). */
  manageHref?: string
  /** El error de guardar (falta decir algo o sobran platos). */
  error?: string | null
  className?: string
}) {
  // Qué plato se tocó y en qué orden, por paso: decide de dónde sale el lugar con el paso completo.
  const history = useRef<Record<string, string[]>>({})
  const total = Math.max(0, Math.floor(Number(guests) || 0))
  const progress = menuProgress(menu, counts, total)
  const sentence = progressSentence(progress)
  const statusId = useId()
  const laterId = useId()

  function touch(courseId: string, optionId: string) {
    const list = history.current[courseId] ?? []
    history.current[courseId] = [...list.filter((id) => id !== optionId), optionId]
  }

  function add(course: EventMenuCourse, optionId: string) {
    const next = addOne(counts, course.id, optionId, total, history.current[course.id] ?? [])
    touch(course.id, optionId)
    if (next !== counts) onChange(next)
  }

  function remove(course: EventMenuCourse, optionId: string) {
    const next = removeOne(counts, course.id, optionId)
    if (next !== counts) onChange(next)
  }

  function all(course: EventMenuCourse, optionId: string) {
    history.current[course.id] = [optionId]
    onChange(setAll(counts, course.id, optionId, total))
  }

  const included = menu.included
  const courseNames = menu.courses.map((c) => c.name.toLocaleLowerCase('es-AR'))

  return (
    <div className={cn('space-y-4', className)}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <p className="text-[13px] leading-snug text-muted-foreground">
          <span className="font-medium text-foreground">{eventName}</span>: cada uno elige{' '}
          {joinEs(courseNames.map((n) => `${articleFor(n)} ${n}`))}. Se puede mezclar la de un menú
          con la de otro.
        </p>
        {manageHref ? (
          <Link
            href={manageHref}
            className="inline-flex items-center gap-1 text-[11px] text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
          >
            <Settings2 className="size-3" aria-hidden />
            Editar el menú
          </Link>
        ) : null}
      </div>

      {menu.courses.map((course) => {
        const tally = progress.courses.find((c) => c.course.id === course.id)
        return (
          <CourseBlock
            key={course.id}
            course={course}
            guests={total}
            counts={counts[course.id] ?? {}}
            chosen={tally?.chosen ?? 0}
            onAdd={(optionId) => add(course, optionId)}
            onRemove={(optionId) => remove(course, optionId)}
            onAll={(optionId) => all(course, optionId)}
          />
        )
      })}

      {included.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
            Para todos
          </span>
          {included.map((item) => (
            <span
              key={item.id}
              title={item.detail ?? undefined}
              className="inline-flex max-w-full items-center gap-1 rounded-full border border-border/70 bg-background/60 px-2.5 py-1 text-[12px] leading-tight"
            >
              <Check className="size-3 shrink-0 text-success" aria-hidden />
              <span className="shrink-0 font-medium">{item.name}</span>
              {/* `min-w-0`: sin esto el detalle no se achica y el renglón ensancha todo el formulario en el celular. */}
              {item.detail ? (
                <span className="min-w-0 truncate text-muted-foreground">· {item.detail}</span>
              ) : null}
            </span>
          ))}
        </div>
      ) : null}

      {/* Cómo viene: listo, falta (con «lo eligen más adelante») o sobra. */}
      <div id={statusId} aria-live="polite" className="space-y-2">
        {progress.state === 'complete' ? (
          <p className="inline-flex items-center gap-1.5 text-[13px] font-medium text-foreground">
            <span className="flex size-5 items-center justify-center rounded-full bg-success text-success-foreground">
              <Check className="size-3" aria-hidden />
            </span>
            Listo: {joinEs(menu.courses.map((c) => `${total} ${courseNoun(c.name, total)}`))}.
          </p>
        ) : progress.state === 'over' ? (
          <p className="rounded-lg border border-destructive/50 bg-destructive/5 px-3 py-2 text-[13px] text-foreground">
            <span className="font-medium">{sentence}</span> Son {total}{' '}
            {total === 1 ? 'persona' : 'personas'}: bajá los que sobran.
          </p>
        ) : (
          <div
            className={cn(
              'flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-lg border px-3 py-2',
              later ? 'border-warning/50 bg-warning/10' : 'border-border/70 bg-background/50',
              error && !later ? 'border-destructive/60 bg-destructive/5' : null,
            )}
          >
            <p className="text-[13px] text-foreground">
              <span className="font-medium">{sentence}</span>{' '}
              <span className="text-muted-foreground">
                {later
                  ? 'Queda pendiente y se ve en ámbar hasta que lo completen.'
                  : 'Si todavía no saben, marcalo y se completa después.'}
              </span>
            </p>
            <span className="flex items-center gap-2 text-[13px] font-medium">
              <Switch id={laterId} checked={later} onCheckedChange={onLaterChange} />
              <label htmlFor={laterId} className="cursor-pointer">
                Lo eligen más adelante
              </label>
            </span>
          </div>
        )}
        {error && !(progress.state !== 'over' && later) ? (
          <p className="text-sm text-destructive">{error}</p>
        ) : null}
      </div>
    </div>
  )
}

function CourseBlock({
  course,
  guests,
  counts,
  chosen,
  onAdd,
  onRemove,
  onAll,
}: {
  course: EventMenuCourse
  guests: number
  counts: Record<string, number>
  chosen: number
  onAdd: (optionId: string) => void
  onRemove: (optionId: string) => void
  onAll: (optionId: string) => void
}) {
  const labelId = useId()
  const full = guests > 0 && chosen === guests
  const over = chosen > guests
  const slices = course.options.map((option, index) => ({
    id: option.id,
    tone: dishTone(index),
    qty: counts[option.id] ?? 0,
  }))
  return (
    <fieldset aria-labelledby={labelId} className="min-w-0 space-y-2 border-0 p-0">
      <div className="flex items-center justify-between gap-3">
        <h3
          id={labelId}
          className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground"
        >
          {course.name}
        </h3>
        <div className="flex min-w-0 items-center gap-2">
          <SeatDots guests={guests} slices={slices} />
          <span
            className={cn(
              'shrink-0 font-mono text-[12px] tabular-nums',
              over
                ? 'font-semibold text-destructive'
                : full
                  ? 'font-semibold text-foreground'
                  : 'text-muted-foreground',
            )}
          >
            {chosen} de {guests}
          </span>
        </div>
      </div>
      {/* Dos por fila como mucho: el formulario es una columna angosta y con tres el nombre y el contador no
          entran juntos. */}
      <div className="grid gap-2 sm:grid-cols-2">
        {course.options.map((option, index) => (
          <DishTile
            key={option.id}
            index={index}
            name={option.name}
            detail={option.detail}
            count={counts[option.id] ?? 0}
            guests={guests}
            courseEmpty={chosen === 0}
            onAdd={() => onAdd(option.id)}
            onRemove={() => onRemove(option.id)}
            onAll={() => onAll(option.id)}
          />
        ))}
      </div>
    </fieldset>
  )
}

function DishTile({
  index,
  name,
  detail,
  count,
  guests,
  courseEmpty,
  onAdd,
  onRemove,
  onAll,
}: {
  index: number
  name: string
  detail: string | null
  count: number
  guests: number
  courseEmpty: boolean
  onAdd: () => void
  onRemove: () => void
  onAll: () => void
}) {
  const reduce = useReducedMotion()
  const tone = dishTone(index)
  const picked = count > 0
  // «Los 5»: el atajo de «todos lo mismo». Con el paso vacío se ve siempre (es lo primero que se hace); después, al
  // pasar por encima o en pantallas táctiles.
  const showAll = guests > 1 && count < guests
  return (
    <div
      style={{ ['--tone' as string]: tone }}
      className={cn(
        'group relative flex min-h-16 items-center gap-3 rounded-xl border p-3 pr-2',
        'transition-[background-color,border-color,box-shadow] duration-[var(--duration-fast)] ease-[var(--ease-out)]',
        picked
          ? 'border-(--tone)/45 bg-(--tone)/7 shadow-xs'
          : 'border-border/70 bg-card/50 hover:border-border hover:bg-secondary/60',
      )}
    >
      {/* Toda la tarjeta suma uno: es lo que se hace mientras el cliente dicta. */}
      <button
        type="button"
        onClick={onAdd}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === '-') {
            e.preventDefault()
            onRemove()
          } else if (e.key === 'ArrowUp' || e.key === '+') {
            e.preventDefault()
            onAdd()
          }
        }}
        aria-label={`Sumar uno: ${name}. Van ${count}.`}
        className="absolute inset-0 rounded-xl focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40"
      />
      <span
        aria-hidden
        className={cn(
          'pointer-events-none flex size-7 shrink-0 items-center justify-center rounded-lg font-mono text-[13px] font-semibold tabular-nums',
          'transition-colors duration-[var(--duration-fast)]',
          picked ? 'bg-(--tone) text-background' : 'bg-secondary text-muted-foreground',
        )}
      >
        {index + 1}
      </span>
      <span className="pointer-events-none min-w-0 flex-1">
        <span className="block font-medium leading-snug">{name}</span>
        {detail ? (
          <span className="mt-0.5 line-clamp-2 block text-[12px] leading-snug text-muted-foreground">
            {detail}
          </span>
        ) : null}
      </span>
      {/* Encima de la tarjeta, pero sin comerse el toque: solo el «−» es un botón aparte. */}
      <span className="pointer-events-none relative z-10 flex shrink-0 items-center gap-0.5">
        <AnimatePresence initial={false}>
          {picked ? (
            <motion.button
              key="minus"
              type="button"
              initial={reduce ? false : { opacity: 0, scale: 0.7 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.7 }}
              transition={{ duration: 0.14 }}
              onClick={onRemove}
              aria-label={`Uno menos: ${name}`}
              className="pointer-events-auto flex size-9 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-background/80 hover:text-foreground pointer-coarse:size-10"
            >
              <Minus className="size-4" aria-hidden />
            </motion.button>
          ) : null}
        </AnimatePresence>
        <span
          aria-hidden
          className={cn(
            'pointer-events-none flex min-w-8 justify-center font-mono text-xl font-semibold tabular-nums',
            picked ? 'text-foreground' : 'text-muted-foreground/50',
          )}
        >
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.span
              key={count}
              initial={reduce ? false : { y: -8, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              exit={reduce ? { opacity: 0 } : { y: 8, opacity: 0 }}
              transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
            >
              {count}
            </motion.span>
          </AnimatePresence>
        </span>
        <span
          aria-hidden
          className="pointer-events-none flex size-9 items-center justify-center rounded-lg text-muted-foreground transition-colors group-hover:text-foreground pointer-coarse:size-10"
        >
          <Plus className="size-4" />
        </span>
      </span>
      {showAll ? (
        <button
          type="button"
          onClick={onAll}
          className={cn(
            'absolute -top-2 right-2 z-10 rounded-full border border-border bg-background px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground shadow-xs',
            'transition-[opacity,color] duration-[var(--duration-fast)] hover:text-foreground focus-visible:opacity-100',
            courseEmpty
              ? 'opacity-100'
              : 'opacity-0 group-hover:opacity-100 pointer-coarse:opacity-100',
          )}
        >
          {guests === 2 ? 'Los dos' : `Los ${guests}`}
        </button>
      ) : null}
    </div>
  )
}

/**
 * Un punto por comensal, llenos con el color de su plato y vacíos los que faltan. Con más de 12 personas, una barra
 * partida en la misma proporción (los puntos ya no entrarían).
 */
export function SeatDots({
  guests,
  slices,
  className,
}: {
  guests: number
  slices: ReadonlyArray<{ id: string; tone: string; qty: number }>
  className?: string
}) {
  const reduce = useReducedMotion()
  if (guests <= 0) return null
  const seats: Array<string | null> = []
  for (const slice of slices) for (let i = 0; i < slice.qty; i++) seats.push(slice.tone)
  const shown = seats.slice(0, guests)
  while (shown.length < guests) shown.push(null)

  if (guests > 12) {
    return (
      <span
        aria-hidden
        className={cn(
          'flex h-2 w-28 overflow-hidden rounded-full bg-muted ring-1 ring-border/60',
          className,
        )}
      >
        {slices.map((slice) =>
          slice.qty > 0 ? (
            <motion.span
              key={slice.id}
              layout={!reduce}
              className="h-full"
              style={{
                backgroundColor: slice.tone,
                width: `${(Math.min(slice.qty, guests) / guests) * 100}%`,
              }}
            />
          ) : null,
        )}
      </span>
    )
  }
  return (
    <span aria-hidden className={cn('flex items-center gap-1', className)}>
      {shown.map((tone, i) => (
        <span
          // biome-ignore lint/suspicious/noArrayIndexKey: el lugar en la mesa ES el índice
          key={i}
          style={tone ? { backgroundColor: tone, borderColor: tone } : undefined}
          className={cn(
            'size-2.5 rounded-full border-[1.5px] transition-[background-color,border-color,transform] duration-200 ease-[var(--ease-out)] motion-reduce:transition-none',
            tone ? 'scale-100' : 'scale-90 border-border bg-transparent',
          )}
        />
      ))}
    </span>
  )
}

/** «una entrada», «un principal», «un postre». */
function articleFor(noun: string): string {
  return /a$/.test(noun.trim()) ? 'una' : 'un'
}

function joinEs(parts: string[]): string {
  if (parts.length <= 1) return parts.join('')
  return `${parts.slice(0, -1).join(', ')} y ${parts[parts.length - 1]}`
}

/** El ícono del bloque, para quien lo arma dentro de su formulario. */
export const MenuIcon = UtensilsCrossed
