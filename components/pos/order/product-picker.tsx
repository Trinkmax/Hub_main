'use client'

import {
  ChevronLeft,
  CornerDownLeft,
  Ellipsis,
  Minus,
  Plus,
  Repeat2,
  Search,
  WifiOff,
  X,
} from 'lucide-react'
import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { formatCentsShort } from '@/lib/money/format'
import { type BrandSize, brandRows } from '@/lib/pos/order/brand'
import {
  buildBrowseTree,
  categoryLabel,
  firstAddable,
  isBranchOffHours,
  type MenuIndex,
  quickPicks,
  searchMenu,
  sectionsOf,
} from '@/lib/pos/order/menu-index'
import { type Round, roundLabel } from '@/lib/pos/order/repeat-round'
import type { MenuItem } from '@/lib/pos/types'
import { type ComboOffer, type RunningPromos, searchCombos } from '@/lib/promos/running'
import type { FreePour } from '@/lib/promos/session'
import type { Promo } from '@/lib/promos/types'
import { cn } from '@/lib/utils'
import { PourButton, PromoCoupon, PromoShelf, PromoTag } from './promo-bits'
import { useLongPress } from './use-long-press'

/**
 * La carta para cargar: lo que hace rápida a la pantalla.
 *
 * Arriba de todo, lo que la mesa tiene libre y las promos que corren ahora (docs/features/promos.md).
 *
 * Primero el buscador (sin acentos, por nombre o por categoría; Enter agrega el primero). Sin
 * escribir nada: lo que más sale a esta hora, repetir la última ronda de un toque y las fichas de
 * categoría para recorrer. Cada producto se agrega con un toque; mantenerlo apretado (o «⋯») lo
 * marca agotado.
 *
 * Lo que la carta no muestra a esta hora (un rubro con horario fuera de su franja: el menú del
 * mediodía a la noche) se ve atenuado y dice «Fuera de horario», pero se puede cargar igual: el mozo
 * decide. No se ofrece en «lo que más sale» y en la búsqueda va después de lo de esta hora que se
 * llama igual.
 */

const QUICK_COUNT = 6
const RESULT_LIMIT = 40

type RowActions = {
  onAdd: (item: MenuItem) => void
  onDec: (item: MenuItem) => void
  /** Agotado / volvió a haber. */
  onMenu: (item: MenuItem) => void
}

type Props = RowActions & {
  index: MenuIndex
  /** Los productos que la carta no está mostrando a esta hora. */
  offHours: ReadonlySet<string>
  /** Cuántos hay de cada producto en la tanda que se está armando. */
  quantities: ReadonlyMap<string, number>
  round: Round | null
  /** Las promos que corren ahora, y lo que la mesa tiene libre. */
  running: RunningPromos
  pours: ReadonlyArray<{ pour: FreePour; itemName: string; unsent: number }>
  tableTitle: string
  offline: boolean
  /** Qué pasa sin señal. En una mesa el pedido se envía solo al volver. */
  offlineWords?: string
  searchRef: React.RefObject<HTMLInputElement | null>
  onCombo: (offer: ComboOffer) => void
  onPour: (pour: FreePour) => void
  onRepeat: () => void
  /** Volver a la comanda (en el celular, donde la carta la tapa). */
  onClose: () => void
  /** Lo que va pegado abajo en el celular: el resumen del pedido y el botón de enviar. */
  tray: React.ReactNode
  /** Cuántos productos se ofrecen antes de escribir nada, y cómo se dice. */
  quickCount?: number
  quickTitle?: string
  /** Lo que va arriba de todo mientras no se busca. */
  top?: React.ReactNode
}

