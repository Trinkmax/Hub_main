import type { TexTicket } from '@/lib/tex/protocol'
import { CardHost, type CardResult } from './bridge'
import { announce, h, paint } from './dom'
import { icon } from './icons'

/**
 * El tique adentro del chat: el mismo papel que en el panel (`components/administracion/tex/ticket-paper.tsx`), con su
 * botón. Nada se guarda hasta que la persona lo toca; ahí cae el sello, en el lugar donde estaba el botón.
 *
 * Un chat se vuelve a abrir días después con el resultado de aquel momento: la tarjeta siempre pregunta cómo quedó antes
 * de ofrecer el botón.
 */

type Ticket = Omit<TexTicket, 'send'>

type Shown = {
  ticket: Ticket
  /** Sin la llave no hay botón: se confirma en HUB. */
  key: string | null
  send: TexTicket['send'] | null
  /** El mismo tique, en el panel. */
  link: string
  site: string
}

type Phase =
  | 'idle'
  /** Se está preguntando cómo quedó. */
  | 'checking'
  | 'saving'
  | 'dropping'
  | 'undoing'
  /** Se cortó y no se sabe si llegó. */
  | 'lost'

const FRESH_MS = 15_000
const LOOK_EVERY_MS = 10_000
/** Cuánto se espera entre una mirada y otra cuando algo se cortó. */
const SETTLE_MS = [900, 1600, 2600]
/** Renglones que se ven siempre, por largo que sea. */
const MIN_ROWS = 3

const STAMPS: Partial<Record<Ticket['status'], { text: string; tone: 'ok' | 'warn' | 'bad' }>> = {
  done: { text: 'Hecho', tone: 'ok' },
  declined: { text: 'No se hizo', tone: 'warn' },
  superseded: { text: 'Sin efecto', tone: 'warn' },
  failed: { text: 'No se pudo', tone: 'bad' },
  undone: { text: 'Deshecho', tone: 'warn' },
}

/** Ya no piden nada: quedan chicos, para que en la charla pese el que espera. */
const QUIET: ReadonlySet<Ticket['status']> = new Set(['declined', 'superseded', 'undone'])

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))

function whatsappLink(send: Shown['send']): string | null {
  return send?.href?.startsWith('https://wa.me/') ? send.href : null
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    const area = h('textarea', { class: 'sr', readonly: true })
    area.value = text
    document.body.append(area)
    area.select()
    const copied = document.execCommand('copy')
    area.remove()
    return copied
  }
}

function clock(ms: number): string {
  return `${Math.floor(ms / 60_000)}:${String(Math.floor((ms % 60_000) / 1000)).padStart(2, '0')}`
}

