/**
 * Una base de mentira para las pruebas de Mensajería que corren el motor y las acciones de punta a punta: entiende los filtros
 * que usan (también `trigger_config->>recipe` y `flow:flows!inner(active)`), guarda lo que se escribió, suelta el puntero de quien
 * estaba en un paso borrado (`on delete set null`) y puede fallar en una tabla.
 */

export type Row = Record<string, unknown>
type Result = {
  data: unknown
  error: { message: string; code: string } | null
  count: number | null
}

/** `trigger_config->>recipe` → el valor de adentro, como texto. */
function read(row: Row, column: string): unknown {
  const [name = '', key] = column.split('->>')
  if (key === undefined) return row[name]
  const value = (row[name] as Row | null | undefined)?.[key]
  return value === undefined || value === null ? null : String(value)
}

export class MessagingDb {
  readonly writes: Array<{ table: string; kind: 'insert' | 'update' | 'upsert'; payload: Row }> = []
  readonly rpcs: Array<{ name: string; args: Row }> = []
  rpcResult: (name: string, args: Row) => unknown = () => null
  /** Las tablas en las que escribir da error. */
  readonly failingWrites = new Set<string>()
  /** Las columnas que apuntan a algo que ya no está: escribirlas da 23503. */
  readonly missingReferences = new Set<string>()
  /** Cuántas lecturas de cada tabla van a dar error antes de volver a andar. Como el cliente de verdad: no tira, lo devuelve. */
  readonly failingReads = new Map<string, number>()
  private sequence = 0

  constructor(readonly tables: Record<string, Row[]> = {}) {}

  rows(table: string): Row[] {
    this.tables[table] ??= []
    return this.tables[table] as Row[]
  }

  nextId(): string {
    this.sequence += 1
    return `00000000-0000-4000-8000-${String(this.sequence).padStart(12, '0')}`
  }

  written(table: string, kind?: 'insert' | 'update' | 'upsert'): Row[] {
    return this.writes
      .filter((write) => write.table === table && (!kind || write.kind === kind))
      .map((write) => write.payload)
  }

  client() {
    return {
      from: (table: string) => new Query(this, table),
      rpc: async (name: string, args: Row) => {
        this.rpcs.push({ name, args })
        return { data: this.rpcResult(name, args), error: null }
      },
      auth: { getUser: async () => ({ data: { user: { id: 'user-1' } }, error: null }) },
    }
  }
}

class Query {
  private filters: Array<(row: Row) => boolean> = []
  private mode: 'select' | 'insert' | 'update' | 'upsert' | 'delete' = 'select'
  private payload: Row[] = []
  private conflict: string[] = []
  private one: 'single' | 'maybe' | null = null
  private head = false
  private max: number | null = null
  private window: [number, number] | null = null
  private sort: { column: string; ascending: boolean } | null = null
  /** `flow:flows!inner(active)` → `{ flow: 'flows' }` */
  private embeds: Record<string, string> = {}

  constructor(
    private readonly db: MessagingDb,
    private readonly table: string,
  ) {}

  private where(filter: (row: Row) => boolean) {
    this.filters.push(filter)
    return this
  }

