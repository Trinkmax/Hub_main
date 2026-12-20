'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { type KeyboardEvent, useEffect, useId, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  partyLabel,
  payableParties,
} from '@/app/(manager)/[tenantSlug]/administracion/compras/_components/expense-target-picker'
import {
  FormBanner,
  WarningsDialog,
} from '@/app/(manager)/[tenantSlug]/administracion/compras/_components/form-feedback'
import {
  type SavedState,
  useDocumentPosting,
} from '@/app/(manager)/[tenantSlug]/administracion/compras/_components/use-document-posting'
import {
  padNumber,
  padPos,
  VoucherNumberInput,
  type VoucherNumberValue,
  voucherPart,
} from '@/app/(manager)/[tenantSlug]/administracion/compras/_components/voucher-number-input'
import { isPurchaseImputation } from '@/app/(manager)/[tenantSlug]/administracion/compras/_lib/accounts'
import { documentHref } from '@/app/(manager)/[tenantSlug]/administracion/compras/_lib/links'
import {
  buildQuickExpenseValues,
  isInvoiceVoucher,
  QUICK_VOUCHER_LABELS,
  type QuickExpenseFormValues,
  type QuickVoucher,
  quickVoucherFromType,
  recurringPrefill,
} from '@/app/(manager)/[tenantSlug]/administracion/compras/_lib/quick-expense'
import type { SheetData } from '@/app/(manager)/[tenantSlug]/administracion/compras/_lib/sheet-types'
import { InstallmentsField } from '@/components/administracion/acciones/installments-field'
import { saveCardInstallments } from '@/components/administracion/acciones/save-installments'
import { useAccounting } from '@/components/administracion/accounting-provider'
import { attachPendingFiles } from '@/components/administracion/adjuntos/upload'
import { type ComboOption, EntityCombobox } from '@/components/administracion/entity-combobox'
import { FotoQrButton } from '@/components/administracion/foto-qr/foto-panel'
import { MoneyInput } from '@/components/administracion/money-input'
import { rankAndFilter, rankParty } from '@/components/administracion/search'
import { TreasurySelect } from '@/components/administracion/treasury-select'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { postQuickExpense } from '@/lib/accounting/actions/documents'
import { rememberRecurringSupplier } from '@/lib/accounting/actions/master'
import { treasuriesForBranch } from '@/lib/accounting/branch'
import { pickTreasury } from '@/lib/accounting/defaults'
import { isCreditCard } from '@/lib/accounting/installments'
import type { RecurringExpenseRow } from '@/lib/accounting/queries/documents'
import { previewDocumentForm } from '@/lib/accounting/server/document-forms'
import { bankTaxOf, bpLabel } from '@/lib/accounting/taxes'
import { formatCuit } from '@/lib/fiscal'
import { formatCents, formatCentsShort } from '@/lib/money'
import { cn } from '@/lib/utils'
import {
  autoTaxPlan,
  defaultStripSupplier,
  morePayOptionsHref,
  payStripBlock,
  type StripParts,
  type StripSupplier,
  stripAsksSupplier,
  stripFromQr,
  stripPartsNote,
  stripTarget,
  supplierAfterQr,
} from '../_lib/planilla-words'
import { PayStripSkeleton } from './pay-strip-skeleton'

/** La misma de «Nuevo gasto»: la caja de la última vez se propone en las dos. */
const LAST_TREASURY_KEY = 'hub_acc_gasto_caja:'

/** En el orden del prototipo: lo de todos los días primero. */
const PAPERS: readonly QuickVoucher[] = ['none', 'a', 'bc', 'ticket']

/** 44 px con el dedo, 36 con mouse. El desplegable trae su propia altura por `data-size`. */
const FIELD = 'w-full data-[size=default]:h-11 md:pointer-fine:data-[size=default]:h-9'
const ACTION = 'h-11 md:pointer-fine:h-9'
/** Los campos de texto y el combo, a la misma altura que el resto de la tira. */
const BOX = 'md:pointer-fine:h-9 md:pointer-fine:text-sm'

/** «Crear proveedor «nombre del gasto fijo»» sin tener que escribirlo. */
const NEW_FROM_ROW = '__nuevo__'
/** El valor del combo con un proveedor nuevo ya elegido (ninguna fila lleva el tilde). */
const NEW_CHOSEN = '__nuevo_elegido__'

