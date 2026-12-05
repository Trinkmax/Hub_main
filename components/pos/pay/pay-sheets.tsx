'use client'

import { Check, LoaderCircle, Minus, Plus, Printer } from 'lucide-react'
import { useState } from 'react'
import { useLast } from '@/components/pos/order/use-last'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetGrabber,
  SheetTitle,
} from '@/components/ui/sheet'
import { joinNames } from '@/lib/menu/prices/batch'
import { NBSP } from '@/lib/money'
import { computeBill, isItemDiscount, percentToBp } from '@/lib/pos/cash/bill'
import {
  type Bill,
  type BillDiscount,
  type BillLine,
  METHOD_LABEL,
  type Payment,
  type PaymentEdit,
} from '@/lib/pos/cash/types'
import { posFont } from '@/lib/pos/font'
import { clockAt } from '@/lib/pos/order/clock'
import { isVoidPayload } from '@/lib/pos/pay/approvals'
import { bpLabel } from '@/lib/pos/pay/charge'
import { discountsAfter, planDiscount } from '@/lib/pos/pay/discount-rule'
import {
  discountsWithItems,
  discountTitle,
  groupDiscount,
  hasItemDiscount,
  type ItemDiscountChoice,
  itemDiscountLabel,
  itemDiscountPreview,
  itemScopeLabel,
  type LineCategory,
  lineCategories,
  selectUnits,
  splitBlock,
  type UnitSelection,
} from '@/lib/pos/pay/item-discount'
import { freeUnits, groupPriceCents, type LineGroup } from '@/lib/pos/pay/lines'
import { twoForOne } from '@/lib/pos/pay/two-for-one'
import { discountWindow } from '@/lib/pos/pay/typed'
import { placeNoun } from '@/lib/pos/place'
import {
  COMP_REASONS,
  compReasonText,
  MADE_MARK,
  MADE_REASONS,
  NOT_MADE_REASONS,
  voidReasonText,
} from '@/lib/pos/unsold/reasons'
import { methodsWords } from '@/lib/promos/words'
import { cn } from '@/lib/utils'
import { extrasText } from './bill-paper'
import { MoneyField, typedSettled } from './money-field'
import { minus, money } from './pay-types'

/**
 * Las hojas de la cuenta: pedir un descuento, dar de baja un renglón, mirar (y anular) un cobro.
 *
 * Todo lo que mueve plata fuera de un cobro lleva motivo. Donde no hay vuelta (dar de baja, anular),
 * elegir el motivo es la confirmación; el descuento se elige, se ve cómo queda la cuenta y recién
 * ahí se aplica o se pide.
 */

/** Lo que devuelve una acción lanzada desde una hoja: `null` salió bien; si no, el mensaje. */
export type SheetResult = Promise<string | null>

// «Pago en efectivo» (05/12/2026): en el Cerro, el que paga lo suyo en efectivo tiene un 10 %.
const DISCOUNT_REASONS = [
  'Pago en efectivo',
  'Cortesía de la casa',
  'Demora',
  'Reclamo',
  'Promo',
  'Personal del bar',
]
/**
 * Los motivos de una baja, en dos grupos (los mismos que en la comanda): lo que no llegó a hacerse no
 * se pierde; lo que ya estaba hecho, sí, y queda anotado así (`lib/pos/unsold/reasons.ts`).
 */
const VOID_GROUPS = [
  {
    made: false,
    title: 'No llegó a hacerse',
    hint: 'No se pierde nada.',
    reasons: NOT_MADE_REASONS,
  },
  { made: true, title: 'Ya estaba hecho', hint: 'Se pierde el producto.', reasons: MADE_REASONS },
] as const
const PAYMENT_VOID_REASONS = [
  'Medio equivocado',
  'Monto equivocado',
  'No pagó',
  'Se cobró dos veces',
]
const PERCENTS = [10, 15, 20, 50]
const MAX_REASON = 200

function sheetClass(): string {
  return cn('pos pos-sheet pay-sheet', posFont.variable)
}

function SheetError({ message }: { message: string | null }) {
  if (!message) return null
  return (
    <p className="pay-alert" role="alert">
      <span>{message}</span>
    </p>
  )
}

/** Motivos para tocar: el toque ES la confirmación. El texto libre es la última opción. */
function ReasonButtons({
  reasons,
  busy,
  submitLabel,
  onPick,
  name = 'pay',
}: {
  reasons: ReadonlyArray<string>
  /** El motivo que está viajando. */
  busy: string | null
  submitLabel: string
  onPick: (reason: string) => void
  /** Para distinguir dos listas en la misma hoja (el campo de «Otro motivo» y las pruebas). */
  name?: string
}) {
  const [other, setOther] = useState<string | null>(null)
  const typed = (other ?? '').trim()
  return (
    <>
      <div className="pay-reasons">
        {reasons.map((reason, i) => (
          <button
            key={reason}
            type="button"
            className="pay-opt"
            onClick={() => onPick(reason)}
            data-testid={`${name}-reason-${i}`}
          >
            {busy === reason ? <LoaderCircle className="pay-spin" aria-hidden /> : null}
            {reason}
          </button>
        ))}
        {other === null ? (
          <button type="button" className="pay-opt" onClick={() => setOther('')}>
            Otro motivo
          </button>
        ) : null}
      </div>
      {other !== null ? (
        <form
          className="pay-rows"
          onSubmit={(event) => {
            event.preventDefault()
            if (typed) onPick(typed)
          }}
        >
          <label className="sr-only" htmlFor={`${name}-other-reason`}>
            Otro motivo
          </label>
          <input
            id={`${name}-other-reason`}
            className="pay-text"
            type="text"
            value={other}
            maxLength={MAX_REASON}
            onChange={(event) => setOther(event.target.value)}
            placeholder="Contá qué pasó"
            autoComplete="off"
            enterKeyHint="done"
            // biome-ignore lint/a11y/noAutofocus: aparece porque acaban de tocar «Otro motivo»
            autoFocus
          />
          <button type="submit" className="pay-go" disabled={!typed || busy !== null}>
            {busy !== null && busy === typed ? (
              <LoaderCircle className="pay-spin" aria-hidden />
            ) : null}
            {typed ? submitLabel : 'Escribí el motivo'}
          </button>
        </form>
      ) : null}
    </>
  )
}

// ─── Descuento a la mesa ─────────────────────────────────────────────────────

export type DiscountChoice =
  | { kind: 'percent'; percent: number; reason: string }
  | { kind: 'amount'; amountCents: number; reason: string }

/**
 * «No se cobra»: la mesa de un socio, una invitación, el personal (pedido de los socios, 16/11/2026:
 * «lo de los socios se descuenta de stock y no cuenta la plata como ingreso»). Bonifica lo que falta
 * con su motivo y cierra la mesa: no entra plata, no cuenta como venta y queda en «Salió sin
 * venderse» con sus productos. Quien no puede dar el OK, lo pide, como cualquier descuento.
 */
