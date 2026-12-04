/**
 * Vender en el mostrador, sin mesa (docs/features/pos.md). Lo que devuelven `pos_counter_board` y
 * `private.pos_counter_orders`.
 */
import type { PayMethod } from '@/lib/pos/cash/types'
import type { ItemModifier, PosBranch, PrepStatus } from '@/lib/pos/types'

export type CounterItem = {
  id: string
  name: string
  quantity: number
  notes: string | null
  modifiers: ItemModifier[]
  prep_status: PrepStatus
  /** Ya salió a cocina. Si no, espera el cobro. */
  sent: boolean
  station: string | null
  /** De qué es la estación: `food` o `drink`. */
  kind: string | null
}

/** Una venta que todavía pide algo: cobrarla o entregarla. */
export type CounterOrder = {
  id: string
  /** Su número del día: arranca después de la última mesa del plano. */
  number: number | null
  alias: string | null
  status: 'open' | 'paid'
  is_practice: boolean
  opened_at: string
  paid_at: string | null
  by_name: string | null
  /** Algo ya salió a cocina. */
  sent: boolean
  ready_since: string | null
  waiting_since: string | null
  items: CounterItem[]
  /** La cuenta, si falta cobrarla. */
  bill: { due_cents: number; paid_cents: number; remaining_cents: number } | null
}

/** Una de las últimas que se cobraron: para volver a verla, reimprimirla o corregir el cobro. */
export type CounterRecent = {
  id: string
  number: number | null
  alias: string | null
  paid_at: string
  is_practice: boolean
  paid_cents: number
  methods: PayMethod[]
  items: { name: string; quantity: number }[]
}

export type CounterBoard = {
  now: string
  service_day: string
  branch: Pick<PosBranch, 'id' | 'name' | 'short_name' | 'slug' | 'color'>
  /** La sucursal está en modo práctica: lo que se venda es de prueba. */
  is_practice: boolean
  orders: CounterOrder[]
  recent: CounterRecent[]
  /** Lo que más sale por el mostrador, de más a menos. */
  popular: string[]
}
