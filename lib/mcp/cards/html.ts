import { SCRIPT, TICKET_CSS, TODAY_CSS } from './generated'

/**
 * La página de cada tarjeta, entera: el programa y el estilo van adentro. Lo que se ve antes de que llegue el resultado
 * (el papel en blanco, la pizarra recién borrada) ya está en el HTML, así aparece antes que el programa.
 */

const GHOST_TICKET = `<section class="slip" aria-hidden="true"><div class="paper"><i class="ghost head"></i><hr>${[
  [22, 46],
  [16, 30],
  [27, 38],
  [19, 24],
]
  .map(
    ([label, value]) =>
      `<div class="ghost-row"><i class="ghost" style="width:${label}%"></i><i class="ghost" style="width:${value}%"></i></div>`,
  )
  .join(
    '',
  )}<div class="actions"><i class="ghost" style="flex:1;height:36px;border-radius:8px"></i></div></div></section>`

const GHOST_BOARD = `<section class="wall" aria-hidden="true"><div class="frame"><div class="board"><i class="ghost" style="width:44%;height:18px"></i><svg class="rule" viewBox="0 0 300 6" preserveAspectRatio="none"><path d="M1 3.6C40 1.6 82 4.9 128 3.1S214 2 252 3.8c18 .8 34 0 47-1.2"/></svg><i class="ghost" style="width:22%;height:10px"></i><i class="ghost" style="width:52%;height:42px;margin-top:8px"></i><i class="ghost" style="width:64%;height:12px;margin-top:14px"></i><i class="ghost" style="width:100%;height:13px;margin-top:16px"></i><i class="ghost" style="width:78%;height:12px;margin-top:16px"></i></div><div class="ledge"></div></div></section>`

/** La tiza: come el borde y deja huecos, como sobre una pizarra de verdad. */
const CHALK = `<svg width="0" height="0" style="position:absolute" aria-hidden="true"><filter id="tiza" x="-3%" y="-20%" width="106%" height="140%"><feTurbulence type="fractalNoise" baseFrequency=".85" numOctaves="3" seed="8" result="grano"/><feColorMatrix in="grano" type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 -8 5.4" result="huecos"/><feComposite in="SourceGraphic" in2="huecos" operator="in" result="trazo"/><feDisplacementMap in="trazo" in2="grano" scale="2.4"/></filter></svg>`

type Card = { title: string; name: 'tique' | 'hoy'; css: string; ghost: string; extra: string }

const CARDS = {
  tique: { title: 'Tique de HUB', name: 'tique', css: TICKET_CSS, ghost: GHOST_TICKET, extra: '' },
  hoy: { title: 'Hoy en el bar', name: 'hoy', css: TODAY_CSS, ghost: GHOST_BOARD, extra: CHALK },
} as const satisfies Record<string, Card>

export function cardHtml(card: keyof typeof CARDS): string {
  const { title, name, css, ghost, extra } = CARDS[card]
  return `<!DOCTYPE html>
<html lang="es-AR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<title>${title}</title>
<style>${css}</style>
</head>
<body data-card="${name}">
${extra}<main id="root">${ghost}</main>
<script type="module">${SCRIPT}</script>
</body>
</html>`
}