/** «Factura B o C» con un proveedor nuevo: la letra dice su condición (la B la hace un inscripto). */
const LETTERS = [
  { value: 'c', label: 'C', condition: 'monotributo' },
  { value: 'b', label: 'B', condition: 'responsable_inscripto' },
] as const
const LINK =
  'inline-flex min-h-9 items-center rounded-sm text-sm font-medium text-muted-foreground underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11'

function rememberedTreasury(slug: string): string | null {
  try {
    return window.localStorage.getItem(`${LAST_TREASURY_KEY}${slug}`)
  } catch {
    return null
  }
}

function rememberTreasury(slug: string, id: string): void {
  try {
    window.localStorage.setItem(`${LAST_TREASURY_KEY}${slug}`, id)
  } catch {
    // Sin almacenamiento (modo privado): la próxima vez se propone la caja.
  }
}

type PayStripProps = {
  row: RecurringExpenseRow
  month: string
  /** El monto de la celda: lo que se está por pagar, aunque se esté escribiendo. */
  amountCents: number | null
  /** El QR de la factura trae el total: es lo que vale la celda. `null`: el monto no se escribe. */
  onAmountRead: ((cents: number) => void) | null
  /**
   * Se paga en partes (`stripParts`): la tira pregunta cuánto se paga, con lo que falta de entrada, y lo que lee el
   * QR va ahí (la celda es el monto de siempre). `null`: se paga lo de la celda.
   */
  parts?: StripParts | null
  data: SheetData | null
  /** No se pudieron traer los datos. */
  message: string | null
  onRetry: () => void
  onCancel: () => void
  onPaid: () => void
}

/**
 * La tira que se abre al tildar un gasto fijo: Salió de · Papel · Foto · Cargar pago · Cancelar, y el
 * impuesto al cheque si corresponde. Manda lo mismo que «Nuevo gasto» con ese gasto fijo elegido:
 * `postQuickExpense` con su `recurringExpenseId`, armado con el mismo `recurringPrefill` y con la
 * vista previa del mismo motor.
 *
 * Con factura aparece lo que pide (12/11/2026): el número y, si el gasto fijo no tiene proveedor, de
 * quién es (uno de la lista o uno nuevo con su CUIT). La foto del QR completa los dos. Ese proveedor
 * queda guardado en el gasto fijo después de pagar. Lo demás (otra fecha, el detalle) va por «Más
 * opciones». En un bar sin contabilidad (interruptor `books`) el número y el CUIT no se piden: se ven solo si los
 * trajo la foto.
 *
 * La sucursal del pago es la del gasto fijo, nunca la que se está mirando (22/11/2026: pagado con el
 * Cerro elegido, aparecía pagado también en Alta Córdoba). Por eso «Salió de» ofrece las cajas de su
 * sucursal y las de todo el bar.
 */
export function PayStrip({ data, message, onRetry, ...form }: PayStripProps) {
  if (!data) {
    if (!message) return <PayStripSkeleton />
    return (
      <div className="flex flex-wrap items-center gap-3">
        <p role="alert" className="min-w-0 flex-1 basis-56 text-sm text-pretty">
          {message}
        </p>
        <Button type="button" variant="outline" className={ACTION} onClick={onRetry}>
          Reintentar
        </Button>
        <Button type="button" variant="ghost" className={ACTION} onClick={form.onCancel}>
          Cancelar
        </Button>
      </div>
    )
  }
  return <PayForm {...form} data={data} />
}

