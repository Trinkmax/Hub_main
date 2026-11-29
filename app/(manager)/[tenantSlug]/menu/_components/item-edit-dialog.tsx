'use client'

import { Check, Megaphone, Plus, Sparkles, Tag, Trash2 } from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState, useTransition } from 'react'
import { toast } from 'sonner'
import { BranchAwning } from '@/components/branches/awning'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { createItemTag } from '@/lib/item-tags/actions'
import type { ItemTag, ItemTagRow } from '@/lib/item-tags/queries'
import { deleteMenuItem, updateMenuItem } from '@/lib/menu/actions'
import { isSoldIn, ownPriceIn } from '@/lib/menu/branch-sales'
import type { MenuCategory, MenuItem } from '@/lib/menu/queries'
import { deleteMenuImageByUrl } from '@/lib/menu/upload-image'
import { deleteMenuVideoByUrl } from '@/lib/menu/upload-video'
import { useCartaBranch } from './branch-carta'
import { CategoryTreePicker } from './category-tree-picker'
import { MenuImageUploader } from './image-uploader'
import { MenuVideoUploader } from './video-uploader'

const NEW_TAG_DEFAULT_COLOR = '#94a3b8'

function fmtARS(cents: number): string {
  if (!Number.isFinite(cents)) return ''
  return `$${(cents / 100).toLocaleString('es-AR', { maximumFractionDigits: 0 })}`
}

