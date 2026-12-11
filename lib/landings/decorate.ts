/**
 * Lo que el sistema le agrega al HTML de una página al servirla, y solo si el bar lo pidió: el píxel de Meta, la barra de
 * compra y, en los links a las entradas, de qué página salió cada venta. Sin nada de eso, la página sale byte a byte como
 * la subieron (`decorateLanding` devuelve el mismo texto).
 *
 * Las reglas, porque esto se mete adentro de un documento ajeno:
 *   · nunca se reescribe lo que hizo marketing: solo se insertan bloques, en un lugar fijo;
 *   · cada bloque va en su propio `<script>`, adentro de un `try`: si falla, la página sigue;
 *   · los textos viajan como JSON con `<` escapado y se ponen con `textContent`: un título con comillas o con `</script>` no
 *     puede romper la página ni ejecutar nada;
 *   · la barra vive en un Shadow DOM: los estilos de la página no la tocan, ni los suyos a la página.
 *
 * Puro, sin DOM ni red: lo usan el Route Handler que sirve la página, la previa del editor y las pruebas.
 */

export type LandingBar = {
  /** Lo que se vende: «Noche Coreana». */
  title: string
  /** «Seña de $ 10.000 c/u», o null. */
  detail: string | null
  /** null: agotado o sin fechas; queda solo WhatsApp. */
  buyUrl: string | null
  whatsappUrl: string | null
  /** `#rrggbb` del evento: el botón de comprar. */
  accent: string
}

export type LandingExtras = {
  /** El píxel del bar, si esta página se mide. */
  pixel: { id: string; content: { id: string; name: string; value: number } | null } | null
  bar: LandingBar | null
  /** El link de esta página: se suma como `?desde=` a los links que van a las entradas. */
  pageSlug: string | null
  /** La previa del panel: los links de la barra abren en otra pestaña (adentro del marco no se puede comprar). */
  preview?: boolean
}

/**
 * Lo que no puede ir suelto adentro de un `<script>`: lo que lo cerraría y los dos saltos de línea raros que un navegador
 * viejo no acepta en un texto.
 */
const SCRIPT_UNSAFE = new RegExp(`[<>&${String.fromCharCode(0x2028, 0x2029)}]`, 'g')

/** JSON para meter adentro de un `<script>`. */
function scriptJson(value: unknown): string {
  return JSON.stringify(value).replace(
    SCRIPT_UNSAFE,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
  )
}

const PIXEL_ID = /^\d{10,20}$/

