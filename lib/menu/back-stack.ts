/**
 * El «atrás» del teléfono con hojas abiertas en la carta (la ficha, el buscador, el club, la billetera).
 * Puro: recibe el historial del navegador, así se prueba sin navegador (`tests/lib/menu-back-stack.test.ts`).
 *
 * Cada hoja que se abre suma un paso al historial, y «atrás» cierra **la de arriba**. Cuando una hoja se
 * cierra sola (su X, Escape, bajarla con el dedo) hay que sacar el paso que había sumado: ese «atrás» lo
 * damos nosotros y no tiene que cerrar a la que está debajo. Antes cada hoja escuchaba por su cuenta, así
 * que cerrar un plato abierto desde el buscador cerraba también el buscador, y con «atrás» se terminaba
 * afuera de la carta.
 */
export type BackLayer = { close: () => void }

type HistoryLike = { pushState: (data: unknown, unused: string) => void; back: () => void }

/** Cuánto se espera al aviso de un «atrás» propio. Si no llega, no se lo descuenta del próximo, que es de verdad. */
const OWN_BACK_MS = 900

export function createBackStack(
  history: HistoryLike,
  later: (run: () => void, ms: number) => void = (run, ms) => {
    setTimeout(run, ms)
  },
) {
  const layers: BackLayer[] = []
  const ownBacks: Array<{ done: boolean }> = []

  return {
    /** Se abrió una hoja: suma su paso. Devuelve lo que hay que llamar cuando deja de estar abierta. */
    open(layer: BackLayer): () => void {
      let stepped = true
      const entry: BackLayer = {
        close: () => {
          // El teléfono ya se llevó el paso: no hay que sacarlo de nuevo.
          stepped = false
          layer.close()
        },
      }
      layers.push(entry)
      history.pushState({ cartaSheet: true }, '')

      return () => {
        const at = layers.indexOf(entry)
        if (at !== -1) layers.splice(at, 1)
        if (!stepped) return
        stepped = false
        const own = { done: false }
        ownBacks.push(own)
        later(() => {
          if (own.done) return
          ownBacks.splice(ownBacks.indexOf(own), 1)
        }, OWN_BACK_MS)
        history.back()
      }
    },

    /** Llegó un «atrás» (`popstate`). Si lo dimos nosotros, se descuenta; si no, cierra la hoja de arriba. */
    pop(): void {
      const own = ownBacks.shift()
      if (own) {
        own.done = true
        return
      }
      layers.at(-1)?.close()
    },

    get depth(): number {
      return layers.length
    },
  }
}
