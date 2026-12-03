/**
 * Una promo en palabras — PURO y testeado (`tests/lib/promo-words.test.ts`). La misma frase en el armador, en la lista, en
 * la comanda, en la cuenta y en la carta del cliente: nadie tiene que traducir una regla.
 */
import { availabilityWords, daysWords, hoursWords } from '@/lib/menu/availability'
import { formatCentsShort } from '@/lib/money/format'
import type { PayMethod } from '@/lib/pos/cash/types'
import { bpLabel } from '@/lib/pos/pay/charge'
import { shortDate } from './schedule'
import { type ScopeMenu, scopeLabel } from './scope'
import type { Promo, PromoKind, PromoPays, PromoScope } from './types'

const METHOD_NAME: Readonly<Record<PayMethod, string>> = {
  cash: 'efectivo',
  transfer: 'transferencia',
  qr: 'QR',
  debit: 'débito',
  credit: 'crédito',
  other: 'otro medio',
}

function orList(names: ReadonlyArray<string>): string {
  if (names.length <= 1) return names[0] ?? ''
  const last = names[names.length - 1] ?? ''
  // «siete u ocho»: antes de «o-» se dice «u» («QR u otro medio»).
  return `${names.slice(0, -1).join(', ')} ${/^h?o/i.test(last) ? 'u' : 'o'} ${last}`
}

/** «en efectivo», «en efectivo o QR», «con débito o crédito», «por transferencia». Vacío = con cualquier medio. */
export function methodsWords(methods: ReadonlyArray<PayMethod> | null | undefined): string {
  if (!methods || methods.length === 0) return 'con cualquier medio'
  const names = orList(methods.map((method) => METHOD_NAME[method]))
  if (methods[0] === 'cash') return `en ${names}`
  if (methods.length === 1 && methods[0] === 'transfer') return `por ${names}`
  return `con ${names}`
}

/** « · en efectivo», para decirlo al lado del nombre. Nada si vale con cualquiera o si el nombre ya lo dice. */
export function methodsSuffix(promo: Pick<Promo, 'name' | 'methods'>): string {
  if (!promo.methods) return ''
  const words = methodsWords(promo.methods)
  return promo.name.toLowerCase().includes(words.toLowerCase()) ? '' : ` · ${words}`
}

/** «2x1», «3x2», «2.ª al 50 %»: cómo se llama una rebaja por cantidad. */
export function nxmLabel(take: number, bp: number): string {
  return bp >= 10_000 ? `${take}x${take - 1}` : `${take}.ª al ${bpLabel(bp)}`
}

/** El número héroe de una promo: «$ 27.000», «2x1», «20 %». */
export function promoHero(promo: Pick<Promo, 'kind' | 'price_cents' | 'take' | 'bp'>): string {
  if (promo.kind === 'nxm') return nxmLabel(promo.take ?? 2, promo.bp ?? 10_000)
  if (promo.kind === 'percent') return bpLabel(promo.bp ?? 0)
  return promo.price_cents ? formatCentsShort(promo.price_cents) : '$ …'
}

/** Qué se paga si piden distintas, como se elige en el armador. */
export const PAYS_WORDS: Readonly<Record<PromoPays, { label: string; what: string }>> = {
  highest: { label: 'La más cara', what: 'La más barata va gratis.' },
  lowest: { label: 'La más barata', what: 'La más cara va gratis.' },
  same: { label: 'Solo vale con iguales', what: 'Dos distintas se pagan las dos.' },
}

export const KIND_NAME: Readonly<Record<PromoKind, string>> = {
  combo: 'Promo con precio',
  nxm: '2x1',
  percent: 'Descuento',
  price: 'Precio especial',
}

/** «Lomito a elección + Fernet libre»: qué trae una promo con precio propio. */
export function partsWords(promo: Pick<Promo, 'parts'>, menu: ScopeMenu): string {
  return promo.parts
    .filter((part) => part.label)
    .map((part) => {
      const count = part.qty > 1 ? `${part.qty} ` : ''
      const one = scopeLabel(part.scope, menu, 2)
      const choose = part.scope.items.length !== 1 || part.scope.categories.length > 0
      const what = `${count}${part.label}`
      if (part.free) return `${what} libre`
      return choose && one ? `${what} a elección` : what
    })
    .join(' + ')
}

const lower = (text: string): string => text.charAt(0).toLowerCase() + text.slice(1)

