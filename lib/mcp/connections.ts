import 'server-only'

import type { SupabaseClient } from '@supabase/supabase-js'
import type { ClaudeSurface } from './redirects'

/**
 * Quién conectó su Claude a este bar (`claude_connections`). Cada uno ve las suyas; un dueño, las de todos (lo decide la
 * base). También las que nunca se usaron: el pase ya está dado y se tiene que poder cortar.
 */
export type ClaudeConnection = {
  id: string
  userId: string
  surface: ClaudeSurface
  connectedAt: string
  /** `null`: todavía no hizo ningún pedido. */
  lastUsedAt: string | null
}

type Row = {
  id: string
  user_id: string
  surface: ClaudeSurface
  connected_at: string
  last_used_at: string | null
}

/** Primero la que se usó hace menos; al final, las que nadie usó. */
export async function listConnections(
  db: SupabaseClient,
  tenantId: string,
): Promise<ClaudeConnection[]> {
  const { data, error } = await db
    .from('claude_connections')
    .select('id, user_id, surface, connected_at, last_used_at')
    .eq('tenant_id', tenantId)
    .is('revoked_at', null)
    .order('last_used_at', { ascending: false, nullsFirst: false })
    .order('connected_at', { ascending: false })
  if (error) throw new Error(`mcp.connections.list: ${error.code || 'red'}`)
  return ((data ?? []) as Row[]).map((row) => ({
    id: row.id,
    userId: row.user_id,
    surface: row.surface,
    connectedAt: row.connected_at,
    lastUsedAt: row.last_used_at,
  }))
}

/**
 * Cortar: deja de andar en el acto y el pase deja de existir, también en Auth (`claude_disconnect`). La propia la corta
 * cualquiera; la de otro, un dueño de ese bar. `already`: ya estaba cortada. `foreign`: no es suya, o no existe.
 */
export async function cutConnection(
  db: SupabaseClient,
  connectionId: string,
): Promise<'cut' | 'already' | 'foreign'> {
  const { data, error } = await db.rpc('claude_disconnect', { p_connection_id: connectionId })
  if (error?.code === '42501') return 'foreign'
  if (error) throw new Error(`mcp.connections.cut: ${error.code || 'red'}`)
  return data === true ? 'cut' : 'already'
}