export function CompSheet({
  open,
  bill,
  onClose,
  onSubmit,
}: {
  open: boolean
  bill: Bill
  onClose: () => void
  onSubmit: (reason: string) => SheetResult
}) {
  const [draft, setDraft] = useState<CompDraft>({ open: false, ...EMPTY_COMP })
  if (open !== draft.open) setDraft({ open, ...EMPTY_COMP })
  const patch = (change: Partial<CompDraft>) => setDraft((d) => ({ ...d, error: null, ...change }))

  const direct = bill.can.discount_direct
  const partial = bill.bill.paid_cents > 0 || bill.bill.deposit_cents > 0
  const base = (draft.other !== null ? draft.other : draft.reason).trim()
  const reason = base === '' ? '' : compReasonText(base, draft.who)
  const ready = reason !== ''

  const submit = async () => {
    if (!ready || draft.busy) return
    patch({ busy: true })
    const error = await onSubmit(reason)
    if (error) patch({ busy: false, error })
    else onClose()
  }

  return (
    <Sheet open={open} onOpenChange={(next) => !next && !draft.busy && onClose()}>
      <SheetContent
        side="bottom"
        showClose={false}
        className={sheetClass()}
        data-testid="comp-sheet"
      >
        <SheetGrabber />
        <div className="pos-sheet-body pay-sheet-body">
          <div className="pay-sheet-head">
            <SheetTitle className="pos-sheet-title pay-sheet-title">
              {direct ? 'No se cobra' : 'Pedir que no se cobre'}
            </SheetTitle>
            <SheetDescription className="pay-sheet-sub is-ink">
              {partial ? 'Lo que falta' : `La ${placeNoun(bill.session)}`} (
              {money(bill.bill.remaining_cents)}) no se cobra: no entra plata ni cuenta como venta.
              Queda anotado qué salió y por qué.
            </SheetDescription>
          </div>

          <fieldset className="pay-group" disabled={draft.busy}>
            <legend>
              <span className="pos-sheet-q">¿Por qué?</span>
            </legend>
            <div className="pay-opts">
              {COMP_REASONS.map((text, i) => (
                <button
                  key={text}
                  type="button"
                  className="pay-opt"
                  aria-pressed={draft.other === null && draft.reason === text}
                  onClick={() => patch({ reason: text, other: null })}
                  data-testid={`comp-reason-${i}`}
                >
                  {text}
                </button>
              ))}
              <button
                type="button"
                className="pay-opt"
                aria-pressed={draft.other !== null}
                onClick={() => patch({ other: draft.other ?? '' })}
              >
                Otro motivo
              </button>
            </div>
            {draft.other !== null ? (
              <>
                <label className="sr-only" htmlFor="pay-comp-reason">
                  Otro motivo
                </label>
                <input
                  id="pay-comp-reason"
                  className="pay-text"
                  type="text"
                  value={draft.other}
                  maxLength={80}
                  onChange={(event) => patch({ other: event.target.value })}
                  placeholder="Contá por qué"
                  autoComplete="off"
                  enterKeyHint="next"
                />
              </>
            ) : null}
          </fieldset>

          <fieldset className="pay-group" disabled={draft.busy}>
            <legend>
              <label className="pos-sheet-q" htmlFor="pay-comp-who">
                ¿Para quién?
              </label>
              <small>Si querés: el socio o el invitado.</small>
            </legend>
            <input
              id="pay-comp-who"
              className="pay-text"
              type="text"
              value={draft.who}
              maxLength={60}
              onChange={(event) => patch({ who: event.target.value })}
              placeholder="Nombre"
              autoComplete="off"
              enterKeyHint="done"
              data-testid="comp-who"
            />
          </fieldset>

          <SheetError message={draft.error} />

          <div className="pay-sheet-foot">
            <button
              type="button"
              className="pos-btn pos-btn-quiet"
              onClick={onClose}
              disabled={draft.busy}
            >
              Cancelar
            </button>
            <button
              type="button"
              className="pos-btn pos-btn-primary"
              onClick={() => void submit()}
              disabled={!ready || draft.busy}
              data-testid="comp-submit"
            >
              {draft.busy ? <LoaderCircle className="pay-spin size-5" aria-hidden /> : null}
              {!ready ? 'Elegí el motivo' : direct ? 'No cobrar y cerrar' : 'Pedir el OK'}
            </button>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  )
}

type CompDraft = {
  open: boolean
  reason: string
  other: string | null
  who: string
  busy: boolean
  error: string | null
}

const EMPTY_COMP: Omit<CompDraft, 'open'> = {
  reason: '',
  other: null,
  who: '',
  busy: false,
  error: null,
}

type DiscountDraft = {
  /** A qué va: toda la mesa, o los productos elegidos (sueltos o un grupo entero de la carta). */
  scope: 'table' | 'items'
  /** Los productos elegidos, por la clave de su renglón en la cuenta (`LineGroup.key`). */
  picked: ReadonlyArray<string>
  /** De los repetidos, cuántas unidades (sin dato: todas). */
  units: Readonly<Record<string, number>>
  /** La lista de productos está abierta, para marcarlos de a uno. */
  listing: boolean
  mode: 'percent' | 'other' | 'amount' | '2x1' | null
  percent: number | null
  otherText: string
  cents: number | null
  kept: number | null
  reason: string
  otherReason: string | null
  busy: boolean
  error: string | null
  /** La cuenta de cuando se mandó: mientras vuelve la nueva, la hoja no cambia de cara. */
  sent: Bill | null
}

const EMPTY_DISCOUNT: DiscountDraft = {
  scope: 'table',
  picked: [],
  units: {},
  listing: false,
  mode: null,
  percent: null,
  otherText: '',
  cents: null,
  kept: null,
  reason: '',
  otherReason: null,
  busy: false,
  error: null,
  sent: null,
}

/** «3 × Mojito», sin que la cantidad quede sola al final de un renglón. */
const countOf = (item: { quantity: number; name: string }): string =>
  `${item.quantity}${NBSP}×${NBSP}${item.name}`

/** «12,5» → 12.5. Hasta dos decimales, entre 0 y 100. */
function parsePercent(text: string): number | null {
  const clean = text.trim().replace(',', '.')
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(clean)) return null
  const value = Number(clean)
  return value > 0 && value <= 100 ? value : null
}

/** Los renglones con una baja pedida: no se parten (la baja quedaría a medias). */
function pendingVoidIds(bill: Pick<Bill, 'pending_approvals'>): Set<string> {
  return new Set(
    bill.pending_approvals.flatMap(({ payload }) =>
      isVoidPayload(payload) ? [payload.item_id, ...(payload.item_ids ?? [])] : [],
    ),
  )
}

/**
 * ¿A cuántas? (05/12/2026: «no te permite aplicarle un descuento a solo 1 producto»). De un producto repetido se elige
 * cuántas unidades llevan el descuento; de fábrica, todas, como siempre. En parte, solo de las que no se cobraron.
 */
function UnitsStepper({
  group,
  units,
  onChange,
  testId,
}: {
  group: LineGroup
  units: number
  onChange: (units: number) => void
  testId: string
}) {
  const all = group.quantity
  // En parte, de lo que no se cobró; o todas.
  const up = units + 1 > group.freeUnits && units + 1 < all ? all : Math.min(units + 1, all)
  const down = units - 1 > group.freeUnits ? group.freeUnits : Math.max(units - 1, 1)
  return (
    <div className="pay-units" data-testid={testId}>
      <span className="pay-units-q">¿A cuántas?</span>
      <button
        type="button"
        className="pay-units-step"
        onClick={() => onChange(down)}
        disabled={units <= 1}
        aria-label="Una menos"
      >
        <Minus aria-hidden strokeWidth={2.8} />
      </button>
      <output className="pay-units-n" aria-live="polite">
        {units === all ? `Las ${all}` : `${units} de ${all}`}
      </output>
      <button
        type="button"
        className="pay-units-step"
        onClick={() => onChange(up)}
        disabled={units >= all}
        aria-label="Una más"
      >
        <Plus aria-hidden strokeWidth={2.8} />
      </button>
    </div>
  )
}

/** «Otro %»: el porcentaje escrito a mano. */
function PercentField({
  id,
  value,
  onChange,
}: {
  id: string
  value: string
  onChange: (value: string) => void
}) {
  return (
    <div className="pay-money-field">
      <label className="sr-only" htmlFor={id}>
        Porcentaje de descuento
      </label>
      <div className="pay-money">
        <input
          id={id}
          type="text"
          inputMode="decimal"
          autoComplete="off"
          enterKeyHint="done"
          placeholder="12,5"
          value={value}
          onChange={(event) => onChange(event.target.value.replace(/[^\d.,]/g, '').slice(0, 6))}
          // biome-ignore lint/a11y/noAutofocus: aparece porque acaban de tocar «Otro %»
          autoFocus
        />
        <span aria-hidden>%</span>
      </div>
    </div>
  )
}

/** El motivo de un descuento: los de siempre y, de última, uno escrito. */
function DiscountReasons({
  name,
  reason,
  other,
  onChange,
}: {
  /** Para distinguir las dos hojas (el campo de «Otro motivo» y las pruebas). */
  name: string
  reason: string
  other: string | null
  onChange: (change: { reason?: string; otherReason: string | null }) => void
}) {
  return (
    <>
      <div className="pay-opts">
        {DISCOUNT_REASONS.map((text, i) => (
          <button
            key={text}
            type="button"
            className="pay-opt"
            aria-pressed={other === null && reason === text}
            onClick={() => onChange({ reason: text, otherReason: null })}
            data-testid={`${name}-reason-${i}`}
          >
            {text}
          </button>
        ))}
        <button
          type="button"
          className="pay-opt"
          aria-pressed={other !== null}
          onClick={() => onChange({ otherReason: other ?? '' })}
        >
          Otro motivo
        </button>
      </div>
      {other !== null ? (
        <>
          <label className="sr-only" htmlFor={`pay-${name}-reason`}>
            Otro motivo
          </label>
          <input
            id={`pay-${name}-reason`}
            className="pay-text"
            type="text"
            value={other}
            maxLength={MAX_REASON}
            onChange={(event) => onChange({ otherReason: event.target.value })}
            placeholder="Contá por qué"
            autoComplete="off"
            enterKeyHint="done"
          />
        </>
      ) : null}
    </>
  )
}

/**
 * «Descuento»: a qué, cuánto y por qué. Va a toda la mesa, a un grupo de la carta («Hamburguesas») o a los
 * productos que se marquen (Nacho, 02/12/2026: «por items o grupos, no que sea solo por mesa»). El de la mesa
 * es uno solo y se reemplaza; los de productos se suman entre ellos y el de la mesa va sobre lo que queda.
 */
