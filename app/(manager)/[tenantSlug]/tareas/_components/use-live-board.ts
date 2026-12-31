'use client'

import { useRouter } from 'next/navigation'
import { type RefObject, useEffect, useState } from 'react'
import { subscribeChanges } from '@/lib/realtime/subscribe'
import { useDebouncedRefresh } from '@/lib/realtime/use-debounced-refresh'
import { useVisibleInterval } from '@/lib/realtime/use-visible-interval'

const TABLES = [
  'marketing_task_groups',
  'marketing_task_fields',
  'marketing_tasks',
  'marketing_task_people',
  'marketing_task_updates',
  'marketing_task_update_likes',
  'marketing_task_files',
] as const

const STALE_MS = 15_000
/** Lo que el aviso en vivo no cuenta: si un grupo pasa a ser de los socios, al resto no le avisa. */
const RESYNC_MS = 90_000

type Row = Record<string, unknown>

function rowsOf(payload: unknown): Row[] {
  if (typeof payload !== 'object' || payload === null) return []
  const { new: next, old } = payload as { new?: Row; old?: Row }
  return [next, old].filter((row): row is Row => Boolean(row))
}

/**
 * En vivo: si otro cambia algo, el tablero se pone al día solo. La tarea abierta se vuelve a leer
 * nada más que cuando el cambio puede ser suyo.
 *
 * `loadedAt` es cuándo se armó lo que se está mirando: al volver con «atrás», Next muestra la copia
 * de antes, y si es vieja se pide de nuevo.
 */
export function useLiveBoard({
  tenantId,
  me,
  openTask,
  knownUpdates,
  loadedAt,
}: {
  tenantId: string
  me: string
  /** La tarea abierta, si hay. */
  openTask: RefObject<string | null>
  /** Los mensajes que muestra: un «me gusta» trae solo el id del mensaje. */
  knownUpdates: RefObject<ReadonlySet<string>>
  loadedAt: number
}): number {
  const router = useRouter()
  const [detailVersion, setDetailVersion] = useState(0)
  const refresh = useDebouncedRefresh(() => router.refresh(), 400)
  const refreshDetail = useDebouncedRefresh(() => setDetailVersion((value) => value + 1), 300)

  // biome-ignore lint/correctness/useExhaustiveDependencies: solo al entrar
  useEffect(() => {
    if (Date.now() - loadedAt > STALE_MS) refresh()
  }, [])

  // Y al volver a la pestaña o desbloquear el celular.
  useVisibleInterval(() => {
    refresh()
    refreshDetail()
  }, RESYNC_MS)

  useEffect(() => {
    const isOpen = (payload: unknown) => {
      const open = openTask.current
      if (!open) return false
      return rowsOf(payload).some(
        (row) =>
          row.task_id === open ||
          row.id === open ||
          (typeof row.update_id === 'string' && knownUpdates.current?.has(row.update_id)),
      )
    }
    const onChange = (payload: unknown) => {
      refresh()
      if (isOpen(payload)) refreshDetail()
    }
    // Un «me gusta» que se saca trae solo su clave: no se sabe de qué mensaje era.
    const onUnlike = () => {
      if (openTask.current) refreshDetail()
    }
    let wasDown = false
    return subscribeChanges({
      channel: `tareas-${tenantId}`,
      events: [
        ...TABLES.map((table) => ({
          event: '*' as const,
          table,
          filter: `tenant_id=eq.${tenantId}` as const,
          onChange,
        })),
        // Los DELETE llegan sin filtrar por bar y solo con la clave: sirven igual para refrescar.
        {
          event: 'DELETE' as const,
          table: 'marketing_task_update_likes',
          onChange: onUnlike,
        },
        { event: 'DELETE' as const, table: 'marketing_task_files', onChange },
        {
          event: 'INSERT' as const,
          table: 'marketing_task_notices',
          filter: `user_id=eq.${me}` as const,
          onChange: refresh,
        },
      ],
      // Al reconectarse no llega lo que pasó mientras estuvo caído: se vuelve a leer.
      onStatus: (status) => {
        if (status === 'SUBSCRIBED' && wasDown) {
          refresh()
          refreshDetail()
        }
        if (status !== 'SUBSCRIBED') wasDown = true
      },
    })
  }, [tenantId, me, openTask, knownUpdates, refresh, refreshDetail])

  return detailVersion
}
