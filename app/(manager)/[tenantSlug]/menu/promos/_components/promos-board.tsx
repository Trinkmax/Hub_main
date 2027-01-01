'use client'

import {
  ArrowDown,
  ArrowUp,
  CopyPlus,
  Ellipsis,
  Eye,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  TriangleAlert,
  UserRoundCheck,
} from 'lucide-react'
import { useRouter } from 'next/navigation'
import { useEffect, useMemo, useOptimistic, useState, useTransition } from 'react'
import { toast } from 'sonner'
import { AdmHeader, AdmPage } from '@/components/administracion/kit/adm-page'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Switch } from '@/components/ui/switch'
import { archivePromo, orderPromos, promoOpenTables, setPromoActive } from '@/lib/promos/actions'
import {
  draftOf,
  type EditorMenu,
  flatPriceWords,
  newDraft,
  type PromoDraft,
} from '@/lib/promos/draft'
import { appliedWords, willChange } from '@/lib/promos/open-tables'
import type { PromoRow } from '@/lib/promos/queries'
import { promoStatus, statusWords } from '@/lib/promos/schedule'
import { scopeItemIds } from '@/lib/promos/scope'
import { type PromoStat, statWords } from '@/lib/promos/stats'
import type { PromoKind } from '@/lib/promos/types'
import { conditionsWords, promoDoes, promoHero } from '@/lib/promos/words'
import { cn } from '@/lib/utils'
import { useMinuteNow } from '../../_components/availability-field'
import { KindPicker } from './kind-picker'
import { type OpenTablesAsk, OpenTablesDialog } from './open-tables-dialog'
import { PromoCouponCard } from './promo-coupon'
import { PromoEditor } from './promo-editor'

/**
 * Las promos del bar (docs/features/promos.md). Cada una es un vale: cuánto, qué es, con qué se paga, cuándo corre y cómo
 * viene. Se prende y se apaga de un toque, y vale en el momento: la comanda de todos los mozos se entera sola.
 */

/** Sin señal, la acción no contesta: se dice y la lista vuelve a como estaba. */
const OFFLINE = {
  ok: false as const,
  code: 'offline',
  message: 'No se cambió nada: parece que no hay conexión. Probá de nuevo.',
}

type Open = { promo: PromoRow | null; draft: PromoDraft; key: string }

type Change =
  | { kind: 'active'; id: string; on: boolean }
  | { kind: 'gone'; id: string }
  | { kind: 'order'; ids: string[] }