export function DiscountSheet({
  open,
  bill,
  groups,
  pick,
  onClose,
  onSubmit,
  onItemSubmit,
}: {
  open: boolean
  bill: Bill
  /** Los renglones de la cuenta, como se leen en el papel. */
  groups: ReadonlyArray<LineGroup>
  /** Los productos con los que se abre, cuando se llega desde uno de la cuenta. */
  pick?: ReadonlyArray<string>
  onClose: () => void
  onSubmit: (choice: DiscountChoice) => SheetResult
  onItemSubmit: (selection: UnitSelection, choice: ItemDiscountChoice) => SheetResult
}) {
  const [draft, setDraft] = useState({ open: false, ...EMPTY_DISCOUNT })
  if (open && !draft.open) {
    setDraft({
      ...EMPTY_DISCOUNT,
      open,
      ...(pick ? { scope: 'items' as const, picked: pick, listing: true } : {}),
    })
  }
  // Al cerrarse queda como estaba: si se vaciara, la hoja se achicaría mientras baja.
  if (!open && draft.open) setDraft({ ...draft, open })
  const patch = (change: Partial<DiscountDraft>) =>
    setDraft((d) => ({ ...d, error: null, ...change }))

  const view = draft.sent ?? bill
  const direct = view.can.discount_direct
  const onItems = draft.scope === 'items'
  const tableDiscounts = view.discounts.filter((item) => !isItemDiscount(item))
  const itemDiscounts = view.discounts.filter(isItemDiscount)

  // ── A qué ──
  const categories = lineCategories(groups)
  const isPicked = (group: LineGroup) => group.freeUnits > 0 && draft.picked.includes(group.key)
  const picked = onItems ? groups.filter(isPicked) : []
  // Lo que está en una promo del bar o tiene una baja pedida va entero.
  const voids = pendingVoidIds(view)
  const blockOf = (group: LineGroup) => splitBlock(group, view.discounts, voids)
  const unitsOf = (group: LineGroup) =>
    blockOf(group) ? group.quantity : (draft.units[group.key] ?? group.quantity)
  // Lo elegido, con las unidades de cada uno: un renglón tomado en parte se parte, como lo hará la base.
  const selection = selectUnits(
    view.lines,
    picked.map((group) => ({ group, units: unitsOf(group) })),
  )
  const pickedIds = selection.itemIds
  const units = selection.groups.reduce((sum, group) => sum + group.quantity, 0)
  // Los que ya tienen descuento: el nuevo se lo reemplaza.
  const had = picked.flatMap((group) => {
    const discount = groupDiscount(view.discounts, group)
    return discount ? [{ group, discount }] : []
  })

  const chooseTable = () =>
    patch({ scope: 'table', listing: false, mode: draft.mode === '2x1' ? null : draft.mode })
  const pickItems = (next: ReadonlyArray<string>, listing: boolean): Partial<DiscountDraft> => ({
    scope: 'items',
    picked: next,
    listing,
    // En pesos es solo para la mesa.
    mode: draft.mode === 'amount' ? null : draft.mode,
  })
  const chooseItems = (next: ReadonlyArray<string>, listing: boolean) =>
    patch(pickItems(next, listing))
  // Un grupo de la carta está entero si están todos sus productos, con todas sus unidades.
  const wholeCategory = (category: LineCategory) =>
    onItems && category.groups.every((group) => isPicked(group) && unitsOf(group) >= group.quantity)
  const tapCategory = (category: LineCategory) => {
    const keys = category.groups.map((group) => group.key)
    // Tocar el grupo vuelve a «todas» en cada uno.
    const units = Object.fromEntries(
      Object.entries(draft.units).filter(([key]) => !keys.includes(key)),
    )
    // Desde «Toda la mesa», el grupo arranca la elección de cero.
    if (!onItems) return patch({ ...pickItems(keys, false), units })
    const others = draft.picked.filter((key) => !keys.includes(key))
    patch({
      ...pickItems(wholeCategory(category) ? others : [...others, ...keys], draft.listing),
      units,
    })
  }
  // El 2x1 es de productos: desde «Toda la mesa» abre la lista para elegir en cuáles.
  const tapTwoForOne = () =>
    patch(onItems ? { mode: '2x1' } : { mode: '2x1', scope: 'items', listing: true })
  const tapProduct = (group: LineGroup) =>
    chooseItems(
      isPicked(group)
        ? draft.picked.filter((key) => key !== group.key)
        : [...draft.picked, group.key],
      true,
    )

  // ── Cuánto ──
  // El de la mesa es uno solo: si ya tiene, el nuevo lo reemplaza. En pesos se puede descontar hasta lo que
  // faltaría sin el que está.
  const currentOff = tableDiscounts.reduce((sum, item) => sum + item.amount_cents, 0)
  const range = discountWindow(
    view.bill.subtotal_cents,
    view.bill.remaining_cents + (tableDiscounts.length > 0 ? currentOff : 0),
  )
  const percent =
    draft.mode === 'percent'
      ? draft.percent
      : draft.mode === 'other'
        ? parsePercent(draft.otherText)
        : null
  const cents =
    draft.mode === 'amount' && typedSettled(draft.cents, range, draft.kept) ? draft.cents : null
  const reason = (draft.otherReason !== null ? draft.otherReason : draft.reason).trim()

  const tableChoice = onItems
    ? null
    : percent !== null
      ? ({ kind: 'percent', value: percentToBp(percent) } as const)
      : cents !== null
        ? ({ kind: 'amount', value: cents } as const)
        : null
  const itemChoice: ItemDiscountChoice | null =
    picked.length === 0
      ? null
      : draft.mode === '2x1'
        ? units >= 2
          ? { rule: '2x1' }
          : null
        : percent !== null
          ? { rule: 'percent', percent, reason }
          : null
  const itemCents = itemChoice ? itemDiscountPreview(selection.groups, itemChoice) : 0

  // ── Cómo queda ──
  const plan = tableChoice
    ? planDiscount(tableDiscounts, tableChoice, view.bill.remaining_cents)
    : null
  const discounts = tableChoice
    ? [...itemDiscounts, ...discountsAfter(tableDiscounts, tableChoice, view.bill.remaining_cents)]
    : itemChoice
      ? discountsWithItems(selection.lines, view.discounts, pickedIds, itemChoice)
      : null
  const after = discounts
    ? computeBill({
        subtotalCents: view.bill.subtotal_cents,
        discounts,
        lines: selection.lines,
        // La seña que ya se está usando es todo lo que hay disponible para esta mesa: si la cuenta
        // baja, se usa menos; nunca más.
        depositAvailableCents: view.bill.deposit_cents,
        payments: view.payments,
      })
    : null
  const tooMuch = after !== null && after.overpaid_cents > 0
  const same =
    plan?.kind === 'same' ||
    (itemChoice !== null &&
      !selection.partial &&
      hasItemDiscount(view.discounts, pickedIds, itemChoice))
  const needsReason = draft.mode !== '2x1' && reason === ''
  const ready =
    (tableChoice !== null || itemCents > 0) && !needsReason && !tooMuch && !same && after !== null
  const replacing = onItems
    ? had.length > 0
    : tableDiscounts.length > 0 && plan !== null && plan.kind !== 'closes'

  const submit = async () => {
    if (!ready || draft.busy) return
    patch({ busy: true, sent: bill })
    const error = itemChoice
      ? await onItemSubmit(selection, itemChoice)
      : percent !== null
        ? await onSubmit({ kind: 'percent', percent, reason })
        : await onSubmit({ kind: 'amount', amountCents: cents ?? 0, reason })
    if (error) patch({ busy: false, error, sent: null })
    else onClose()
  }

  const free = itemChoice?.rule === '2x1' ? twoForOne(selection.groups).free : []

  return (
    <Sheet open={open} onOpenChange={(next) => !next && !draft.busy && onClose()}>
      <SheetContent
        side="bottom"
        showClose={false}
        className={cn(sheetClass(), 'is-wide')}
        data-testid="discount-sheet"
      >
        <SheetGrabber />
        <div className="pos-sheet-body pay-sheet-body has-dock">
          <div className="pay-sheet-head">
            <SheetTitle className="pos-sheet-title pay-sheet-title">
              {direct ? 'Descuento' : 'Pedir un descuento'}
            </SheetTitle>
            <SheetDescription className="pay-sheet-sub is-ink">
              {direct
                ? 'Se aplica ahora. Queda anotado quién fue.'
                : 'El encargado da el OK desde su celular. Hasta entonces el total no cambia.'}
            </SheetDescription>
          </div>

          <div className="pay-sheet-cols">
            <fieldset className="pay-group" disabled={draft.busy}>
              <legend>
                <span className="pos-sheet-q">¿A qué?</span>
              </legend>
              <div className="pay-opts">
                <button
                  type="button"
                  className="pay-opt"
                  aria-pressed={!onItems}
                  onClick={chooseTable}
                  data-testid="discount-scope-table"
                >
                  Toda la {placeNoun(bill.session)}
                </button>
                {categories.map((category, i) => (
                  <button
                    key={category.key}
                    type="button"
                    className="pay-opt"
                    aria-pressed={wholeCategory(category)}
                    onClick={() => tapCategory(category)}
                    data-testid={`discount-category-${i}`}
                  >
                    {category.name}
                  </button>
                ))}
                <button
                  type="button"
                  className="pay-opt"
                  aria-pressed={onItems && draft.listing}
                  onClick={() => chooseItems(draft.picked, !onItems || !draft.listing)}
                  data-testid="discount-scope-items"
                >
                  Elegir productos
                </button>
              </div>

              {onItems && draft.listing ? (
                <ul
                  className="pay-lines pay-picks"
                  aria-label="Productos de la cuenta"
                  data-testid="discount-products"
                >
                  {groups.map((group) => {
                    const on = isPicked(group)
                    const paid = group.freeUnits < 1
                    const has = groupDiscount(view.discounts, group)
                    return (
                      <li key={group.key} className={cn(on && 'is-picked')}>
                        <button
                          type="button"
                          className={cn('pay-line', on && 'is-picked', paid && 'is-paid')}
                          aria-pressed={on}
                          onClick={() => tapProduct(group)}
                          disabled={paid}
                          data-testid={`discount-pick-${group.lines[0]?.id ?? group.key}`}
                        >
                          <span className="pay-mark" aria-hidden>
                            {on ? <Check strokeWidth={3.2} /> : null}
                          </span>
                          <span className="pay-qty">{group.quantity}</span>
                          <span className="pay-line-main">
                            <span className="pay-line-row">
                              <span className="pay-line-name">{group.name}</span>
                              <i className="pay-dots" aria-hidden />
                              <b className="pay-line-amount">{money(group.totalCents)}</b>
                            </span>
                            {group.extras.length > 0 ? (
                              <span className="pay-line-sub">{extrasText(group.extras)}</span>
                            ) : null}
                            {paid ? (
                              <span className="pay-line-note is-paid">
                                <Check aria-hidden strokeWidth={3} />
                                Cobrado
                              </span>
                            ) : has ? (
                              <span className="pay-line-note">
                                Ya tiene {itemDiscountLabel(has)}
                              </span>
                            ) : null}
                          </span>
                        </button>
                        {on && group.quantity > 1 && !group.promo ? (
                          blockOf(group) ? (
                            <p className="pay-note pay-units-note">{blockOf(group)}</p>
                          ) : (
                            <UnitsStepper
                              group={group}
                              units={unitsOf(group)}
                              onChange={(next) =>
                                patch({ units: { ...draft.units, [group.key]: next } })
                              }
                              testId={`discount-units-${group.lines[0]?.id ?? group.key}`}
                            />
                          )
                        ) : null}
                      </li>
                    )
                  })}
                </ul>
              ) : picked.length > 0 ? (
                <p className="pay-note" data-testid="discount-picked">
                  {joinNames(selection.groups.map(countOf), 4)}
                </p>
              ) : null}

              {had.length > 0 && !same ? (
                <p className="pay-note" data-testid="discount-had">
                  <b>
                    {joinNames(
                      had.map((item) => item.group.name),
                      3,
                    )}
                  </b>{' '}
                  {had.length === 1 && had[0]
                    ? `ya tiene ${itemDiscountLabel(had[0].discount)}`
                    : 'ya tienen descuento'}
                  : el que elijas lo reemplaza.
                </p>
              ) : null}

              {!onItems && tableDiscounts.length > 0 ? (
                <div className="pay-current" data-testid="discount-current">
                  <p className="pay-current-head">
                    <b>
                      La {placeNoun(bill.session)} ya tiene{' '}
                      {tableDiscounts
                        .map((item) =>
                          item.kind === 'percent' ? bpLabel(item.value) : money(item.amount_cents),
                        )
                        .join(' + ')}{' '}
                      de descuento
                    </b>
                    <span>
                      {tableDiscounts.map((item) => item.reason).join(' · ')} · se aplica a toda la
                      cuenta, también a lo que paga cada uno.
                    </span>
                  </p>
                  <p className="pay-current-rule">
                    Los de toda la {placeNoun(bill.session)} no se suman: el que elijas reemplaza al
                    que está.
                  </p>
                </div>
              ) : null}
              {!onItems && itemDiscounts.length > 0 ? (
                <p className="pay-note">
                  Los descuentos de productos siguen: este va sobre lo que queda.
                </p>
              ) : null}
            </fieldset>

            <div className="pay-sheet-col">
              <fieldset className="pay-group" disabled={draft.busy}>
                <legend>
                  <span className="pos-sheet-q">¿Cuánto?</span>
                </legend>
                <div className="pay-opts">
                  {freeUnits(groups) >= 2 ? (
                    <button
                      type="button"
                      className="pay-opt"
                      aria-pressed={draft.mode === '2x1'}
                      onClick={tapTwoForOne}
                      data-testid="discount-2x1"
                    >
                      2x1
                    </button>
                  ) : null}
                  {PERCENTS.map((value) => (
                    <button
                      key={value}
                      type="button"
                      className="pay-opt"
                      aria-pressed={draft.mode === 'percent' && draft.percent === value}
                      onClick={() => patch({ mode: 'percent', percent: value })}
                      data-testid={`discount-${value}`}
                    >
                      {value} %
                    </button>
                  ))}
                  <button
                    type="button"
                    className="pay-opt"
                    aria-pressed={draft.mode === 'other'}
                    onClick={() => patch({ mode: 'other' })}
                  >
                    Otro %
                  </button>
                  {onItems ? null : (
                    <button
                      type="button"
                      className="pay-opt"
                      aria-pressed={draft.mode === 'amount'}
                      onClick={() => patch({ mode: 'amount', kept: null })}
                      data-testid="discount-amount"
                    >
                      En pesos
                    </button>
                  )}
                </div>
                {draft.mode === 'other' ? (
                  <PercentField
                    id="pay-discount-percent"
                    value={draft.otherText}
                    onChange={(otherText) => patch({ otherText })}
                  />
                ) : null}
                {draft.mode === 'amount' ? (
                  <MoneyField
                    id="pay-discount-amount"
                    label="Descuento en pesos"
                    hideLabel
                    value={draft.cents}
                    onChange={(value) => patch({ cents: value })}
                    range={range}
                    kept={draft.kept}
                    onKeep={(value) => patch({ kept: value })}
                    tooHigh={`No puede ser más de lo que falta: ${money(view.bill.remaining_cents)}.`}
                    autoFocus
                    testId="discount-amount-input"
                  />
                ) : null}
              </fieldset>

              {/* El 2x1 ya dice por qué: queda «Promo 2x1». */}
              {draft.mode === '2x1' ? null : (
                <fieldset className="pay-group" disabled={draft.busy}>
                  <legend>
                    <span className="pos-sheet-q">¿Por qué?</span>
                    <small>Queda anotado.</small>
                  </legend>
                  <DiscountReasons
                    name="discount"
                    reason={draft.reason}
                    other={draft.otherReason}
                    onChange={patch}
                  />
                </fieldset>
              )}
            </div>
          </div>
        </div>

        <div className="pay-sheet-dock">
          {after === null ? null : same ? (
            <p className="pay-sheet-sub" data-testid="discount-same">
              {onItems
                ? 'Esos productos ya tienen ese descuento: no hace falta ponerlo otra vez.'
                : `La ${placeNoun(bill.session)} ya tiene ese descuento: no hace falta ponerlo otra vez.`}
            </p>
          ) : tooMuch ? (
            <SheetError message="Con ese descuento quedaría cobrado de más." />
          ) : (
            <p className="pay-sheet-sub" data-testid="discount-preview">
              {free.length > 0
                ? `Gratis: ${joinNames(free.map(countOf), 3)}. `
                : itemChoice
                  ? `Baja ${money(itemCents)}. `
                  : ''}
              La cuenta queda en {money(after.due_cents)}
              {after.paid_cents > 0 ? `: faltarían ${money(after.remaining_cents)}` : ''}. Hoy está
              en {money(view.bill.due_cents)}.
            </p>
          )}
          <SheetError message={draft.error} />
          <div className="pay-sheet-foot">
            <button
              type="button"
              className="pos-btn pos-btn-quiet"
              onClick={onClose}
              disabled={draft.busy}
            >
              Cancelar
            </button>
            <button
              type="button"
              className="pos-btn pos-btn-primary"
              onClick={() => void submit()}
              disabled={!ready || draft.busy}
              data-testid="discount-submit"
            >
              {draft.busy ? <LoaderCircle className="pay-spin size-5" aria-hidden /> : null}
              {onItems && picked.length === 0
                ? 'Elegí los productos'
                : draft.mode === '2x1' && units < 2
                  ? 'Elegí 2 o más'
                  : tableChoice === null && itemChoice === null
                    ? 'Elegí cuánto'
                    : same
                      ? 'Ya lo tiene'
                      : needsReason
                        ? 'Elegí el motivo'
                        : !direct
                          ? 'Pedir el OK'
                          : replacing
                            ? 'Cambiar el descuento'
                            : 'Aplicar el descuento'}
            </button>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  )
}