/**
 * «2 hamburguesas», «3 de Lomitos y tostados», «2 productos»: cuántos y de qué. Un grupo que se llama como se cuenta
 * (Hamburguesas, Cervezas, Tragos) se dice de corrido; el resto, con su nombre.
 */
function countWords(count: number, scope: PromoScope, menu: ScopeMenu): string {
  if (scope.all) return `${count} productos`
  const label = scopeLabel(scope, menu) || '…'
  const group =
    scope.categories.length === 1 && scope.items.length === 0 && scope.except.length === 0
  return group && /^\p{Lu}\p{Ll}+s$/u.test(label)
    ? `${count} ${lower(label)}`
    : `${count} de ${label}`
}

/** Qué hace, sin con qué se paga ni cuándo: «Cada 2 hamburguesas, la más barata va gratis». */
export function promoDoes(promo: Promo, menu: ScopeMenu): string {
  if (promo.kind === 'combo') return partsWords(promo, menu)
  const scope = scopeLabel(promo.scope, menu) || '…'
  if (promo.kind === 'nxm') {
    const bp = promo.bp ?? 10_000
    const gets = bp >= 10_000 ? 'va gratis' : `con ${bpLabel(bp)} menos`
    const many = countWords(promo.take ?? 2, promo.scope, menu)
    if (promo.pays === 'same') return `Cada ${many} iguales, una ${gets}`
    return `Cada ${many}, la más ${promo.pays === 'lowest' ? 'cara' : 'barata'} ${gets}`
  }
  const needs = promo.needs
    ? `, ${promo.kind === 'price' ? 'una ' : ''}por cada ${
        promo.needs.per > 1
          ? countWords(promo.needs.per, promo.needs.scope, menu)
          : scopeLabel(promo.needs.scope, menu) || '…'
      }`
    : ''
  if (promo.kind === 'percent') return `${bpLabel(promo.bp ?? 0)} menos en ${scope}${needs}`
  return `${scope.charAt(0).toUpperCase()}${scope.slice(1)} a ${formatCentsShort(promo.price_cents ?? 0)}${needs}`
}

/** «Martes y jueves de 19 a 23 h»; con fechas, «hasta el 15/12». `null` = siempre. */
export function whenWords(promo: Pick<Promo, 'schedule' | 'starts_on' | 'ends_on'>): string | null {
  const dates =
    promo.starts_on && promo.ends_on
      ? promo.starts_on === promo.ends_on
        ? `solo el ${shortDate(promo.starts_on)}`
        : `del ${shortDate(promo.starts_on)} al ${shortDate(promo.ends_on)}`
      : promo.starts_on
        ? `desde el ${shortDate(promo.starts_on)}`
        : promo.ends_on
          ? `hasta el ${shortDate(promo.ends_on)}`
          : null
  const windows = promo.schedule?.windows ?? []
  const only = windows.length === 1 ? windows[0] : undefined
  const hours = only
    ? [
        only.days.length > 0 ? daysWords(only.days) : null,
        only.from === null && only.to === null ? null : hoursWords(only),
      ]
        .filter(Boolean)
        .join(' ')
    : lower(availabilityWords(promo.schedule) ?? '')
  const text = [hours, dates].filter(Boolean).join(', ')
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : null
}

/** En qué sucursales, si no es en todas: «Solo en el Cerro». */
export function branchesWords(
  promo: Pick<Promo, 'branch_ids'>,
  branches: ReadonlyArray<{ id: string; name: string }>,
): string | null {
  if (!promo.branch_ids || branches.length < 2) return null
  const names = branches.flatMap((branch) =>
    promo.branch_ids?.includes(branch.id) ? [branch.name] : [],
  )
  if (names.length === 0 || names.length === branches.length) return null
  return `Solo en ${names.join(' y ')}`
}

/** Las condiciones en una línea, para la lista y la comanda: «En efectivo o QR · Martes de 19 a 23 h · Solo en Cerro». */
export function conditionsWords(
  promo: Promo,
  branches: ReadonlyArray<{ id: string; name: string }> = [],
): string {
  const methods = methodsWords(promo.methods)
  return [
    methods.charAt(0).toUpperCase() + methods.slice(1),
    whenWords(promo) ?? 'Todos los días',
    branchesWords(promo, branches),
  ]
    .filter(Boolean)
    .join(' · ')
}
