'use client'

import { Loader2, PencilLine, RotateCcw, Send } from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { type FormEvent, type ReactNode, useState, useTransition } from 'react'
import PhoneInput from 'react-phone-number-input'
import 'react-phone-number-input/style.css'
import { toast } from 'sonner'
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
import { Textarea } from '@/components/ui/textarea'
import {
  BIRTHDAY_FOOTER,
  birthdayMessage,
  bodyProblem,
  DAYS_BEFORE,
  DEFAULT_PAGE_LABEL,
  RECIPE_DEFAULTS,
  stalePhrase,
  tidyBody,
  timeAheadPhrase,
} from '@/lib/flows/birthday-recipe'
import { sendBirthdayRecipe } from '@/lib/flows/recipe-actions'
import type { RecipePage } from '@/lib/flows/recipe-queries'
import { SEND_HOURS, sendHourLabel } from '@/lib/flows/send-window'
import { canonicalPhone } from '@/lib/phone'
import { CustomerChatPreview } from './customer-chat-preview'

const NO_PAGE = 'none'
const OTHER_PAGE = 'other'

export type BirthdayRecipeInitial = {
  daysBefore: number
  sendHour: number
  /** Escrito antes: se edita a mano desde ahí. */
  body: string | null
  pageUrl: string | null
  pageLabel: string | null
  /** Ya está prendida: cambiarla no la apaga. */
  active: boolean
}

/**
 * Armar el mensaje: qué se ofrece, cuándo llega y a dónde escriben. El texto se escribe solo con eso y se ve como lo va a leer
 * el cliente; quien quiera otras palabras lo cambia a mano.
 */
export function BirthdayRecipeForm({
  tenantSlug,
  barName,
  branchCount,
  phone: knownPhone,
  pages,
  suggestedPage,
  initial,
  connected,
}: {
  tenantSlug: string
  barName: string
  branchCount: number
  /** El número de reservas que el bar ya tiene cargado. */
  phone: string | null
  pages: RecipePage[]
  suggestedPage: string | null
  /** Con la receta ya armada: lo que tiene, para cambiarlo. */
  initial: BirthdayRecipeInitial | null
  connected: boolean
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [daysBefore, setDaysBefore] = useState<number>(
    initial?.daysBefore ?? RECIPE_DEFAULTS.daysBefore,
  )
  const [sendHour, setSendHour] = useState<number>(initial?.sendHour ?? RECIPE_DEFAULTS.sendHour)
  const [gift, setGift] = useState<string>(RECIPE_DEFAULTS.gift)
  const [minPeople, setMinPeople] = useState<string>(String(RECIPE_DEFAULTS.minPeople))
  const [phone, setPhone] = useState<string>(knownPhone ?? '')
  const startUrl = initial ? initial.pageUrl : suggestedPage
  const [page, setPage] = useState<string>(() =>
    !startUrl ? NO_PAGE : pages.some((option) => option.url === startUrl) ? startUrl : OTHER_PAGE,
  )
  const [otherUrl, setOtherUrl] = useState<string>(startUrl ?? '')
  const [pageLabel, setPageLabel] = useState<string>(initial?.pageLabel ?? DEFAULT_PAGE_LABEL)
  /** El texto tocado a mano; `null` = se arma solo. */
  const [written, setWritten] = useState<string | null>(initial?.body ?? null)
  const [error, setError] = useState<{ field: string; message: string } | null>(null)

  const people = Math.max(2, Number.parseInt(minPeople, 10) || RECIPE_DEFAULTS.minPeople)
  const suggested = birthdayMessage({
    daysBefore,
    minPeople: people,
    gift,
    phone: canonicalPhone(phone),
    barName,
    branchCount,
  })
  const body = written ?? suggested
  const problem = bodyProblem(body)
  const stale = written === null ? null : stalePhrase(body, daysBefore)
  const pageUrl = page === NO_PAGE ? null : page === OTHER_PAGE ? otherUrl.trim() : page

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (problem) {
      const field = written === null && !canonicalPhone(phone) ? 'phone' : 'body'
      setError({ field, message: problem })
      document.getElementById(field === 'phone' ? 'recipe-phone' : 'recipe-body')?.focus()
      toast.error(problem)
      return
    }
    startTransition(async () => {
      const result = await sendBirthdayRecipe(tenantSlug, {
        daysBefore,
        sendHour,
        body: tidyBody(body),
        pageUrl,
        pageLabel,
      }).catch(() => null)
      if (!result) {
        toast.error(
          'No se mandó. Revisá la conexión y probá de nuevo: lo que escribiste sigue acá.',
        )
        return
      }
      if (!result.ok) {
        // Hay que cambiar las palabras: se abre el texto para escribirlas.
        if (result.field === 'body') setWritten(body)
        if (result.field) setError({ field: result.field, message: result.message })
        toast.error(result.message)
        return
      }
      toast.success(result.message)
      router.push(`/${tenantSlug}/mensajeria/flows/cumpleanos`)
    })
  }

  const clear = (field: string) => {
    if (error?.field === field) setError(null)
  }
  const messageOf = (field: string) => (error?.field === field ? error.message : null)

  return (
    <form
      onSubmit={submit}
      noValidate
      className="grid items-start gap-x-8 gap-y-6 lg:grid-cols-[minmax(0,1fr)_21rem]"
    >
      <div className="lg:sticky lg:top-6 lg:col-start-2 lg:row-start-1">
        <p className="mb-2 text-xs text-muted-foreground">Así le llega a Juan</p>
        <CustomerChatPreview
          barName={barName}
          body={body}
          footer={BIRTHDAY_FOOTER}
          button={pageUrl ? pageLabel.trim() || DEFAULT_PAGE_LABEL : null}
          hour={sendHour}
        />
      </div>

      <div className="card-hairline divide-y divide-border/60 rounded-xl border bg-card lg:col-start-1 lg:row-start-1">
        <Block title="Cuándo les llega">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="recipe-days">Antes del cumpleaños</Label>
              <Select
                value={String(daysBefore)}
                onValueChange={(value) => setDaysBefore(Number(value))}
              >
                <SelectTrigger id="recipe-days" className="h-11 w-full sm:h-9">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {DAYS_BEFORE.map((option) => (
                    <SelectItem key={option.days} value={String(option.days)}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="recipe-hour">A qué hora</Label>
              <Select
                value={String(sendHour)}
                onValueChange={(value) => setSendHour(Number(value))}
              >
                <SelectTrigger id="recipe-hour" className="h-11 w-full sm:h-9">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SEND_HOURS.map((hour) => (
                    <SelectItem key={hour} value={String(hour)}>
                      {sendHourLabel(hour)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            Nunca de noche: de 21 a 9 no sale ninguno.
          </p>
        </Block>

        {written === null ? (
          <>
            <Block title="Qué les ofrecés">
              <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_9rem]">
                <div className="grid gap-1.5">
                  <Label htmlFor="recipe-gift">Van a tener</Label>
                  <Input
                    id="recipe-gift"
                    value={gift}
                    maxLength={120}
                    onChange={(event) => setGift(event.target.value)}
                    placeholder={RECIPE_DEFAULTS.gift}
                    className="h-11 sm:h-9"
                  />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="recipe-people">Si son más de</Label>
                  <div className="flex items-center gap-2">
                    <Input
                      id="recipe-people"
                      type="number"
                      inputMode="numeric"
                      min={2}
                      max={300}
                      value={minPeople}
                      onChange={(event) => setMinPeople(event.target.value)}
                      onBlur={() => setMinPeople(String(people))}
                      className="h-11 w-20 text-center tabular-nums sm:h-9"
                    />
                    <span className="text-sm text-muted-foreground">personas</span>
                  </div>
                </div>
              </div>
            </Block>

            <Block title="A dónde escriben">
              <div className="grid gap-1.5">
                <Label htmlFor="recipe-phone">Número de reservas</Label>
                <PhoneInput
                  id="recipe-phone"
                  international
                  defaultCountry="AR"
                  countryCallingCodeEditable={false}
                  placeholder="351 555 1234"
                  className="hub-phone-input"
                  value={phone || undefined}
                  onChange={(value) => {
                    setPhone(value ?? '')
                    clear('phone')
                  }}
                  aria-invalid={messageOf('phone') ? true : undefined}
                  aria-describedby="recipe-phone-hint"
                />
                <p
                  id="recipe-phone-hint"
                  className={
                    messageOf('phone')
                      ? 'text-xs text-destructive'
                      : 'text-xs text-muted-foreground'
                  }
                >
                  {messageOf('phone') ??
                    (knownPhone
                      ? 'Es el que tenés cargado en Entradas. Va escrito: al tocarlo se abre el chat.'
                      : 'Va escrito en el mensaje: al tocarlo se abre el chat.')}
                </p>
              </div>
            </Block>
          </>
        ) : null}

        <Block title="Un botón" aside="Opcional">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="recipe-page">Abre</Label>
              <Select value={page} onValueChange={setPage}>
                <SelectTrigger id="recipe-page" className="h-11 w-full sm:h-9">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="max-h-72">
                  <SelectItem value={NO_PAGE}>Sin botón</SelectItem>
                  {pages.map((option) => (
                    <SelectItem key={option.url} value={option.url}>
                      {option.title}
                    </SelectItem>
                  ))}
                  <SelectItem value={OTHER_PAGE}>Otra dirección…</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {page !== NO_PAGE ? (
              <div className="grid gap-1.5">
                <Label htmlFor="recipe-page-label">Dice</Label>
                <Input
                  id="recipe-page-label"
                  value={pageLabel}
                  maxLength={25}
                  onChange={(event) => setPageLabel(event.target.value)}
                  placeholder={DEFAULT_PAGE_LABEL}
                  className="h-11 sm:h-9"
                />
              </div>
            ) : null}
          </div>
          {page === OTHER_PAGE ? (
            <div className="grid gap-1.5">
              <Label htmlFor="recipe-url">Dirección de la página</Label>
              <Input
                id="recipe-url"
                value={otherUrl}
                inputMode="url"
                autoCapitalize="none"
                autoCorrect="off"
                onChange={(event) => {
                  setOtherUrl(event.target.value)
                  clear('pageUrl')
                }}
                placeholder="https://…"
                aria-invalid={messageOf('pageUrl') ? true : undefined}
                className="h-11 sm:h-9"
              />
            </div>
          ) : null}
          {messageOf('pageUrl') ? (
            <p role="alert" className="text-xs text-destructive">
              {messageOf('pageUrl')}
            </p>
          ) : null}
        </Block>

        {written === null ? (
          <div className="px-5 py-3">
            <Button
              type="button"
              variant="ghost"
              className="-ml-3 h-11 gap-2 text-muted-foreground hover:text-foreground sm:h-9"
              onClick={() => setWritten(suggested)}
            >
              <PencilLine className="size-4" aria-hidden />
              Cambiar las palabras a mano
            </Button>
          </div>
        ) : (
          <Block title="El mensaje" aside={`${body.length}/1024`}>
            <Textarea
              id="recipe-body"
              value={written}
              maxLength={1024}
              rows={8}
              onChange={(event) => {
                setWritten(event.target.value)
                clear('body')
              }}
              aria-label="El mensaje"
              aria-invalid={problem || messageOf('body') ? true : undefined}
              aria-describedby="recipe-body-hint"
              className="resize-y leading-relaxed"
            />
            <div id="recipe-body-hint" className="space-y-1 text-xs text-muted-foreground">
              {(problem ?? messageOf('body')) ? (
                <p role="alert" className="text-destructive">
                  {problem ?? messageOf('body')}
                </p>
              ) : stale ? (
                <p className="text-warning">
                  Dice «{stale}», pero elegiste que llegue {timeAheadPhrase(daysBefore)}.
                </p>
              ) : null}
              <p>{'Donde dice {{1}} va el nombre de cada uno. *Así* queda en negrita.'}</p>
            </div>
            <Button
              type="button"
              variant="ghost"
              className="-ml-3 h-11 gap-2 text-muted-foreground hover:text-foreground sm:h-9"
              onClick={() => setWritten(null)}
            >
              <RotateCcw className="size-4" aria-hidden />
              Volver al mensaje sugerido
            </Button>
          </Block>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
          <p className="max-w-sm text-xs text-muted-foreground text-pretty">
            {connected
              ? initial?.active
                ? 'Si cambiás el texto, Meta lo revisa: entre unos minutos y 24 horas. Sigue prendida, y a quien le toque mientras tanto le llega cuando lo aprueben.'
                : 'Meta lo revisa antes de dejarte usarlo: entre unos minutos y 24 horas. No le llega a nadie hasta que la prendas.'
              : 'Para mandarlo a revisar primero hay que conectar WhatsApp.'}
          </p>
          <div className="flex flex-1 items-center justify-end gap-2 sm:flex-none">
            {initial ? (
              <Button asChild variant="ghost" className="h-11 sm:h-10">
                <Link href={`/${tenantSlug}/mensajeria/flows/cumpleanos`}>Cancelar</Link>
              </Button>
            ) : null}
            <Button
              type="submit"
              disabled={pending || !connected}
              className="h-11 flex-1 gap-2 sm:h-10 sm:flex-none"
            >
              {pending ? (
                <Loader2 className="size-4 animate-spin" aria-hidden />
              ) : (
                <Send className="size-4" aria-hidden />
              )}
              {pending ? 'Mandando a Meta…' : 'Mandar a revisar'}
            </Button>
          </div>
        </div>
      </div>
    </form>
  )
}

function Block({ title, aside, children }: { title: string; aside?: string; children: ReactNode }) {
  return (
    <fieldset className="min-w-0 space-y-3 px-5 py-4">
      <legend className="sr-only">{title}</legend>
      <div aria-hidden className="flex items-baseline justify-between gap-3">
        <p className="text-sm font-semibold">{title}</p>
        {aside ? <span className="text-xs text-muted-foreground tabular-nums">{aside}</span> : null}
      </div>
      {children}
    </fieldset>
  )
}