// ─── Un descuento ya puesto ──────────────────────────────────────────────────

export function DiscountInfoSheet({
  discount,
  lines,
  onClose,
  onRemove,
}: {
  discount: BillDiscount | null
  /** Los renglones de la cuenta, para decir a qué productos va. */
  lines: ReadonlyArray<BillLine>
  onClose: () => void
  onRemove: (discount: BillDiscount) => SheetResult
}) {
  const shown = useLast(discount)
  const [state, setState] = useState<{
    source: BillDiscount | null
    busy: boolean
    error: string | null
  }>({ source: null, busy: false, error: null })
  if (discount !== null && state.source !== discount) {
    setState({ source: discount, busy: false, error: null })
  }

  const remove = async () => {
    if (!discount || state.busy) return
    setState((s) => ({ ...s, busy: true, error: null }))
    const error = await onRemove(discount)
    if (error) setState((s) => ({ ...s, busy: false, error }))
    else onClose()
  }

  return (
    <Sheet open={discount !== null} onOpenChange={(next) => !next && !state.busy && onClose()}>
      <SheetContent
        side="bottom"
        showClose={false}
        className={sheetClass()}
        data-testid="discount-info-sheet"
      >
        <SheetGrabber />
        {shown ? (
          <div className="pos-sheet-body pay-sheet-body">
            <div className="pay-sheet-head">
              <SheetTitle className="pos-sheet-title pay-sheet-title">
                {discountTitle(shown, lines)} · {minus(shown.amount_cents)}
              </SheetTitle>
              <SheetDescription className="pay-sheet-sub">
                {shown.promo_rule
                  ? `Promo del bar: se aplica sola y vale ${methodsWords(shown.methods)}.`
                  : `${shown.reason} · lo puso ${shown.by_name}${shown.approved_by_name ? ` · OK de ${shown.approved_by_name}` : ''}`}
              </SheetDescription>
              {shown.promo_rule ? (
                <p className="pay-sheet-sub is-ink">
                  {itemScopeLabel(shown.item_ids ?? [], lines)}. Si la sacás, es solo de esta
                  cuenta.
                </p>
              ) : null}
            </div>
            <SheetError message={state.error} />
            <div className="pay-sheet-foot">
              <button
                type="button"
                className="pos-btn pos-btn-quiet pay-danger"
                onClick={() => void remove()}
                disabled={state.busy}
                data-testid="discount-remove"
              >
                {state.busy ? <LoaderCircle className="pay-spin size-5" aria-hidden /> : null}
                {shown.promo_rule ? 'Sacarle la promo' : 'Quitar el descuento'}
              </button>
              <button
                type="button"
                className="pos-btn pos-btn-primary"
                onClick={onClose}
                disabled={state.busy}
              >
                {shown.promo_rule ? 'Dejarla' : 'Dejarlo'}
              </button>
            </div>
          </div>
        ) : null}
      </SheetContent>
    </Sheet>
  )
}

