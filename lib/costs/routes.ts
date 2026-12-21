import type { RecipeKind } from './types'

/**
 * Dónde vive cada pantalla de Costos (docs/features/costos.md). Las pidió un socio así (video del 17/12/2026): la
 * ganancia, en una pestaña al lado de «En vivo»; las fichas, las preparaciones y los precios, adentro de Compras.
 */
export const costRoutes = {
  /** Resumen › Ganancia. */
  profit: (slug: string) => `/${slug}/ganancia`,
  /** Compras › Precios. */
  prices: (slug: string) => `/${slug}/compras/precios`,
  /** Compras › Preparaciones. */
  preps: (slug: string) => `/${slug}/compras/preparaciones`,
  /** Compras › Fichas técnicas (platos y eventos). */
  recipes: (slug: string) => `/${slug}/compras/fichas`,
  /** La planilla de Excel de las fichas. */
  sheet: (slug: string) => `/${slug}/compras/fichas/planilla`,
  /** La lista donde está una ficha de ese tipo. */
  list: (slug: string, kind: RecipeKind) =>
    kind === 'prep' ? `/${slug}/compras/preparaciones` : `/${slug}/compras/fichas`,
  /**
   * Una ficha. Sin saber el tipo va a Fichas técnicas: si resulta ser una preparación, esa página la manda a la suya.
   */
  recipe: (slug: string, id: string, kind: RecipeKind = 'dish') =>
    `${kind === 'prep' ? `/${slug}/compras/preparaciones` : `/${slug}/compras/fichas`}/${id}`,
  /** Una ficha nueva: de un tipo y, si se viene de un producto de la carta, ya unida a él. */
  newRecipe: (slug: string, kind: RecipeKind = 'dish', menuItemId?: string) => {
    const base =
      kind === 'prep' ? `/${slug}/compras/preparaciones/nueva` : `/${slug}/compras/fichas/nueva`
    const query = new URLSearchParams()
    if (kind === 'event') query.set('tipo', 'evento')
    if (menuItemId) query.set('producto', menuItemId)
    const text = query.toString()
    return text ? `${base}?${text}` : base
  },
} as const
