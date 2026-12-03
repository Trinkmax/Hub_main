import { foldText } from './carta'

/**
 * Qué dibujo acompaña a cada rubro, sección y producto de la carta — PURO y testeado
 * (`tests/lib/menu-carta-art.test.ts`).
 *
 * La carta no lleva fotos (pedido de Nacho, 02/12/2026): en su lugar van dibujos propios, recortados en
 * las tintas de la marca (`app/carta/[tenantSlug]/nueva/_components/drawings.tsx`). Cuál va con cada cosa
 * sale de su nombre, así que otro bar, con otros rubros, también tiene los suyos sin cargar nada. Lo que
 * no se reconoce lleva el plato servido.
 */
export type ArtKey =
  | 'beer'
  | 'board'
  | 'bottle'
  | 'brunch'
  | 'burger'
  | 'cake'
  | 'cocktail'
  | 'coffee'
  | 'croissant'
  | 'flutes'
  | 'frappe'
  | 'fries'
  | 'highball'
  | 'pasta'
  | 'pizza'
  | 'plate'
  | 'redWine'
  | 'roseWine'
  | 'sandwich'
  | 'wheat'
  | 'whiteWine'

/**
 * Palabras → dibujo, en orden: manda la primera que coincide. Se comparan palabras enteras sobre el nombre
 * sin tildes ni signos, por eso lo más particular va arriba («bebidas calientes» es una taza antes que un
 * vaso; «té y bebidas frías», un vaso antes que una taza).
 */
const RULES: ReadonlyArray<readonly [ArtKey, RegExp]> = [
  ['wheat', /\b(sin tacc|sin gluten|gluten free|celiac\w*)\b/],
  ['burger', /\b(hamburgues\w*|\w*burgers?|smash)\b/],
  ['pizza', /\b(pizz\w*|fugazz\w*|calzon\w*)\b/],
  ['sandwich', /\b(lomos?|lomitos?|tostados?|sandw?ich\w*|sanguch\w*|choripan\w*|bondiola\w*)\b/],
  ['pasta', /\b(pastas?|noquis|tallarin\w*|fideos?|raviol\w*|sorrentin\w*|lasan\w*|spaghetti)\b/],
  ['fries', /\b(papas?|fritas?|rabas?|nuggets?|nachos?|bastones|picoteo|para picar)\b/],
  ['board', /\b(tablas?|picadas?|milas?|milanesas?|ensaladas?|wraps?|fiambres?)\b/],
  ['flutes', /\b(espumantes?|champagne|champan|prosecco|sidras?|brut)\b/],
  ['roseWine', /\b(rosados?|rose)\b/],
  ['whiteWine', /\b(vinos? blancos?|chardonnay|sauvignon blanc|torrontes)\b/],
  ['redWine', /\b(vinos?|tintos?|malbec|cabernet|bodegas?)\b/],
  ['beer', /\b(cervezas?|birras?|chopps?|pintas?|ipa|stella|corona|quilmes|heineken|patagonia)\b/],
  ['bottle', /\b(botellas?|combos?|whiskys?|whiskey|label|jack daniel s|destilados?|shots?)\b/],
  // Los tragos que van en vaso largo, con hielo y lima.
  [
    'highball',
    /\b(mojitos?|caipi\w*|collins|julep|tonic|fernet|branca|spritz|cuba libre|speed|daiquiri sin alcohol)\b/,
  ],
  ['cocktail', /\b(tragos?|cocteles?|cocktails?|aperitivos?|vermuts?|vermouth|gin|negroni)\b/],
  ['frappe', /\b(frias|frios|frapp?\w*|licuados?|batidos?|milkshakes?|smoothies?|iced|helado)\b/],
  [
    'coffee',
    /\b(cafe|cafes|cafeteria|coffee|infusion\w*|calientes?|capp?uccino|latte|te|submarino)\b/,
  ],
  ['brunch', /\b(brunch\w*|desayunos?|huevos?|meriendas?|proteico)\b/],
  ['croissant', /\b(pasteleria|panaderia|croissants?|medialunas?|criollos?|facturas?)\b/],
  ['cake', /\b(postres?|tortas?|\w*cakes?|chocotorta|dulces?|helados?|flan|brownies?|marquise)\b/],
  [
    'highball',
    /\b(bebidas?|gaseosas?|refrescos?|limonadas?|pomeladas?|aguas?|jugos?|sin alcohol)\b/,
  ],
  // «Comida» a secas, en un bar: lo primero que se pide.
  ['burger', /\b(comidas?|cocina)\b/],
]

/** El dibujo que reconoce este nombre, o `null`. */
export function artOfName(name: string): ArtKey | null {
  const folded = foldText(name)
  if (!folded) return null
  for (const [art, words] of RULES) if (words.test(folded)) return art
  return null
}

/**
 * El dibujo de algo, del nombre más particular al más general: el del producto manda sobre el de su
 * sección, y el de la sección sobre el de su rubro.
 */
export function artFor(...names: ReadonlyArray<string | null | undefined>): ArtKey {
  for (const name of names) {
    const art = name ? artOfName(name) : null
    if (art) return art
  }
  return 'plate'
}

// ─── Los fondos ──────────────────────────────────────────────────────────────

/** Los cuatro fondos sobre los que se dibuja: dos verdes y dos papeles (`carta.css`). */
export type ArtTone = 'night' | 'butter' | 'green' | 'sage'

/** El fondo de la franja de cada sección: oscuro, claro, oscuro, claro. */
const BAND_TONES: readonly ArtTone[] = ['night', 'butter', 'green', 'sage']

export function bandTone(index: number): ArtTone {
  return BAND_TONES[index % BAND_TONES.length] ?? 'night'
}

export type TileSpot = {
  /** `half`: medio ancho del celular. `wide`: todo el ancho. `row`: todo el ancho, también en una pantalla grande. */
  span: 'half' | 'wide' | 'row'
  tone: ArtTone
}

/**
 * Cómo se acomodan los rubros en el inicio: uno ancho, dos chicos, uno ancho, dos chicos. Los anchos van
 * en verde y los chicos en papel, con los dos papeles cruzados de una vuelta a la otra. El último, si queda
 * solo, ocupa todo el ancho: nunca hay un hueco.
 */
export function tileSpots(count: number): TileSpot[] {
  return Array.from({ length: count }, (_, index) => {
    const place = index % 3
    const round = Math.floor(index / 3)
    const last = index === count - 1
    if (place === 0) {
      return { span: last ? 'row' : 'wide', tone: round % 2 === 0 ? 'night' : 'green' }
    }
    return {
      span: place === 1 && last ? 'wide' : 'half',
      tone: (place + round) % 2 === 1 ? 'butter' : 'sage',
    }
  })
}
