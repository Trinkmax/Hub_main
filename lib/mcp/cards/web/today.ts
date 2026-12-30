import type { TodayBoard } from '../../today-board'
import { CardHost, type CardResult } from './bridge'
import { announce, type Child, calm, h, paint, svg } from './dom'
import { icon } from './icons'

/**
 * «Hoy en el bar»: la pizarra de la vereda, con lo de hoy escrito en tiza. La semana es una fila de trazos: tocar uno
 * borra la pizarra y escribe ese día. En la repisa está el borrador, que es «Actualizar».
 *
 * La pizarra no calcula nada: escribe lo que mandó HUB (`lib/mcp/today-board.ts`).
 */

type Asked = { fecha?: string; sucursal?: string }

type Shown = {
  board: TodayBoard
  asked: Asked
  link: string | null
  tickets: string | null
}

const FRESH_MS = 30_000
/** Pasado esto, la hora se dice como lo que es: cómo estaba en ese momento. */
const OLD_MS = 3 * 60_000
/** Y pasado esto, ya no es «hoy». */
const NOT_TODAY_MS = 6 * 60 * 60_000
/** Abierta al costado del chat, se pone al día sola. */
const LIVE_EVERY_MS = 60_000
/** Lo que tarda el borrador en pasar: menos no se llega a ver. */
const WIPE_MS = 520

/** En el chat entran dos eventos; los demás, al agrandarla. */
const EVENTS_INLINE = 2

function read(result: CardResult): Shown | null {
  const board = result.data.hoy as TodayBoard | undefined
  return board
    ? {
        board,
        asked: (result.data.pedido ?? {}) as Asked,
        link: (result.data.link as string | null) ?? null,
        tickets: (result.data.tiques as string | null) ?? null,
      }
    : null
}

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))

