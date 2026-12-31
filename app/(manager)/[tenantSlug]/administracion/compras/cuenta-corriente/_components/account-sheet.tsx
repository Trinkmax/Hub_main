'use client'

import { ChevronRight, Search, X } from 'lucide-react'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  PHONE_FIT,
  PHONE_HIDDEN,
  Planilla,
  PlanillaFoot,
  PTable,
  PTd,
  PTh,
} from '@/components/administracion/planilla'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  type AccountSpanOption,
  type AccountTotals,
  accountShortName,
  columnCents,
  commonOpeningDate,
  groupAccounts,
  longDay,
  matchesAccount,
  type SupplierAccount,
  shortDay,
  sumAccounts,
  suppliersText,
} from '@/lib/accounting/supplier-accounts'
import { addDays } from '@/lib/dates'
import { formatCentsShort } from '@/lib/money'
import { cn } from '@/lib/utils'
import { ExportButton } from '../../_components/export-button'
import { SheetControls, SheetEmpty } from '../../_components/planilla-bits'
import { SEGMENT_LIST, segmentOption } from '../../_components/segment'
import { type SheetColumn, sheetColumns } from './account-columns'
import { useAccountNavigation } from './account-context'
import { AccountMoney } from './account-money'
import { AccountMovements, type MovementsCache } from './account-movements'

/** La fila que abre y cierra: el botón ocupa todo el renglón. */
const ROW_BUTTON =
  "flex w-full min-w-0 items-center gap-1.5 rounded-sm text-left outline-none after:absolute after:inset-0 after:content-[''] focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"

/**
 * Los títulos quedan a la vista al bajar, justo debajo de las dos barras de arriba: abierto un proveedor de treinta
 * renglones, hay que poder leer qué es cada columna. Solo donde la planilla entra entera (47,5rem): si se desliza para el
 * costado, el que manda es ese deslizamiento.
 */
const STICKY_AREA = '@container @min-[47.5rem]:[&>div]:overflow-visible'
const STICKY_TH =
  'border-b-0 bg-[color-mix(in_oklab,var(--secondary)_50%,var(--card))] shadow-[inset_0_-1px_0_var(--border)] @min-[47.5rem]:sticky @min-[47.5rem]:top-[6.625rem] @min-[47.5rem]:z-10'

/**
 * Cómo se llega al saldo de cada uno. El encabezado es la cuenta misma (saldo inicial + compras − pagos − notas de
 * crédito = saldo), con el total de todos abajo; cada proveedor es un renglón y, al tocarlo, se despliegan sus
 * movimientos en esas mismas columnas.
 *
 * Primero a quien más se le debe. Los que están en cero van juntos en un renglón: son muchos y casi nunca se buscan. Lo
 * que se busca se filtra acá, y el total pasa a ser el de lo que se ve.
 */