function PayForm({
  row,
  month,
  amountCents: cellCents,
  onAmountRead,
  parts = null,
  data,
  onCancel,
  onPaid,
}: Omit<PayStripProps, 'data' | 'message' | 'onRetry'> & { data: SheetData }) {
  const { tenantSlug, books } = useAccounting()
  const router = useRouter()
  const uid = useId()
  const submitRef = useRef<HTMLButtonElement>(null)
  const ownRef = useRef<HTMLInputElement>(null)
  // En partes, lo que se paga se escribe acá (de entrada, lo que falta); si no, es lo de la celda.
  const [ownCents, setOwnCents] = useState<number | null>(() => parts?.remainingCents ?? null)
  const amountCents = parts ? ownCents : cellCents

  const recurring = useMemo(
    () => data.recurring.find((r) => r.id === row.id) ?? null,
    [data.recurring, row.id],
  )
  // La sucursal del gasto fijo: el pago va ahí y sale de una caja de ahí (o de todo el bar).
  const branchId = row.branchId ?? recurring?.branchId ?? null
  const treasuries = useMemo(
    () => treasuriesForBranch(data.treasuries, branchId),
    [data.treasuries, branchId],
  )
  const prefill = useMemo(() => {
    if (!recurring) return null
    return recurringPrefill(recurring, {
      payablePartyIds: new Set(payableParties(data.parties).map((p) => p.id)),
      imputableAccountIds: new Set(data.accounts.filter(isPurchaseImputation).map((a) => a.id)),
      activeTreasuryIds: new Set(treasuries.filter((t) => t.active).map((t) => t.id)),
    })
  }, [data, recurring, treasuries])

  // `pickTreasury` solo propone cajas de la lista: la de la última vez, si es de esta sucursal.
  const [treasuryId, setTreasuryId] = useState<string | null>(
    () =>
      prefill?.treasuryAccountId ??
      pickTreasury({
        treasuries,
        myLastQuickExpense: rememberedTreasury(tenantSlug),
        order: treasuries.map((t) => t.id),
      }),
  )
  // El papel de siempre. Una factura sin proveedor también (`recurringPrefill` la deja afuera): la
  // tira pregunta de quién es.
  const [voucher, setVoucher] = useState<QuickVoucher>(
    () => prefill?.voucher ?? quickVoucherFromType(recurring?.voucherType) ?? 'none',
  )
  const [files, setFiles] = useState<File[]>([])
  /** Con tarjeta de crédito: en cuántas cuotas (1 = un solo pago). */
  const [installments, setInstallments] = useState(1)
  // Con factura se escribe; el QR lo completa con cualquier papel (un tique con número va al libro).
  const [numberText, setNumberText] = useState<VoucherNumberValue>({ pos: '', number: '' })
  // Solo cuenta con factura y un gasto fijo sin proveedor (`stripAsksSupplier`). `null` = nadie eligió:
  // vale el de siempre (`defaultStripSupplier`: el que se llama como el gasto fijo, o uno nuevo así).
  const [pickedSupplier, setSupplier] = useState<StripSupplier | null>(null)

  const fixedTarget = prefill?.target ?? null
  const asksSupplier = stripAsksSupplier(fixedTarget, voucher)
  const asksNumber = isInvoiceVoucher(voucher)
  const supplier = useMemo<StripSupplier | null>(() => {
    if (!asksSupplier) return null
    return pickedSupplier ?? defaultStripSupplier(row.name, data.parties, voucher)
  }, [asksSupplier, pickedSupplier, row.name, data.parties, voucher])
  const target = useMemo(
    () => stripTarget({ fixed: fixedTarget, voucher, supplier }),
    [fixedTarget, voucher, supplier],
  )
  const pointOfSale = voucherPart(numberText.pos)
  const voucherNo = voucherPart(numberText.number)
  const partyById = useMemo(() => new Map(data.parties.map((p) => [p.id, p])), [data.parties])
  // Con el número, el motor pide el CUIT de quien lo dio. Sin contabilidad eso no frena un pago: si no se sabe, se
  // guarda sin el número (queda en la foto).
  const supplierTaxId =
    target?.kind === 'new'
      ? target.taxId.trim()
      : target?.kind === 'party'
        ? (partyById.get(target.partyId)?.taxId ?? '')
        : ''
  const hasNumber = pointOfSale !== null && voucherNo !== null && (books || supplierTaxId !== '')
  // Sin contabilidad el número no se pide: si lo trajo la foto, se ve (y se puede corregir).
  const showsNumber = asksNumber && (books || numberText.pos !== '' || numberText.number !== '')

  const suppliers = useMemo(() => payableParties(data.parties), [data.parties])

  const built = useMemo(
    () =>
      buildQuickExpenseValues({
        amountCents,
        target,
        treasuryAccountId: treasuryId,
        voucher,
        vatRateBp: prefill?.vatRateBp ?? 2100,
        vatAdjustCents: 0,
        pointOfSale: hasNumber ? pointOfSale : null,
        number: hasNumber ? voucherNo : null,
        date: data.today,
        detail: '',
        recurringExpenseId: row.id,
        branchId,
      }),
    [
      amountCents,
      target,
      treasuryId,
      voucher,
      prefill,
      hasNumber,
      pointOfSale,
      voucherNo,
      data.today,
      row.id,
      branchId,
    ],
  )
  const key = built.values ? JSON.stringify(built.values) : ''
  const preview = useMemo(
    () =>
      built.values
        ? previewDocumentForm('quick_expense', built.values, data.ctx, {
            firstOpenDate: data.firstOpenDate,
          })
        : null,
    [built.values, data.ctx, data.firstOpenDate],
  )

  /** El proveedor que se eligió acá queda en el gasto fijo: el mes que viene ya viene elegido. */
  const rememberSupplier = async (documentId: string) => {
    const missed = 'El pago quedó cargado, pero el proveedor no quedó guardado en el gasto fijo.'
    try {
      const result = await rememberRecurringSupplier(tenantSlug, {
        recurringId: row.id,
        documentId,
      })
      if (!result.ok) {
        toast.error(missed)
        return
      }
      // Lo dijo la tira antes de pagar («… queda como proveedor»): acá solo se refresca la fila.
      if (result.data) router.refresh()
    } catch {
      toast.error(missed)
    }
  }

  const onSaved = (saved: SavedState) => {
    if (treasuryId) rememberTreasury(tenantSlug, treasuryId)
    // Con tarjeta de crédito: en cuántas cuotas (se anota aparte, después de guardar).
    if (isCreditCard(data.treasuries.find((t) => t.id === treasuryId))) {
      void saveCardInstallments(tenantSlug, saved.result.bundle_id, installments)
    }
    posting.undoToast(saved.message, saved)
    const documentId = saved.result.documents[0]?.id ?? null
    // La foto sube después de guardar: si alguna no sube, avisa y se suma desde el comprobante.
    void attachPendingFiles({
      tenantSlug,
      documentId,
      files,
      openDocument: (id) => router.push(documentHref(tenantSlug, id)),
    })
    if (asksSupplier && supplier !== null && documentId) void rememberSupplier(documentId)
    router.refresh()
    onPaid()
  }
  const posting = useDocumentPosting<QuickExpenseFormValues>({
    tenantSlug,
    action: postQuickExpense,
    onSaved,
  })

  // Con todo puesto, Enter paga: «vas marcando».
  const block = payStripBlock({
    amountCents,
    target,
    voucher,
    hasNumber,
    parties: data.parties,
    parts: parts !== null,
  })
  // El número va entero o no va: la mitad se avisa (si no, se guardaría sin número sin que se note).
  const halfNumber =
    asksNumber && (pointOfSale === null) !== (voucherNo === null)
      ? 'Al número de la factura le falta una parte: completalo o borralo.'
      : null
  const problem = block ?? halfNumber ?? (preview && !preview.ok ? preview.message : null)
  const partsNote = parts !== null ? stripPartsNote(parts, amountCents) : null
  // biome-ignore lint/correctness/useExhaustiveDependencies: solo al abrir la tira
  useEffect(() => {
    // En partes, lo primero es cuánto (Enter paga lo que falta); si no, con todo puesto, el botón.
    if (parts !== null) {
      ownRef.current?.focus({ preventScroll: true })
      ownRef.current?.select()
    } else if (problem === null) submitRef.current?.focus({ preventScroll: true })
  }, [])

  // Un impuesto que se devenga solo no se puede pagar acá (quedaría dos veces): la hoja lo manda a
  // «Pagar», pero si lo que trajo la página quedó viejo, esta es la segunda guarda.
  const autoTax = autoTaxPlan({
    settings: data.ctx.settings.taxSettings,
    accounts: data.accounts,
    parties: data.parties,
  })
  const isAutoTax = autoTax[row.accountId] !== undefined

  const settings = data.ctx.settings.taxSettings
  const treasury = treasuryId ? data.ctx.treasuries.get(treasuryId) : undefined
  const bankTax = amountCents !== null ? bankTaxOf(amountCents, treasury, settings) : 0
  const submitLabel =
    amountCents !== null && amountCents > 0
      ? `Cargar pago · ${formatCentsShort(amountCents)}`
      : 'Cargar pago'

  const submit = () => {
    if (posting.pending || isAutoTax || !built.values || !preview?.ok || problem !== null) return
    posting.submit(built.values, preview.hash, key)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Lo que se abre adentro (el desplegable) cierra lo suyo: Esc en la tira es solo de la tira.
    const inside = event.currentTarget.contains(event.target as Node)
    if (event.key === 'Escape' && inside) {
      event.stopPropagation()
      onCancel()
    }
    // Enter en el número o el CUIT, con todo puesto, paga (como el botón).
    if (event.key === 'Enter' && inside && event.target instanceof HTMLInputElement) {
      event.preventDefault()
      submit()
    }
  }

  // ── De quién es la factura (un gasto fijo sin proveedor) ──
  /**
   * Sin buscar: arriba, crear uno con el nombre del gasto fijo (lo que casi siempre es); después los
   * que se parecen a ese nombre y, atrás, TODOS los demás. Antes se mostraban seis y había que
   * adivinar que escribiendo aparecía el resto («en el desplegable no está», 16/11/2026).
   */
  const filterSuppliers = (query: string): ComboOption[] => {
    let found: typeof suppliers
    if (query) found = rankAndFilter(suppliers, query, rankParty, 8)
    else {
      const similar = rankAndFilter(suppliers, row.name, rankParty, 6)
      const others = suppliers.filter((p) => !similar.includes(p))
      found = [...similar, ...others]
    }
    const options: ComboOption[] = found.map((p) => ({
      value: p.id,
      label: partyLabel(p),
      description: p.taxId ? `CUIT ${formatCuit(p.taxId)}` : 'Sin CUIT',
      group: 'Proveedores',
    }))
    if (!query) {
      options.unshift({
        value: NEW_FROM_ROW,
        label: `«${row.name}» como proveedor nuevo`,
        description: 'El CUIT se puede cargar después.',
        group: 'Nuevo',
      })
    }
    return options
  }
  const createSupplier = (name: string) => {
    setSupplier({
      kind: 'new',
      name,
      taxId: '',
      ivaCondition: voucher === 'bc' ? 'monotributo' : 'responsable_inscripto',
    })
    posting.clearFieldErrors()
    // Lo que sigue es el CUIT, si lo tienen (el combo devuelve el foco a su botón al cerrarse: esto
    // va después).
    requestAnimationFrame(() =>
      requestAnimationFrame(() => document.getElementById(`${uid}-cuit`)?.focus()),
    )
  }
  const pickSupplier = (value: string) => {
    if (value === NEW_FROM_ROW) {
      createSupplier(row.name)
      return
    }
    setSupplier({ kind: 'party', partyId: value })
    posting.clearFieldErrors()
  }
  const chosenParty = supplier?.kind === 'party' ? partyById.get(supplier.partyId) : undefined
  const supplierLabel =
    supplier === null
      ? undefined
      : supplier.kind === 'party'
        ? chosenParty
          ? partyLabel(chosenParty)
          : 'Proveedor'
        : `${supplier.name} · nuevo`
  const newSupplier = asksSupplier && supplier?.kind === 'new' ? supplier : null
  /** El que va a quedar en el gasto fijo (solo si la tira lo preguntó). */
  const supplierName =
    !asksSupplier || supplier === null
      ? null
      : supplier.kind === 'new'
        ? supplier.name
        : (chosenParty?.tradeName ?? chosenParty?.name ?? null)
  // La foto de la factura completa lo que falte (número, proveedor y monto).
  const qrHint =
    problem !== null && asksNumber && (!hasNumber || (asksSupplier && supplier === null))
  // Una factura sin número se guarda igual: se avisa qué se pierde, sin trabar.
  const numberlessNote =
    books && problem === null && asksNumber && !hasNumber
      ? voucher === 'a'
        ? 'Sin el número, la factura no entra al Libro IVA ni se toma su IVA. Si lo tenés, cargalo o sacale una foto.'
        : 'Sin el número, la factura no entra al Libro IVA. Si lo tenés, cargalo o sacale una foto.'
      : null

  if (isAutoTax) {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <p role="status" className="min-w-0 flex-1 basis-56 text-sm text-pretty">
          Este impuesto ya se devenga en cada cierre del día: se paga desde «Pagar», no acá.
        </p>
        <Button type="button" variant="ghost" className={ACTION} onClick={onCancel}>
          Cancelar
        </Button>
      </div>
    )
  }

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: no es un control: solo escucha Esc para cerrar la tira
    <div onKeyDown={onKeyDown} className="grid gap-2.5">
      <div className="flex flex-wrap items-end gap-x-3 gap-y-2.5">
        {parts !== null ? (
          <div className="grid w-full gap-1.5 sm:w-40">
            <Label htmlFor={`${uid}-monto`} className="text-xs">
              ¿Cuánto pagás?
            </Label>
            <MoneyInput
              id={`${uid}-monto`}
              value={ownCents}
              onValueChange={(cents) => {
                setOwnCents(cents)
                posting.clearFieldErrors()
              }}
              minCents={1}
              decimals="auto"
              disabled={posting.pending}
              inputRef={ownRef}
              className={BOX}
            />
          </div>
        ) : null}
        <div className="grid w-full gap-1.5 sm:w-56">
          <Label htmlFor={`${uid}-caja`} className="text-xs">
            Salió de
          </Label>
          <TreasurySelect
            id={`${uid}-caja`}
            value={treasuryId}
            onValueChange={(next) => {
              setTreasuryId(next)
              posting.clearFieldErrors()
            }}
            treasuries={treasuries}
            disabled={posting.pending}
            className={FIELD}
          />
        </div>
        <div className="grid w-full gap-1.5 sm:w-40">
          <Label htmlFor={`${uid}-papel`} className="text-xs">
            Papel
          </Label>
          <Select
            value={voucher}
            disabled={posting.pending}
            onValueChange={(next) => {
              setVoucher(next as QuickVoucher)
              posting.clearFieldErrors()
            }}
          >
            <SelectTrigger id={`${uid}-papel`} className={FIELD}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {PAPERS.map((paper) => (
                <SelectItem key={paper} value={paper}>
                  {QUICK_VOUCHER_LABELS[paper]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {asksSupplier ? (
          <div className="grid w-full gap-1.5 sm:w-60">
            <Label htmlFor={`${uid}-proveedor`} className="text-xs">
              Proveedor
            </Label>
            <EntityCombobox
              id={`${uid}-proveedor`}
              value={
                supplier === null ? null : supplier.kind === 'party' ? supplier.partyId : NEW_CHOSEN
              }
              selectedLabel={supplierLabel}
              filter={filterSuppliers}
              onSelect={pickSupplier}
              onCreate={createSupplier}
              createLabel={(q) => `Crear proveedor «${q}»`}
              placeholder="Elegí o creá el proveedor"
              searchPlaceholder="Nombre o CUIT…"
              emptyText={(q) =>
                q ? `No hay ninguno con «${q}». Podés crearlo.` : 'Todavía no hay proveedores.'
              }
              disabled={posting.pending}
              className={BOX}
            />
          </div>
        ) : null}
        {newSupplier && (books || newSupplier.taxId !== '') ? (
          <div className="grid w-full gap-1.5 sm:w-44">
            <Label htmlFor={`${uid}-cuit`} className="text-xs">
              {hasNumber ? (
                'CUIT del proveedor'
              ) : (
                <>
                  CUIT <span className="text-muted-foreground">(opcional)</span>
                </>
              )}
            </Label>
            <Input
              id={`${uid}-cuit`}
              value={newSupplier.taxId}
              inputMode="numeric"
              autoComplete="off"
              placeholder="30-71876543-5"
              disabled={posting.pending}
              onChange={(e) => {
                setSupplier({ ...newSupplier, taxId: e.target.value })
                posting.clearFieldErrors()
              }}
              onBlur={(e) => {
                const digits = e.target.value.replace(/\D/g, '')
                if (digits.length === 11) setSupplier({ ...newSupplier, taxId: formatCuit(digits) })
              }}
              className={cn('h-11 tabular-nums', BOX)}
            />
          </div>
        ) : null}
        {books && newSupplier && voucher === 'bc' ? (
          <div className="grid w-full gap-1.5 sm:w-24">
            <Label htmlFor={`${uid}-letra`} className="text-xs">
              Letra
            </Label>
            <Select
              value={newSupplier.ivaCondition === 'responsable_inscripto' ? 'b' : 'c'}
              disabled={posting.pending}
              onValueChange={(next) => {
                const letter = LETTERS.find((l) => l.value === next)
                if (letter) setSupplier({ ...newSupplier, ivaCondition: letter.condition })
              }}
            >
              <SelectTrigger id={`${uid}-letra`} className={FIELD}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {LETTERS.map((letter) => (
                  <SelectItem key={letter.value} value={letter.value}>
                    {letter.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : null}
        {showsNumber ? (
          <div className="grid w-full gap-1.5 sm:w-60">
            <Label htmlFor={`${uid}-numero`} className="text-xs">
              N.º de la factura <span className="text-muted-foreground">(opcional)</span>
            </Label>
            <VoucherNumberInput
              id={`${uid}-numero`}
              value={numberText}
              onChange={(next) => {
                setNumberText(next)
                posting.clearFieldErrors()
              }}
              disabled={posting.pending}
              inputClassName={BOX}
            />
          </div>
        ) : null}
        <FotoQrButton
          tenantSlug={tenantSlug}
          files={files}
          onFiles={setFiles}
          onRead={(qr) => {
            const read = stripFromQr(qr)
            const nextVoucher = read.voucher ?? voucher
            if (read.voucher !== null) setVoucher(read.voucher)
            // Lo que no se leyó no pisa lo que ya estaba escrito.
            if (read.pointOfSale !== null && read.number !== null) {
              setNumberText({
                pos: padPos(String(read.pointOfSale)),
                number: padNumber(String(read.number)),
              })
            }
            if (read.amountCents !== null) {
              if (parts !== null) setOwnCents(read.amountCents)
              else onAmountRead?.(read.amountCents)
            }
            // Sin proveedor en el gasto fijo, el CUIT del QR dice de quién es la factura.
            if (stripAsksSupplier(fixedTarget, nextVoucher)) {
              setSupplier((current) => supplierAfterQr(current, qr, data.parties, row.name))
            }
            posting.clearFieldErrors()
          }}
          label="Foto"
          disabled={posting.pending}
          className={ACTION}
        />
        <Button
          ref={submitRef}
          type="button"
          disabled={posting.pending || problem !== null}
          onClick={submit}
          className={cn(ACTION, 'w-full sm:w-auto')}
        >
          {posting.pending ? 'Guardando…' : submitLabel}
        </Button>
        <Button
          type="button"
          variant="ghost"
          disabled={posting.pending}
          onClick={onCancel}
          className={ACTION}
        >
          Cancelar
        </Button>
        <Link href={morePayOptionsHref(tenantSlug, row.id, month)} className={LINK}>
          Más opciones
        </Link>
      </div>

      {isCreditCard(data.treasuries.find((t) => t.id === treasuryId)) ? (
        <InstallmentsField
          value={installments}
          onChange={setInstallments}
          amountCents={amountCents}
          disabled={posting.pending}
          compact
        />
      ) : null}
      {problem ? (
        <p role="status" className="text-xs text-warning-text text-pretty">
          {problem}
          {qrHint ? ' O sacale una foto a la factura: se completa sola.' : null}
        </p>
      ) : null}
      {partsNote !== null && problem === null ? (
        <p role="status" className="text-xs text-muted-foreground text-pretty">
          {partsNote}
        </p>
      ) : null}
      {numberlessNote ? (
        <p className="text-xs text-muted-foreground text-pretty">{numberlessNote}</p>
      ) : null}
      {supplierName !== null && problem === null ? (
        <p className="text-xs text-muted-foreground text-pretty">
          {supplierName} queda como proveedor de «{row.name}»: el mes que viene ya viene elegido.
        </p>
      ) : null}
      {settings && bankTax > 0 ? (
        <p className="text-xs text-muted-foreground">
          Impuesto al cheque {bpLabel(settings.bankTaxBp)}:{' '}
          <span className="font-medium text-foreground tabular-nums">{formatCents(bankTax)}</span>,
          se anota solo.
        </p>
      ) : null}
      <FormBanner banner={posting.banner} />
      <WarningsDialog
        warnings={posting.warnings}
        pending={posting.pending}
        onConfirm={posting.confirmWarnings}
        onCancel={posting.dismissWarnings}
      />
    </div>
  )
}
