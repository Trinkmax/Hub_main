import {
  App,
  applyDocumentTheme,
  applyHostFonts,
  applyHostStyleVariables,
  type McpUiHostContext,
} from '@modelcontextprotocol/ext-apps'

/**
 * El trato con Claude (o con cualquier programa que dibuje estas tarjetas): recibe el resultado, llama a HUB y pide abrir
 * un link. Las tarjetas no saben nada del protocolo.
 */

export type CardResult = {
  failed: boolean
  text: string
  data: Record<string, unknown>
  meta: Record<string, unknown>
}

type Handlers = {
  onResult: (result: CardResult) => void
  /** La herramienta no llegó a terminar. */
  onCancelled: () => void
  /** Cambió el lugar que hay, el modo o el tema. */
  onLayout: () => void
}

/** Lo que devuelve HUB, venga del primer resultado o de un botón. */
function read(result: {
  content?: readonly { type: string; text?: string }[]
  structuredContent?: unknown
  isError?: boolean
  _meta?: Record<string, unknown>
}): CardResult {
  const first = result.content?.find((block) => block.type === 'text')
  return {
    failed: result.isError === true,
    text: first?.text ?? '',
    data: (result.structuredContent ?? {}) as Record<string, unknown>,
    meta: result._meta ?? {},
  }
}

export class CardHost {
  private readonly app: App

  constructor(name: string, handlers: Handlers) {
    this.app = new App(
      { name, version: '1.0.0' },
      { availableDisplayModes: ['inline', 'fullscreen'] },
      // `autoResize` va siempre: con opciones propias deja de venir prendido, y sin avisar el alto la tarjeta no se ve.
      { autoResize: true, webMcpBridge: false },
    )
    this.app.addEventListener('toolresult', (result) => handlers.onResult(read(result)))
    this.app.addEventListener('toolcancelled', () => handlers.onCancelled())
    this.app.addEventListener('hostcontextchanged', (changed) => {
      this.dress(changed)
      handlers.onLayout()
    })
    this.app
      .connect()
      .then(() => {
        this.dress(this.app.getHostContext() ?? {})
        handlers.onLayout()
      })
      .catch((error: unknown) => console.error('[hub] no se pudo conectar la tarjeta', error))
  }

  /** El tema, las letras y los márgenes de donde está puesta. */
  private dress({ theme, styles, safeAreaInsets, displayMode }: Partial<McpUiHostContext>): void {
    if (theme) applyDocumentTheme(theme)
    if (styles?.variables) applyHostStyleVariables(styles.variables)
    if (styles?.css?.fonts) applyHostFonts(styles.css.fonts)
    if (displayMode) document.documentElement.dataset.mode = displayMode
    if (safeAreaInsets) {
      for (const [side, size] of Object.entries(safeAreaInsets)) {
        document.documentElement.style.setProperty(`--safe-${side}`, `${size}px`)
      }
    }
  }

  // ─── Qué se puede acá ──────────────────────────────────────────────────────

  /** ¿Los botones pueden hablar con HUB? */
  get canCall(): boolean {
    return this.app.getHostCapabilities()?.serverTools !== undefined
  }

  /** ¿Puede escribir una pregunta en el chat? */
  get canAsk(): boolean {
    return this.app.getHostCapabilities()?.message !== undefined
  }

  get full(): boolean {
    return this.app.getHostContext()?.displayMode === 'fullscreen'
  }

  /** ¿Se puede abrir más grande? */
  get expandable(): boolean {
    const context = this.app.getHostContext()
    return !this.full && (context?.availableDisplayModes?.includes('fullscreen') ?? false)
  }

  /** El alto que entra en el chat: lo que pase de ahí se corta. */
  get maxHeight(): number | null {
    const size = this.app.getHostContext()?.containerDimensions
    if (this.full || !size || !('maxHeight' in size)) return null
    return size.maxHeight ?? null
  }

  // ─── Pedidos ───────────────────────────────────────────────────────────────

  async call(name: string, args: Record<string, unknown>): Promise<CardResult> {
    return read(await this.app.callServerTool({ name, arguments: args }))
  }

  /** `false`: la persona dijo que no lo abría. */
  async open(url: string): Promise<boolean> {
    const result = await this.app.openLink({ url })
    return result.isError !== true
  }

  async ask(text: string): Promise<void> {
    await this.app.sendMessage({ role: 'user', content: [{ type: 'text', text }] })
  }

  /** Le deja dicho a Claude qué pasó acá, para lo próximo que le pregunten. */
  tell(text: string): void {
    if (!this.app.getHostCapabilities()?.updateModelContext) return
    this.app.updateModelContext({ content: [{ type: 'text', text }] }).catch(() => undefined)
  }

  /** Solo anda adentro de un toque. `false`: se quedó como estaba. */
  async expand(): Promise<boolean> {
    const { mode } = await this.app.requestDisplayMode({ mode: 'fullscreen' })
    return mode === 'fullscreen'
  }
}