// ─── Dar de baja un renglón ──────────────────────────────────────────────────

function lineDetail(line: BillLine): string {
  return [...line.modifiers.map((m) => m.label), line.notes ? `«${line.notes}»` : null]
    .filter(Boolean)
    .join(' · ')
}

type ItemDraft = {
  /** ¿A cuántas? Sin dato: todas. */
  units: number | null
  mode: '2x1' | 'percent' | 'other' | null
  percent: number | null
  otherText: string
  reason: string
  otherReason: string | null
  busy: boolean
  error: string | null
  /** La cuenta de cuando se mandó: mientras vuelve la nueva, la hoja no cambia de cara. */
  sent: Bill | null
}

const EMPTY_ITEM_DRAFT: ItemDraft = {
  units: null,
  mode: null,
  percent: null,
  otherText: '',
  reason: '',
  otherReason: null,
  busy: false,
  error: null,
  sent: null,
}

export function BillLineSheet({
  target,
  bill,
  onClose,
  onRequest,
  onVoidPromo,
  onItemDiscount,
  onWithOthers,
}: {
  target: LineGroup | null
  bill: Bill
  onClose: () => void
  onRequest: (line: BillLine, reason: string) => SheetResult
  /** Dar de baja una promo con precio propio, entera (`use`: cuál de las veces que se cargó). */
  onVoidPromo: (name: string, use: string, reason: string) => SheetResult
  /** Descuento a este producto (01/12/2026). Sin esto (mesa cerrada o sin nada por cobrar), no se ofrece. */
  onItemDiscount?: (selection: UnitSelection, choice: ItemDiscountChoice) => SheetResult
  /** Sumarle otros productos: abre «Descuento» con este ya marcado. */
  onWithOthers: (group: LineGroup) => void
}) {
  const shown = useLast(target)
  const [state, setState] = useState<{
    source: LineGroup | null
    lineId: string | null
    busy: string | null
    error: string | null
  }>({ source: null, lineId: null, busy: null, error: null })
  const [deal, setDeal] = useState<ItemDraft>(EMPTY_ITEM_DRAFT)
  if (target !== null && state.source !== target) {
    // De una promo se elige cuál de las veces que se la cargó; de un producto, cuál de sus renglones.
    const ids = target.promo
      ? target.promo.uses.map((each) => each.use)
      : target.lines.map((each) => each.id)
    setState({
      source: target,
      lineId: ids.length === 1 ? (ids[0] ?? null) : null,
      busy: null,
      error: null,
    })
    setDeal(EMPTY_ITEM_DRAFT)
  }
  const patchDeal = (change: Partial<ItemDraft>) =>
    setDeal((d) => ({ ...d, error: null, ...change }))

  // El descuento a este producto: 2x1 o un porcentaje, como el botón «Descuento» pero solo para esto.
  const dealDirect = bill.can.discount_direct
  const dealBill = deal.sent ?? bill
  const canDeal =
    onItemDiscount !== undefined && shown !== null && shown.freeUnits > 0 && !shown.promo
  const current = shown ? groupDiscount(dealBill.discounts, shown) : null
  // Lo comparte con otros productos (un 20 % a toda la comida): cambiarlo acá no les saca el suyo.
  const shared =
    current !== null &&
    (current.item_ids ?? []).some((id) => !shown?.lines.some((line) => line.id === id))
  const dealPercent =
    deal.mode === 'percent'
      ? deal.percent
      : deal.mode === 'other'
        ? parsePercent(deal.otherText)
        : null
  const dealReason = (deal.otherReason !== null ? deal.otherReason : deal.reason).trim()
  const dealChoice: ItemDiscountChoice | null =
    deal.mode === '2x1'
      ? { rule: '2x1' }
      : dealPercent !== null
        ? { rule: 'percent', percent: dealPercent, reason: dealReason }
        : null
  // ¿A cuántas? De fábrica, todas.
  // Lo que está en una promo del bar o tiene una baja pedida va entero.
  const dealBlock = shown ? splitBlock(shown, dealBill.discounts, pendingVoidIds(dealBill)) : null
  const dealUnits = shown
    ? dealBlock
      ? shown.quantity
      : Math.min(deal.units ?? shown.quantity, shown.quantity)
    : 0
  const dealSelection = shown
    ? selectUnits(dealBill.lines, [{ group: shown, units: dealUnits }])
    : null
  const dealGroups = dealSelection?.groups ?? []
  const dealTotal = dealGroups.reduce((sum, group) => sum + group.totalCents, 0)
  const dealCents =
    dealChoice && !(dealChoice.rule === '2x1' && dealUnits < 2)
      ? itemDiscountPreview(dealGroups, dealChoice)
      : 0
  const dealReady =
    dealChoice !== null && dealCents > 0 && (dealChoice.rule === '2x1' || dealReason !== '')
  const submitDeal = async () => {
    if (!dealSelection || !dealChoice || !dealReady || deal.busy || !onItemDiscount) return
    patchDeal({ busy: true, sent: bill })
    const error = await onItemDiscount(dealSelection, dealChoice)
    if (error) patchDeal({ busy: false, error, sent: null })
    else onClose()
  }

  const direct = bill.can.void_direct
  const use = shown?.promo?.uses.find((each) => each.use === state.lineId) ?? null
  const line = shown?.promo ? null : (shown?.lines.find((l) => l.id === state.lineId) ?? null)
  const chosen = use ? use.lines : line ? [line] : []
  const pending = bill.pending_approvals.some(
    ({ payload }) =>
      isVoidPayload(payload) &&
      chosen.some(
        (each) => each.id === payload.item_id || (payload.item_ids ?? []).includes(each.id),
      ),
  )
  const paid = chosen.some((each) => each.paid_units > 0)

  const request = async (reason: string) => {
    if (!shown || chosen.length === 0 || state.busy) return
    setState((s) => ({ ...s, busy: reason, error: null }))
    const error = use
      ? await onVoidPromo(shown.name, use.use, reason)
      : line
        ? await onRequest(line, reason)
        : null
    if (error) setState((s) => ({ ...s, busy: null, error }))
    else onClose()
  }

  return (
    <Sheet open={target !== null} onOpenChange={(next) => !next && !state.busy && onClose()}>
      <SheetContent
        side="bottom"
        showClose={false}
        className={sheetClass()}
        data-testid="bill-line-sheet"
      >
        <SheetGrabber />
        {shown ? (
          <div className="pos-sheet-body pay-sheet-body">
            <div className="pay-sheet-head">
              <SheetTitle className="pos-sheet-title pay-sheet-title">
                {use ? use.quantity : line ? line.quantity : shown.quantity} × {shown.name}
              </SheetTitle>
              <SheetDescription className="pay-sheet-sub">
                {money(
                  shown.promo
                    ? Math.round(
                        (groupPriceCents(shown, bill.discounts) *
                          (use?.quantity ?? shown.quantity)) /
                          shown.quantity,
                      )
                    : line
                      ? line.line_total_cents
                      : shown.totalCents,
                )}{' '}
                en la cuenta
              </SheetDescription>
              {shown.promo ? <p className="pay-sheet-sub is-ink">{shown.promo.detail}</p> : null}
            </div>

            {canDeal ? (
              <fieldset
                className="pay-group"
                disabled={deal.busy || state.busy !== null}
                data-testid="item-discount"
              >
                <legend>
                  <span className="pos-sheet-q">
                    {dealDirect
                      ? 'Descuento a este producto'
                      : 'Pedir un descuento a este producto'}
                  </span>
                  <small>Se suma al de los otros productos.</small>
                </legend>
                {current ? (
                  <p className="pay-note" data-testid="item-discount-current">
                    {shared
                      ? `Ya tiene ${itemDiscountLabel(current)} junto con otros productos: el que elijas lo cambia solo en este.`
                      : `Ya tiene ${itemDiscountLabel(current)} (${minus(current.amount_cents)}): el que elijas lo reemplaza.`}
                  </p>
                ) : null}
                {shown.quantity > 1 && dealBlock ? (
                  <p className="pay-note">{dealBlock}</p>
                ) : shown.quantity > 1 ? (
                  <UnitsStepper
                    group={shown}
                    units={dealUnits}
                    onChange={(units) =>
                      patchDeal({
                        units,
                        // Un 2x1 necesita dos.
                        ...(units < 2 && deal.mode === '2x1' ? { mode: null } : {}),
                      })
                    }
                    testId="item-discount-units"
                  />
                ) : null}
                <div className="pay-opts">
                  {dealUnits >= 2 ? (
                    <button
                      type="button"
                      className="pay-opt"
                      aria-pressed={deal.mode === '2x1'}
                      onClick={() => patchDeal({ mode: '2x1' })}
                      data-testid="item-discount-2x1"
                    >
                      2x1
                    </button>
                  ) : null}
                  {PERCENTS.map((value) => (
                    <button
                      key={value}
                      type="button"
                      className="pay-opt"
                      aria-pressed={deal.mode === 'percent' && deal.percent === value}
                      onClick={() => patchDeal({ mode: 'percent', percent: value })}
                      data-testid={`item-discount-${value}`}
                    >
                      {value} %
                    </button>
                  ))}
                  <button
                    type="button"
                    className="pay-opt"
                    aria-pressed={deal.mode === 'other'}
                    onClick={() => patchDeal({ mode: 'other' })}
                  >
                    Otro %
                  </button>
                </div>
                {deal.mode === 'other' ? (
                  <PercentField
                    id="pay-item-discount-percent"
                    value={deal.otherText}
                    onChange={(otherText) => patchDeal({ otherText })}
                  />
                ) : null}
                {deal.mode === 'percent' || deal.mode === 'other' ? (
                  <div className="pay-reason-group">
                    <p className="pay-reason-title">
                      <b>¿Por qué?</b> Queda anotado.
                    </p>
                    <DiscountReasons
                      name="item-discount"
                      reason={deal.reason}
                      other={deal.otherReason}
                      onChange={patchDeal}
                    />
                  </div>
                ) : null}
                {dealChoice !== null && dealCents > 0 ? (
                  <p className="pay-sheet-sub is-ink" data-testid="item-discount-preview">
                    Baja {money(dealCents)}: {dealUnits} × {shown.name} queda en{' '}
                    {money(dealTotal - dealCents)}.
                  </p>
                ) : null}
                <SheetError message={deal.error} />
                {dealChoice !== null ? (
                  <button
                    type="button"
                    className="pos-btn pos-btn-primary"
                    onClick={() => void submitDeal()}
                    disabled={!dealReady || deal.busy}
                    data-testid="item-discount-submit"
                  >
                    {deal.busy ? <LoaderCircle className="pay-spin size-5" aria-hidden /> : null}
                    {!dealReady
                      ? 'Elegí el motivo'
                      : !dealDirect
                        ? 'Pedir el OK'
                        : current
                          ? 'Cambiar el descuento'
                          : 'Aplicar el descuento'}
                  </button>
                ) : null}
                {bill.lines.length > shown.lines.length ? (
                  <button
                    type="button"
                    className="pos-link pay-more"
                    onClick={() => onWithOthers(shown)}
                    data-testid="item-discount-more"
                  >
                    Con otros productos
                  </button>
                ) : null}
              </fieldset>
            ) : null}

            {shown.promo && shown.promo.uses.length > 1 ? (
              <fieldset className="pay-group" disabled={state.busy !== null}>
                <legend>
                  <span className="pos-sheet-q">¿Cuál?</span>
                  <small>Se cargó más de una vez.</small>
                </legend>
                <div className="pay-opts">
                  {shown.promo.uses.map((each) => (
                    <button
                      key={each.use}
                      type="button"
                      className="pay-opt"
                      aria-pressed={state.lineId === each.use}
                      onClick={() => setState((s) => ({ ...s, lineId: each.use, error: null }))}
                    >
                      {each.quantity > 1 ? `${each.quantity} × ` : ''}
                      {each.lines.map((item) => item.name).join(' + ')}
                    </button>
                  ))}
                </div>
              </fieldset>
            ) : null}

            {!shown.promo && shown.lines.length > 1 ? (
              <fieldset className="pay-group" disabled={state.busy !== null}>
                <legend>
                  <span className="pos-sheet-q">¿Cuál?</span>
                  <small>Se pidió más de una vez.</small>
                </legend>
                <div className="pay-opts">
                  {shown.lines.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className="pay-opt"
                      aria-pressed={state.lineId === item.id}
                      onClick={() => setState((s) => ({ ...s, lineId: item.id, error: null }))}
                    >
                      {item.quantity} × {money(item.line_total_cents)}
                      {lineDetail(item) ? <small>{lineDetail(item)}</small> : null}
                    </button>
                  ))}
                </div>
              </fieldset>
            ) : null}

            <SheetError message={state.error} />

            {chosen.length === 0 ? null : paid ? (
              <p className="pay-note">Ya está cobrado: no se puede dar de baja.</p>
            ) : pending ? (
              <p className="pay-note">
                Ya hay una baja pedida para este renglón: está esperando el OK.
              </p>
            ) : (
              <fieldset className="pay-group" disabled={state.busy !== null}>
                <legend>
                  <span className="pos-sheet-q">
                    {direct ? '¿Por qué se da de baja?' : '¿Por qué pedís la baja?'}
                  </span>
                  <small>
                    {direct
                      ? `${shown.promo ? 'Se da de baja la promo entera. ' : ''}No tiene vuelta. Queda anotado quién fue.`
                      : 'El encargado da el OK desde su celular.'}
                  </small>
                </legend>
                {VOID_GROUPS.map((group) => (
                  <div key={group.title} className="pay-reason-group">
                    <p className="pay-reason-title">
                      <b>{group.title}</b> {group.hint}
                    </p>
                    <ReasonButtons
                      name={group.made ? 'void-made' : 'void-not-made'}
                      reasons={group.reasons}
                      // El que viaja lleva la marca de «ya estaba hecho»: se compara sin ella.
                      busy={
                        state.busy === null || state.busy.endsWith(MADE_MARK) !== group.made
                          ? null
                          : state.busy.replace(MADE_MARK, '')
                      }
                      submitLabel={direct ? 'Dar de baja' : 'Pedir la baja'}
                      onPick={(reason) => void request(voidReasonText(reason, group.made))}
                    />
                  </div>
                ))}
              </fieldset>
            )}

            <div className="pay-sheet-foot">
              <button
                type="button"
                className="pos-btn pos-btn-quiet"
                onClick={onClose}
                disabled={state.busy !== null}
              >
                {chosen.length > 0 && !paid && !pending && !canDeal ? 'No dar de baja' : 'Cerrar'}
              </button>
            </div>
          </div>
        ) : null}
      </SheetContent>
    </Sheet>
  )
}