export function ItemEditDialog({
  item,
  tenantSlug,
  tenantId,
  categories,
  allTags,
  onClose,
  onSaved,
  onDeleted,
  defaultTab = 'info',
}: {
  item: MenuItem
  tenantSlug: string
  tenantId: string
  categories: MenuCategory[]
  allTags: ItemTagRow[]
  onClose: () => void
  /** Se llama con el ítem actualizado tras guardar, para update optimista del contenedor. */
  onSaved?: (item: MenuItem) => void
  /** Se llama con el id tras eliminar, para sacar la card sin re-navegar. */
  onDeleted?: (id: string) => void
  /** Pestaña inicial. 'tags' cuando se abre desde "Etiquetas…" del card. */
  defaultTab?: 'info' | 'tags' | 'advanced'
}) {
  const [name, setName] = useState(item.name)
  const [description, setDescription] = useState(item.description ?? '')
  const [categoryId, setCategoryId] = useState(item.category_id)
  // Input en pesos (entero). Internamente convertimos a centavos antes de
  // mandar al action — la DB sigue guardando en centavos (CLAUDE.md §2).
  const [priceInput, setPriceInput] = useState(String(Math.round(item.price_cents / 100)))
  const [pointsOverride, setPointsOverride] = useState(
    item.points_override === null ? '' : String(item.points_override),
  )
  const [imageUrl, setImageUrl] = useState<string | null>(item.image_url ?? null)
  const [videoUrl, setVideoUrl] = useState<string | null>(item.video_url ?? null)
  const [active, setActive] = useState(item.active)
  const router = useRouter()
  const [featured, setFeatured] = useState(item.featured)

  // Estado local de tags asignadas. El sheet trabaja optimista contra la UI;
  // recién al hacer "Guardar" mandamos el set completo a updateMenuItem,
  // que internamente llama a setItemTags con approach diff.
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>(item.tags.map((t) => t.id))

  // Lista local de tags del tenant — la mutamos cuando creamos una nueva
  // desde acá adentro, para no cerrar el sheet y volver a abrirlo.
  const [tagsLocal, setTagsLocal] = useState<ItemTagRow[]>(allTags)

  // Sub-form de "crear tag" dentro de la tab.
  const [showNewTagForm, setShowNewTagForm] = useState(false)
  const [newTagName, setNewTagName] = useState('')
  const [newTagColor, setNewTagColor] = useState(NEW_TAG_DEFAULT_COLOR)
  const [newTagError, setNewTagError] = useState<string | null>(null)

  // Con varias sucursales: dónde se vende. Se guarda con «Guardar», junto con lo demás.
  const cartaBranch = useCartaBranch()
  const branchList =
    cartaBranch?.ready && cartaBranch.branches.length > 1 ? cartaBranch.branches : []
  const [soldIn, setSoldIn] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(
      branchList.map((branch) => [
        branch.id,
        cartaBranch ? isSoldIn(cartaBranch.sales, branch.id, item.id) : true,
      ]),
    ),
  )

  const [pending, startTransition] = useTransition()
  const [creatingTag, startCreatingTag] = useTransition()
  const [deleting, startDelete] = useTransition()

  const priceParsedPesos = Number.parseInt(priceInput, 10)
  const priceValid = !Number.isNaN(priceParsedPesos) && priceParsedPesos >= 0
  const priceCents = priceValid ? priceParsedPesos * 100 : 0

  const toggleTagLocal = (id: string) => {
    setSelectedTagIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }

  const onSave = () => {
    if (name.trim().length === 0) {
      toast.error('El nombre es obligatorio.')
      return
    }
    if (!priceValid) {
      toast.error('Precio inválido.')
      return
    }
    const pts = pointsOverride === '' ? null : Number.parseInt(pointsOverride, 10)
    if (pts !== null && Number.isNaN(pts)) {
      toast.error('Puntos extra inválidos.')
      return
    }
    startTransition(async () => {
      const r = await updateMenuItem(tenantSlug, {
        id: item.id,
        category_id: categoryId,
        name: name.trim(),
        description: description.trim().length > 0 ? description.trim() : null,
        price_cents: priceCents,
        points_override: pts,
        image_url: imageUrl,
        video_url: videoUrl,
        active,
        featured,
        tag_ids: selectedTagIds,
      })
      if (r.ok) {
        // Dónde se vende: solo lo que cambió, una sucursal por vez (la acción de Precios).
        if (cartaBranch) {
          for (const branch of branchList) {
            const wanted = soldIn[branch.id]
            if (wanted === undefined) continue
            if (wanted === isSoldIn(cartaBranch.sales, branch.id, item.id)) continue
            await cartaBranch.setSold({
              branchId: branch.id,
              itemIds: [item.id],
              available: wanted,
              what: { item: name.trim() },
              quiet: true,
            })
          }
        }
        // Si se reemplazó o quitó la foto/el video, borrar los archivos
        // previos del bucket para no dejar huérfanos (mismo patrón que
        // category-edit-dialog; best-effort, no bloquea el guardado).
        if (item.image_url && item.image_url !== imageUrl) {
          try {
            await deleteMenuImageByUrl(item.image_url)
          } catch {
            // best-effort
          }
        }
        if (item.video_url && item.video_url !== videoUrl) {
          try {
            await deleteMenuVideoByUrl(item.video_url)
          } catch {
            // best-effort
          }
        }
        const updatedItem: MenuItem = {
          id: item.id,
          category_id: categoryId,
          name: name.trim(),
          description: description.trim().length > 0 ? description.trim() : null,
          price_cents: priceCents,
          points_override: pts,
          position: item.position,
          active,
          image_url: imageUrl,
          video_url: videoUrl,
          featured,
          tags: tagsLocal
            .filter((t) => selectedTagIds.includes(t.id))
            .map<ItemTag>((t) => ({
              id: t.id,
              tenant_id: tenantId,
              name: t.name,
              color: t.color,
            }))
            .sort((a, b) => a.name.localeCompare(b.name)),
        }
        onSaved?.(updatedItem)
        toast.success('Guardado.')
        router.refresh()
        onClose()
      } else {
        toast.error(r.message)
      }
    })
  }

  const onCreateInlineTag = () => {
    setNewTagError(null)
    const trimmed = newTagName.trim()
    if (trimmed.length === 0) {
      setNewTagError('Ponele un nombre.')
      return
    }
    const fd = new FormData()
    fd.set('name', trimmed)
    fd.set('color', newTagColor)
    startCreatingTag(async () => {
      const r = await createItemTag(tenantSlug, { ok: false, message: '' }, fd)
      if (!r.ok) {
        setNewTagError(r.message)
        return
      }
      if (!r.tagId) {
        setNewTagError('No se pudo crear la etiqueta.')
        return
      }
      // Agregamos a la lista local y la marcamos como asignada para que
      // el dueño no tenga que tocar el checkbox.
      const created: ItemTagRow = {
        id: r.tagId,
        name: trimmed,
        color: newTagColor,
        created_at: new Date().toISOString(),
        assignment_count: 0,
      }
      setTagsLocal((prev) => [...prev, created].sort((a, b) => a.name.localeCompare(b.name)))
      setSelectedTagIds((prev) => [...prev, created.id])
      setNewTagName('')
      setNewTagColor(NEW_TAG_DEFAULT_COLOR)
      setShowNewTagForm(false)
      toast.success(`Etiqueta "${trimmed}" creada.`)
    })
  }

  const onDelete = () => {
    startDelete(async () => {
      const r = await deleteMenuItem(tenantSlug, item.id)
      if (r.ok) {
        onDeleted?.(item.id)
        toast.success('Ítem eliminado.')
        router.refresh()
        onClose()
      } else {
        toast.error(r.message)
      }
    })
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex max-h-[92dvh] w-full flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl">
        <DialogHeader className="border-b border-border/60 px-6 py-4">
          <DialogTitle className="font-serif text-2xl font-semibold tracking-tight">
            Editar ítem
          </DialogTitle>
          <DialogDescription>
            Cambios en nombre, precio, etiquetas y configuración avanzada.
          </DialogDescription>
        </DialogHeader>

        <Tabs defaultValue={defaultTab} className="flex flex-1 min-h-0 flex-col">
          <TabsList className="mx-6 mt-4 grid w-auto grid-cols-3">
            <TabsTrigger value="info">Información</TabsTrigger>
            <TabsTrigger value="tags">Etiquetas</TabsTrigger>
            <TabsTrigger value="advanced">Avanzado</TabsTrigger>
          </TabsList>

          <div className="flex-1 overflow-y-auto px-6 py-5">
            <TabsContent value="info" className="m-0 grid gap-4 outline-none">
              <div className="grid gap-1.5">
                <Label htmlFor="item-name">Nombre</Label>
                <Input
                  id="item-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  maxLength={80}
                  required
                />
              </div>

              <div className="grid gap-1.5">
                <Label htmlFor="item-desc">Descripción</Label>
                <Textarea
                  id="item-desc"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  maxLength={300}
                  rows={3}
                  placeholder="Notas que verá el cliente (ingredientes, picante, etc.)"
                />
                <p className="text-[11px] tabular-nums text-muted-foreground">
                  {description.length}/300
                </p>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div className="grid gap-1.5">
                  <Label htmlFor="item-price">Precio</Label>
                  <div className="relative">
                    <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">
                      $
                    </span>
                    <Input
                      id="item-price"
                      type="number"
                      min={0}
                      step={1}
                      inputMode="numeric"
                      value={priceInput}
                      onChange={(e) => setPriceInput(e.target.value)}
                      className="pl-7 tabular-nums"
                      placeholder="15500"
                    />
                  </div>
                  <p className="text-[11px] tabular-nums text-muted-foreground">
                    {priceValid ? fmtARS(priceCents) : 'Ingresá el precio en pesos.'}
                  </p>
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="item-pts" className="flex items-center gap-1.5">
                    Puntos extra
                    <span className="text-[10px] font-normal text-muted-foreground">
                      (opcional)
                    </span>
                  </Label>
                  <Input
                    id="item-pts"
                    type="number"
                    step={1}
                    value={pointsOverride}
                    onChange={(e) => setPointsOverride(e.target.value)}
                    placeholder="—"
                    className="tabular-nums"
                  />
                  <p className="text-[11px] text-muted-foreground">
                    Sumá estos puntos cuando alguien pida este ítem.
                  </p>
                </div>
              </div>

              {branchList.length > 0 ? (
                <fieldset className="grid gap-2" data-testid="item-sucursales">
                  <legend className="mb-1.5 text-sm font-medium">Dónde se vende</legend>
                  <ul className="card-hairline divide-y divide-border/60 overflow-hidden rounded-lg border bg-card">
                    {branchList.map((branch) => {
                      const sold = soldIn[branch.id] ?? true
                      const own = cartaBranch
                        ? ownPriceIn(cartaBranch.sales, branch.id, item.id)
                        : null
                      const switchId = `item-${item.id}-suc-${branch.id}`
                      return (
                        <li key={branch.id} className="flex items-center gap-3 px-3 py-2">
                          <BranchAwning
                            colors={[branch.color]}
                            muted={!sold}
                            className="h-3.5 w-[1.35rem]"
                          />
                          <label
                            htmlFor={switchId}
                            className={`min-w-0 flex-1 text-sm ${sold ? 'font-medium' : 'text-muted-foreground'}`}
                          >
                            {branch.name}
                            <span className="block text-[11px] font-normal text-muted-foreground tabular-nums">
                              {!sold
                                ? 'No se vende acá: no sale en su carta ni en su caja'
                                : own !== null && own !== priceCents
                                  ? `Precio propio: ${fmtARS(own)}`
                                  : `Al precio de la carta${priceValid ? `: ${fmtARS(priceCents)}` : ''}`}
                            </span>
                          </label>
                          <Switch
                            id={switchId}
                            checked={sold}
                            onCheckedChange={(next) =>
                              setSoldIn((prev) => ({ ...prev, [branch.id]: next }))
                            }
                            style={sold ? { backgroundColor: branch.color } : undefined}
                          />
                        </li>
                      )
                    })}
                  </ul>
                  {cartaBranch?.pricesHref ? (
                    <p className="text-[11px] text-muted-foreground">
                      El precio de arriba es el de la carta. Un precio distinto para una sucursal se
                      pone en{' '}
                      <Link
                        href={cartaBranch.pricesHref}
                        className="font-medium text-foreground underline underline-offset-4"
                      >
                        Precios
                      </Link>
                      .
                    </p>
                  ) : null}
                </fieldset>
              ) : null}

              <MenuImageUploader
                tenantId={tenantId}
                value={imageUrl}
                onChange={setImageUrl}
                label="Foto del ítem"
              />

              <MenuVideoUploader tenantId={tenantId} value={videoUrl} onChange={setVideoUrl} />
            </TabsContent>

            <TabsContent value="tags" className="m-0 grid gap-4 outline-none">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-sm font-medium">Etiquetas asignadas</p>
                  <p className="text-xs text-muted-foreground">
                    Marcá las que apliquen. Aparecen como pills en la carta.
                  </p>
                </div>
                <span className="text-[11px] tabular-nums text-muted-foreground">
                  {selectedTagIds.length} de {tagsLocal.length}
                </span>
              </div>

              {tagsLocal.length === 0 ? (
                <div className="rounded-lg border border-dashed border-border/70 bg-background/30 p-6 text-center">
                  <Tag className="mx-auto mb-2 size-5 text-muted-foreground" aria-hidden />
                  <p className="text-sm text-muted-foreground">Todavía no creaste etiquetas.</p>
                </div>
              ) : (
                <ul className="card-hairline grid gap-1 rounded-lg border bg-card p-1.5">
                  {tagsLocal.map((t) => {
                    const checked = selectedTagIds.includes(t.id)
                    return (
                      <li key={t.id}>
                        <button
                          type="button"
                          onClick={() => toggleTagLocal(t.id)}
                          aria-pressed={checked}
                          className={`flex w-full items-center gap-3 rounded-md px-2.5 py-2 text-left text-sm transition-colors ${
                            checked ? 'bg-primary/10 text-foreground' : 'hover:bg-secondary/40'
                          }`}
                        >
                          <span
                            aria-hidden
                            className="size-3 shrink-0 rounded-full border border-border/40"
                            style={{ backgroundColor: t.color }}
                          />
                          <span className="flex-1 truncate font-medium">{t.name}</span>
                          {checked ? <Check className="size-4 text-primary" aria-hidden /> : null}
                        </button>
                      </li>
                    )
                  })}
                </ul>
              )}

              {showNewTagForm ? (
                <div className="card-hairline rounded-lg border bg-card p-3">
                  <p className="mb-2 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                    Nueva etiqueta
                  </p>
                  <div className="grid gap-2 sm:grid-cols-[auto_1fr_auto] sm:items-center">
                    <input
                      type="color"
                      value={newTagColor}
                      onChange={(e) => setNewTagColor(e.target.value)}
                      className="h-9 w-12 cursor-pointer rounded border border-border bg-transparent"
                      aria-label="Color"
                    />
                    <Input
                      value={newTagName}
                      onChange={(e) => setNewTagName(e.target.value)}
                      maxLength={40}
                      placeholder="Vegano, Sin TACC, Picante…"
                    />
                    <div className="flex gap-1">
                      <Button
                        type="button"
                        size="sm"
                        onClick={onCreateInlineTag}
                        disabled={creatingTag}
                        className="gap-1"
                      >
                        <Plus className="size-3.5" />
                        Crear
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          setShowNewTagForm(false)
                          setNewTagError(null)
                          setNewTagName('')
                        }}
                        disabled={creatingTag}
                      >
                        Cancelar
                      </Button>
                    </div>
                  </div>
                  {newTagError ? (
                    <p className="mt-2 text-xs text-destructive">{newTagError}</p>
                  ) : null}
                </div>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setShowNewTagForm(true)}
                  className="w-fit gap-1.5"
                >
                  <Plus className="size-3.5" />
                  Crear nueva etiqueta
                </Button>
              )}
            </TabsContent>

            <TabsContent value="advanced" className="m-0 grid gap-5 outline-none">
              <div className="grid gap-1.5">
                <Label>Categoría</Label>
                <CategoryTreePicker
                  categories={categories}
                  value={categoryId}
                  onChange={(id) => id && setCategoryId(id)}
                />
                <p className="text-[11px] text-muted-foreground">
                  Mové el ítem a otra categoría sin perder sus datos.
                </p>
              </div>

              <div className="flex items-start justify-between gap-3 rounded-lg border border-border/60 bg-card p-3">
                <div className="space-y-0.5">
                  <Label htmlFor="item-active" className="text-sm font-medium">
                    Disponible
                  </Label>
                  <p className="text-xs text-muted-foreground">
                    Si está apagado, el ítem se oculta del cliente.
                  </p>
                </div>
                <Switch
                  id="item-active"
                  checked={active}
                  onCheckedChange={setActive}
                  aria-label="Disponible"
                />
              </div>

              <div className="flex items-start justify-between gap-3 rounded-lg border border-border/60 bg-card p-3">
                <div className="space-y-0.5">
                  <Label
                    htmlFor="item-featured"
                    className="flex items-center gap-1.5 text-sm font-medium"
                  >
                    <Sparkles className="size-3.5 text-primary" aria-hidden />
                    Destacado
                  </Label>
                  <p className="text-xs text-muted-foreground">
                    Aparece en la sección "Destacados" arriba de la carta.
                  </p>
                </div>
                <Switch
                  id="item-featured"
                  checked={featured}
                  onCheckedChange={setFeatured}
                  aria-label="Destacado"
                />
              </div>

              <div className="space-y-2 rounded-lg border border-destructive/40 bg-destructive/5 p-3">
                <p className="text-sm font-medium text-destructive">Zona de riesgo</p>
                <p className="text-xs text-muted-foreground">
                  Si el ítem aparece en visitas pasadas, no podrás eliminarlo. Pausalo en su lugar.
                </p>
                <AlertDialog>
                  <AlertDialogTrigger asChild>
                    <Button variant="destructive" size="sm" className="gap-1.5" disabled={deleting}>
                      <Trash2 className="size-3.5" />
                      Eliminar ítem
                    </Button>
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>¿Eliminar "{item.name}"?</AlertDialogTitle>
                      <AlertDialogDescription>
                        Esta acción no se puede deshacer.
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel disabled={deleting}>Cancelar</AlertDialogCancel>
                      <AlertDialogAction
                        onClick={(e) => {
                          e.preventDefault()
                          onDelete()
                        }}
                        disabled={deleting}
                        className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                      >
                        {deleting ? 'Eliminando…' : 'Eliminar'}
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </div>
            </TabsContent>
          </div>
        </Tabs>

        <DialogFooter className="flex flex-col gap-2 border-t border-border/60 px-6 py-4 sm:flex-row sm:justify-between">
          <Button asChild variant="ghost" size="sm" className="gap-1.5">
            <Link
              href={`/${tenantSlug}/mensajeria/difusiones/nueva?prefillName=${encodeURIComponent(
                `Novedad: ${name}`,
              )}`}
              target="_blank"
              rel="noopener"
            >
              <Megaphone className="size-3.5" />
              Anunciar este ítem
            </Link>
          </Button>
          <div className="flex gap-2">
            <Button variant="outline" onClick={onClose} disabled={pending}>
              Cancelar
            </Button>
            <Button onClick={onSave} disabled={pending}>
              {pending ? 'Guardando…' : 'Guardar'}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