export function startTicket(root: HTMLElement): void {
  let shown: Shown | null = null
  let phase: Phase = 'idle'
  let notice: string | null = null
  /** El próximo dibujo sale con la impresora o con el golpe del sello. */
  let entrance: 'print' | 'thud' | null = null
  let showEntry = false
  let showMessage = false
  /** El mensaje no se pudo copiar solo: lo copia la persona. */
  let byHand = false
  /** No entra ni escondiendo renglones: va resumido, y para confirmar primero se mira entero. */
  let brief = false
  let lastLook = 0
  let countdown: ReturnType<typeof setInterval> | undefined

  const host = new CardHost('hub-tique', {
    onResult: receive,
    onCancelled: () => root.replaceChildren(),
    onLayout: () => {
      brief = false
      if (shown) draw()
    },
  })

  /** Las otras copias de la tarjeta en el mismo chat: cuando una cambia un tique, las demás lo vuelven a mirar. */
  const siblings = 'BroadcastChannel' in window ? new BroadcastChannel('hub-tique') : null
  siblings?.addEventListener('message', (event: MessageEvent<{ tique?: string }>) => {
    if (event.data?.tique && event.data.tique === shown?.ticket.actionId) void look()
  })

  // ─── Lo que llega ──────────────────────────────────────────────────────────

  function receive(result: CardResult): void {
    const ticket = result.data.tique as Ticket | undefined
    if (!ticket) {
      // No se armó ninguno (faltaba un dato): lo cuenta Claude, acá no hay nada que mostrar.
      root.replaceChildren()
      return
    }
    const secret = (result.meta['hub/tique'] ?? {}) as { llave?: string; send?: Shown['send'] }
    shown = {
      ticket,
      key: secret.llave ?? null,
      send: secret.send ?? null,
      link: String(result.data.link ?? ''),
      site: String(result.data.sitio ?? ''),
    }
    brief = false
    const age = Date.now() - new Date(String(result.data.creado ?? 0)).getTime()
    const fresh = Math.abs(age) < FRESH_MS
    entrance = fresh ? 'print' : null
    if (fresh) lastLook = Date.now()
    else if (shown.key) phase = 'checking'
    draw()
    if (phase === 'checking') void look()
    if (fresh && result.data.reemplaza) siblings?.postMessage({ tique: result.data.reemplaza })
  }

  /** Se queda con el tique que devolvió HUB. `false`: no trajo ninguno. */
  function take(result: CardResult | null, how: { decided: boolean }): boolean {
    const ticket = result?.data.tique as Ticket | undefined
    if (!shown || !ticket) return false
    const before = shown.ticket
    const secret = result?.meta['hub/tique'] as { send?: Shown['send'] } | undefined
    shown = { ...shown, ticket, send: secret?.send ?? null }
    phase = 'idle'
    notice = null
    const settled = before.status !== ticket.status && ticket.status !== 'pending'
    if (settled) {
      entrance = 'thud'
      announce(`${STAMPS[ticket.status]?.text ?? ''}. ${ticket.title}`)
    }
    if (how.decided) {
      host.tell(result?.text ?? '')
      siblings?.postMessage({ tique: ticket.actionId })
      if (ticket.status === 'pending') {
        // HUB encontró algo para avisar antes de guardar (una factura repetida, por ejemplo).
        notice = 'Todavía no se guardó. Mirá el aviso y, si está bien, tocá de nuevo.'
        announce(notice)
      }
    }
    draw()
    return true
  }

  // ─── Hablar con HUB ────────────────────────────────────────────────────────

  async function call(name: string): Promise<CardResult | null> {
    if (!shown?.key) return null
    try {
      return await host.call(name, {
        tique: shown.ticket.actionId,
        llave: shown.key,
        // Qué se estaba viendo al tocar: si apareció un aviso, HUB lo muestra en vez de guardar.
        version: shown.ticket.version ?? 0,
      })
    } catch {
      return null
    }
  }

  /** Cómo está ahora: lo pudieron confirmar en el panel o en otro chat. */
  async function look(): Promise<void> {
    if (!shown?.key || !host.canCall || (phase !== 'idle' && phase !== 'checking')) return
    lastLook = Date.now()
    const result = await call('tique_estado')
    if (take(result, { decided: false }) || phase !== 'checking') return
    // No contestó: el botón igual anda, y si ya estaba decidido HUB lo dice.
    phase = 'idle'
    draw()
  }

  /** Se cortó en el medio, o lo está guardando otro: se mira hasta saber. */
  async function settle(before: Ticket['status']): Promise<void> {
    let reached = false
    for (const wait of SETTLE_MS) {
      await pause(wait)
      const result = await call('tique_estado')
      if (result?.data.problema === 'saving') continue
      const ticket = result?.data.tique as Ticket | undefined
      if (!ticket) continue
      if (ticket.status !== before || ticket.version !== shown?.ticket.version) {
        take(result, { decided: true })
        return
      }
      reached = true
    }
    if (reached) {
      phase = 'idle'
      notice = 'No llegó a guardarse. Probá de nuevo.'
    } else {
      phase = 'lost'
      notice = 'Se cortó la conexión y no sé si quedó guardado.'
    }
    announce(notice)
    draw()
  }

  async function act(name: string, busy: Phase): Promise<void> {
    if (!shown || phase !== 'idle') return
    const before = shown.ticket.status
    phase = busy
    notice = null
    draw()
    const result = await call(name)
    if (take(result, { decided: true })) return
    if (result?.data.problema === 'missing' || result?.data.problema === 'key') {
      phase = 'lost'
      notice = result.text
      draw()
      return
    }
    await settle(before)
  }

  const confirm = () => act('tique_confirmar', 'saving')
  const drop = () => act('tique_descartar', 'dropping')
  const undo = () => act('tique_deshacer', 'undoing')

  /** Primero se abre WhatsApp (o se copia el mensaje) y recién después queda como enviado. */
  async function send(): Promise<void> {
    if (!shown?.send || phase !== 'idle') return
    const href = whatsappLink(shown.send)
    if (href) {
      const opened = await host.open(href).catch(() => false)
      if (!opened) {
        notice = 'No se abrió WhatsApp, así que no quedó como enviado.'
        draw()
        return
      }
    } else if (!byHand && !(await copyText(shown.send.text))) {
      byHand = true
      showMessage = true
      notice = 'Copiá el mensaje de acá arriba, mandalo y tocá «Ya lo mandé».'
      draw()
      return
    }
    await confirm()
  }

  function openLink(url: string): void {
    host.open(url).catch(() => undefined)
  }

  // ─── El papel ──────────────────────────────────────────────────────────────

  function row(label: string, value: string): HTMLElement {
    return h('div', { class: 'row' }, h('dt', null, label), h('dd', null, value))
  }

  function fold(k: string, label: string, open: boolean, toggle: () => void, content: () => Node) {
    return h(
      'div',
      { class: 'fold' },
      h(
        'button',
        {
          type: 'button',
          class: 'quiet-link',
          k,
          'aria-expanded': String(open),
          on: {
            click: () => {
              toggle()
              draw({ brief: false })
              if (tooTall() && host.expandable) void host.expand().catch(() => undefined)
            },
          },
        },
        label,
        icon('chevronDown', open ? 'turned' : ''),
      ),
      open && content(),
    )
  }

  function entryTable(entry: Ticket['entry']): HTMLElement {
    return h(
      'table',
      null,
      h(
        'thead',
        null,
        h('tr', null, h('th', null, 'Cuenta'), h('th', null, 'Debe'), h('th', null, 'Haber')),
      ),
      h(
        'tbody',
        null,
        ...entry.map((line) =>
          h(
            'tr',
            null,
            h('td', null, line.account),
            h('td', null, line.debit),
            h('td', null, line.credit),
          ),
        ),
      ),
    )
  }

  function button(
    props: { k: string; kind: 'main' | 'plain' | 'soft'; disabled?: boolean; onClick: () => void },
    ...children: Parameters<typeof h>[2][]
  ): HTMLElement {
    return h(
      'button',
      {
        type: 'button',
        class: `btn ${props.kind}`,
        k: props.k,
        disabled: props.disabled,
        on: { click: props.onClick },
      },
      ...children,
    )
  }

  /** Confirmar y «No»; donde los botones no llegan a HUB, el link al mismo tique. */
  function pendingButtons({ ticket, key, send: message, link }: Shown): HTMLElement {
    if (!key || !host.canCall) {
      return h(
        'div',
        { class: 'actions' },
        button(
          { k: 'main', kind: 'main', onClick: () => openLink(link) },
          'Confirmar en HUB',
          icon('arrowUpRight'),
        ),
      )
    }
    const waiting = phase !== 'idle'
    const saving = phase === 'saving'
    if (brief) {
      return h(
        'div',
        { class: 'actions' },
        button({ k: 'main', kind: 'main', onClick: grow }, 'Ver todo'),
        button({ k: 'no', kind: 'plain', disabled: waiting, onClick: () => void drop() }, 'No'),
      )
    }
    const mark = saving
      ? icon('loader', 'turning')
      : message && !byHand
        ? icon(whatsappLink(message) ? 'message' : 'copy')
        : null
    return h(
      'div',
      { class: 'actions' },
      button(
        {
          k: 'main',
          kind: 'main',
          disabled: waiting,
          onClick: () => void (message ? send() : confirm()),
        },
        mark,
        saving ? 'Haciendo…' : byHand ? 'Ya lo mandé' : ticket.confirmLabel,
      ),
      button({ k: 'no', kind: 'plain', disabled: waiting, onClick: () => void drop() }, 'No'),
    )
  }

  function lostButtons({ link }: Shown): HTMLElement {
    return h(
      'div',
      { class: 'actions' },
      button(
        {
          k: 'main',
          kind: 'main',
          onClick: () => {
            phase = 'checking'
            notice = null
            draw()
            void look()
          },
        },
        'Volver a mirar',
      ),
      button({ k: 'hub', kind: 'plain', onClick: () => openLink(link) }, 'Verlo en HUB'),
    )
  }

  function stamp(status: Ticket['status'], thud: boolean): HTMLElement | null {
    const mark = STAMPS[status]
    return mark ? h('p', { class: `stamp ${mark.tone}${thud ? ' thud' : ''}` }, mark.text) : null
  }

  /** Cuánto queda para deshacer, en vivo. */
  function undoButton(until: string): HTMLElement | null {
    const left = () => new Date(until).getTime() - Date.now()
    if (left() <= 0) return null
    const time = h('span', { class: 'time' }, clock(left()))
    countdown = setInterval(() => {
      if (left() > 0) time.textContent = clock(left())
      else draw()
    }, 1000)
    return button(
      { k: 'undo', kind: 'soft', disabled: phase !== 'idle', onClick: () => void undo() },
      icon(phase === 'undoing' ? 'loader' : 'undo', phase === 'undoing' ? 'turning' : ''),
      phase === 'undoing' ? 'Deshaciendo…' : 'Deshacer',
      phase === 'undoing' ? null : time,
    )
  }

  function outcome({ ticket, key, site }: Shown, thud: boolean): HTMLElement {
    const { result, error, status } = ticket
    const failed = status === 'failed'
    // Lo copió la persona: el «Copié el mensaje» del sistema no sería cierto.
    const said = byHand && result ? 'Quedó como enviado.' : result?.message
    const text = failed ? (error ?? 'Algo falló al guardarlo.') : said
    return h(
      'div',
      { class: 'outcome' },
      stamp(status, thud),
      h(
        'div',
        { class: 'outcome-text' },
        text && h('p', { class: failed ? 'bad-text' : '' }, text),
        h(
          'div',
          { class: 'after' },
          result?.href &&
            button(
              { k: 'where', kind: 'soft', onClick: () => openLink(`${site}${result.href}`) },
              'Ver dónde quedó',
              icon('arrowUpRight'),
            ),
          status === 'done' &&
            result?.undoUntil &&
            key &&
            host.canCall &&
            undoButton(result.undoUntil),
          failed &&
            host.canAsk &&
            button(
              {
                k: 'fix',
                kind: 'soft',
                onClick: () =>
                  void host
                    .ask(`No se pudo guardar «${ticket.title}»: ${text} ¿Lo corregís?`)
                    .catch(() => undefined),
              },
              'Pedir que lo corrija',
            ),
        ),
      ),
    )
  }

  function totalLine({ total }: Ticket): HTMLElement | null {
    return (
      total &&
      h('p', { class: 'total' }, h('span', null, total.label), h('span', null, total.value))
    )
  }

  function body(current: Shown, thud: boolean): Parameters<typeof h>[2][] {
    const { ticket, send: message } = current
    const pending = ticket.status === 'pending'
    const { length: alerts } = ticket.warnings
    const top = [
      h('p', { class: 'title' }, ticket.title),
      ticket.subtitle && h('p', { class: 'subtitle' }, ticket.subtitle),
      !(brief && ticket.total) && h('hr'),
    ]
    const bottom = [
      notice && h('p', { class: 'notice' }, notice),
      phase === 'lost'
        ? lostButtons(current)
        : pending
          ? pendingButtons(current)
          : outcome(current, thud),
    ]
    if (brief) {
      return [
        ...top,
        totalLine(ticket),
        pending &&
          alerts > 0 &&
          h(
            'p',
            { class: 'notice' },
            alerts === 1
              ? 'Tiene un aviso para mirar antes.'
              : `Tiene ${alerts} avisos para mirar antes.`,
          ),
        ...bottom,
      ]
    }
    return [
      ...top,
      h('dl', null, ...ticket.rows.map((line) => row(line.label, line.value))),
      h('button', {
        type: 'button',
        class: 'quiet-link more',
        k: 'more',
        hidden: true,
        on: { click: grow },
      }),
      totalLine(ticket),
      alerts > 0 &&
        h(
          'ul',
          { class: 'warnings' },
          ...ticket.warnings.map((warning) =>
            h('li', null, warning.title, warning.body && h('span', null, warning.body)),
          ),
        ),
      ticket.entry.length > 0 &&
        fold(
          'entry',
          'Ver asiento',
          showEntry,
          () => {
            showEntry = !showEntry
          },
          () => entryTable(ticket.entry),
        ),
      message &&
        pending &&
        fold(
          'message',
          'Ver el mensaje',
          showMessage,
          () => {
            showMessage = !showMessage
          },
          () => h('p', { class: 'message' }, message.text),
        ),
      ...bottom,
    ]
  }

  /** `brief: false`: abrió algo para leerlo, así que no se resume aunque no entre. */
  function draw(allow = { brief: true }): void {
    clearInterval(countdown)
    if (!shown) return
    const { ticket } = shown
    const thud = entrance === 'thud'
    const small = QUIET.has(ticket.status)
    paint(
      root,
      h(
        'section',
        {
          class: `slip${entrance ? ` ${entrance}` : ''}${small ? ' small' : ''}`,
          'aria-label': `Tique: ${ticket.title}`,
        },
        small
          ? h(
              'div',
              { class: 'paper stub' },
              h(
                'div',
                { class: 'stub-text' },
                h('p', { class: 'title' }, ticket.title),
                h(
                  'p',
                  { class: 'subtitle' },
                  [ticket.subtitle, ticket.total?.value].filter(Boolean).join(' · '),
                ),
              ),
              stamp(ticket.status, thud),
            )
          : h('div', { class: 'paper' }, ...body(shown, thud)),
      ),
    )
    entrance = null
    squeeze(allow.brief)
  }

  // ─── Que entre ─────────────────────────────────────────────────────────────

  function tooTall(): boolean {
    const max = host.maxHeight
    return max !== null && root.offsetHeight > max
  }

  /**
   * Lo que no entra en el chat se corta: se guardan los últimos renglones y se dice cuántos son. Si ni así entra, va
   * resumido: un botón que no se ve, o un aviso cortado, son peores que un toque más.
   */
  function squeeze(mayShorten: boolean): void {
    const more = root.querySelector<HTMLButtonElement>('.more')
    if (!more || !tooTall()) return
    let hidden = 0
    for (const line of [...root.querySelectorAll<HTMLElement>('dl .row')]
      .slice(MIN_ROWS)
      .reverse()) {
      line.hidden = true
      hidden += 1
      more.hidden = false
      more.textContent = `y ${hidden} ${hidden === 1 ? 'renglón' : 'renglones'} más`
      if (!tooTall()) return
    }
    if (!mayShorten) return
    brief = true
    draw()
  }

  function grow(): void {
    if (host.expandable) void host.expand().catch(() => undefined)
    else if (shown) openLink(shown.link)
  }

  // ─── Volver a mirar ────────────────────────────────────────────────────────

  /** Al volver al chat, por si mientras tanto se confirmó en el panel. */
  function lookAgain(): void {
    if (document.hidden || Date.now() - lastLook < LOOK_EVERY_MS) return
    if (shown && !QUIET.has(shown.ticket.status) && shown.ticket.status !== 'failed') void look()
  }
  window.addEventListener('focus', lookAgain)
  document.addEventListener('visibilitychange', lookAgain)
  root.addEventListener('pointerenter', lookAgain)
}