/** La página ya trae un píxel puesto a mano: no se suma otro, que contaría cada visita dos veces. */
export function hasOwnPixel(html: string): boolean {
  return /connect\.facebook\.net|\bfbq\s*\(/i.test(html)
}

export function pixelScript(pixel: NonNullable<LandingExtras['pixel']>): string {
  if (!PIXEL_ID.test(pixel.id)) return ''
  const view = pixel.content
    ? `fbq('track','ViewContent',${scriptJson({
        content_ids: [pixel.content.id],
        content_name: pixel.content.name,
        content_type: 'product',
        value: pixel.content.value,
        currency: 'ARS',
      })});`
    : ''
  return `<script>!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');fbq('init','${pixel.id}');fbq('track','PageView');${view}</script>`
}

/**
 * Los parámetros del link por el que llegó la persona a la página que se le pasan a la cartelera: si entró por un anuncio, la
 * compra tiene que saber de qué anuncio vino (Marketing › Píxel), y la página es solo un paso en el medio.
 */
const FORWARDED_PARAMS = [
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_content',
  'utm_term',
  'fbclid',
  'gclid',
]

/** `fw(link)`: el link con los parámetros del anuncio que trajo a la persona, si todavía no los tiene. Para adentro de un script. */
const FORWARD_FN = `var fw=function(u){try{var x=new URL(u,location.href),h=new URL(location.href).searchParams,K=${scriptJson(FORWARDED_PARAMS)};for(var i=0;i<K.length;i++){var v=h.get(K[i]);if(v&&!x.searchParams.has(K[i]))x.searchParams.set(K[i],v)}return x.href}catch(_){return u}};`

/**
 * Al tocar un link que va a las entradas, le pone `?desde=<esta página>`, aunque traiga otro: si la página se duplicó o le cambiaron
 * el link, el botón pegado todavía dice la de antes. Al tocarlo y no al cargar: así vale también para los botones que la página
 * arma después con JavaScript. Y le pasa los parámetros del anuncio por el que se llegó a la página.
 */
export function sourceScript(pageSlug: string): string {
  return `<script>(function(){var s=${scriptJson(pageSlug)};${FORWARD_FN}document.addEventListener('click',function(e){try{var a=e.target&&e.target.closest?e.target.closest('a[href]'):null;if(!a)return;var u=new URL(a.href,location.href);if(u.pathname.indexOf('/entradas/')!==0)return;if(u.searchParams.get('desde')!==s)u.searchParams.set('desde',s);var n=fw(u.href);if(n!==a.href)a.href=n}catch(_){}},true)})()</script>`
}

/**
 * `:host{all:initial}` no alcanza: una página con `*{letter-spacing:4px!important}` le gana y lo hereda todo. Por eso `.b` dice
 * cada cosa que se hereda.
 */
const BAR_CSS = `:host{all:initial}
.b{position:fixed;left:0;right:0;bottom:0;z-index:2147483000;display:flex;justify-content:center;padding:.625rem .625rem calc(.625rem + env(safe-area-inset-bottom,0px));pointer-events:none;font:400 1rem/1.3 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;letter-spacing:normal;word-spacing:normal;text-transform:none;text-align:left;text-shadow:none;white-space:normal;direction:ltr}
.c{pointer-events:auto;display:flex;flex-wrap:wrap;align-items:center;gap:.5rem .875rem;width:100%;max-width:44rem;box-sizing:border-box;padding:.625rem .625rem .625rem 1rem;border-radius:1.125rem;background:#fff;color:#1c1b19;box-shadow:0 1px 2px rgba(0,0,0,.12),0 12px 32px -8px rgba(0,0,0,.38)}
.t{flex:1 1 9rem;min-width:0;line-height:1.25}
.t b{display:block;font-size:.9375rem;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.t span{display:block;margin-top:.0625rem;font-size:.8125rem;color:#5d5a53}
.a{display:flex;gap:.5rem;flex:0 1 auto}
a{display:inline-flex;align-items:center;justify-content:center;gap:.4rem;box-sizing:border-box;min-height:3rem;padding:0 1.125rem;border-radius:.875rem;font-size:.9375rem;font-weight:700;text-decoration:none;white-space:nowrap;-webkit-tap-highlight-color:transparent}
a:active{transform:scale(.98)}
a:focus-visible{outline:3px solid #1c1b19;outline-offset:2px}
.p{background:var(--k);color:var(--i)}
.w{border:1.5px solid #cfcac0;color:#1c1b19;background:#fff}
svg{width:1.125rem;height:1.125rem;flex:none}
@media (max-width:30rem){.c{padding:.625rem}.t{flex-basis:100%;padding:0 .375rem;display:flex;align-items:baseline;justify-content:space-between;gap:.75rem}.t span{margin:0;text-align:right;white-space:nowrap}.a{flex:1 1 100%}.a a{flex:1 1 0;padding:0 .75rem}}
@media (prefers-reduced-motion:no-preference){.c{animation:u .35s cubic-bezier(.2,.8,.2,1) both}@keyframes u{from{transform:translateY(1.5rem);opacity:0}}}`

/** Blanco o casi negro, lo que más se lea arriba del color del evento. */
export function inkOn(hex: string): '#ffffff' | '#1c1b19' {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex)
  if (!match) return '#ffffff'
  const channel = (value: string | undefined) => {
    const c = Number.parseInt(value ?? '0', 16) / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  const light = 0.2126 * channel(match[1]) + 0.7152 * channel(match[2]) + 0.0722 * channel(match[3])
  // Contraste con blanco contra contraste con la tinta (#1c1b19 ≈ 0,011).
  return 1.05 / (light + 0.05) >= (light + 0.05) / (0.011 + 0.05) ? '#ffffff' : '#1c1b19'
}

export function barScript(bar: LandingBar, preview = false): string {
  const data = {
    css: BAR_CSS,
    title: bar.title,
    detail: bar.detail,
    buy: bar.buyUrl,
    wa: bar.whatsappUrl,
    accent: /^#[0-9a-f]{6}$/i.test(bar.accent) ? bar.accent : '#c0573e',
    ink: inkOn(bar.accent),
    preview,
  }
  return `<script>(function(){try{${FORWARD_FN}var d=${scriptJson(data)};var go=function(){if(document.getElementById('hub-compra'))return;var h=document.createElement('div');h.id='hub-compra';var r=h.attachShadow({mode:'open'});var el=function(n,c,t){var x=document.createElement(n);if(c)x.className=c;if(t)x.textContent=t;return x};var st=el('style');st.textContent=d.css;r.appendChild(st);var b=el('div','b'),c=el('div','c');c.setAttribute('role','region');c.setAttribute('aria-label','Reservar '+d.title);c.style.setProperty('--k',d.accent);c.style.setProperty('--i',d.ink);var t=el('div','t');t.appendChild(el('b','',d.title));if(d.detail)t.appendChild(el('span','',d.detail));c.appendChild(t);var a=el('div','a');var pc=window.matchMedia&&matchMedia('(hover:hover)').matches;var link=function(u,k,l,out){var x=el('a',k,l);x.href=u;if(d.preview||out&&pc){x.target='_blank';x.rel='noopener'}a.appendChild(x)};if(d.wa)link(d.wa,d.buy?'w':'p',d.buy?'WhatsApp':'Reservar por WhatsApp',true);if(d.buy)link(fw(d.buy),'p','Comprar',false);c.appendChild(a);b.appendChild(c);r.appendChild(b);document.body.appendChild(h);var pad=function(){document.body.style.paddingBottom=(b.offsetHeight+8)+'px'};pad();window.addEventListener('resize',pad)};if(document.body)go();else document.addEventListener('DOMContentLoaded',go)}catch(_){}})()</script>`
}

/** El índice de la primera aparición de una etiqueta que no esté adentro de un comentario ni de un `<script>`. */
function tagIndex(html: string, tag: RegExp, from = 0): number {
  const skip = /<!--[\s\S]*?-->|<script\b[\s\S]*?<\/script\s*>|<style\b[\s\S]*?<\/style\s*>/gi
  skip.lastIndex = from
  const finder = new RegExp(tag.source, 'gi')
  finder.lastIndex = from
  let hole = skip.exec(html)
  for (let match = finder.exec(html); match; match = finder.exec(html)) {
    while (hole && hole.index + hole[0].length <= match.index) hole = skip.exec(html)
    if (!hole || match.index < hole.index) return match.index
    finder.lastIndex = hole.index + hole[0].length
  }
  return -1
}

/** Adentro del `<head>`, al final; sin `<head>`, antes del `<body>`; y si es un pedazo suelto, después del doctype. */
function insertInHead(html: string, block: string): string {
  for (const tag of [/<\/head\s*>/, /<body[\s>]/]) {
    const at = tagIndex(html, tag)
    if (at >= 0) return html.slice(0, at) + block + html.slice(at)
  }
  const doctype = /^\s*(?:<!doctype[^>]*>)?/i.exec(html)?.[0].length ?? 0
  return html.slice(0, doctype) + block + html.slice(doctype)
}

/** Al final del `<body>`. El último `</body>`: el primero puede estar adentro de un texto de la página. */
function insertAtEnd(html: string, block: string): string {
  let at = -1
  for (
    let next = tagIndex(html, /<\/body\s*>/);
    next >= 0;
    next = tagIndex(html, /<\/body\s*>/, next + 7)
  ) {
    at = next
  }
  return at >= 0 ? html.slice(0, at) + block + html.slice(at) : html + block
}

export function decorateLanding(html: string, extras: LandingExtras): string {
  const head = extras.pixel && !hasOwnPixel(html) ? pixelScript(extras.pixel) : ''
  // Solo si hay algo que marcar: la barra ya trae su `desde`, y una página sin links a las entradas no lo necesita.
  const source = extras.pageSlug && /\/entradas\//.test(html) ? sourceScript(extras.pageSlug) : ''
  const bar =
    extras.bar && (extras.bar.buyUrl || extras.bar.whatsappUrl)
      ? barScript(extras.bar, extras.preview)
      : ''
  let out = html
  if (head) out = insertInHead(out, head)
  if (source || bar) out = insertAtEnd(out, source + bar)
  return out
}
