import 'server-only'
import { int, isRecord, queryError, readerClient, str, strOrNull } from './shared'

/**
 * Los saldos iniciales que ya se guardaron (los asientos de apertura vigentes). Desde el 01/12/2026 hay uno por
 * sucursal (`adoc_one_opening_per_branch_uq`); uno sin sucursal, de antes de separar, vale para todas. Lectura
 * directa de la tabla (RLS de lectores), sin importes por renglón: alcanza para decir qué sucursal ya los cargó.
 */
export type OpeningDocument = {
  id: string
  /** El N.º del comprobante en el bar (#96). */
  seq: number | null
  /** Vacía = de todo el bar (cubre a todas). */
  branchId: string | null
  totalCents: number
  createdByName: string | null
  /** Cuándo se guardó (instante). */
  createdAt: string
}

export async function listOpenings(tenantId: string): Promise<OpeningDocument[]> {
  const supabase = await readerClient()
  const { data, error } = await supabase
    .from('acc_documents')
    .select('id, seq, branch_id, total_cents, created_by_name, created_at')
    .eq('tenant_id', tenantId)
    .eq('kind', 'opening')
    .eq('status', 'posted')
    .order('created_at', { ascending: true })
  if (error) throw queryError('acc_documents', error)
  const out: OpeningDocument[] = []
  for (const row of data ?? []) {
    if (!isRecord(row)) continue
    out.push({
      id: str(row.id),
      seq: typeof row.seq === 'number' ? row.seq : null,
      branchId: strOrNull(row.branch_id),
      totalCents: int(row.total_cents),
      createdByName: strOrNull(row.created_by_name),
      createdAt: str(row.created_at),
    })
  }
  return out
}