export function PromosBoard({
  tenantSlug,
  timeZone,
  promos,
  stats,
  menu,
  branches,
  branchId,
  canSeeCarta,
  openId,
  startKind,
}: {
  tenantSlug: string
  timeZone: string
  promos: PromoRow[]
  /** Los números de 30 días, por promo. `null` = no se pudieron leer. */
  stats: Record<string, PromoStat> | null
  menu: EditorMenu
  branches: { id: string; name: string }[]
  /** La sucursal del selector de arriba. `null` = todas. */
  branchId: string | null
  canSeeCarta: boolean
  openId: string | null
  startKind: PromoKind | null
}) {
  const router = useRouter()
  const now = useMinuteNow()
  const [, startTransition] = useTransition()
  const [shown, change] = useOptimistic(promos, (list, next: Change) => {
    if (next.kind === 'active') {
      return list.map((promo) => (promo.id === next.id ? { ...promo, active: next.on } : promo))
    }
    if (next.kind === 'gone') return list.filter((promo) => promo.id !== next.id)
    return [...list].sort((a, b) => next.ids.indexOf(a.id) - next.ids.indexOf(b.id))
  })

  const [open, setOpen] = useState<Open | null>(() => {
    const promo = openId ? promos.find((each) => each.id === openId) : undefined
    if (promo) return { promo, draft: draftOf(promo), key: promo.id }
    return startKind ? { promo: null, draft: newDraft(startKind), key: 'nueva' } : null
  })
  // Las mesas que ya pidieron no toman el cambio solas: se pregunta.
  const [ask, setAsk] = useState<OpenTablesAsk | null>(null)

  const here = branchId
    ? shown.filter((promo) => promo.branch_ids === null || promo.branch_ids.includes(branchId))
    : shown
  const elsewhere = shown.length - here.length
  // Dos rebajas que van a lo mismo: gana la de más arriba. Se dice donde pasa, no en un manual.
  const clashes = useMemo(() => {
    const out = new Map<string, string>()
    const autos = here.filter((promo) => promo.kind !== 'combo' && promo.active)
    const sets = autos.map((promo) => scopeItemIds(promo.scope, menu))
    autos.forEach((promo, index) => {
      for (let above = 0; above < index; above++) {
        const first = autos[above]
        const mine = sets[index]
        const theirs = sets[above]
        if (first && mine && theirs && [...mine].some((id) => theirs.has(id))) {
          out.set(promo.id, first.name)
          return
        }
      }
    })
    return out
  }, [here, menu])

  const refuse = (message: string) => toast.error(message)
  const toggle = (promo: PromoRow, on: boolean) =>
    startTransition(async () => {
      change({ kind: 'active', id: promo.id, on })
      const result = await setPromoActive(tenantSlug, promo.id, on).catch(() => OFFLINE)
      if (!result.ok) {
        refuse(result.message)
        return
      }
      const { openTables } = result.data
      if (openTables && willChange(openTables).length > 0) {
        setAsk({ promo, tables: openTables, done: 'prendida' })
        return
      }
      toast(on ? `${promo.name}: prendida` : `${promo.name}: apagada`, {
        description: on
          ? 'Ya está en la comanda de todos.'
          : 'Las mesas que ya la pidieron la siguen teniendo.',
      })
    })
  const bring = (promo: PromoRow) =>
    startTransition(async () => {
      const id = toast.loading('Mirando las mesas abiertas…')
      const result = await promoOpenTables(tenantSlug, promo.id).catch(() => OFFLINE)
      if (!result.ok) toast.error(result.message, { id })
      else if (willChange(result.data).length === 0) toast(appliedWords([]).title, { id })
      else {
        toast.dismiss(id)
        setAsk({ promo, tables: result.data, done: null })
      }
    })
  const remove = (promo: PromoRow) =>
    startTransition(async () => {
      change({ kind: 'gone', id: promo.id })
      const result = await archivePromo(tenantSlug, promo.id).catch(() => OFFLINE)
      if (!result.ok) {
        refuse(result.message)
        return
      }
      toast(`${promo.name}: borrada`, {
        action: {
          label: 'Deshacer',
          onClick: () =>
            startTransition(async () => {
              const back = await archivePromo(tenantSlug, promo.id, true).catch(() => OFFLINE)
              if (!back.ok) refuse(back.message)
            }),
        },
      })
    })
  const move = (promo: PromoRow, by: -1 | 1) => {
    const ids = here.map((each) => each.id)
    const from = ids.indexOf(promo.id)
    const to = from + by
    const other = ids[to]
    if (from < 0 || !other) return
    // El orden es el de toda la lista: se cambian de lugar esas dos, aunque haya otras de otra sucursal en el medio.
    const all = shown.map((each) => each.id)
    const a = all.indexOf(promo.id)
    const b = all.indexOf(other)
    all[a] = other
    all[b] = promo.id
    startTransition(async () => {
      change({ kind: 'order', ids: all })
      const result = await orderPromos(tenantSlug, all).catch(() => OFFLINE)
      if (!result.ok) refuse(result.message)
    })
  }

  const edit = (promo: PromoRow) => setOpen({ promo, draft: draftOf(promo), key: promo.id })
  const start = (kind: PromoKind) =>
    setOpen({ promo: null, draft: newDraft(kind), key: `nueva-${Date.now()}` })
  const copy = (promo: PromoRow) =>
    setOpen({
      promo: null,
      draft: { ...draftOf(promo), name: `${promo.name} (copia)`.slice(0, 60) },
      key: `copia-${Date.now()}`,
    })
  const close = () => {
    setOpen(null)
    if (openId || startKind) router.replace(`/${tenantSlug}/menu/promos`, { scroll: false })
  }

  // Lo que se abrió por la dirección (desde Tex o el buscador) puede haberse borrado.
  useEffect(() => {
    if (openId && !promos.some((promo) => promo.id === openId)) toast('Esa promo ya no está.')
  }, [openId, promos])

  const running = here.filter(
    (promo) => now !== null && promoStatus(promo, now, timeZone).kind === 'running',
  ).length

  return (
    <AdmPage width="comfortable">
      <AdmHeader
        title="Promos"
        description={
          here.length === 0
            ? 'A cuánto, con qué se paga y cuándo corre. El salón las aplica solo.'
            : running === 0
              ? 'Ahora no corre ninguna.'
              : running === 1
                ? 'Ahora corre una.'
                : `Ahora corren ${running}.`
        }
        actions={
          here.length > 0 ? (
            <KindPicker onPick={start}>
              <Button type="button" className="gap-1.5" data-testid="promo-new">
                <Plus className="size-4" aria-hidden />
                Nueva promo
              </Button>
            </KindPicker>
          ) : undefined
        }
      />

      {here.length === 0 ? (
        <section aria-labelledby="promos-start" className="space-y-4" data-testid="promos-empty">
          <div>
            <h2 id="promos-start" className="font-serif text-xl font-semibold tracking-tight">
              {elsewhere > 0 ? 'En esta sucursal no hay promos' : '¿Qué promo querés armar?'}
            </h2>
            <p className="mt-1 max-w-xl text-sm text-muted-foreground text-pretty">
              Elegí de qué clase es y la terminás con tus productos. Antes de prenderla vas a ver
              cómo queda una cuenta.
            </p>
          </div>
          <KindPicker onPick={start} inline />
        </section>
      ) : (
        <ul className="space-y-3.5" data-testid="promos-list">
          {here.map((promo, index) => {
            const status = now === null ? null : promoStatus(promo, now, timeZone)
            const dim = !promo.active || status?.kind === 'ended'
            const numbers = stats ? statWords(promo, stats[promo.id]) : null
            const clash = clashes.get(promo.id)
            const flat = flatPriceWords(promo, menu)
            const switchId = `promo-on-${promo.id}`
            return (
              <li key={promo.id}>
                <PromoCouponCard
                  hero={promoHero(promo)}
                  dim={dim}
                  title={
                    <button
                      type="button"
                      onClick={() => edit(promo)}
                      className="promo-vale-title rounded-sm underline-offset-4 outline-none after:absolute after:inset-0 hover:underline focus-visible:ring-2 focus-visible:ring-(--vale-ink)"
                      data-testid={`promo-open-${promo.id}`}
                    >
                      {promo.name}
                    </button>
                  }
                  aside={
                    <div className="relative z-10 flex w-full items-center justify-between gap-2 sm:w-auto sm:justify-end">
                      <label
                        htmlFor={switchId}
                        className="flex min-h-11 cursor-pointer items-center gap-2.5 text-sm"
                      >
                        <span
                          className={cn('font-medium sm:text-right', dim && 'font-normal')}
                          suppressHydrationWarning
                        >
                          {now === null
                            ? promo.active
                              ? 'Prendida'
                              : 'Apagada'
                            : statusWords(promo, now, timeZone)}
                        </span>
                        <Switch
                          id={switchId}
                          checked={promo.active}
                          onCheckedChange={(on) => toggle(promo, on)}
                          aria-label={`${promo.name}: ${promo.active ? 'apagar' : 'prender'}`}
                          className="data-[state=unchecked]:bg-(--vale-soft)/45 data-[state=checked]:bg-(--vale-ink)"
                        />
                      </label>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <button
                            type="button"
                            aria-label={`Más de ${promo.name}`}
                            className="grid size-11 place-items-center rounded-full outline-none transition-colors hover:bg-(--vale-ink)/10 focus-visible:ring-2 focus-visible:ring-(--vale-ink)"
                          >
                            <Ellipsis className="size-5" aria-hidden />
                          </button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem onSelect={() => edit(promo)}>
                            <Pencil aria-hidden /> Editar
                          </DropdownMenuItem>
                          <DropdownMenuItem onSelect={() => copy(promo)}>
                            <CopyPlus aria-hidden /> Duplicar
                          </DropdownMenuItem>
                          {promo.active && promo.kind !== 'combo' ? (
                            <DropdownMenuItem
                              onSelect={() => bring(promo)}
                              data-testid={`promo-bring-${promo.id}`}
                            >
                              <RefreshCw aria-hidden /> Llevar a las mesas abiertas
                            </DropdownMenuItem>
                          ) : null}
                          {here.length > 1 ? (
                            <>
                              <DropdownMenuItem
                                disabled={index === 0}
                                onSelect={() => move(promo, -1)}
                              >
                                <ArrowUp aria-hidden /> Subir
                              </DropdownMenuItem>
                              <DropdownMenuItem
                                disabled={index === here.length - 1}
                                onSelect={() => move(promo, 1)}
                              >
                                <ArrowDown aria-hidden /> Bajar
                              </DropdownMenuItem>
                            </>
                          ) : null}
                          <DropdownMenuSeparator />
                          <DropdownMenuItem variant="destructive" onSelect={() => remove(promo)}>
                            <Trash2 aria-hidden /> Borrar
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  }
                >
                  <p className="promo-vale-line is-ink">{promoDoes(promo, menu)}</p>
                  <p className="promo-vale-line">{conditionsWords(promo, branches)}</p>
                  {flat ? (
                    <p
                      className="promo-vale-line is-ink flex items-start gap-1.5 font-medium"
                      data-testid={`promo-flat-${promo.id}`}
                    >
                      <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
                      {flat}
                    </p>
                  ) : null}
                  {promo.in_menu || promo.loaded_by === 'cash' ? (
                    <p className="promo-vale-line flex flex-wrap items-center gap-x-3 gap-y-0.5">
                      {promo.in_menu ? (
                        <span className="inline-flex items-center gap-1.5">
                          <Eye className="size-3.5" aria-hidden /> La ven los clientes en la carta
                        </span>
                      ) : null}
                      {promo.loaded_by === 'cash' ? (
                        <span className="inline-flex items-center gap-1.5">
                          <UserRoundCheck className="size-3.5" aria-hidden /> Solo la carga el
                          encargado
                        </span>
                      ) : null}
                    </p>
                  ) : null}
                  {numbers ? (
                    <p className="promo-vale-line is-ink font-medium tabular-nums">
                      <span className="font-normal text-(--vale-soft)">En 30 días: </span>
                      {numbers.join(' · ')}
                    </p>
                  ) : null}
                  {clash ? (
                    <p className="promo-vale-line">
                      Comparte productos con «{clash}»: en esos gana la que está más arriba.
                    </p>
                  ) : null}
                </PromoCouponCard>
              </li>
            )
          })}
        </ul>
      )}

      {here.length > 0 && elsewhere > 0 ? (
        <p className="text-sm text-muted-foreground">
          {elsewhere === 1 ? 'Hay otra promo' : `Hay otras ${elsewhere} promos`} en la otra
          sucursal. Para verlas, elegí «Todas» arriba.
        </p>
      ) : null}

      {open ? (
        <PromoEditor
          key={open.key}
          tenantSlug={tenantSlug}
          timeZone={timeZone}
          promo={open.promo}
          start={open.draft}
          menu={menu}
          branches={branches}
          canSeeCarta={canSeeCarta}
          onAsk={setAsk}
          onClose={close}
          onDelete={(promo) => {
            close()
            remove(promo)
          }}
        />
      ) : null}
      {ask ? (
        <OpenTablesDialog tenantSlug={tenantSlug} ask={ask} onClose={() => setAsk(null)} />
      ) : null}
    </AdmPage>
  )
}
