import type { BaseUnit, Equiv, Unit } from './types'

/**
 * Unidades de Costos. Puro. Todo costo se guarda por kilo, por litro o por unidad; las cantidades de las fichas se
 * escriben como se cocina (gramos, mililitros, unidades) y se pasan a esa base.
 */

const TO_BASE: Record<Unit, { base: BaseUnit; factor: number }> = {
  kg: { base: 'kg', factor: 1 },
  g: { base: 'kg', factor: 0.001 },
  L: { base: 'L', factor: 1 },
  ml: { base: 'L', factor: 0.001 },
  u: { base: 'u', factor: 1 },
}

export function isUnit(value: unknown): value is Unit {
  // `Object.hasOwn`, no `in`: «constructor» o «toString» no son unidades.
  return typeof value === 'string' && Object.hasOwn(TO_BASE, value)
}

export function baseOf(unit: Unit): BaseUnit {
  return TO_BASE[unit].base
}

/** `150 g` → `0,15` (kg). */
export function toBase(qty: number, unit: Unit): number {
  return qty * TO_BASE[unit].factor
}

/** Las unidades en las que se puede escribir una cantidad de esa base, de la más chica a la más grande. */
export function unitsOfBase(base: BaseUnit): Unit[] {
  if (base === 'kg') return ['g', 'kg']
  if (base === 'L') return ['ml', 'L']
  return ['u']
}

/**
 * La unidad de Compras («kg», «unidad», «atado», «L»…) leída como base de costo. Lo que se cuenta en pedazos
 * (paquete, atado, porción, botella) es «por unidad».
 */
export function baseFromStockUnit(unit: string | null | undefined): BaseUnit {
  const u = (unit ?? '')
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
  if (
    u === 'kg' ||
    u === 'kilo' ||
    u === 'kilos' ||
    u === 'kgs' ||
    u === 'g' ||
    u === 'gr' ||
    u === 'grs'
  ) {
    return 'kg'
  }
  if (
    u === 'l' ||
    u === 'lt' ||
    u === 'lts' ||
    u === 'litro' ||
    u === 'litros' ||
    u === 'ml' ||
    u === 'cc'
  ) {
    return 'L'
  }
  return 'u'
}

/** Qué equivalencia hace falta para pasar de una base a otra (la directa). */
export type EquivField = keyof Equiv

export function equivFieldFor(a: BaseUnit, b: BaseUnit): EquivField | null {
  if (a === b) return null
  const pair = [a, b].sort().join('+')
  if (pair === 'kg+u') return 'gPerU'
  if (pair === 'L+u') return 'mlPerU'
  return 'kgPerL'
}

function positive(n: number | null | undefined): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n > 0
}

/**
 * Pasa una cantidad de una base a otra con las equivalencias que haya. Si falta el dato devuelve `null`: nunca se
 * supone que un litro pesa un kilo ni cuánto pesa una unidad.
 */
export function convertBase(
  qty: number,
  from: BaseUnit,
  to: BaseUnit,
  equiv: Equiv,
): number | null {
  if (from === to) return qty
  const { gPerU, mlPerU, kgPerL } = equiv
  // Un kilo por unidad y un litro por unidad, directos o armados con los otros dos datos.
  const kgPerU = positive(gPerU)
    ? gPerU / 1000
    : positive(mlPerU) && positive(kgPerL)
      ? (mlPerU / 1000) * kgPerL
      : null
  const lPerU = positive(mlPerU)
    ? mlPerU / 1000
    : positive(gPerU) && positive(kgPerL)
      ? gPerU / 1000 / kgPerL
      : null
  const kgPerLiter = positive(kgPerL)
    ? kgPerL
    : positive(gPerU) && positive(mlPerU)
      ? gPerU / mlPerU
      : null

  if (from === 'u' && to === 'kg') return kgPerU === null ? null : qty * kgPerU
  if (from === 'kg' && to === 'u') return kgPerU === null ? null : qty / kgPerU
  if (from === 'u' && to === 'L') return lPerU === null ? null : qty * lPerU
  if (from === 'L' && to === 'u') return lPerU === null ? null : qty / lPerU
  if (from === 'L' && to === 'kg') return kgPerLiter === null ? null : qty * kgPerLiter
  if (from === 'kg' && to === 'L') return kgPerLiter === null ? null : qty / kgPerLiter
  return null
}

const UNIT_NAMES: Record<Unit, string> = { kg: 'kg', g: 'g', L: 'L', ml: 'ml', u: 'u' }

export function unitName(unit: Unit): string {
  return UNIT_NAMES[unit]
}

/** «por kilo», «por litro», «por unidad»: para los títulos de las cuentas. */
export function perBaseText(base: BaseUnit): string {
  if (base === 'kg') return 'por kilo'
  if (base === 'L') return 'por litro'
  return 'por unidad'
}

/** `1.5` → `'1,5'` · `0.3333` → `'0,33'` · `2` → `'2'`. Hasta tres decimales en cantidades chicas. */
export function formatNumber(value: number, maxDecimals = 2): string {
  if (!Number.isFinite(value)) return '—'
  const decimals =
    Math.abs(value) > 0 && Math.abs(value) < 1 ? Math.max(maxDecimals, 3) : maxDecimals
  return value.toLocaleString('es-AR', { maximumFractionDigits: decimals })
}

/** `150, 'g'` → `'150 g'` · `1.33, 'L'` → `'1,33 L'`. */
export function formatQty(qty: number | null, unit: Unit | null): string {
  if (qty === null) return '—'
  return unit === null ? formatNumber(qty) : `${formatNumber(qty)}\u00a0${UNIT_NAMES[unit]}`
}

/**
 * La misma cantidad en la unidad que se lee mejor: `0,15 kg` → `150 g`, `1500 ml` → `1,5 L`. Para mostrar rindes y
 * presentaciones; lo que escribió la persona no se toca.
 */
export function prettyQty(qty: number, unit: Unit): { qty: number; unit: Unit } {
  if (unit === 'kg' && qty > 0 && qty < 1) return { qty: round(qty * 1000, 3), unit: 'g' }
  if (unit === 'g' && qty >= 1000) return { qty: round(qty / 1000, 3), unit: 'kg' }
  if (unit === 'L' && qty > 0 && qty < 1) return { qty: round(qty * 1000, 3), unit: 'ml' }
  if (unit === 'ml' && qty >= 1000) return { qty: round(qty / 1000, 3), unit: 'L' }
  return { qty, unit }
}

export function round(value: number, decimals: number): number {
  const factor = 10 ** decimals
  return Math.round((value + Number.EPSILON) * factor) / factor
}

/** `'1,5'`, `'1.5'`, `' 2 '` → número; vacío o no numérico → `null`. Los miles con punto («1.500») no se aceptan acá. */
export function parseQty(raw: string): number | null {
  const text = raw.trim().replace(/\s+/g, '').replace(',', '.')
  if (text === '' || !/^\d*\.?\d+$|^\d+\.$/.test(text)) return null
  const value = Number(text)
  return Number.isFinite(value) ? value : null
}

/** «6 × 1,5 L», «5 kg», «192 u»: la presentación de compra, para leer. */
export function presentationText(packQty: number, contentQty: number, contentUnit: Unit): string {
  const each = formatQty(contentQty, contentUnit)
  return packQty === 1 ? each : `${formatNumber(packQty)} × ${each}`
}