export function AccountSheet({
  tenantSlug,
  today,
  to,
  from,
  firstOn,
  suppliers,
  spanOptions,
  openId,
  exportHref,
  exportFileName,
}: {
  tenantSlug: string
  today: string
  to: string
  from: string | null
  firstOn: string | null
  suppliers: readonly SupplierAccount[]
  spanOptions: readonly AccountSpanOption[]
  /** El proveedor que llega abierto (`?id=`). */
  openId: string | null
  exportHref: string
  exportFileName: string
}) {
  const { go, desde } = useAccountNavigation()
  const tableId = useId()
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(openId ? [openId] : []))
  const cache = useRef<MovementsCache>(new Map())

  const groups = useMemo(() => groupAccounts(suppliers), [suppliers])
  const [settledOpen, setSettledOpen] = useState(() =>
    groups.settled.some((supplier) => supplier.id === openId),
  )

  const searching = query.trim() !== ''
  const pick = (rows: readonly SupplierAccount[]) =>
    searching ? rows.filter((row) => matchesAccount(row, query)) : rows
  const owed = pick(groups.owed)
  const credit = pick(groups.credit)
  // Buscando, también aparece quien solo tiene compras pagadas en el momento: existe, aunque no tenga cuenta.
  const settled = searching ? pick([...groups.settled, ...groups.spotOnly]) : groups.settled
  const shown = [...owed, ...credit, ...settled]
  const totals = sumAccounts(shown)
  const all = useMemo(() => sumAccounts(suppliers), [suppliers])

  const openingDate = commonOpeningDate(suppliers)
  const columns = sheetColumns({
    startLabel: from === null ? 'Saldo inicial' : `Saldo al ${shortDay(addDays(from, -1), today)}`,
    ...(from === null && openingDate ? { startNote: `del ${shortDay(openingDate, today)}` } : {}),
    withOther: all.otherCents !== 0 || suppliers.some((row) => row.otherCents !== 0),
  })
  const balanceLabel = `Saldo al ${shortDay(to, today)}`

  // Quien llega con un link a un proveedor lo encuentra a la vista, no abajo de todo.
  // biome-ignore lint/correctness/useExhaustiveDependencies: solo al llegar
  useEffect(() => {
    if (openId) document.getElementById(rowId(openId))?.scrollIntoView({ block: 'center' })
  }, [])

  const toggle = (id: string) => {
    const opening = !open.has(id)
    setOpen((prev) => {
      const next = new Set(prev)
      if (opening) next.add(id)
      else next.delete(id)
      return next
    })
    // En la URL queda el último que se abrió: al volver de un comprobante, está como se lo dejó.
    const params = new URLSearchParams(window.location.search)
    if (opening) params.set('id', id)
    else if (params.get('id') === id) params.delete('id')
    const search = params.toString()
    window.history.replaceState(
      null,
      '',
      `${window.location.pathname}${search ? `?${search}` : ''}`,
    )
  }

  const renderRow = (supplier: SupplierAccount) => (
    <SupplierRows
      key={supplier.id}
      tenantSlug={tenantSlug}
      supplier={supplier}
      columns={columns}
      to={to}
      from={from}
      open={open.has(supplier.id)}
      onToggle={() => toggle(supplier.id)}
      cache={cache.current}
    />
  )

  if (shown.length === 0 && !searching) {
    return (
      <Planilla>
        {firstOn !== null && to < firstOn ? (
          <SheetEmpty
            action={
              <Button type="button" variant="outline" onClick={() => go({ hasta: firstOn })}>
                Ir al {longDay(firstOn, today)}
              </Button>
            }
          >
            Al {longDay(to, today)} todavía no había nada cargado: la cuenta con los proveedores
            empieza el {longDay(firstOn, today)}.
          </SheetEmpty>
        ) : (
          <SheetEmpty>
            Hasta esa fecha no hay nada a cuenta: lo que compraste se pagó en el momento.
          </SheetEmpty>
        )}
      </Planilla>
    )
  }

  return (
    <Planilla className="overflow-clip">
      <SheetControls>
        <SupplierSearch value={query} onChange={setQuery} controls={tableId} />
        {spanOptions.length > 1 ? (
          <fieldset className="max-w-full overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            <legend className="sr-only">Qué movimientos se cuentan</legend>
            <div className={SEGMENT_LIST}>
              {spanOptions.map((option) => (
                <button
                  key={option.span}
                  type="button"
                  aria-pressed={option.param === desde}
                  onClick={() => go({ desde: option.param })}
                  className={cn(
                    segmentOption(option.param === desde),
                    'not-first:border-l not-first:border-border/70',
                  )}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </fieldset>
        ) : null}
        <ExportButton
          href={exportHref}
          fileName={exportFileName}
          label="Bajar Excel"
          variant="default"
          size="sm"
          className="ml-auto h-10 md:pointer-fine:h-8"
        />
      </SheetControls>

      {shown.length === 0 ? (
        <SheetEmpty
          action={
            <Button type="button" variant="outline" onClick={() => setQuery('')}>
              Ver todos
            </Button>
          }
        >
          Ningún proveedor con «{query.trim()}» hasta esa fecha.
        </SheetEmpty>
      ) : (
        <>
          <PhoneEquation
            columns={columns}
            totals={totals}
            balanceLabel={balanceLabel}
            title={searching ? shownText(shown.length, query) : null}
          />
          <div id={tableId} className={STICKY_AREA}>
            <PTable
              minWidth={760}
              label={`Cuenta corriente de proveedores al ${longDay(to, today)}`}
              className={cn('table-fixed', PHONE_FIT)}
            >
              <thead>
                <tr>
                  <PTh className={STICKY_TH}>Proveedor</PTh>
                  {columns.map((column) => (
                    <PTh
                      key={column.key}
                      align="right"
                      className={cn(
                        STICKY_TH,
                        'leading-tight whitespace-normal',
                        column.width,
                        PHONE_HIDDEN,
                      )}
                    >
                      <span>
                        <Sign>{column.sign}</Sign>
                        {column.label}
                        {column.note ? (
                          <span className="block font-normal tracking-normal normal-case">
                            {column.note}
                          </span>
                        ) : null}
                      </span>
                    </PTh>
                  ))}
                  <PTh
                    align="right"
                    className={cn(STICKY_TH, 'w-[9.5rem] leading-tight whitespace-normal')}
                  >
                    <Sign>=</Sign>
                    {balanceLabel}
                  </PTh>
                </tr>
                <tr className="adm-double-rule max-sm:hidden">
                  <PTd>{searching ? shownText(shown.length, query) : 'Total'}</PTd>
                  {columns.map((column) => (
                    <PTd key={column.key} align="right">
                      <AccountMoney cents={columnCents(totals, column.key)} />
                    </PTd>
                  ))}
                  <PTd align="right">
                    <AccountMoney cents={totals.balanceCents} />
                  </PTd>
                </tr>
              </thead>
              {owed.map(renderRow)}
              {credit.map(renderRow)}
              {searching || settled.length === 0 ? null : (
                <SettledRow
                  count={settled.length}
                  totals={sumAccounts(settled)}
                  columns={columns}
                  open={settledOpen}
                  onToggle={() => setSettledOpen((value) => !value)}
                />
              )}
              {searching || settledOpen ? settled.map(renderRow) : null}
            </PTable>
          </div>
        </>
      )}

      {all.spotCount > 0 && !searching ? (
        <PlanillaFoot className="text-xs text-muted-foreground">
          <p className="text-pretty">
            {all.spotCount === 1
              ? 'Además, 1 compra pagada en el momento'
              : `Además, ${all.spotCount} compras pagadas en el momento`}{' '}
            por {formatCentsShort(all.spotCents)}: no dejan deuda, así que no están en estas
            columnas. En el Excel van en una hoja aparte.
          </p>
        </PlanillaFoot>
      ) : null}
    </Planilla>
  )
}

function rowId(supplierId: string): string {
  return `cuenta-${supplierId}`
}

/** «3 proveedores con «coca»». */
function shownText(count: number, query: string): string {
  return `${suppliersText(count)} con «${query.trim()}»`
}

/** El signo del término, en el encabezado. */
function Sign({ children }: { children: string }) {
  if (children === '') return null
  return (
    <span className="mr-1 align-[-0.08em] font-sans text-base leading-none font-semibold text-primary">
      {children}
    </span>
  )
}

function SupplierSearch({
  value,
  onChange,
  controls,
}: {
  value: string
  onChange: (value: string) => void
  controls: string
}) {
  const id = useId()
  return (
    <div className="relative min-w-0 max-sm:w-full sm:w-56">
      <label htmlFor={id} className="sr-only">
        Buscar un proveedor
      </label>
      <Search
        aria-hidden
        className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
      />
      <Input
        id={id}
        type="search"
        inputMode="search"
        enterKeyHint="search"
        autoComplete="off"
        aria-controls={controls}
        value={value}
        placeholder="Buscar un proveedor"
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') onChange('')
        }}
        className="h-10 rounded-lg pr-10 pl-8 text-base md:text-[13px] md:pointer-fine:h-8 md:pointer-fine:pr-8 [&::-webkit-search-cancel-button]:hidden"
      />
      {value !== '' ? (
        <button
          type="button"
          aria-label="Borrar la búsqueda"
          onClick={() => {
            onChange('')
            document.getElementById(id)?.focus()
          }}
          className="absolute top-1/2 right-0 flex size-10 -translate-y-1/2 items-center justify-center rounded-lg text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring md:pointer-fine:size-8"
        >
          <X aria-hidden className="size-3.5" />
        </button>
      ) : null}
    </div>
  )
}