export function ProductPicker({
  index,
  offHours,
  quantities,
  round,
  running,
  pours,
  tableTitle,
  offline,
  offlineWords = 'Seguí cargando: se envía solo cuando vuelva.',
  searchRef,
  onAdd,
  onDec,
  onMenu,
  onCombo,
  onPour,
  onRepeat,
  onClose,
  tray,
  quickCount = QUICK_COUNT,
  quickTitle = 'Lo que más sale ahora',
  top = null,
}: Props) {
  const [query, setQuery] = useState('')
  const [rootKey, setRootKey] = useState<string | null>(null)
  const [subKey, setSubKey] = useState<string | null>(null)
  const [justRepeated, setJustRepeated] = useState(false)
  const scrollRef = useRef<HTMLDivElement>(null)
  const catsRef = useRef<HTMLDivElement>(null)

  const deferred = useDeferredValue(query)
  const searching = deferred.trim().length > 0
  const results = useMemo(
    () => searchMenu(index, deferred, RESULT_LIMIT, offHours),
    [index, deferred, offHours],
  )
  const enterTarget = useMemo(() => firstAddable(results), [results])
  const combos = useMemo(() => searchCombos(running.combos, deferred), [running.combos, deferred])
  const picks = useMemo(
    () => quickPicks(index, quickCount, offHours),
    [index, quickCount, offHours],
  )
  const tree = useMemo(() => buildBrowseTree(index), [index])

  const root = tree.find((node) => node.key === rootKey) ?? null
  const sub = root?.children.find((node) => node.key === subKey) ?? null
  const shown = sub ?? root
  const sections = useMemo(() => (shown ? sectionsOf(shown) : []), [shown])

  useEffect(() => {
    if (!justRepeated) return
    const timer = window.setTimeout(() => setJustRepeated(false), 1400)
    return () => window.clearTimeout(timer)
  }, [justRepeated])

  const pinCategories = () => {
    // Las fichas suben hasta arriba y la categoría se queda con todo el alto.
    window.requestAnimationFrame(() => {
      const scroller = scrollRef.current
      const cats = catsRef.current
      if (!scroller || !cats) return
      const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
      scroller.scrollTo({ top: cats.offsetTop, behavior: reduce ? 'auto' : 'smooth' })
    })
  }

  const chooseRoot = (key: string) => {
    setSubKey(null)
    setRootKey((current) => (current === key ? null : key))
    if (rootKey !== key) pinCategories()
    // Con el teclado abierto no se ve la categoría: se cierra.
    searchRef.current?.blur()
  }
  const chooseSub = (key: string) => {
    setSubKey((current) => (current === key ? null : key))
    pinCategories()
  }

  /** De una rebaja a sus productos, si es un solo grupo de la carta (o uno adentro de otro). */
  const showAuto = (promo: Promo) => {
    const [only] = promo.scope.categories
    if (!only || promo.scope.categories.length > 1) return
    for (const node of tree) {
      const inside = node.children.find((child) => child.categoryIds.includes(only))
      if (!inside && !node.categoryIds.includes(only)) continue
      setRootKey(node.key)
      setSubKey(inside?.key ?? null)
      pinCategories()
      return
    }
  }

  const submit = (event: React.FormEvent) => {
    event.preventDefault()
    // Con lo que está escrito AHORA (la lista puede venir un instante atrás de los dedos).
    const first = firstAddable(searchMenu(index, query, RESULT_LIMIT, offHours))
    if (!first) {
      const combo = searchCombos(running.combos, query).find((offer) => offer.blocked === null)
      if (combo) onCombo(combo)
      return
    }
    onAdd(first)
    // Lo escrito queda seleccionado: lo próximo que se escriba lo reemplaza.
    searchRef.current?.select()
  }

  const clear = () => {
    setQuery('')
    searchRef.current?.focus()
  }

  const typing = () => document.activeElement === searchRef.current
  const actions: RowActions = {
    onAdd: (item) => {
      onAdd(item)
      // Si venía escribiendo, lo escrito queda seleccionado: el teclado sigue abierto y lo próximo
      // que escriba lo reemplaza (y si quería dos, vuelve a tocar el «+»).
      const input = searchRef.current
      if (input?.value && typing()) input.select()
    },
    onDec,
    onMenu,
  }

  return (
    <aside className="cmd-picker" aria-label="Carta" data-testid="picker">
      <form className="cmd-picker-head" onSubmit={submit}>
        <button
          type="button"
          className="cmd-back cmd-picker-back"
          onClick={onClose}
          aria-label={`Volver a la ${tableTitle.toLowerCase()}`}
          data-testid="picker-back"
        >
          <ChevronLeft aria-hidden strokeWidth={2.4} />
        </button>
        <label className="cmd-search">
          <Search aria-hidden strokeWidth={2.4} />
          <span className="sr-only">Buscar en la carta</span>
          <input
            ref={searchRef}
            type="search"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value)
              // Al cambiar lo que se busca, la lista vuelve arriba.
              scrollRef.current?.scrollTo({ top: 0 })
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Escape') return
              event.preventDefault()
              if (query) setQuery('')
              else onClose()
            }}
            placeholder="Buscar en la carta"
            enterKeyHint="go"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            data-testid="picker-search"
          />
          {query ? (
            <button
              type="button"
              className="cmd-search-clear"
              onClick={clear}
              aria-label="Borrar lo escrito"
            >
              <X aria-hidden strokeWidth={2.4} />
            </button>
          ) : null}
        </label>
      </form>

      {offline ? (
        <p className="cmd-picker-off" role="status">
          <WifiOff aria-hidden />
          Sin conexión. {offlineWords}
        </p>
      ) : null}

      {/* biome-ignore lint/a11y/noStaticElementInteractions: no es un control; solo cuida el teclado del celular */}
      <div
        className="cmd-picker-scroll"
        ref={scrollRef}
        // Tocar un producto no le saca el foco al buscador: el teclado no se cierra y se abre en cada uno.
        onMouseDown={(event) => {
          const target = event.target instanceof Element ? event.target : null
          if (typing() && target?.closest('.cmd-prod, .cmd-tile, .cmd-round, .cmd-coupon'))
            event.preventDefault()
        }}
        // Arrastrar la lista sí lo cierra, para ver lo que tapaba.
        onTouchMove={() => {
          if (typing()) searchRef.current?.blur()
        }}
      >
        {searching && combos.length > 0 ? (
          <ul className="cmd-coupons is-results" aria-label="Promos que coinciden">
            {combos.map((offer) => (
              <li key={offer.promo.id}>
                <PromoCoupon
                  offer={offer}
                  quantity={quantities.get(offer.promo.id) ?? 0}
                  onPick={onCombo}
                />
              </li>
            ))}
          </ul>
        ) : null}
        {searching ? (
          results.length > 0 ? (
            <ul className="cmd-rows" aria-label="Resultados" data-testid="picker-results">
              {results.map((item) => (
                <ProductRow
                  key={item.id}
                  item={item}
                  tag={running.tags.get(item.id)}
                  quantity={quantities.get(item.id) ?? 0}
                  path={categoryLabel(index, item.category_id)}
                  enter={item.id === enterTarget?.id}
                  offHours={offHours.has(item.id)}
                  {...actions}
                />
              ))}
            </ul>
          ) : combos.length > 0 ? null : (
            <div className="cmd-hint" data-testid="picker-empty">
              <p>
                No encontré <b>«{deferred.trim()}»</b> en la carta.
              </p>
              <p>Probá con otra palabra, o borrá lo escrito para recorrerla por categoría.</p>
            </div>
          )
        ) : (
          <>
            {top}
            {pours.map(({ pour, itemName, unsent }) => (
              <PourButton
                key={`${pour.promoId}:${pour.part}`}
                pour={pour}
                itemName={itemName}
                unsent={unsent}
                onPour={onPour}
              />
            ))}
            <PromoShelf
              running={running}
              quantities={quantities}
              onPick={onCombo}
              onAuto={showAuto}
            />

            {picks.items.length > 0 ? (
              <section className="cmd-sec" aria-labelledby="cmd-quick-h">
                <h2 className="cmd-h" id="cmd-quick-h">
                  {picks.source === 'popular' ? quickTitle : 'Para empezar'}
                </h2>
                <ul className="cmd-tiles">
                  {picks.items.map((item) => (
                    <QuickTile
                      key={item.id}
                      item={item}
                      tag={running.tags.get(item.id)}
                      quantity={quantities.get(item.id) ?? 0}
                      offHours={offHours.has(item.id)}
                      {...actions}
                    />
                  ))}
                </ul>
              </section>
            ) : null}

            {round ? (
              <button
                type="button"
                className="cmd-round"
                onClick={() => {
                  if (justRepeated) return
                  setJustRepeated(true)
                  onRepeat()
                }}
                aria-disabled={justRepeated || undefined}
                data-testid="repeat-round"
              >
                <Repeat2 aria-hidden strokeWidth={2.4} />
                <span>
                  <b>{justRepeated ? 'Ronda agregada' : 'Repetir la ronda'}</b>
                  <small>{roundLabel(round)}</small>
                </span>
                <i aria-hidden>
                  <Plus strokeWidth={2.8} />
                </i>
              </button>
            ) : null}

            {tree.length > 0 ? (
              <>
                <div className="cmd-cats" ref={catsRef}>
                  <ul className="cmd-chips" aria-label="Categorías de la carta">
                    {tree.map((node) => (
                      <li key={node.key}>
                        <CategoryChip
                          name={node.name}
                          pressed={node.key === rootKey}
                          off={isBranchOffHours(node, offHours)}
                          onClick={() => chooseRoot(node.key)}
                          testId={`cat-${node.key}`}
                        />
                      </li>
                    ))}
                  </ul>
                  {root && root.children.length > 0 ? (
                    <ul className="cmd-chips is-sub" aria-label={`Dentro de ${root.name}`}>
                      {root.children.map((node) => (
                        <li key={node.key}>
                          <CategoryChip
                            name={node.name}
                            pressed={node.key === subKey}
                            off={isBranchOffHours(node, offHours)}
                            onClick={() => chooseSub(node.key)}
                            testId={`cat-${node.key}`}
                          />
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </div>

                <div className="cmd-cat-body">
                  {root ? (
                    sections.map((section) => (
                      <section key={section.key}>
                        {section.heading ? (
                          <h3 className="cmd-h is-sub">{section.heading}</h3>
                        ) : null}
                        <ul className="cmd-rows">
                          {/* Marca y medida (28/11/2026): las bebidas de una marca, en un renglón. */}
                          {brandRows(section.items).map((row) =>
                            row.kind === 'item' ? (
                              <ProductRow
                                key={row.item.id}
                                item={row.item}
                                tag={running.tags.get(row.item.id)}
                                quantity={quantities.get(row.item.id) ?? 0}
                                path={null}
                                enter={false}
                                offHours={offHours.has(row.item.id)}
                                {...actions}
                              />
                            ) : (
                              <BrandRow
                                key={`brand:${row.key}`}
                                brand={row.brand}
                                sizes={row.sizes}
                                quantities={quantities}
                                offHours={offHours}
                                onAdd={actions.onAdd}
                                onMenu={actions.onMenu}
                              />
                            ),
                          )}
                        </ul>
                      </section>
                    ))
                  ) : (
                    <p className="cmd-hint">
                      Elegí una categoría para recorrer la carta, o escribí arriba lo que piden.
                      Para marcar algo <b>agotado</b>, mantenelo apretado.
                    </p>
                  )}
                </div>
              </>
            ) : (
              <p className="cmd-hint">
                La carta de esta sucursal está vacía. Cargala desde el panel y aparece acá.
              </p>
            )}
          </>
        )}
      </div>

      {tray}
    </aside>
  )
}

/** La ficha de una categoría. Atenuada si a esta hora la carta no muestra nada de lo que tiene. */
function CategoryChip({
  name,
  pressed,
  off,
  onClick,
  testId,
}: {
  name: string
  pressed: boolean
  off: boolean
  onClick: () => void
  testId: string
}) {
  return (
    <button
      type="button"
      className={cn('cmd-chip', off && 'is-off')}
      aria-pressed={pressed}
      onClick={onClick}
      data-testid={testId}
    >
      <span>
        {name}
        {off ? <span className="sr-only"> (fuera de horario)</span> : null}
      </span>
    </button>
  )
}

function ProductRow({
  item,
  tag,
  quantity,
  path,
  enter,
  offHours,
  onAdd,
  onDec,
  onMenu,
}: RowActions & {
  item: MenuItem
  /** Lo que dice su cartelito si tiene una promo que se aplica sola: «2x1». */
  tag: string | undefined
  quantity: number
  /** «Comida › Pizza»: solo en los resultados de la búsqueda. */
  path: string | null
  /** Es el que agrega Enter. */
  enter: boolean
  /** La carta no lo muestra a esta hora: se puede cargar igual. */
  offHours: boolean
}) {
  const press = useLongPress(() => onMenu(item))
  const tap = () => {
    if (press.consume()) return
    // Lo agotado no se agrega: tocarlo abre de dónde se levanta.
    if (item.sold_out) onMenu(item)
    else onAdd(item)
  }
  return (
    <li
      className={cn(
        'cmd-prod',
        quantity > 0 && 'has-qty',
        item.sold_out && 'is-out',
        offHours && !item.sold_out && 'is-off',
      )}
    >
      <button
        type="button"
        className="cmd-prod-main"
        onClick={tap}
        {...press.handlers}
        data-testid={`product-${item.id}`}
      >
        <span className="cmd-prod-name">
          {item.name}
          {tag && !item.sold_out ? <PromoTag label={tag} /> : null}
          {enter ? (
            <span className="cmd-enter" aria-hidden>
              <CornerDownLeft strokeWidth={2.6} />
              Enter
            </span>
          ) : null}
        </span>
        <span className="cmd-prod-sub">
          {item.sold_out ? (
            <em className="cmd-out">Agotado</em>
          ) : (
            <b>{formatCentsShort(item.price_cents)}</b>
          )}
          {offHours && !item.sold_out ? (
            <>
              {' · '}
              <em className="cmd-off">Fuera de horario</em>
            </>
          ) : null}
          {path ? ` · ${path}` : null}
        </span>
      </button>

      {quantity > 0 ? (
        <>
          <button
            type="button"
            className="cmd-step"
            onClick={() => onDec(item)}
            aria-label={`Uno menos de ${item.name}`}
          >
            <Minus aria-hidden />
          </button>
          <span className="cmd-prod-qty cmd-bump" key={quantity}>
            {quantity}
            <span className="sr-only"> en el pedido</span>
          </span>
        </>
      ) : (
        <button
          type="button"
          className="cmd-more"
          onClick={() => onMenu(item)}
          aria-label={`Más opciones de ${item.name}`}
        >
          <Ellipsis aria-hidden />
        </button>
      )}

      {item.sold_out ? null : (
        <button
          type="button"
          className="cmd-step is-plus"
          onClick={() => onAdd(item)}
          aria-label={`Agregar ${item.name}`}
          data-testid={`plus-${item.id}`}
        >
          <Plus aria-hidden strokeWidth={2.6} />
        </button>
      )}
    </li>
  )
}

/**
 * Una marca con sus medidas: «Fanta» y un botón por medida con su precio. Un toque carga esa medida;
 * mantenerlo apretado la marca agotada. Cuántas van se ve en el botón (para sacar una, en el pedido de abajo).
 */
function BrandRow({
  brand,
  sizes,
  quantities,
  offHours,
  onAdd,
  onMenu,
}: {
  brand: string
  sizes: BrandSize<MenuItem>[]
  quantities: ReadonlyMap<string, number>
  offHours: ReadonlySet<string>
  onAdd: (item: MenuItem) => void
  onMenu: (item: MenuItem) => void
}) {
  const total = sizes.reduce((sum, { item }) => sum + (quantities.get(item.id) ?? 0), 0)
  return (
    <li className={cn('cmd-brand', total > 0 && 'has-qty')} data-testid={`brand-${brand}`}>
      <span className="cmd-brand-name">{brand}</span>
      <span className="cmd-sizes">
        {sizes.map(({ item, size }) => (
          <SizeButton
            key={item.id}
            item={item}
            size={size}
            quantity={quantities.get(item.id) ?? 0}
            offHours={offHours.has(item.id)}
            onAdd={onAdd}
            onMenu={onMenu}
          />
        ))}
      </span>
    </li>
  )
}

function SizeButton({
  item,
  size,
  quantity,
  offHours,
  onAdd,
  onMenu,
}: {
  item: MenuItem
  size: string
  quantity: number
  offHours: boolean
  onAdd: (item: MenuItem) => void
  onMenu: (item: MenuItem) => void
}) {
  const press = useLongPress(() => onMenu(item))
  const tap = () => {
    if (press.consume()) return
    if (item.sold_out) onMenu(item)
    else onAdd(item)
  }
  return (
    <button
      type="button"
      className={cn(
        'cmd-size',
        quantity > 0 && 'has-qty',
        item.sold_out && 'is-out',
        offHours && !item.sold_out && 'is-off',
      )}
      onClick={tap}
      {...press.handlers}
      aria-label={`${item.name}${item.sold_out ? ', agotado' : `, ${formatCentsShort(item.price_cents)}`}${quantity > 0 ? `, ${quantity} en el pedido` : ''}`}
      data-testid={`size-${item.id}`}
    >
      <b>{size}</b>
      <small>{item.sold_out ? 'Agotado' : formatCentsShort(item.price_cents)}</small>
      {quantity > 0 ? (
        <span className="cmd-badge cmd-bump" key={quantity} aria-hidden>
          {quantity}
        </span>
      ) : null}
    </button>
  )
}

function QuickTile({
  item,
  tag,
  quantity,
  offHours,
  onAdd,
  onDec,
  onMenu,
}: RowActions & {
  item: MenuItem
  tag: string | undefined
  quantity: number
  offHours: boolean
}) {
  const press = useLongPress(() => onMenu(item))
  const tap = () => {
    if (press.consume()) return
    if (item.sold_out) onMenu(item)
    else onAdd(item)
  }
  return (
    <li
      className={cn(
        'cmd-tile',
        quantity > 0 && 'has-qty',
        item.sold_out && 'is-out',
        offHours && !item.sold_out && 'is-off',
      )}
    >
      <button
        type="button"
        className="cmd-tile-main"
        onClick={tap}
        {...press.handlers}
        data-testid={`tile-${item.id}`}
      >
        <span className="cmd-tile-name">{item.name}</span>
        {tag && !item.sold_out ? <PromoTag label={tag} /> : null}
        {item.sold_out ? (
          <em className="cmd-out">Agotado</em>
        ) : offHours ? (
          <em className="cmd-off">Fuera de horario</em>
        ) : (
          <span className="cmd-tile-price">{formatCentsShort(item.price_cents)}</span>
        )}
        {quantity > 0 ? (
          <span className="cmd-badge cmd-bump" key={quantity}>
            {quantity}
            <span className="sr-only"> en el pedido</span>
          </span>
        ) : null}
      </button>
      {quantity > 0 ? (
        <button
          type="button"
          className="cmd-tile-minus"
          onClick={() => onDec(item)}
          aria-label={`Uno menos de ${item.name}`}
        >
          <Minus aria-hidden />
        </button>
      ) : null}
    </li>
  )
}