// ─── Un cobro ────────────────────────────────────────────────────────────────

const EDIT_FIELD: Readonly<Record<PaymentEdit['field'], string>> = {
  method: 'Medio',
  invoice: 'Factura',
  surcharge_cents: 'Recargo',
}

function editValue(edit: PaymentEdit, value: string): string {
  if (edit.field === 'method') {
    return value in METHOD_LABEL ? METHOD_LABEL[value as keyof typeof METHOD_LABEL] : value
  }
  if (edit.field === 'invoice') return value === 'true' ? 'sí' : 'no'
  return money(Number(value) || 0)
}

export function PaymentSheet({
  payment,
  bill,
  timeZone,
  onClose,
  onVoid,
  onPrint,
  invoiceSlot,
}: {
  payment: Payment | null
  bill: Bill
  timeZone: string
  onClose: () => void
  onVoid: (payment: Payment, reason: string) => SheetResult
  /** Sacar de nuevo el tique de este cobro (solo en la compu que tiene la comandera). */
  onPrint?: (payment: Payment) => void
  /** La factura de este cobro con lo que se puede hacer (si la sucursal factura sola con ARCA). */
  invoiceSlot?: React.ReactNode
}) {
  const shown = useLast(payment)
  const [state, setState] = useState<{
    source: Payment | null
    asking: boolean
    busy: string | null
    error: string | null
  }>({ source: null, asking: false, busy: null, error: null })
  if (payment !== null && state.source !== payment) {
    setState({ source: payment, asking: false, busy: null, error: null })
  }

  const voidIt = async (reason: string) => {
    if (!payment || state.busy) return
    setState((s) => ({ ...s, busy: reason, error: null }))
    const error = await onVoid(payment, reason)
    if (error) setState((s) => ({ ...s, busy: null, error }))
    else onClose()
  }

  const open = bill.session.status === 'open'
  const live = shown?.status === 'ok'
  const canVoid = Boolean(live && open && bill.can.void_payment)

  return (
    <Sheet open={payment !== null} onOpenChange={(next) => !next && !state.busy && onClose()}>
      <SheetContent
        side="bottom"
        showClose={false}
        className={sheetClass()}
        data-testid="payment-sheet"
      >
        <SheetGrabber />
        {shown ? (
          <div className="pos-sheet-body pay-sheet-body">
            <div className="pay-sheet-head">
              <SheetTitle className="pos-sheet-title pay-sheet-title">
                {METHOD_LABEL[shown.method]} · {money(shown.amount_cents)}
              </SheetTitle>
              <SheetDescription className="pay-sheet-sub is-ink">
                {[shown.payer_label, shown.is_practice ? 'de práctica' : null, 'bajó de la cuenta']
                  .filter(Boolean)
                  .join(' · ')}
              </SheetDescription>
              {live ? null : <span className="pay-stamp is-void">Anulado</span>}
            </div>

            <dl className="pay-facts">
              <div>
                <dt>Lo cobró</dt>
                <dd>
                  {shown.created_by_name} · {clockAt(shown.created_at, timeZone)}
                </dd>
              </div>
              {invoiceSlot ? null : (
                <div>
                  <dt>Factura</dt>
                  <dd>{shown.invoice ? 'Sí' : 'No'}</dd>
                </div>
              )}
              {shown.tendered_cents !== null ? (
                <div>
                  <dt>Pagó con</dt>
                  <dd>
                    {money(shown.tendered_cents)} · vuelto {money(shown.change_cents)}
                  </dd>
                </div>
              ) : null}
              {shown.surcharge_cents > 0 ? (
                <div>
                  <dt>Recargo de crédito</dt>
                  <dd>+ {money(shown.surcharge_cents)}</dd>
                </div>
              ) : null}
              {shown.tip_cents > 0 ? (
                <div>
                  <dt>Propina (no es venta)</dt>
                  <dd>+ {money(shown.tip_cents)}</dd>
                </div>
              ) : null}
              {shown.total_cents !== shown.amount_cents ? (
                <div>
                  <dt>Se le cobró en total</dt>
                  <dd>{money(shown.total_cents)}</dd>
                </div>
              ) : null}
              {shown.reference ? (
                <div>
                  <dt>Nota</dt>
                  <dd>{shown.reference}</dd>
                </div>
              ) : null}
              {shown.edits.map((edit) => (
                <div key={`${edit.at}-${edit.field}`}>
                  <dt>
                    {EDIT_FIELD[edit.field]} corregido por {edit.by_name}
                  </dt>
                  <dd>
                    {editValue(edit, edit.old_value)} → {editValue(edit, edit.new_value)}
                  </dd>
                </div>
              ))}
              {live ? null : (
                <div>
                  <dt>Lo anuló {shown.voided_by_name ?? 'alguien'}</dt>
                  <dd>{shown.void_reason ?? 'Sin motivo'}</dd>
                </div>
              )}
            </dl>

            {invoiceSlot}

            <SheetError message={state.error} />

            {state.asking ? (
              <fieldset className="pay-group" disabled={state.busy !== null}>
                <legend>
                  <span className="pos-sheet-q">¿Por qué se anula?</span>
                  <small>No tiene vuelta: después se cobra de nuevo.</small>
                </legend>
                <ReasonButtons
                  reasons={PAYMENT_VOID_REASONS}
                  busy={state.busy}
                  submitLabel="Anular el cobro"
                  onPick={(reason) => void voidIt(reason)}
                />
              </fieldset>
            ) : live ? (
              <p className="pay-note">
                {canVoid
                  ? 'El medio y la factura se corrigen desde Caja, sin anular.'
                  : open
                    ? 'Para anular o corregir un cobro, avisale a la caja.'
                    : `La ${placeNoun(bill.session)} ya se cerró: un cobro se corrige desde Caja, no se anula.`}
              </p>
            ) : null}

            <div className="pay-sheet-foot">
              {state.asking ? (
                <button
                  type="button"
                  className="pos-btn pos-btn-quiet"
                  onClick={() => setState((s) => ({ ...s, asking: false, error: null }))}
                  disabled={state.busy !== null}
                >
                  No anular
                </button>
              ) : (
                <>
                  {canVoid ? (
                    <button
                      type="button"
                      className="pos-btn pos-btn-quiet pay-danger"
                      onClick={() => setState((s) => ({ ...s, asking: true }))}
                      data-testid="payment-void"
                    >
                      Anular el cobro
                    </button>
                  ) : null}
                  {onPrint && live ? (
                    <button
                      type="button"
                      className="pos-btn pos-btn-quiet pay-sheet-print"
                      onClick={() => onPrint(shown)}
                      data-testid="payment-print"
                    >
                      <Printer className="size-5" aria-hidden />
                      Imprimir tique
                    </button>
                  ) : null}
                  <button type="button" className="pos-btn pos-btn-primary" onClick={onClose}>
                    Listo
                  </button>
                </>
              )}
            </div>
          </div>
        ) : null}
      </SheetContent>
    </Sheet>
  )
}
