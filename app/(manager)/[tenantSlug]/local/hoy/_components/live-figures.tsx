'use client'

import type { LucideIcon } from 'lucide-react'
import { Armchair, Clock3, HandCoins, Receipt, ShoppingBag, UsersRound } from 'lucide-react'
import { useEffect, useState } from 'react'
import { formatCentsShort } from '@/lib/money'
import { spotWords } from '@/lib/pos/place'
import type { LiveReport } from '@/lib/pos/today/live'
import { cn } from '@/lib/utils'
import { count, durationShort } from './words'

const money = (cents: number) => formatCentsShort(cents)

type Figure = {
  key: string
  icon: LucideIcon
  label: string
  value: string
  note: string
  /** Hay algo para mirar (la cuenta pedida espera). */
  flag?: boolean
}

/**
 * El salón en una fila: hoy, lo que está pasando ahora (mesas abiertas, gente sentada, quién pidió la
 * cuenta, la mesa que más lleva); un día que ya pasó, cómo cerró. Más el per cápita y lo que deja una
 * mesa, que sirven siempre.
 */
export function LiveFigures({ report }: { report: LiveReport }) {
  const { floor, money: m } = report
  const [now, setNow] = useState<number | null>(null)
  useEffect(() => {
    if (!report.isToday) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [report.isToday])

  const perPerson: Figure = {
    key: 'per-capita',
    icon: UsersRound,
    label: 'Por persona',
    value: floor.perPersonCents === null ? '—' : money(floor.perPersonCents),
    note:
      floor.closedPeople > 0
        ? `${count(floor.closedPeople, 'persona', 'personas')} en ${count(floor.closedTables, 'mesa cobrada', 'mesas cobradas')}`
        : report.isToday
          ? 'Sin mesas cobradas todavía'
          : 'Sin mesas cobradas',
  }
  const perTable: Figure = {
    key: 'por-mesa',
    icon: Receipt,
    label: 'Por mesa',
    value: floor.averageTableCents === null ? '—' : money(floor.averageTableCents),
    // Lo del mostrador no es una mesa: se dice acá, para que el total cierre con lo cobrado.
    note:
      floor.counterSales > 0
        ? `Y ${money(floor.counterCents)} en ${count(floor.counterSales, 'venta', 'ventas')} de mostrador`
        : 'Lo que deja una mesa cobrada',
  }

  const figures: Figure[] = report.isToday
    ? [
        {
          key: 'abiertas',
          icon: Armchair,
          label: 'Mesas abiertas',
          value: String(floor.openTables),
          note: floor.openTables > 0 ? `${money(m.openCents)} por cobrar` : 'El salón está vacío',
        },
        {
          key: 'sentados',
          icon: UsersRound,
          label: 'Gente ahora',
          value: String(floor.seatedPeople),
          note:
            floor.closedPeople > 0
              ? `${count(floor.closedPeople + floor.seatedPeople, 'persona', 'personas')} en el día`
              : 'Sentadas en las mesas abiertas',
        },
        {
          key: 'cuenta',
          icon: HandCoins,
          label: 'Piden la cuenta',
          value: String(floor.waitingBill),
          note: floor.waitingBill > 0 ? 'Esperan para pagar' : 'Nadie esperando',
          flag: floor.waitingBill > 0,
        },
        {
          key: 'larga',
          icon: Clock3,
          label: 'La más larga',
          value:
            floor.oldest && now !== null
              ? durationShort(now - Date.parse(floor.oldest.openedAt))
              : '—',
          note: floor.oldest ? spotWords(floor.oldest.label) : 'Sin mesas abiertas',
        },
        { ...perPerson, icon: UsersRound },
        perTable,
      ]
    : [
        {
          key: 'cobradas',
          icon: Receipt,
          label: 'Mesas cobradas',
          value: String(floor.closedTables),
          note: count(floor.closedPeople, 'persona', 'personas'),
        },
        {
          key: 'productos',
          icon: ShoppingBag,
          label: 'Productos',
          value: m.orderedUnits.toLocaleString('es-AR'),
          note: 'Unidades comandadas',
        },
        perPerson,
        perTable,
        {
          key: 'propinas',
          icon: HandCoins,
          label: 'Propinas',
          value: money(m.tipCents),
          note: 'Aparte de lo cobrado',
        },
      ]

  return (
    <section aria-label="El salón" data-testid="hoy-salon" className="@container">
      {/* Una sola fila en cuanto entra (por el ancho de la pantalla, no de la ventana: con el menú
          abierto, una notebook de 1190 px tiene lugar para las seis). */}
      <dl
        className={cn(
          'card-hairline grid grid-cols-2 overflow-hidden rounded-2xl border bg-card shadow-xs @lg:grid-cols-3',
          figures.length === 6 ? '@3xl:grid-cols-6' : '@3xl:grid-cols-5',
        )}
      >
        {figures.map((figure) => {
          const Icon = figure.icon
          return (
            <div
              key={figure.key}
              className="-ms-px -mt-px min-w-0 border-s border-t border-border/60 px-4 py-3.5"
            >
              <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <Icon aria-hidden className="size-3.5 shrink-0" />
                <span className="truncate">{figure.label}</span>
              </dt>
              <dd
                className={cn(
                  'mt-1 font-serif text-2xl font-semibold leading-tight tracking-tight',
                  figure.flag && 'text-warning-text',
                )}
              >
                {figure.value}
              </dd>
              <dd className="mt-0.5 line-clamp-2 text-xs text-muted-foreground text-pretty">
                {figure.note}
              </dd>
            </div>
          )
        })}
      </dl>
    </section>
  )
}
