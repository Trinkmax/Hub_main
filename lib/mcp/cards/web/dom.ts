/** Lo mínimo para dibujar sin React: una tarjeta tiene que pesar poco y aparecer enseguida. */

export type Child = Node | string | number | null | undefined | false

type Props = {
  class?: string
  /** Para volver a poner el foco donde estaba cuando se redibuja. */
  k?: string
  on?: Partial<Record<keyof HTMLElementEventMap, (event: Event) => void>>
  style?: Record<string, string>
  [attribute: string]: unknown
}

function setAttributes(node: Element, props: Props): void {
  for (const [name, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue
    if (name === 'on' || name === 'style' || name === 'k') continue
    node.setAttribute(name, value === true ? '' : String(value))
  }
  if (props.k) node.setAttribute('data-k', props.k)
}

/** Un elemento. Los textos entran siempre como texto, nunca como HTML: los escribe cualquiera. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props?: Props | null,
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (props) {
    setAttributes(node, props)
    for (const [event, listener] of Object.entries(props.on ?? {})) {
      if (listener) node.addEventListener(event, listener)
    }
    for (const [name, value] of Object.entries(props.style ?? {})) {
      node.style.setProperty(name, value)
    }
  }
  node.append(...children.filter(isShown).map(unbroken))
  return node
}

function isShown(child: Child): child is Node | string {
  return child !== null && child !== undefined && child !== false && child !== ''
}

/** «$ 266.500» y «17 %» llegan con espacio común, que es como los lee Claude: acá no se parten en dos renglones. */
function unbroken(child: Node | string): Node | string {
  if (typeof child !== 'string') return child
  return child.replace(/(\$) (?=[\d-])|(\d) (?=%)/g, (_, peso, digit) => `${peso ?? digit}\u00a0`)
}

const SVG = 'http://www.w3.org/2000/svg'

export function svg(tag: string, props: Props, ...children: Node[]): SVGElement {
  const node = document.createElementNS(SVG, tag)
  setAttributes(node, props)
  node.append(...children)
  return node
}

/** Cambia lo que se ve sin que quien usa el teclado pierda el lugar. */
export function paint(root: HTMLElement, ...children: Child[]): void {
  const active = document.activeElement
  const key = active instanceof HTMLElement ? active.dataset.k : undefined
  root.replaceChildren(...children.filter(isShown))
  if (key) root.querySelector<HTMLElement>(`[data-k="${CSS.escape(key)}"]`)?.focus()
}

/** Lo que se le dice a quien usa un lector de pantalla cuando algo cambia. */
export function announce(text: string): void {
  let live = document.getElementById('avisos')
  if (!live) {
    live = h('p', { id: 'avisos', class: 'sr', role: 'status' })
    document.body.append(live)
  }
  live.textContent = text
}

export const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches
