'use client'

import { ArrowUpRight, BadgeCheck, CircleAlert, Clock, Loader2 } from 'lucide-react'
import { type FormEvent, useState, useTransition } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { saveWhatsAppPhoto, saveWhatsAppProfile } from '@/lib/meta/profile-actions'
import {
  type NameStatusInfo,
  nameStatusInfo,
  PROFILE_LIMITS,
  profileToForm,
  type WhatsAppNumber,
  type WhatsAppProfile,
  type WhatsAppProfileField,
  type WhatsAppProfileForm,
} from '@/lib/meta/profile-form'
import { cn } from '@/lib/utils'
import { ContactCard } from './_contact-card'
import { PhotoDialog } from './_photo-dialog'

const MANAGER_URL = 'https://business.facebook.com/latest/whatsapp_manager/'

/**
 * La ficha a la izquierda y los datos a la derecha: lo que se escribe se ve en la ficha al toque, y recién viaja a WhatsApp al
 * guardar. La foto va aparte y se guarda sola, porque elegirla ya es decidir.
 */
export function WhatsAppProfileEditor({
  tenantSlug,
  profile,
  number,
  logoUrl,
  accent,
}: {
  tenantSlug: string
  profile: WhatsAppProfile
  number: WhatsAppNumber
  logoUrl: string | null
  accent: string | null
}) {
  const server = profileToForm(profile)
  const serverKey = JSON.stringify(server)
  const [seenKey, setSeenKey] = useState(serverKey)
  const [saved, setSaved] = useState(server)
  const [values, setValues] = useState(server)
  const [error, setError] = useState<{ field: WhatsAppProfileField; message: string } | null>(null)
  // Lo que dice WhatsApp manda: si cambió (se guardó, o lo tocó otro dueño), el formulario se pone al día.
  if (seenKey !== serverKey) {
    setSeenKey(serverKey)
    setSaved(server)
    setValues(server)
  }

  const [photoOpen, setPhotoOpen] = useState(false)
  /** La recién puesta: WhatsApp tarda un rato en devolverla y mostrar la vieja parecería que no anduvo. */
  const [freshPhoto, setFreshPhoto] = useState<string | null>(null)
  const photo = freshPhoto ?? profile.photoUrl

  const [saving, startSaving] = useTransition()
  const [savingPhoto, startSavingPhoto] = useTransition()
  const dirty = JSON.stringify(values) !== JSON.stringify(saved)
  const status = nameStatusInfo(number)

  function set(field: WhatsAppProfileField, value: string) {
    setValues((now) => ({ ...now, [field]: value }))
    if (error?.field === field) setError(null)
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    startSaving(async () => {
      const result = await saveWhatsAppProfile(tenantSlug, values).catch(() => null)
      if (!result) {
        toast.error(
          'No se guardó. Revisá la conexión y probá de nuevo: lo que escribiste sigue acá.',
        )
        return
      }
      if (result.ok) {
        setError(null)
        setSaved(values)
        toast.success(result.message)
        return
      }
      if (result.field) {
        setError({ field: result.field, message: result.message })
        document.getElementById(`wa-${result.field}`)?.focus()
      }
      toast.error(result.message)
    })
  }

  function savePhoto(blob: Blob, preview: string) {
    startSavingPhoto(async () => {
      const form = new FormData()
      form.set('photo', blob, 'perfil.jpg')
      const result = await saveWhatsAppPhoto(tenantSlug, form).catch(() => null)
      if (!result?.ok) {
        toast.error(result?.message ?? 'La foto no se subió. Revisá la conexión y probá de nuevo.')
        return
      }
      setFreshPhoto(preview)
      setPhotoOpen(false)
      toast.success(result.message)
    })
  }

  return (
    <>
      <div className="grid gap-x-7 gap-y-6 p-5 @xl:grid-cols-[15.5rem_minmax(0,1fr)]">
        <div className="space-y-3">
          <ContactCard
            photo={photo}
            number={number}
            values={values}
            onChangePhoto={() => setPhotoOpen(true)}
          />
          <Button
            type="button"
            variant={photo ? 'outline' : 'default'}
            className="h-11 w-full sm:h-9"
            onClick={() => setPhotoOpen(true)}
          >
            {photo ? 'Cambiar la foto' : 'Ponerle una foto'}
          </Button>
        </div>

        <form onSubmit={submit} noValidate className="space-y-4">
          <NameStatus number={number} status={status} />

          <Field
            field="description"
            label="Qué es el bar"
            hint="Dos renglones: qué se come, qué se vive."
            max={PROFILE_LIMITS.description}
            values={values}
            error={error}
            onChange={set}
            multiline
            placeholder="Coffee & bar en Córdoba. Desayunos, almuerzos, cine con degustación y cenas."
          />
          <Field
            field="address"
            label="Dirección"
            max={PROFILE_LIMITS.address}
            values={values}
            error={error}
            onChange={set}
            placeholder="Av. Siempre Viva 742, Córdoba"
          />
          <div className="grid gap-4 @2xl:grid-cols-2">
            <Field
              field="website1"
              label="Web"
              max={PROFILE_LIMITS.website}
              values={values}
              error={error}
              onChange={set}
              inputMode="url"
              placeholder="tubar.com.ar"
            />
            <Field
              field="website2"
              label="Otra web"
              max={PROFILE_LIMITS.website}
              values={values}
              error={error}
              onChange={set}
              inputMode="url"
              placeholder="instagram.com/tubar"
            />
          </div>
          <div className="grid gap-4 @2xl:grid-cols-2">
            <Field
              field="email"
              label="Mail"
              max={PROFILE_LIMITS.email}
              values={values}
              error={error}
              onChange={set}
              inputMode="email"
              placeholder="hola@tubar.com.ar"
            />
            <Field
              field="about"
              label="Texto corto"
              hint="Va abajo de todo, en «Info.»"
              max={PROFILE_LIMITS.about}
              values={values}
              error={error}
              onChange={set}
              placeholder="De martes a domingo"
            />
          </div>

          <div className="flex flex-wrap items-center justify-end gap-3 pt-1">
            <p aria-live="polite" className="text-xs text-muted-foreground">
              {dirty ? 'Todavía no se guardó en WhatsApp.' : ''}
            </p>
            <Button
              type="submit"
              disabled={!dirty || saving}
              className="h-11 min-w-32 gap-2 sm:h-9"
            >
              {saving ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
              {saving ? 'Guardando…' : 'Guardar'}
            </Button>
          </div>
        </form>
      </div>

      <PhotoDialog
        open={photoOpen}
        onOpenChange={setPhotoOpen}
        logoUrl={logoUrl}
        accent={accent}
        saving={savingPhoto}
        onSave={savePhoto}
      />
    </>
  )
}

const TONE: Record<NameStatusInfo['tone'], { icon: typeof Clock; className: string }> = {
  ok: { icon: BadgeCheck, className: 'text-success' },
  wait: { icon: Clock, className: 'text-muted-foreground' },
  action: { icon: CircleAlert, className: 'text-warning' },
}

/** El nombre lo aprueba Meta: acá se ve cómo va y qué falta, en una línea. */
function NameStatus({ number, status }: { number: WhatsAppNumber; status: NameStatusInfo | null }) {
  const name = number.verifiedName
  if (!name && !status) return null
  const { icon: Icon, className } = TONE[status?.tone ?? 'wait']
  return (
    <div className="rounded-lg bg-cream-tint px-3.5 py-3 text-sm">
      <p className="flex items-center gap-2 font-medium">
        <Icon className={cn('size-4 shrink-0', className)} aria-hidden />
        {name ? `Nombre: ${name}` : 'Sin nombre'}
      </p>
      {status ? (
        <p className="mt-1 text-xs text-muted-foreground text-pretty">
          {status.text}
          {status.managerLink ? (
            <>
              {' '}
              <a
                href={MANAGER_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-0.5 font-medium text-foreground underline underline-offset-2"
              >
                Abrir el administrador
                <ArrowUpRight className="size-3" aria-hidden />
                <span className="sr-only">(se abre en otra pestaña)</span>
              </a>
            </>
          ) : null}
        </p>
      ) : null}
    </div>
  )
}

function Field({
  field,
  label,
  hint,
  max,
  values,
  error,
  onChange,
  multiline = false,
  inputMode,
  placeholder,
}: {
  field: WhatsAppProfileField
  label: string
  hint?: string
  max: number
  values: WhatsAppProfileForm
  error: { field: WhatsAppProfileField; message: string } | null
  onChange: (field: WhatsAppProfileField, value: string) => void
  multiline?: boolean
  inputMode?: 'email' | 'url'
  placeholder?: string
}) {
  const id = `wa-${field}`
  const value = values[field]
  const problem = error?.field === field ? error.message : null
  const shared = {
    id,
    value,
    maxLength: max,
    placeholder,
    'aria-invalid': problem ? (true as const) : undefined,
    'aria-describedby': problem ? `${id}-error` : hint ? `${id}-hint` : undefined,
  }
  return (
    <div className="grid gap-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <Label htmlFor={id}>{label}</Label>
        {/* El contador aparece cuando empieza a importar. */}
        {value.length > max * 0.8 ? (
          <span className="text-[11px] text-muted-foreground tabular-nums">
            {value.length}/{max}
          </span>
        ) : null}
      </div>
      {multiline ? (
        <Textarea
          {...shared}
          rows={3}
          className="resize-y"
          onChange={(event) => onChange(field, event.target.value)}
        />
      ) : (
        <Input
          {...shared}
          inputMode={inputMode}
          autoCapitalize={inputMode ? 'none' : undefined}
          autoCorrect={inputMode ? 'off' : undefined}
          className="h-11 sm:h-9"
          onChange={(event) => onChange(field, event.target.value)}
        />
      )}
      {problem ? (
        <p id={`${id}-error`} role="alert" className="text-xs text-destructive">
          {problem}
        </p>
      ) : hint ? (
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      ) : null}
    </div>
  )
}
