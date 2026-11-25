/**
 * La sucursal dicha adentro de una oración de Administración: «Faltan 3 cierres del Cerro», «… de Alta Córdoba».
 * Puro: lo usan el Resumen, los avisos del cierre de mes y las pruebas.
 *
 * Un lugar que se llama con un sustantivo común lleva artículo («el Cerro», «el Centro», «la Costanera»); un nombre
 * propio, no («Alta Córdoba», «Güemes», «Puerto Madero»). Solo se le pone artículo a un nombre de UNA palabra que es
 * uno de esos sustantivos: ante la duda, sin artículo (nunca queda mal). Si el nombre ya lo trae («El Cerro»), manda
 * ese.
 */

const OWN_ARTICLE = /^(el|la|los|las)\s+(\S.*)$/i

/** Los sustantivos comunes con los que se suele nombrar un local y que llevan «el». */
const WITH_EL: ReadonlySet<string> = new Set([
  'abasto',
  'aeropuerto',
  'bajo',
  'barrio',
  'boulevard',
  'bulevar',
  'campus',
  'centro',
  'cerro',
  'club',
  'jardin',
  'mercado',
  'microcentro',
  'mirador',
  'muelle',
  'parque',
  'paseo',
  'patio',
  'polo',
  'puerto',
  'shopping',
])

/** Los que llevan «la». */
const WITH_LA: ReadonlySet<string> = new Set([
  'canada',
  'costanera',
  'estacion',
  'feria',
  'galeria',
  'isla',
  'peatonal',
  'playa',
  'plaza',
  'rambla',
  'recova',
  'terminal',
])

/** Sin tildes ni mayúsculas: «Cañada» → «canada». */
function wordKey(word: string): string {
  return word
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
}

/** «el Cerro», «la Costanera», «Alta Córdoba»: el nombre como va en la mitad de una oración. */
export function branchWithArticle(name: string): string {
  const clean = name.trim().replace(/\s+/g, ' ')
  const own = OWN_ARTICLE.exec(clean)
  if (own?.[1] && own[2]) return `${own[1].toLowerCase()} ${own[2]}`
  if (clean.includes(' ')) return clean
  const key = wordKey(clean)
  if (WITH_EL.has(key)) return `el ${clean}`
  if (WITH_LA.has(key)) return `la ${clean}`
  return clean
}

/** «del Cerro», «de la Costanera», «de Alta Córdoba». */
export function ofBranch(name: string): string {
  const said = branchWithArticle(name)
  return said.startsWith('el ') ? `del ${said.slice(3)}` : `de ${said}`
}
