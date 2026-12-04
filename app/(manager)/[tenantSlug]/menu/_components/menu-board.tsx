'use client'

import {
  closestCenter,
  DndContext,
  type DragEndEvent,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core'
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import {
  Camera,
  ChevronRight,
  Clock,
  FolderInput,
  FolderTree,
  GripVertical,
  Home,
  MoreHorizontal,
  Move,
  Pause,
  Pencil,
  Play,
  Plus,
  Search,
  Trash2,
} from 'lucide-react'
import { useRouter } from 'next/navigation'
import { useMemo, useState, useTransition } from 'react'
import { toast } from 'sonner'
import { StorageImage } from '@/components/media/storage-image'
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
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { EmptyState } from '@/components/ui/empty-state'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import type { ItemTagRow } from '@/lib/item-tags/queries'
import {
  deleteCategory,
  moveCategory,
  moveItemsToCategory,
  reorderCategories,
  updateCategory,
} from '@/lib/menu/actions'
import { availabilityWords, hiddenCategoryIds } from '@/lib/menu/availability'
import { subtreeItemIds } from '@/lib/menu/branch-sales'
import type { MenuCategory, MenuItem } from '@/lib/menu/queries'
import { buildCategoryTree, categoryPath, type MenuTreeNode } from '@/lib/menu/tree'
import { useMinuteNow } from './availability-field'
import { CategoryBranchControl, CategoryWhereSold, useCategoryCoverage } from './branch-carta'
import { CategoryEditDialog } from './category-edit-dialog'
import { CategoryRow } from './category-row'
import { CategoryTreePicker } from './category-tree-picker'
import { MenuSearch } from './menu-search'
import { NewCategoryForm } from './new-category-form'
import { NewItemForm } from './new-item-form'

/** Ítems propios + de todo el subárbol (para el contador de categorías-madre). */
function totalItemsOf(node: MenuTreeNode): number {
  return node.items.length + node.children.reduce((sum, child) => sum + totalItemsOf(child), 0)
}

// Normaliza texto para búsqueda insensible a acentos y mayúsculas.
function norm(s: string): string {
  return s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
}

export function MenuBoard({
  tenantSlug,
  tenantId,
  timeZone,
  categories,
  items,
  tags,
}: {
  tenantSlug: string
  tenantId: string
  /** La zona horaria del bar: los horarios de las categorías van en su hora. */
  timeZone: string
  categories: MenuCategory[]
  items: MenuItem[]
  tags: ItemTagRow[]
}) {
  const [currentId, setCurrentId] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const router = useRouter()

  // Árbol completo en memoria. Se rearma si cambian categories/items (router.refresh).
  const tree = useMemo(() => buildCategoryTree(categories, items), [categories, items])
  const nodeById = useMemo(() => {
    const m = new Map<string, MenuTreeNode>()
    const walk = (ns: MenuTreeNode[]) => {
      for (const n of ns) {
        m.set(n.id, n)
        walk(n.children)
      }
    }
    walk(tree)
    return m
  }, [tree])

  const current = currentId ? (nodeById.get(currentId) ?? null) : null
  const levelNodes = current ? current.children : tree
  const levelItems = current ? current.items : []
  const levelItemIds = useMemo(() => levelItems.map((item) => item.id), [levelItems])
  const breadcrumb = current ? categoryPath(categories, current.id) : []
  // La categoría en la que se está parado: su horario y si ahora la carta la muestra (por el suyo o
  // por el de una de arriba). Quien carga ítems acá sabe por qué no los ve en la carta.
  const now = useMinuteNow()
  const currentHidden = useMemo(
    () =>
      current !== null &&
      now !== null &&
      hiddenCategoryIds(categories, now, timeZone).has(current.id),
    [categories, current, now, timeZone],
  )
  const currentSchedule = current ? availabilityWords(current.availability ?? null) : null

  // Búsqueda global y plana: categorías que matchean por nombre, con su ruta.
  const searchHits = useMemo(() => {
    const q = search.trim()
    if (q.length === 0) return []
    const needle = norm(q)
    return categories
      .filter((c) => norm(c.name).includes(needle))
      .map((c) => ({ cat: c, path: categoryPath(categories, c.id) }))
  }, [categories, search])

  if (search.trim().length > 0) {
    return (
      <div className="space-y-5">
        <div className="sm:max-w-md">
          <MenuSearch value={search} onChange={setSearch} />
        </div>
        {searchHits.length === 0 ? (
          <EmptyState
            icon={Search}
            title="Sin resultados"
            description={`No encontramos categorías con "${search}".`}
          />
        ) : (
          <ul className="card-hairline divide-y divide-border/60 overflow-hidden rounded-xl border bg-card">
            {searchHits.map(({ cat, path }) => (
              <li key={cat.id}>
                <button
                  type="button"
                  onClick={() => {
                    setSearch('')
                    setCurrentId(cat.id)
                  }}
                  className="flex w-full items-center gap-2 px-4 py-3 text-left hover:bg-secondary/40"
                >
                  <FolderTree className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="flex-1 truncate text-sm">
                    {path.map((c) => c.name).join(' › ')}
                  </span>
                  <ChevronRight className="size-4 text-muted-foreground" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    )
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex-1 sm:max-w-md">
          <MenuSearch value={search} onChange={setSearch} />
        </div>
      </div>

      {/* Breadcrumb */}
      <nav className="flex flex-wrap items-center gap-1 text-sm" aria-label="Ruta de categorías">
        <button
          type="button"
          onClick={() => setCurrentId(null)}
          className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-muted-foreground hover:bg-secondary/50 hover:text-foreground"
        >
          <Home className="size-3.5" aria-hidden />
          Carta
        </button>
        {breadcrumb.map((c) => (
          <span key={c.id} className="inline-flex items-center gap-1">
            <ChevronRight className="size-3.5 text-muted-foreground/60" aria-hidden />
            <button
              type="button"
              onClick={() => setCurrentId(c.id)}
              className="rounded-md px-1.5 py-1 font-medium hover:bg-secondary/50"
            >
              {c.name}
            </button>
          </span>
        ))}
      </nav>

      {current && (currentSchedule || currentHidden) ? (
        <p
          className="-mt-3 flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground"
          data-testid="categoria-actual-horario"
        >
          <Clock className="size-3 shrink-0" aria-hidden />
          {currentSchedule ?? 'Sigue el horario de la categoría de arriba'}
          {currentHidden ? (
            <span className="font-medium text-warning-text">· Ahora no se muestra en la carta</span>
          ) : null}
        </p>
      ) : null}

      {/* Acciones del nivel */}
      <div className="flex flex-wrap items-center gap-2">
        {current ? (
          <Popover>
            <PopoverTrigger asChild>
              <Button size="sm" variant="outline" className="gap-1.5" data-tour="menu-agregar-item">
                <Plus className="size-3.5" /> Agregar ítem
              </Button>
            </PopoverTrigger>
            <PopoverContent
              align="start"
              className="w-[min(560px,calc(100vw-2rem))] p-3"
              sideOffset={6}
            >
              <p className="mb-2 text-xs font-medium uppercase tracking-[0.14em] text-muted-foreground">
                Nuevo ítem en {current.name}
              </p>
              <NewItemForm
                tenantSlug={tenantSlug}
                tenantId={tenantId}
                categoryId={current.id}
                onCreated={() => router.refresh()}
              />
            </PopoverContent>
          </Popover>
        ) : null}
        <Popover>
          <PopoverTrigger asChild>
            <Button size="sm" className="gap-1.5">
              <Plus className="size-3.5" /> Agregar {current ? 'subcategoría' : 'categoría'}
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-80 p-3" sideOffset={6}>
            <p className="mb-2 text-xs font-medium uppercase tracking-[0.14em] text-muted-foreground">
              Nueva {current ? 'subcategoría' : 'categoría'}
            </p>
            <NewCategoryForm
              tenantId={tenantId}
              tenantSlug={tenantSlug}
              parentId={current?.id ?? null}
            />
          </PopoverContent>
        </Popover>
      </div>

      {/* Subcategorías primero: en una categoría contenedora SON el contenido.
          El bloque de ítems directos solo aparece cuando hay ítems (o cuando la
          categoría es hoja, para invitar a cargar el primero). */}
      <div data-tour="menu-categorias">
        <SubcategoryList
          tenantSlug={tenantSlug}
          tenantId={tenantId}
          timeZone={timeZone}
          parentId={current?.id ?? null}
          heading={current ? `Dentro de ${current.name}` : 'Categorías'}
          nodes={levelNodes}
          allCategories={categories}
          onEnter={setCurrentId}
        />
      </div>

      {current && (levelItems.length > 0 || current.children.length === 0) ? (
        <div className="card-hairline rounded-xl border border-border/70 bg-card p-4 sm:p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-medium uppercase tracking-[0.14em] text-muted-foreground">
              Ítems de {current.name}
            </p>
            {/* Mirando una sucursal: cuánto de esta categoría se vende ahí, con prender/apagar todo. */}
            <CategoryBranchControl name={current.name} itemIds={levelItemIds} />
          </div>
          {/* key por categoría: CategoryRow tiene estado optimista propio (useState
              de items) y sin remount arrastraría los ítems del nivel anterior. */}
          <CategoryRow
            key={current.id}
            category={current}
            items={levelItems}
            tenantSlug={tenantSlug}
            tenantId={tenantId}
            allCategories={categories}
            allTags={tags}
            hideAddButton
          />
        </div>
      ) : null}

      {/* Dentro de una categoría, el vacío ya lo comunica la tarjeta de ítems. */}
      {!current && levelNodes.length === 0 ? (
        <EmptyState
          icon={FolderTree}
          title="Empezá creando una categoría"
          description="Las categorías agrupan tu carta. Podés anidar subcategorías dentro."
        />
      ) : null}
    </div>
  )
}

/** Nada fuera de horario (y todavía no se sabe la hora): la misma referencia siempre. */
const NONE_HIDDEN: ReadonlySet<string> = new Set()

function SubcategoryList({
  tenantSlug,
  tenantId,
  timeZone,
  parentId,
  heading,
  nodes,
  allCategories,
  onEnter,
}: {
  tenantSlug: string
  tenantId: string
  timeZone: string
  parentId: string | null
  heading: string
  nodes: MenuTreeNode[]
  allCategories: MenuCategory[]
  onEnter: (id: string) => void
}) {
  const [order, setOrder] = useState(nodes)
  const [, startTransition] = useTransition()
  // Las categorías que la carta no está mostrando en este momento (por su horario o el de la de arriba).
  const now = useMinuteNow()
  const hiddenNow = useMemo(
    () => (now === null ? NONE_HIDDEN : hiddenCategoryIds(allCategories, now, timeZone)),
    [allCategories, now, timeZone],
  )

  // Re-sincroniza si cambia el CONTENIDO de los nodos (membresía, nombre,
  // activo, horario o conteo de ítems), pero NO su orden. Comparamos una firma ordenada
  // que ignora `position`/orden del array — así un reorder optimista no se pisa,
  // mientras que un move de ítems (que cambia los conteos) sí refresca los
  // números sin esperar a un remount.
  const sigOf = (ns: MenuTreeNode[]) =>
    [...ns]
      .map(
        (n) =>
          `${n.id}:${n.name}:${n.active ? 1 : 0}:${n.items.length}:${totalItemsOf(n)}:${availabilityWords(n.availability ?? null) ?? ''}:${n.pos_only ? 1 : 0}:${n.image_url ?? ''}`,
      )
      .sort()
      .join('|')
  if (sigOf(nodes) !== sigOf(order)) {
    setOrder(nodes)
  }

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )

  const onDragEnd = (e: DragEndEvent) => {
    const { active, over } = e
    if (!over || active.id === over.id) return
    const oldIndex = order.findIndex((c) => c.id === active.id)
    const newIndex = order.findIndex((c) => c.id === over.id)
    if (oldIndex < 0 || newIndex < 0) return
    const prev = order
    const next = arrayMove(order, oldIndex, newIndex)
    setOrder(next)
    startTransition(async () => {
      const r = await reorderCategories(
        tenantSlug,
        parentId,
        next.map((c) => c.id),
      )
      if (!r.ok) {
        toast.error(r.message)
        setOrder(prev)
      }
    })
  }

  if (order.length === 0) return null

  return (
    <DndContext
      id="menu-subcategorias"
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragEnd={onDragEnd}
    >
      <SortableContext items={order.map((c) => c.id)} strategy={verticalListSortingStrategy}>
        <div className="space-y-2">
          <p className="text-xs font-medium uppercase tracking-[0.14em] text-muted-foreground">
            {heading}
          </p>
          {order.map((node) => (
            <SubcategoryRow
              key={node.id}
              node={node}
              tenantSlug={tenantSlug}
              tenantId={tenantId}
              timeZone={timeZone}
              hiddenNow={hiddenNow.has(node.id)}
              allCategories={allCategories}
              onEnter={onEnter}
            />
          ))}
        </div>
      </SortableContext>
    </DndContext>
  )
}

function SubcategoryRow({
  node,
  tenantSlug,
  tenantId,
  timeZone,
  hiddenNow,
  allCategories,
  onEnter,
}: {
  node: MenuTreeNode
  tenantSlug: string
  tenantId: string
  timeZone: string
  /** La carta no la está mostrando ahora (su horario, o el de la categoría que la contiene). */
  hiddenNow: boolean
  allCategories: MenuCategory[]
  onEnter: (id: string) => void
}) {
  const { setNodeRef, attributes, listeners, transform, transition, isDragging } = useSortable({
    id: node.id,
  })
  const [editing, setEditing] = useState(false)
  const [toDelete, setToDelete] = useState(false)
  const [moving, setMoving] = useState(false)
  const [moveTarget, setMoveTarget] = useState<string | null>(node.parent_id)
  const [movingItems, setMovingItems] = useState(false)
  const [itemsTarget, setItemsTarget] = useState<string | null>(null)
  const [, startTransition] = useTransition()
  const router = useRouter()

  const directItems = node.items.length
  const subcats = node.children.length
  const totalItems = totalItemsOf(node)
  const schedule = availabilityWords(node.availability ?? null)
  // Con varias sucursales: lo que tiene adentro (con las subcategorías) y cuánto se vende en la que se mira.
  const subtreeIds = useMemo(() => subtreeItemIds(node), [node])
  const branchCoverage = useCategoryCoverage(subtreeIds)
  const offHere = branchCoverage?.coverage === 'none'

  const onToggle = () => {
    startTransition(async () => {
      const r = await updateCategory(tenantSlug, {
        id: node.id,
        name: node.name,
        active: !node.active,
        image_url: node.image_url,
      })
      if (r.ok) toast.success(node.active ? 'Categoría pausada.' : 'Categoría activada.')
      else toast.error(r.message)
    })
  }

  const onDelete = () => {
    setToDelete(false)
    startTransition(async () => {
      const r = await deleteCategory(tenantSlug, node.id)
      if (r.ok) toast.success(r.message ?? 'Categoría eliminada.')
      else toast.error(r.message)
    })
  }

  const onConfirmMove = () => {
    setMoving(false)
    startTransition(async () => {
      const r = await moveCategory(tenantSlug, { id: node.id, parent_id: moveTarget })
      if (r.ok) toast.success('Categoría movida.')
      else toast.error(r.message)
    })
  }

  const onConfirmMoveItems = () => {
    if (!itemsTarget || directItems === 0) return
    const ids = node.items.map((i) => i.id)
    setMovingItems(false)
    startTransition(async () => {
      const r = await moveItemsToCategory(tenantSlug, ids, itemsTarget)
      if (r.ok) {
        toast.success(r.message ?? 'Ítems movidos.')
        router.refresh()
      } else {
        toast.error(r.message)
      }
    })
  }

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.55 : 1,
  }

  return (
    <div
      ref={setNodeRef}
      style={style}
      className="card-hairline group flex flex-wrap items-center gap-2 rounded-xl border border-border/70 bg-card p-2 pr-3 transition-[box-shadow,transform] duration-[var(--duration-fast)] ease-[var(--ease-out)] hover:shadow-md sm:flex-nowrap"
    >
      <button
        {...attributes}
        {...listeners}
        type="button"
        aria-label={`Mover ${node.name}`}
        className="cursor-grab rounded-md p-1 text-muted-foreground hover:bg-secondary hover:text-foreground active:cursor-grabbing"
      >
        <GripVertical className="size-4" />
      </button>
      <button
        type="button"
        onClick={() => setEditing(true)}
        aria-label={`Editar foto y nombre de ${node.name}`}
        title="Foto de la categoría"
        className={`group/foto relative flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-secondary/50 transition-[box-shadow,opacity,filter] hover:ring-2 hover:ring-primary/50 ${offHere ? 'opacity-50 grayscale' : ''}`}
      >
        {node.image_url ? (
          <StorageImage src={node.image_url} alt="" sizes="48px" />
        ) : (
          <FolderTree className="size-5 text-muted-foreground/70" aria-hidden />
        )}
        <span className="absolute inset-0 flex items-center justify-center bg-black/45 opacity-0 transition-opacity group-hover/foto:opacity-100">
          <Camera className="size-4 text-white" aria-hidden />
        </span>
      </button>
      <button
        type="button"
        onClick={() => onEnter(node.id)}
        className="flex min-w-0 flex-1 items-center gap-3 text-left"
      >
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span
              className={`truncate font-serif text-base font-semibold tracking-tight ${offHere ? 'text-muted-foreground' : ''}`}
            >
              {node.name}
            </span>
            {!node.active ? (
              <Badge variant="muted" className="shrink-0 text-[10px]">
                Pausada
              </Badge>
            ) : null}
          </span>
          {/* Cuánto tiene adentro y, si tiene horario, cuál (y si ahora la carta no la muestra): todo
              en el mismo renglón, así las filas con horario miden lo mismo que las demás. */}
          <span className="flex flex-wrap items-center gap-x-1.5 text-xs tabular-nums text-muted-foreground">
            <span>
              {subcats > 0
                ? `${subcats} subcategoría${subcats === 1 ? '' : 's'} · ${totalItems} ítem${totalItems === 1 ? '' : 's'} en total`
                : `${directItems} ítem${directItems === 1 ? '' : 's'}`}
            </span>
            {/* Mirando «Todas»: en qué sucursal no va todo lo suyo. */}
            <CategoryWhereSold itemIds={subtreeIds} />
            {node.pos_only ? (
              <span className="flex items-center gap-x-1.5">
                <span aria-hidden>·</span>
                <span className="font-medium text-foreground">Solo para cobrar</span>
              </span>
            ) : schedule || hiddenNow ? (
              <span className="flex items-center gap-x-1.5" data-testid="categoria-horario">
                <span aria-hidden>·</span>
                <Clock className="size-3 shrink-0" aria-hidden />
                {schedule ? <span className="[overflow-wrap:anywhere]">{schedule}</span> : null}
                {hiddenNow ? (
                  <span className="font-medium text-warning-text">
                    {schedule ? '· ' : ''}Ahora no se muestra
                  </span>
                ) : null}
              </span>
            ) : null}
          </span>
        </span>
      </button>
      {/* Mirando una sucursal: cuánto se vende ahí. En el celular va en su propio renglón, debajo del nombre
          (al lado le comía el lugar al texto). */}
      {branchCoverage && branchCoverage.coverage !== 'empty' ? (
        <span className="order-last flex w-full pb-1 pl-[5.5rem] sm:order-none sm:w-auto sm:pb-0 sm:pl-0">
          <CategoryBranchControl name={node.name} itemIds={subtreeIds} compact />
        </span>
      ) : null}
      <span className="hidden shrink-0 items-center gap-1 text-xs font-medium text-muted-foreground/80 transition-colors group-hover:text-foreground sm:flex">
        Entrar
        <ChevronRight
          className="size-4 transition-transform duration-[var(--duration-fast)] group-hover:translate-x-0.5"
          aria-hidden
        />
      </span>
      <ChevronRight className="size-4 shrink-0 text-muted-foreground sm:hidden" aria-hidden />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="size-8 text-muted-foreground hover:text-foreground"
            aria-label={`Acciones de ${node.name}`}
          >
            <MoreHorizontal className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-60">
          <DropdownMenuItem onSelect={() => setEditing(true)}>
            <Pencil className="size-3.5" /> Editar (nombre y foto)
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setEditing(true)} data-testid="categoria-horario-abrir">
            <Clock className="size-3.5" /> Horario en la carta
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setMoving(true)}>
            <Move className="size-3.5" /> Mover a…
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={directItems === 0}
            onSelect={() => {
              setItemsTarget(null)
              setMovingItems(true)
            }}
          >
            <FolderInput className="size-3.5" /> Mover ítems a…
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={onToggle}>
            {node.active ? (
              <>
                <Pause className="size-3.5" /> Pausar
              </>
            ) : (
              <>
                <Play className="size-3.5" /> Activar
              </>
            )}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onSelect={() => setToDelete(true)}>
            <Trash2 className="size-3.5" /> Eliminar
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      {editing ? (
        <CategoryEditDialog
          category={node}
          tenantId={tenantId}
          tenantSlug={tenantSlug}
          timeZone={timeZone}
          onClose={() => setEditing(false)}
        />
      ) : null}

      {/* Mover a… */}
      <Dialog
        open={moving}
        onOpenChange={(o) => {
          if (!o) setMoveTarget(node.parent_id)
          setMoving(o)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Mover "{node.name}"</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">Elegí la categoría que la va a contener.</p>
          <CategoryTreePicker
            categories={allCategories}
            value={moveTarget}
            onChange={setMoveTarget}
            excludeSubtreeOf={node.id}
            allowRoot
          />
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setMoving(false)
                setMoveTarget(node.parent_id)
              }}
            >
              Cancelar
            </Button>
            <Button onClick={onConfirmMove}>Mover</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Mover TODOS los ítems de esta categoría a otra (atajo bulk) */}
      <Dialog
        open={movingItems}
        onOpenChange={(o) => {
          if (!o) setItemsTarget(null)
          setMovingItems(o)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              Mover {directItems} ítem{directItems === 1 ? '' : 's'} de "{node.name}"
            </DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            Se mueven todos los ítems de esta categoría a la que elijas. Las subcategorías quedan
            como están.
          </p>
          <CategoryTreePicker
            categories={allCategories}
            value={itemsTarget}
            onChange={setItemsTarget}
            excludeIds={[node.id]}
          />
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setMovingItems(false)
                setItemsTarget(null)
              }}
            >
              Cancelar
            </Button>
            <Button onClick={onConfirmMoveItems} disabled={!itemsTarget}>
              Mover ítems
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Eliminar en cascada */}
      <AlertDialog open={toDelete} onOpenChange={setToDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Eliminar "{node.name}" y todo su contenido?</AlertDialogTitle>
            <AlertDialogDescription>
              Se borran sus subcategorías e ítems. Los ítems que aparezcan en visitas o pedidos
              pasados quedan archivados (ocultos) para no romper el historial. No se puede deshacer.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault()
                onDelete()
              }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Eliminar todo
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
