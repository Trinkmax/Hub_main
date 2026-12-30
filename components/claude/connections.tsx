'use client'

import { Laptop, MessageCircle } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import type { ConnectionView } from '@/lib/mcp/panel'
import type { ClaudeSurface } from '@/lib/mcp/redirects'
import { useServerCall } from './use-server-call'

const PLACES: Record<ClaudeSurface, { name: string; where: string; icon: typeof Laptop }> = {
  claude: { name: 'Claude', where: 'web, compu y celular', icon: MessageCircle },
  claude_code: { name: 'Claude Code', where: 'en una compu', icon: Laptop },
}

type Cut = (connectionId: string) => Promise<{ ok: boolean; message: string }>

const FAILED = { ok: false, message: 'Se cortó la conexión. Probá de nuevo.' }

/** Dónde está prestada una credencial, y «Cortar». */
export function ConnectionList({
  connections,
  cut,
  owner,
}: {
  connections: readonly ConnectionView[]
  cut: Cut
  /** De quién son, si no son de quien mira. */
  owner?: string
}) {
  const [asking, setAsking] = useState<ConnectionView | null>(null)
  // Las que se cortaron recién: se van de la lista sin esperar a que se arme de nuevo la página.
  const [gone, setGone] = useState<readonly string[]>([])
  const [pending, call] = useServerCall()

  const cutOne = async (id: string) => {
    const result = await call(() => cut(id), FAILED)
    if (result.ok) {
      setGone((ids) => [...ids, id])
      toast.success(result.message)
    } else {
      toast.error(result.message)
    }
    setAsking(null)
  }

  return (
    <>
      <ul className="space-y-2.5">
        {connections.map((connection) => {
          if (gone.includes(connection.id)) return null
          const { name, where, icon: Icon } = PLACES[connection.surface]
          return (
            <li key={connection.id} className="flex items-center gap-2.5">
              <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 text-[13px] leading-tight">
                <span className="font-medium">{name}</span>{' '}
                <span className="text-muted-foreground">{where}</span>
                <span className="block text-xs text-muted-foreground">
                  {connection.used
                    ? `La usó ${connection.used}`
                    : `Sin usar todavía · conectada ${connection.connected}`}
                </span>
              </span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="-mr-2 h-9 text-muted-foreground hover:text-destructive pointer-coarse:h-11"
                onClick={() => setAsking(connection)}
              >
                Cortar
              </Button>
            </li>
          )
        })}
      </ul>

      <AlertDialog open={asking !== null} onOpenChange={(open) => !open && setAsking(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {owner ? `¿Cortar el Claude de ${owner}?` : '¿Sacarle la credencial a Claude?'}
            </AlertDialogTitle>
            <AlertDialogDescription>
              Deja de entrar a HUB en el momento. Lo que ya se guardó no cambia. Para volver a
              usarlo hay que conectarlo de nuevo.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Dejarlo</AlertDialogCancel>
            <AlertDialogAction
              disabled={pending}
              onClick={(event) => {
                event.preventDefault()
                if (asking) void cutOne(asking.id)
              }}
            >
              {pending ? 'Cortando…' : 'Cortar'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
