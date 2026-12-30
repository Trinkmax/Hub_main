'use client'

import { Eye, EyeOff, LoaderCircle, MessageSquareText, ReceiptText } from 'lucide-react'
import Link from 'next/link'
import { type FormEvent, useEffect, useId, useRef, useState, useTransition } from 'react'
import { PersonCredential } from '@/components/claude/credential'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import type { ConsentAnswer } from '@/lib/mcp/consent'
import type { CredentialHolder } from '@/lib/mcp/holder'
import { type ClaudeSurface, SURFACE_LABELS } from '@/lib/mcp/redirects'
import { allowAction, denyAction, switchAccountAction } from './actions'

const FACTS = [
  { icon: Eye, text: 'Ve lo mismo que vos, nada más.' },
  { icon: ReceiptText, text: 'No guarda nada sin que lo confirmes.' },
  { icon: MessageSquareText, text: 'Lo que te muestra queda en ese chat: cuidalo.' },
] as const

/** Lo que tarda en caer el sello: que se vea antes de volver a Claude. */
const STAMP_MS = 650

type Problem = Extract<ConsentAnswer, { ok: false }>

export function ConsentPanel({
  authorizationId,
  holder,
  surface,
  returnsTo,
  asksPassword,
}: {
  authorizationId: string
  holder: CredentialHolder
  surface: ClaudeSurface
  /** A dónde vuelve la respuesta: tiene que verse. */
  returnsTo: string
  /** Hace rato que entró, o entró con su PIN. */
  asksPassword: boolean
}) {
  const [answer, setAnswer] = useState<'allow' | 'deny' | null>(null)
  const [stamped, setStamped] = useState(false)
  const [asks, setAsks] = useState(asksPassword)
  const [visible, setVisible] = useState(false)
  const [problem, setProblem] = useState<Problem | null>(null)
  const [, startTransition] = useTransition()
  const password = useRef<HTMLInputElement>(null)
  const passwordId = useId()
  const app = SURFACE_LABELS[surface]
  const badPassword = problem?.field === 'password' ? problem.message : null

  useEffect(() => {
    if (problem?.field !== 'password') return
    password.current?.focus()
    password.current?.select()
  }, [problem])

  const stamp = () => {
    setStamped(true)
    return new Promise((resolve) => setTimeout(resolve, STAMP_MS))
  }

  const respond = (kind: 'allow' | 'deny') => {
    if (answer) return
    setAnswer(kind)
    setProblem(null)
    // Con contraseña, el sello cae recién cuando se sabe que es la suya.
    const stamping = kind === 'allow' && !asks ? stamp() : null
    startTransition(async () => {
      const sent =
        kind === 'allow'
          ? allowAction(authorizationId, password.current?.value)
          : denyAction(authorizationId)
      const result: ConsentAnswer = await sent.catch(() => ({
        ok: false as const,
        message: 'Se cortó la conexión. Probá de nuevo.',
      }))
      if (result.ok) {
        if (kind === 'allow') await (stamping ?? stamp())
        // Los botones quedan apagados: la página ya se está yendo.
        window.location.assign(result.url)
        return
      }
      if (result.field === 'password') setAsks(true)
      setStamped(false)
      setAnswer(null)
      setProblem(result)
    })
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    respond('allow')
  }

  return (
    <div className="space-y-4">
      <PersonCredential holder={holder} hanging stamp={stamped ? 'new' : null}>
        <div className="flex flex-wrap items-center gap-x-2 border-t border-border/60 pt-3 text-xs text-muted-foreground">
          <span className="min-w-0 truncate">{holder.email}</span>
          <form action={switchAccountAction.bind(null, authorizationId)}>
            <button
              type="submit"
              disabled={answer !== null}
              className="-my-2 rounded-md py-2 font-medium text-foreground underline underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
            >
              ¿No sos vos?
            </button>
          </form>
        </div>
      </PersonCredential>

      {/* Arriba de la contraseña: se lee antes de escribirla. */}
      <div className="space-y-1.5">
        <h1 className="font-serif text-[1.65rem] leading-[1.12] font-semibold tracking-tight text-balance">
          {app} quiere entrar a{'\u00a0'}HUB con tu credencial
        </h1>
        <p className="text-sm text-muted-foreground text-pretty">
          {surface === 'claude_code' ? (
            <>
              Lo pide un programa de esta compu (
              <span className="font-medium text-foreground">{returnsTo}</span>).{' '}
            </>
          ) : null}
          Seguí solo si recién lo pediste vos.
        </p>
      </div>

      <ul className="space-y-2">
        {FACTS.map(({ icon: Icon, text }) => (
          <li key={text} className="flex gap-3 text-sm leading-snug">
            <Icon aria-hidden className="mt-px size-[18px] shrink-0 text-primary" />
            {text}
          </li>
        ))}
      </ul>

      <form onSubmit={submit} className="space-y-3">
        {asks ? (
          <div className="space-y-1.5">
            {/* Para el llavero del celular: de qué usuario es la contraseña. */}
            <input
              type="email"
              name="username"
              autoComplete="username"
              value={holder.email}
              readOnly
              hidden
            />
            <div className="flex items-baseline justify-between gap-3">
              <Label htmlFor={passwordId}>Tu contraseña de HUB</Label>
              <Link
                href="/forgot-password"
                className="-my-2 rounded-md py-2 text-xs text-muted-foreground underline underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
              >
                No me la acuerdo
              </Link>
            </div>
            <div className="relative">
              <Input
                ref={password}
                id={passwordId}
                name="password"
                type={visible ? 'text' : 'password'}
                autoComplete="current-password"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                disabled={answer !== null}
                aria-invalid={badPassword ? true : undefined}
                aria-describedby={`${passwordId}-help`}
                className="h-12 bg-card pr-12 text-base md:text-base"
              />
              <button
                type="button"
                onClick={() => setVisible((shown) => !shown)}
                aria-label={visible ? 'Ocultar la contraseña' : 'Mostrar la contraseña'}
                aria-pressed={visible}
                className="absolute top-1/2 right-1 flex size-10 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40"
              >
                {visible ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
              </button>
            </div>
            <p id={`${passwordId}-help`} className="text-xs text-muted-foreground">
              {badPassword ? (
                <span role="alert" className="font-medium text-destructive">
                  {badPassword}
                </span>
              ) : (
                'Una sola vez, para saber que sos vos. Claude no la ve.'
              )}
            </p>
          </div>
        ) : null}
        <div className="flex gap-2">
          <Button
            type="button"
            size="lg"
            variant="outline"
            className="h-12 bg-transparent px-5"
            disabled={answer !== null}
            onClick={() => respond('deny')}
          >
            {answer === 'deny' ? 'Avisándole…' : 'No, gracias'}
          </Button>
          <Button
            type="submit"
            size="lg"
            className="h-12 flex-1 text-base"
            disabled={answer !== null}
          >
            {answer === 'allow' ? (
              <>
                <LoaderCircle className="size-4 animate-spin" aria-hidden />
                {stamped ? 'Volviendo…' : 'Un segundo…'}
              </>
            ) : (
              'Permitir'
            )}
          </Button>
        </div>
      </form>

      {problem && !badPassword ? (
        <p role="alert" className="text-center text-sm font-medium text-destructive text-balance">
          {problem.message}
        </p>
      ) : null}

      <p className="text-center text-xs text-muted-foreground text-balance">
        {surface === 'claude' ? (
          <>
            Después volvés a <span className="font-medium text-foreground">{returnsTo}</span>.{' '}
          </>
        ) : null}
        Lo cortás cuando quieras, desde tu menú en HUB.
      </p>
    </div>
  )
}