/** En el celular las columnas no entran: la cuenta de todos va en renglones, como en un papel. */
function PhoneEquation({
  columns,
  totals,
  balanceLabel,
  title,
}: {
  columns: readonly SheetColumn[]
  totals: AccountTotals
  balanceLabel: string
  title: string | null
}) {
  return (
    <div className="border-b border-border/70 px-3 py-2.5 text-sm sm:hidden">
      {title ? <p className="mb-1 text-xs text-muted-foreground">{title}</p> : null}
      <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1">
        {columns.map((column) => (
          <div key={column.key} className="contents">
            <dt className="text-muted-foreground">
              <span aria-hidden className="mr-1 inline-block w-3 text-primary">
                {column.sign}
              </span>
              {column.label}
              {column.note ? <span className="ml-1 text-xs">{column.note}</span> : null}
            </dt>
            <dd className="text-right">
              <AccountMoney cents={columnCents(totals, column.key)} />
            </dd>
          </div>
        ))}
        <div className="col-span-2 flex justify-between gap-3 border-t border-foreground pt-1 font-semibold">
          <dt>
            <span aria-hidden className="mr-1 inline-block w-3 text-primary">
              =
            </span>
            {balanceLabel}
          </dt>
          <dd>
            <AccountMoney cents={totals.balanceCents} />
          </dd>
        </div>
      </dl>
    </div>
  )
}