export function startToday(root: HTMLElement): void {
  let shown: Shown | null = null
  let busy = false
  let notice: string | null = null
  let writing = false
  /** El orden en que se escribe cada renglón. */
  let line = 0

  const host = new CardHost('hub-hoy', {
    onResult: (result) => {
      shown = read(result)
      if (!shown) {
        root.replaceChildren()
        return
      }
      writing = Date.now() - new Date(shown.board.readAt).getTime() < FRESH_MS
      draw()
    },
    onCancelled: () => root.replaceChildren(),
    onLayout: () => (shown ? draw() : undefined),
  })

  // ─── Pedir otro día, o el mismo de nuevo ───────────────────────────────────

  async function load(asked: Asked, how: 'tap' | 'live'): Promise<void> {
    if (busy || !shown || !host.canCall) return
    busy = true
    notice = null
    const started = Date.now()
    const board = root.querySelector('.board')
    if (how === 'tap') board?.classList.add('wiping')
    board?.setAttribute('aria-busy', 'true')
    const result = await host.call('hoy_en_el_bar', { ...asked }).catch(() => null)
    const next = result && !result.failed ? read(result) : null
    if (how === 'tap' && !calm()) await pause(Math.max(0, WIPE_MS - (Date.now() - started)))
    busy = false
    if (next) {
      shown = next
      if (how === 'tap') {
        writing = true
        announce(next.board.longTitle)
        host.tell(`En la tarjeta de HUB ahora está mirando este día:\n${result?.text ?? ''}`)
      }
    } else if (how === 'tap') {
      notice = 'No se pudo leer. Probá de nuevo.'
      announce(notice)
    }
    draw()
  }

  /** La misma sucursal, otro día. */
  function askFor(day: string | null): Asked {
    const { sucursal } = shown?.asked ?? {}
    return { ...(sucursal ? { sucursal } : {}), ...(day ? { fecha: day } : {}) }
  }

  // ─── Los trazos ────────────────────────────────────────────────────────────

  /** Un renglón, que se escribe en su turno. */
  function w(tag: 'p' | 'div' | 'li' | 'header', className: string, ...children: Child[]) {
    line += 1
    return h(tag, { class: `w ${className}`, style: { '--i': String(line) } }, ...children)
  }

  /** Como en la carta de la pizarra: el nombre, los puntitos y lo que vale. */
  function menuLine(className: string, name: Child[], value: Child[], share?: number | null) {
    return w(
      'li',
      `menu ${className}`,
      h('span', { class: 'name' }, ...name),
      h('span', { class: 'dots', 'aria-hidden': 'true' }),
      h('span', { class: 'value' }, ...value),
      share === undefined || share === null
        ? null
        : h('span', { class: 'meter', 'aria-hidden': 'true', style: { '--n': `${share}%` } }),
    )
  }

  const label = (text: string, extra = '') => h('p', { class: `label ${extra}`.trim() }, text)

  function hero(board: TodayBoard): HTMLElement | null {
    if (!board.hero) return w('p', 'empty', board.empty)
    const { hero: main, pace } = board
    return h(
      'div',
      { class: 'hero' },
      w('p', 'label', main.label),
      w('p', 'number', main.money && h('span', { class: 'peso' }, '$'), main.number),
      pace &&
        w(
          'p',
          `pace ${pace.trend}`,
          svg(
            'svg',
            { viewBox: '0 0 16 16', class: 'arrow', 'aria-hidden': 'true' },
            svg('path', {
              d: pace.trend === 'even' ? 'M2 8h12' : 'M3 13 12 4M5.5 3.5 12.6 3.4 12.4 10.5',
            }),
          ),
          pace.text,
        ),
      main.sentence && w('p', 'sentence', main.sentence),
    )
  }

  function parts(board: TodayBoard): HTMLElement | null {
    if (board.parts.length === 0) return null
    return h(
      'div',
      { class: 'parts' },
      h(
        'div',
        { class: 'split', 'aria-hidden': 'true' },
        ...board.parts.map((part) =>
          h('i', { class: part.key, style: { 'flex-grow': String(Math.max(3, part.share)) } }),
        ),
      ),
      h(
        'ul',
        { class: 'keys' },
        ...board.parts.map((part) =>
          w(
            'li',
            '',
            h('i', { class: part.key, 'aria-hidden': 'true' }),
            `${part.label} `,
            h('b', null, part.amount),
          ),
        ),
      ),
    )
  }

  /** Los siete días. Tocar uno borra la pizarra y lo escribe. */
  function week(board: TodayBoard): HTMLElement | null {
    if (board.week.length === 0) return null
    const title = label('Cobrado por día')
    const say = (text: string) => () => {
      title.textContent = text
      title.classList.toggle('told', text !== 'Cobrado por día')
    }
    return h(
      'div',
      { class: 'week' },
      title,
      h(
        'div',
        { class: 'days' },
        ...board.week.map((day, index) =>
          h(
            'button',
            {
              type: 'button',
              k: day.day,
              class: 'day',
              disabled: !host.canCall,
              'aria-label': day.text,
              'aria-pressed': String(day.selected),
              style: { '--n': `${day.height}%`, '--i': String(index) },
              on: {
                click: () => {
                  if (!day.selected) void load(askFor(day.current ? null : day.day), 'tap')
                },
                pointerenter: say(day.text),
                pointerleave: say('Cobrado por día'),
                focus: say(day.text),
                blur: say('Cobrado por día'),
              },
            },
            h('i', { class: day.height > 0 ? 'stroke' : 'stroke none' }),
            h('span', null, day.letter),
            h('span', null, day.number),
          ),
        ),
      ),
    )
  }

  function lists(board: TodayBoard): HTMLElement | null {
    const events = host.full ? board.events : board.events.slice(0, EVENTS_INLINE)
    const more = board.events.length - events.length
    const agenda = [
      board.people && w('li', 'people', board.people),
      ...events.map((event) =>
        menuLine(
          'event',
          [
            h('b', null, event.time),
            h('span', null, event.name),
            event.branch && h('small', null, event.branch),
          ],
          [event.note],
          event.share,
        ),
      ),
      more > 0 && w('li', 'more', `y ${more} ${more === 1 ? 'evento' : 'eventos'} más`),
    ]
    const branches = board.branches.map((branch) =>
      menuLine(
        'branch',
        [
          h('i', { class: 'dot', 'aria-hidden': 'true', style: { '--c': branch.color } }),
          h('span', null, branch.name),
          branch.note && h('small', null, branch.note),
        ],
        [branch.amount],
      ),
    )
    const hasAgenda = agenda.some(Boolean)
    if (branches.length === 0 && !hasAgenda) return null
    return h(
      'div',
      { class: 'lists' },
      branches.length > 0 && h('ul', null, ...branches),
      hasAgenda && h('ul', { class: 'agenda' }, ...agenda),
    )
  }

  /** Lo que solo entra agrandada: lo que más salió y cómo se cobró. */
  function extras(board: TodayBoard): HTMLElement | null {
    if (!host.full || board.products.length + board.methods.length === 0) return null
    return h(
      'div',
      { class: 'extras' },
      ...board.products.map((group) =>
        h(
          'section',
          null,
          label(group.title),
          h(
            'ol',
            null,
            ...group.items.map((item) => menuLine('', [item.name], [String(item.units)])),
          ),
        ),
      ),
      board.methods.length > 0 &&
        h(
          'section',
          null,
          label('Cómo se cobró'),
          h(
            'ul',
            null,
            ...board.methods.map((method) =>
              menuLine('', [method.name], [method.amount, h('small', null, `${method.share} %`)]),
            ),
          ),
        ),
    )
  }

  /** El borrador de la repisa, y el que pasa cuando se cambia de día. */
  function eraser(className: string): SVGElement {
    return svg(
      'svg',
      { viewBox: '0 0 44 20', class: className, 'aria-hidden': 'true' },
      svg('rect', { x: '1', y: '1', width: '42', height: '10', rx: '3', class: 'wood' }),
      svg('rect', { x: '2', y: '10', width: '40', height: '9', rx: '1.5', class: 'felt' }),
      svg('path', { d: 'M4 14.5h36', class: 'felt-line' }),
    )
  }

  function ledge({ board, link }: Shown): HTMLElement {
    const richer =
      board.products.length + board.methods.length > 0 || board.events.length > EVENTS_INLINE
    const grow = richer && host.expandable
    return h(
      'div',
      { class: 'ledge' },
      host.canCall &&
        h(
          'button',
          {
            type: 'button',
            k: 'borrador',
            class: 'tool',
            on: { click: () => void load(askFor(null), 'tap') },
          },
          eraser('eraser'),
          board.isToday ? 'Actualizar' : 'Volver a hoy',
        ),
      h('span', { class: 'chalks', 'aria-hidden': 'true' }, h('i'), h('i')),
      grow
        ? h(
            'button',
            {
              type: 'button',
              k: 'mas',
              class: 'tool',
              on: { click: () => void host.expand().catch(() => undefined) },
            },
            'Ver más',
          )
        : link &&
            h(
              'button',
              {
                type: 'button',
                k: 'hub',
                class: 'tool',
                on: { click: () => void host.open(link).catch(() => undefined) },
              },
              'Abrir en HUB',
              icon('arrowUpRight'),
            ),
    )
  }

  /** Lo que espera tu «sí»: un tique que asoma por debajo de la repisa. */
  function waiting({ board, tickets }: Shown): HTMLElement | null {
    if (!board.waiting || !tickets) return null
    return h(
      'div',
      { class: 'printer' },
      h(
        'button',
        {
          type: 'button',
          k: 'tiques',
          class: 'waiting',
          on: { click: () => void host.open(tickets).catch(() => undefined) },
        },
        board.waiting,
        icon('arrowUpRight'),
      ),
    )
  }

  function asks(board: TodayBoard): HTMLElement | null {
    if (!host.canAsk || board.asks.length === 0) return null
    return h(
      'div',
      { class: 'asks' },
      ...board.asks.map((text) =>
        h(
          'button',
          {
            type: 'button',
            k: text,
            class: 'ask',
            on: { click: () => void host.ask(text).catch(() => undefined) },
          },
          text,
        ),
      ),
    )
  }

  // ─── La pizarra ────────────────────────────────────────────────────────────

  function heading(board: TodayBoard): HTMLElement {
    const age = Date.now() - new Date(board.readAt).getTime()
    const time = !board.isToday
      ? null
      : host.full && host.canCall
        ? h('span', { class: 'live' }, `En vivo · ${board.time}`)
        : age > OLD_MS
          ? `así estaba a las ${board.time}`
          : board.time
    return w(
      'header',
      '',
      h('h1', null, age > NOT_TODAY_MS ? board.longTitle : board.title),
      h(
        'p',
        { class: 'when' },
        board.branch && h('b', null, board.branch),
        board.branch && time && ' · ',
        time,
      ),
    )
  }

  function draw(): void {
    if (!shown) return
    const { board } = shown
    line = 0
    const animated = writing && !calm()
    writing = false
    paint(
      root,
      h(
        'section',
        { class: 'wall', 'aria-label': `Hoy en ${board.bar}` },
        h(
          'div',
          { class: 'frame' },
          h(
            'div',
            { class: `board${animated ? ' writes' : ''}` },
            heading(board),
            svg(
              'svg',
              {
                viewBox: '0 0 300 6',
                class: 'rule',
                preserveAspectRatio: 'none',
                'aria-hidden': 'true',
              },
              svg('path', { d: 'M1 3.6C40 1.6 82 4.9 128 3.1S214 2 252 3.8c18 .8 34 0 47-1.2' }),
            ),
            notice && h('p', { class: 'notice' }, notice),
            h('div', { class: 'top' }, h('div', null, hero(board), parts(board)), week(board)),
            lists(board),
            extras(board),
            eraser('sweep'),
          ),
          ledge(shown),
        ),
        waiting(shown),
        asks(board),
      ),
    )
    squeeze()
  }

  /** Lo que no entra en el chat se corta: primero se va lo que menos se mira. */
  function squeeze(): void {
    const max = host.maxHeight
    if (max === null) return
    for (const part of [
      '.asks',
      '.sentence',
      '.agenda .event, .agenda .more',
      '.agenda',
      '.keys',
      '.week',
      '.printer',
      '.lists',
    ]) {
      if (root.offsetHeight <= max) return
      for (const node of root.querySelectorAll<HTMLElement>(part)) node.hidden = true
    }
  }

  setInterval(() => {
    if (!document.hidden && host.full && shown?.board.isToday) void load(askFor(null), 'live')
  }, LIVE_EVERY_MS)
}
