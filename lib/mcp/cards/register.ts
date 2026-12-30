import 'server-only'

import type { McpUiResourceMeta } from '@modelcontextprotocol/ext-apps'
import { RESOURCE_MIME_TYPE, registerAppResource } from '@modelcontextprotocol/ext-apps/server'
import type { McpServer } from '@modelcontextprotocol/server'
import { TICKET_CARD, TODAY_CARD } from './uris'

/** Cómo la muestra Claude. No necesita nada de afuera; la única excepción es la letra de Claude, que la sirve él. */
const UI: McpUiResourceMeta = {
  prefersBorder: false,
  availableDisplayModes: ['inline', 'fullscreen'],
  csp: { resourceDomains: ['https://assets.claude.ai'] },
  // Copiar el mensaje de un proveedor que no tiene teléfono cargado.
  permissions: { clipboardWrite: {} },
}

const CARDS = [
  { card: 'tique', uri: TICKET_CARD, title: 'Tique' },
  { card: 'hoy', uri: TODAY_CARD, title: 'Hoy en el bar' },
] as const

/** Las tarjetas. El HTML pesa: se carga recién cuando Claude lo pide. */
export function registerCards(server: McpServer): void {
  for (const { card, uri, title } of CARDS) {
    registerAppResource(server, title, uri, { title, _meta: { ui: UI } }, async () => {
      const { cardHtml } = await import('./html')
      return {
        contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: cardHtml(card), _meta: { ui: UI } }],
      }
    })
  }
}