/** Un proveedor: su renglón y, abierto, sus movimientos. */
function SupplierRows({
  tenantSlug,
  supplier,
  columns,
  to,
  from,
  open,
  onToggle,
  cache,
}: {
  tenantSlug: string
  supplier: SupplierAccount
  columns: readonly SheetColumn[]
  to: string
  from: string | null
  open: boolean
  onToggle: () => void
  cache: MovementsCache
}) {
  const panelId = `${rowId(supplier.id)}-movimientos`
  const name = accountShortName(supplier)
  const zero = supplier.balanceCents === 0
  return (
    <>
      <tbody>
        <tr
          id={rowId(supplier.id)}
          className={cn(
            'relative scroll-mt-24 border-b border-border/60 transition-colors hover:bg-primary/[0.04] motion-reduce:transition-none',
            open && 'bg-secondary/60 hover:bg-secondary/70',
          )}
        >
          <PTd>
            <button
              type="button"
              aria-expanded={open}
              aria-controls={open ? panelId : undefined}
              onClick={onToggle}
              className={ROW_BUTTON}
            >
              <ChevronRight
                aria-hidden
                className={cn(
                  'size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none',
                  open && 'rotate-90',
                )}
              />
              <span
                className={cn(
                  'min-w-0 truncate',
                  zero && !open ? 'text-muted-foreground' : 'font-medium',
                )}
                title={name}
              >
                {name}
              </span>
            </button>
          </PTd>
          {columns.map((column) => (
            <PTd
              key={column.key}
              align="right"
              className={cn(zero && !open && 'text-muted-foreground', PHONE_HIDDEN)}
            >
              <AccountMoney cents={columnCents(supplier, column.key)} />
            </PTd>
          ))}
          <PTd align="right" className={zero ? undefined : 'font-semibold'}>
            <Balance cents={supplier.balanceCents} />
          </PTd>
        </tr>
      </tbody>
      {open ? (
        <AccountMovements
          id={panelId}
          tenantSlug={tenantSlug}
          supplier={supplier}
          columns={columns}
          to={to}
          from={from}
          cache={cache}
        />
      ) : null}
    </>
  )
}

/** Lo que se le debe. A favor del bar va dicho con palabras: un «−» solo se lee al revés. */
function Balance({ cents }: { cents: number }) {
  if (cents >= 0) return <AccountMoney cents={cents} />
  return (
    <span className="text-success">
      <span className="mr-1 text-xs font-normal">a favor</span>
      <AccountMoney cents={-cents} />
    </span>
  )
}

/** Los que quedaron en cero, en un renglón: lo que se les compró y lo que se les pagó. */
function SettledRow({
  count,
  totals,
  columns,
  open,
  onToggle,
}: {
  count: number
  totals: AccountTotals
  columns: readonly SheetColumn[]
  open: boolean
  onToggle: () => void
}) {
  return (
    <tbody>
      <tr className="relative border-b border-border/60 bg-secondary/30 text-muted-foreground transition-colors hover:bg-secondary/60 motion-reduce:transition-none">
        <PTd>
          <button type="button" aria-expanded={open} onClick={onToggle} className={ROW_BUTTON}>
            <ChevronRight
              aria-hidden
              className={cn(
                'size-4 shrink-0 transition-transform motion-reduce:transition-none',
                open && 'rotate-90',
              )}
            />
            <span className="min-w-0 truncate">{suppliersText(count)} en cero</span>
          </button>
        </PTd>
        {columns.map((column) => (
          <PTd key={column.key} align="right" className={PHONE_HIDDEN}>
            <AccountMoney cents={columnCents(totals, column.key)} />
          </PTd>
        ))}
        <PTd align="right">
          <AccountMoney cents={0} />
        </PTd>
      </tr>
    </tbody>
  )
}