  select(columns = '*', options?: { head?: boolean }) {
    this.head = Boolean(options?.head)
    for (const [, alias = '', table = ''] of columns.matchAll(/(\w+):(\w+)!inner/g)) {
      this.embeds[alias] = table
    }
    return this
  }
  insert(rows: Row | Row[]) {
    this.mode = 'insert'
    this.payload = Array.isArray(rows) ? rows : [rows]
    return this
  }
  upsert(rows: Row | Row[], options?: { onConflict?: string }) {
    this.mode = 'upsert'
    this.payload = Array.isArray(rows) ? rows : [rows]
    this.conflict = (options?.onConflict ?? '').split(',').filter(Boolean)
    return this
  }
  update(patch: Row) {
    this.mode = 'update'
    this.payload = [patch]
    return this
  }
  delete() {
    this.mode = 'delete'
    return this
  }
  eq(column: string, value: unknown) {
    const [alias = '', inner] = column.split('.')
    const table = this.embeds[alias]
    if (inner && table) {
      return this.where((row) =>
        this.db
          .rows(table)
          .some((other) => other.id === row[`${alias}_id`] && other[inner] === value),
      )
    }
    return this.where((row) => read(row, column) === value)
  }
  in(column: string, values: readonly unknown[]) {
    return this.where((row) => values.includes(read(row, column)))
  }
  is(column: string, value: unknown) {
    return this.where((row) => (read(row, column) ?? null) === value)
  }
  not(column: string, _operator: 'is', value: unknown) {
    return this.where((row) => (read(row, column) ?? null) !== value)
  }
  lte(column: string, value: unknown) {
    return this.where((row) => String(read(row, column)) <= String(value))
  }
  gte(column: string, value: unknown) {
    return this.where((row) => String(read(row, column)) >= String(value))
  }
  lt(column: string, value: unknown) {
    return this.where((row) => String(read(row, column)) < String(value))
  }
  order(column: string, options?: { ascending?: boolean }) {
    this.sort = { column, ascending: options?.ascending ?? true }
    return this
  }
  limit(max: number) {
    this.max = max
    return this
  }
  range(from: number, to: number) {
    this.window = [from, to]
    return this
  }
  maybeSingle() {
    this.one = 'maybe'
    return this
  }
  single() {
    this.one = 'single'
    return this
  }

  private run(): Result {
    const failed: Result = { data: null, error: { message: 'falló', code: 'XX000' }, count: null }
    if (this.mode !== 'select' && this.db.failingWrites.has(this.table)) return failed
    const readsToFail = this.db.failingReads.get(this.table) ?? 0
    if (this.mode === 'select' && readsToFail > 0) {
      this.db.failingReads.set(this.table, readsToFail - 1)
      return failed
    }
    if (
      this.payload.some((row) =>
        [...this.db.missingReferences].some((column) => (row[column] ?? null) !== null),
      )
    ) {
      return { ...failed, error: { message: 'falta la fila', code: '23503' } }
    }
    const table = this.db.rows(this.table)
    let rows: Row[]
    if (this.mode === 'insert' || this.mode === 'upsert') {
      rows = this.payload.map((row) => {
        this.db.writes.push({ table: this.table, kind: this.mode as 'insert', payload: row })
        const current = this.conflict.length
          ? table.find((other) => this.conflict.every((column) => other[column] === row[column]))
          : undefined
        if (current) return Object.assign(current, row)
        const added = { id: this.db.nextId(), created_at: new Date().toISOString(), ...row }
        table.push(added)
        return added
      })
    } else {
      rows = table.filter((row) => this.filters.every((filter) => filter(row)))
      if (this.mode === 'update') {
        const patch = this.payload[0] ?? {}
        this.db.writes.push({ table: this.table, kind: 'update', payload: patch })
        for (const row of rows) Object.assign(row, patch)
      }
      if (this.mode === 'delete') {
        const gone = new Set(rows)
        this.db.tables[this.table] = table.filter((row) => !gone.has(row))
        if (this.table === 'flow_nodes') {
          const ids = new Set(rows.map((row) => row.id))
          for (const execution of this.db.rows('flow_executions')) {
            if (ids.has(execution.current_node_id)) execution.current_node_id = null
          }
        }
      }
    }
    const count = rows.length
    if (this.head) return { data: null, error: null, count }
    if (this.sort) {
      const { column, ascending } = this.sort
      rows = [...rows].sort((a, b) => {
        const order = String(a[column] ?? '').localeCompare(String(b[column] ?? ''))
        return ascending ? order : -order
      })
    }
    if (this.window) rows = rows.slice(this.window[0], this.window[1] + 1)
    if (this.max !== null) rows = rows.slice(0, this.max)
    // Copias: lo que leyó el código no cambia solo porque después se escriba la fila.
    const out = rows.map((row) => ({ ...row }))
    if (!this.one) return { data: out, error: null, count }
    if (!out[0] && this.one === 'single') {
      return { data: null, error: { message: 'sin filas', code: 'PGRST116' }, count }
    }
    return { data: out[0] ?? null, error: null, count }
  }

  // biome-ignore lint/suspicious/noThenProperty: imita al cliente de Supabase, que se usa con await.
  then<R>(resolve: (value: Result) => R) {
    return Promise.resolve(this.run()).then(resolve)
  }
}
