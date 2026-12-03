import type { CSSProperties, ReactNode } from 'react'
import type { ArtKey } from '@/lib/menu/carta-art'

/**
 * Los dibujos de la carta, en lugar de fotos: figuras recortadas en pocas tintas, como las de un recetario.
 *
 * Cada uno vive en un cuadrado de 200 × 200 y está hecho de **piezas** (`Part`) que entran de a una: la
 * hamburguesa se arma capa por capa, la copa se llena, la taza larga vapor. Cuándo se mueven lo decide
 * `art.tsx`; cómo, `carta.css` (`.art-part`).
 *
 * Las tintas son variables que cambian con el fondo (`data-tone`): el vidrio, la loza y las líneas van en
 * crema sobre los verdes y en verde sobre los papeles. Así el mismo dibujo se lee en los cuatro fondos.
 */
const ink = {
  bun: 'var(--ink-bun)',
  bun2: 'var(--ink-bun-2)',
  gold: 'var(--ink-gold)',
  clay: 'var(--ink-clay)',
  leaf: 'var(--ink-leaf)',
  bark: 'var(--ink-bark)',
  cream: 'var(--ink-cream)',
  wine: 'var(--ink-wine)',
  rose: 'var(--ink-rose)',
  straw: 'var(--ink-straw)',
  line: 'var(--ink-line)',
  china: 'var(--ink-china)',
  china2: 'var(--ink-china-2)',
  ground: 'var(--tone-bg)',
} as const

/** Cómo entra una pieza: cae, sube, aparece de golpe, se llena desde abajo o crece desde su pie. */
type Enter = 'drop' | 'rise' | 'pop' | 'fill'

function Part({
  n,
  enter = 'drop',
  children,
}: {
  /** El turno en el que entra. */
  n: number
  enter?: Enter
  children: ReactNode
}) {
  return (
    <g className="art-part" data-enter={enter} style={{ '--p': n } as CSSProperties}>
      {children}
    </g>
  )
}

/** El borde ondeado de una hoja de lechuga: `waves` ondas de derecha a izquierda. */
const scallops = (waves: number, width: number, depth: number) =>
  `a${width / 2} ${depth} 0 0 1 ${-width} 0`.repeat(waves)

function Citrus({
  cx,
  cy,
  r,
  rind = ink.gold,
}: {
  cx: number
  cy: number
  r: number
  rind?: string
}) {
  const cut = r * 0.72
  return (
    <>
      <circle cx={cx} cy={cy} r={r} fill={rind} />
      <circle cx={cx} cy={cy} r={r * 0.84} fill={ink.cream} />
      <circle cx={cx} cy={cy} r={cut} fill={rind} />
      {[0, 45, 90, 135].map((angle) => (
        <line
          key={angle}
          x1={cx - cut}
          x2={cx + cut}
          y1={cy}
          y2={cy}
          stroke={ink.cream}
          strokeWidth={r * 0.1}
          transform={`rotate(${angle + 12} ${cx} ${cy})`}
        />
      ))}
    </>
  )
}

function Olive({ cx, cy, r = 11 }: { cx: number; cy: number; r?: number }) {
  return (
    <>
      <circle cx={cx} cy={cy} r={r} fill={ink.leaf} />
      <circle cx={cx + r * 0.28} cy={cy - r * 0.1} r={r * 0.36} fill={ink.clay} />
    </>
  )
}

/** Una hoja de albahaca con su nervadura. */
function Leaf({ x, y, size, turn = 0 }: { x: number; y: number; size: number; turn?: number }) {
  return (
    <g transform={`translate(${x} ${y}) rotate(${turn}) scale(${size / 40})`}>
      <path d="M0 0C6-16 24-20 40-12 34 6 16 14 0 0Z" fill={ink.leaf} />
      <path
        d="M5-1C14-5 22-8 31-9"
        fill="none"
        stroke={ink.cream}
        strokeOpacity={0.45}
        strokeWidth={2.4}
        strokeLinecap="round"
      />
    </g>
  )
}

function Cube({ x, y, size, turn }: { x: number; y: number; size: number; turn: number }) {
  return (
    <rect
      x={x}
      y={y}
      width={size}
      height={size}
      rx={size * 0.2}
      fill={ink.cream}
      fillOpacity={0.62}
      transform={`rotate(${turn} ${x + size / 2} ${y + size / 2})`}
    />
  )
}

function Burger() {
  return (
    <>
      <Part n={0} enter="rise">
        <path
          d="M32 151h136c3 0 5 2 5 5 0 15-13 26-29 26H56c-16 0-29-11-29-26 0-3 2-5 5-5Z"
          fill={ink.bun}
        />
      </Part>
      <Part n={1}>
        <rect x="24" y="126" width="152" height="29" rx="14.5" fill={ink.bark} />
      </Part>
      <Part n={2}>
        <path d="M26 119h148l-21 14h-30l-18 20-19-20H47Z" fill={ink.gold} />
      </Part>
      <Part n={3}>
        <rect x="32" y="107" width="136" height="14" rx="7" fill={ink.clay} />
      </Part>
      <Part n={4}>
        <path
          d={`M20 97a6 6 0 0 1 6-6h148a6 6 0 0 1 6 6v7${scallops(8, 20, 9)}Z`}
          fill={ink.leaf}
        />
      </Part>
      <Part n={5}>
        <path d="M27 92c0-40 33-68 73-68s73 28 73 68c0 2-2 4-4 4H31c-2 0-4-2-4-4Z" fill={ink.bun} />
        <path
          d="M46 74c6-17 20-29 38-33"
          fill="none"
          stroke={ink.cream}
          strokeOpacity={0.42}
          strokeWidth={6}
          strokeLinecap="round"
        />
        {[
          [92, 56, -18],
          [116, 44, 14],
          [136, 60, 32],
          [112, 72, -6],
          [148, 80, 20],
          [84, 80, 8],
        ].map(([cx = 0, cy = 0, turn = 0]) => (
          <ellipse
            key={cx}
            cx={cx}
            cy={cy}
            rx="5.4"
            ry="3.3"
            fill={ink.cream}
            transform={`rotate(${turn} ${cx} ${cy})`}
          />
        ))}
      </Part>
    </>
  )
}

function Sandwich() {
  return (
    <>
      <Part n={0} enter="rise">
        <path d="M16 148h168c0 19-14 32-33 32H49c-19 0-33-13-33-32Z" fill={ink.bun} />
      </Part>
      <Part n={1}>
        <rect x="12" y="127" width="176" height="25" rx="12.5" fill={ink.bark} />
      </Part>
      <Part n={2}>
        <path d="M18 119h164l-26 13h-22l-16 16-18-16H46Z" fill={ink.gold} />
      </Part>
      <Part n={3}>
        <rect x="24" y="107" width="152" height="14" rx="7" fill={ink.clay} />
      </Part>
      <Part n={4}>
        <path
          d={`M12 98a6 6 0 0 1 6-6h164a6 6 0 0 1 6 6v6${scallops(8, 22, 9)}Z`}
          fill={ink.leaf}
        />
      </Part>
      <Part n={5}>
        <path d="M14 92c0-27 32-46 86-46s86 19 86 46c0 2-2 4-4 4H18c-2 0-4-2-4-4Z" fill={ink.bun} />
        <path
          d="M52 78l16-18M88 74l16-20M126 76l14-18"
          fill="none"
          stroke={ink.cream}
          strokeOpacity={0.5}
          strokeWidth={6}
          strokeLinecap="round"
        />
      </Part>
      <Part n={7}>
        <rect x="97.5" y="10" width="5" height="46" rx="2.5" fill={ink.bun2} />
        <Olive cx={100} cy={24} r={12} />
      </Part>
    </>
  )
}

function Pizza() {
  return (
    <>
      <Part n={0} enter="rise">
        <path
          d="M30 52C70 28 130 28 170 52l-58 124c-5 10-19 10-24 0l-20-43c-1 7-12 7-12-1V108Z"
          fill={ink.gold}
        />
      </Part>
      <Part n={1}>
        <path
          d="M26 52C70 22 130 22 174 52"
          fill="none"
          stroke={ink.bun}
          strokeWidth={26}
          strokeLinecap="round"
        />
        <path
          d="M44 38c14-7 30-11 46-12"
          fill="none"
          stroke={ink.cream}
          strokeOpacity={0.4}
          strokeWidth={5}
          strokeLinecap="round"
        />
      </Part>
      <Part n={2} enter="pop">
        <circle cx="74" cy="82" r="16" fill={ink.clay} />
      </Part>
      <Part n={3} enter="pop">
        <circle cx="126" cy="86" r="16" fill={ink.clay} />
      </Part>
      <Part n={4} enter="pop">
        <circle cx="98" cy="128" r="15" fill={ink.clay} />
      </Part>
      <Part n={5} enter="pop">
        <Leaf x={88} y={104} size={30} turn={-14} />
        <circle cx="104" cy="68" r="7" fill="none" stroke={ink.bark} strokeWidth={5} />
        <circle cx="122" cy="116" r="6" fill="none" stroke={ink.bark} strokeWidth={5} />
      </Part>
    </>
  )
}

function Fries() {
  const sticks = [
    [46, 46, -15, ink.bun],
    [62, 26, -8, ink.gold],
    [80, 36, -3, ink.bun],
    [96, 16, 2, ink.gold],
    [113, 34, 5, ink.bun],
    [130, 24, 10, ink.gold],
    [143, 48, 17, ink.bun],
  ] as const
  return (
    <>
      {sticks.map(([x, y, turn, fill], index) => (
        <Part key={x} n={index % 2 === 0 ? 1 + index / 2 : 4 + index / 2} enter="rise">
          <rect
            x={x - 7}
            y={y}
            width="15"
            height="104"
            rx="4"
            fill={fill}
            transform={`rotate(${turn} ${x} 130)`}
          />
        </Part>
      ))}
      <Part n={0} enter="rise">
        <path
          d="M38 94c8-3 15 6 24 10 22 9 54 9 76 0 9-4 16-13 24-10l-13 82a9 9 0 0 1-9 8H60a9 9 0 0 1-9-8Z"
          fill={ink.clay}
        />
        <path
          d="M69 107l5 77h15l-3-73ZM131 107l-5 77h-15l3-73Z"
          fill={ink.cream}
          fillOpacity={0.92}
        />
      </Part>
    </>
  )
}

function Board() {
  return (
    <>
      <Part n={0} enter="rise">
        <path
          d="M84 26a14 14 0 0 1 14-14h4a14 14 0 0 1 14 14v28h42a22 22 0 0 1 22 22v82a22 22 0 0 1-22 22H42a22 22 0 0 1-22-22V76a22 22 0 0 1 22-22h42Z"
          fill={ink.bun}
        />
        <circle cx="100" cy="29" r="6.5" fill={ink.ground} />
        <path
          d="M34 92h40M34 154h26M124 168h42"
          stroke={ink.bun2}
          strokeWidth={4}
          strokeLinecap="round"
        />
      </Part>
      {[
        [54, 84],
        [78, 78],
        [102, 80],
      ].map(([cx = 0, cy = 0], index) => (
        <Part key={cx} n={1 + index} enter="pop">
          <circle cx={cx} cy={cy} r="18" fill={ink.clay} />
          <circle cx={cx - 5} cy={cy - 5} r="2.6" fill={ink.cream} fillOpacity={0.8} />
          <circle cx={cx + 6} cy={cy + 1} r="2.2" fill={ink.cream} fillOpacity={0.8} />
          <circle cx={cx - 2} cy={cy + 8} r="2.4" fill={ink.cream} fillOpacity={0.8} />
        </Part>
      ))}
      <Part n={4} enter="pop">
        <path d="M122 110l46-30v38a6 6 0 0 1-6 6h-38a6 6 0 0 1-6-6c0-4 1-6 4-8Z" fill={ink.gold} />
        <circle cx="146" cy="110" r="5" fill={ink.bun} />
        <circle cx="158" cy="98" r="3.6" fill={ink.bun} />
      </Part>
      <Part n={5} enter="pop">
        <Leaf x={36} y={142} size={46} turn={-26} />
        <Leaf x={50} y={154} size={42} turn={4} />
      </Part>
      <Part n={6} enter="pop">
        <Olive cx={112} cy={148} r={12} />
        <Olive cx={138} cy={152} r={12} />
        <Olive cx={124} cy={132} r={10} />
      </Part>
    </>
  )
}

function Pasta() {
  return (
    <>
      <Part n={1} enter="rise">
        <path d="M30 106c2-38 32-58 70-58s68 20 70 58Z" fill={ink.bun} />
        {[
          'M38 108c4-34 28-51 62-51s58 17 62 51',
          'M56 108c4-23 20-34 44-34s40 11 44 34',
          'M74 108c3-12 12-18 26-18s23 6 26 18',
        ].map((d) => (
          <path
            key={d}
            d={d}
            fill="none"
            stroke={ink.gold}
            strokeWidth={10}
            strokeLinecap="round"
          />
        ))}
      </Part>
      <Part n={3}>
        <circle cx="84" cy="54" r="17" fill={ink.clay} />
        <path
          d="M74 50c2-5 6-8 11-8"
          fill="none"
          stroke={ink.cream}
          strokeOpacity={0.5}
          strokeWidth={4}
          strokeLinecap="round"
        />
      </Part>
      <Part n={4} enter="pop">
        <Leaf x={102} y={56} size={40} turn={-30} />
        <Leaf x={104} y={60} size={36} turn={14} />
      </Part>
      <Part n={0} enter="rise">
        <path
          d="M18 102h164a5 5 0 0 1 5 5c-1 42-34 73-74 73H87c-40 0-73-31-74-73a5 5 0 0 1 5-5Z"
          fill={ink.china}
        />
        <path
          d="M32 124c8 22 27 38 52 41"
          fill="none"
          stroke={ink.china2}
          strokeWidth={6}
          strokeLinecap="round"
        />
      </Part>
    </>
  )
}

function Plate() {
  return (
    <>
      <Part n={0} enter="pop">
        <circle cx="100" cy="104" r="66" fill={ink.china} />
        <circle cx="100" cy="104" r="48" fill={ink.china2} />
      </Part>
      <Part n={1} enter="rise">
        <path
          d="M10 36a3 3 0 0 1 6 0v28h4V36a3 3 0 0 1 6 0v28h4V36a3 3 0 0 1 6 0v36c0 9-4 14-9 16v84a4.5 4.5 0 0 1-9 0V88c-5-2-8-7-8-16Z"
          fill={ink.line}
        />
      </Part>
      <Part n={1} enter="rise">
        <path
          d="M186 36c0-3-3-4-5-2-11 11-16 36-15 66a4 4 0 0 0 4 4h7v68a4.5 4.5 0 0 0 9 0Z"
          fill={ink.line}
        />
      </Part>
      <Part n={3} enter="pop">
        <path
          d="M70 108c0-20 16-32 34-30 20 2 30 16 26 32s-18 22-34 20-26-8-26-22Z"
          fill={ink.bun}
        />
        <path
          d="M84 100l10-9M94 112l18-16M106 118l10-9"
          stroke={ink.bark}
          strokeOpacity={0.75}
          strokeWidth={5}
          strokeLinecap="round"
        />
      </Part>
      <Part n={4} enter="pop">
        <Leaf x={112} y={84} size={34} turn={-34} />
        <Leaf x={116} y={86} size={30} turn={8} />
      </Part>
      <Part n={5} enter="pop">
        <circle cx="76" cy="130" r="8" fill={ink.clay} />
        <circle cx="92" cy="138" r="7" fill={ink.clay} />
      </Part>
    </>
  )
}

function Cocktail() {
  return (
    <>
      <Part n={0} enter="rise">
        <rect x="96" y="112" width="8" height="62" fill={ink.line} />
        <rect x="60" y="170" width="80" height="10" rx="5" fill={ink.line} />
      </Part>
      <Part n={0} enter="rise">
        <path d="M24 42h152l-70 76a8 8 0 0 1-12 0Z" fill={ink.line} fillOpacity={0.22} />
      </Part>
      <Part n={2} enter="fill">
        <path d="M45 60h110l-50 54a7 7 0 0 1-10 0Z" fill={ink.clay} />
        <path d="M45 60h110l-12 13H57Z" fill={ink.gold} />
      </Part>
      <Part n={1} enter="rise">
        <path
          d="M24 42h152l-70 76a8 8 0 0 1-12 0Z"
          fill="none"
          stroke={ink.line}
          strokeWidth={7}
          strokeLinejoin="round"
        />
      </Part>
      <Part n={4}>
        <Citrus cx={154} cy={42} r={30} />
      </Part>
      <Part n={5}>
        <path d="M54 18l54 60" stroke={ink.bun2} strokeWidth={5} strokeLinecap="round" />
        <Olive cx={84} cy={51} r={12} />
        <Olive cx={100} cy={69} r={12} />
      </Part>
    </>
  )
}

function Highball() {
  return (
    <>
      <Part n={0} enter="rise">
        <path
          d="M52 46h96l-10 126a10 10 0 0 1-10 9H72a10 10 0 0 1-10-9Z"
          fill={ink.line}
          fillOpacity={0.24}
        />
      </Part>
      <Part n={3}>
        <path d="M134 8l-26 104" stroke={ink.clay} strokeWidth={9} strokeLinecap="round" />
      </Part>
      <Part n={1} enter="fill">
        <path d="M55 78h90l-8 93a7 7 0 0 1-7 6H70a7 7 0 0 1-7-6Z" fill={ink.gold} />
      </Part>
      <Part n={2}>
        <Cube x={68} y={84} size={30} turn={-14} />
      </Part>
      <Part n={3}>
        <Cube x={100} y={98} size={30} turn={16} />
      </Part>
      <Part n={4}>
        <Cube x={74} y={122} size={28} turn={8} />
      </Part>
      <Part n={2} enter="rise">
        <path
          d="M52 46h96l-10 126a10 10 0 0 1-10 9H72a10 10 0 0 1-10-9Z"
          fill="none"
          stroke={ink.line}
          strokeWidth={6}
          strokeLinejoin="round"
        />
      </Part>
      <Part n={5}>
        <Citrus cx={56} cy={48} r={30} rind={ink.leaf} />
      </Part>
      <Part n={6} enter="pop">
        <Leaf x={96} y={50} size={38} turn={-38} />
        <Leaf x={98} y={54} size={34} turn={4} />
      </Part>
    </>
  )
}

function Beer() {
  return (
    <>
      <Part n={0} enter="rise">
        <path
          d="M138 88h16c14 0 22 9 22 22v22c0 13-8 22-22 22h-18"
          fill="none"
          stroke={ink.line}
          strokeWidth={13}
          strokeLinecap="round"
        />
        <path
          d="M34 62h108v106a13 13 0 0 1-13 13H47a13 13 0 0 1-13-13Z"
          fill={ink.line}
          fillOpacity={0.24}
        />
      </Part>
      <Part n={1} enter="fill">
        <path d="M34 72h108v96a13 13 0 0 1-13 13H47a13 13 0 0 1-13-13Z" fill={ink.gold} />
        <path
          d="M58 98v58M88 98v58M118 98v58"
          stroke={ink.bun}
          strokeWidth={9}
          strokeLinecap="round"
        />
      </Part>
      <Part n={4} enter="pop">
        <path
          d="M26 62c0-13 10-22 22-22 4-13 15-20 28-20 12 0 22 6 27 16 5-4 11-5 17-5 16 0 29 12 29 28 0 12-8 20-18 20H60v18a10 10 0 0 1-20 0V80c-8-1-14-9-14-18Z"
          fill={ink.cream}
        />
      </Part>
    </>
  )
}

function Bottle() {
  return (
    <>
      <Part n={0} enter="rise">
        <path
          d="M58 38h30c1 18 24 20 24 44v86a13 13 0 0 1-13 13H47a13 13 0 0 1-13-13V82c0-24 23-26 24-44Z"
          fill={ink.leaf}
        />
        <path
          d="M48 92c0-8 5-13 11-18"
          fill="none"
          stroke={ink.cream}
          strokeOpacity={0.5}
          strokeWidth={5}
          strokeLinecap="round"
        />
      </Part>
      <Part n={1}>
        <rect x="55" y="12" width="36" height="30" rx="6" fill={ink.clay} />
      </Part>
      <Part n={2} enter="pop">
        <rect x="34" y="102" width="78" height="50" fill={ink.cream} />
        <circle cx="73" cy="119" r="9" fill={ink.gold} />
        <path d="M54 139h38" stroke={ink.bark} strokeWidth={5} strokeLinecap="round" />
      </Part>
      <Part n={3} enter="rise">
        <path
          d="M104 112h80l-7 62a9 9 0 0 1-9 8h-48a9 9 0 0 1-9-8Z"
          fill={ink.line}
          fillOpacity={0.3}
        />
      </Part>
      <Part n={4} enter="fill">
        <path d="M107 138h74l-4 36a8 8 0 0 1-8 8h-50a8 8 0 0 1-8-8Z" fill={ink.bun} />
      </Part>
      <Part n={5}>
        <Cube x={116} y={124} size={28} turn={-12} />
      </Part>
      <Part n={6}>
        <Cube x={144} y={132} size={28} turn={14} />
      </Part>
    </>
  )
}

function Wine({ fill }: { fill: string }) {
  return (
    <>
      <Part n={0} enter="rise">
        <path
          d="M122 34h28v30c0 16 22 20 22 48v57a13 13 0 0 1-13 13h-46a13 13 0 0 1-13-13v-57c0-28 22-32 22-48Z"
          fill={ink.leaf}
        />
      </Part>
      <Part n={1}>
        <path d="M120 16a6 6 0 0 1 6-6h20a6 6 0 0 1 6 6v36h-32Z" fill={ink.clay} />
      </Part>
      <Part n={2} enter="pop">
        <rect x="100" y="118" width="72" height="46" fill={ink.cream} />
        <path d="M136 126l7 12h-14Z" fill={ink.gold} />
        <path d="M120 151h32" stroke={ink.bark} strokeWidth={5} strokeLinecap="round" />
      </Part>
      <Part n={3} enter="rise">
        <rect x="56" y="128" width="8" height="48" fill={ink.line} />
        <rect x="32" y="172" width="56" height="10" rx="5" fill={ink.line} />
        <path
          d="M26 58h68c7 42-5 76-34 76S19 100 26 58Z"
          fill={ink.ground}
          stroke={ink.line}
          strokeWidth={7}
          strokeLinejoin="round"
        />
      </Part>
      <Part n={5} enter="fill">
        <path d="M27 86c14-7 24 6 36 4 10-2 18-9 30-5-1 27-12 45-33 45S28 112 27 86Z" fill={fill} />
      </Part>
      <Part n={6} enter="pop">
        <path
          d="M39 98c1 9 4 15 9 19"
          fill="none"
          stroke={ink.cream}
          strokeOpacity={0.55}
          strokeWidth={5}
          strokeLinecap="round"
        />
      </Part>
    </>
  )
}

function Flute({ turn, x }: { turn: number; x: number }) {
  return (
    <g transform={`translate(${x} 100) rotate(${turn})`}>
      <rect x="-3.5" y="30" width="7" height="50" fill={ink.line} />
      <rect x="-21" y="78" width="42" height="9" rx="4.5" fill={ink.line} />
      <path
        d="M-22-76h44l-4 88c-1 12-8 20-18 20S-17 24-18 12Z"
        fill={ink.ground}
        stroke={ink.line}
        strokeWidth={6}
        strokeLinejoin="round"
      />
      <path d="M-19-44h38l-3 56c-1 10-7 16-16 16s-15-6-16-16Z" fill={ink.gold} />
      {[
        [-6, 12, 3],
        [5, -4, 2.6],
        [-4, -20, 3.2],
        [7, -30, 2.4],
      ].map(([cx = 0, cy = 0, r = 0]) => (
        <circle key={cy} className="art-bubble" cx={cx} cy={cy} r={r} fill={ink.cream} />
      ))}
    </g>
  )
}

function Flutes() {
  return (
    <>
      <Part n={0} enter="rise">
        <Flute turn={13} x={56} />
      </Part>
      <Part n={2} enter="rise">
        <Flute turn={-13} x={144} />
      </Part>
      <Part n={5} enter="pop">
        <path
          d="M100 4v14M78 10l7 12M122 10l-7 12"
          stroke={ink.gold}
          strokeWidth={6}
          strokeLinecap="round"
        />
      </Part>
    </>
  )
}

function Coffee() {
  return (
    <>
      <Part n={5} enter="pop">
        {['M62 62c-9-11 9-18 0-31', 'M90 56c-10-13 10-22 0-38', 'M118 62c-9-11 9-18 0-31'].map(
          (d, index) => (
            <path
              key={d}
              className="art-steam"
              style={{ '--p': index } as CSSProperties}
              d={d}
              fill="none"
              stroke={ink.line}
              strokeOpacity={0.5}
              strokeWidth={7}
              strokeLinecap="round"
            />
          ),
        )}
      </Part>
      <Part n={0} enter="rise">
        <rect x="14" y="166" width="152" height="13" rx="6.5" fill={ink.china2} />
      </Part>
      <Part n={1}>
        <path
          d="M140 100h10c14 0 23 9 23 21s-9 21-23 21h-16"
          fill="none"
          stroke={ink.china}
          strokeWidth={12}
          strokeLinecap="round"
        />
        <path d="M34 88h112v24c0 33-22 54-56 54s-56-21-56-54Z" fill={ink.china} />
        <path
          d="M48 112c1 18 10 30 24 36"
          fill="none"
          stroke={ink.china2}
          strokeWidth={6}
          strokeLinecap="round"
        />
      </Part>
      <Part n={3} enter="pop">
        <ellipse cx="90" cy="88" rx="56" ry="13" fill={ink.china2} />
        <ellipse cx="90" cy="89" rx="48" ry="9.5" fill={ink.bark} />
      </Part>
      <Part n={4} enter="pop">
        <path
          d="M90 96c-12-3-22-5-22-9 0-3 5-4.5 10-4.5 5 0 9 1 12 3 3-2 7-3 12-3 5 0 10 1.5 10 4.5 0 4-10 6-22 9Z"
          fill={ink.cream}
        />
      </Part>
    </>
  )
}

function Frappe() {
  return (
    <>
      <Part n={5}>
        <path d="M132 6l-18 70" stroke={ink.clay} strokeWidth={10} strokeLinecap="round" />
      </Part>
      <Part n={0} enter="rise">
        <path d="M50 78h100l-11 95a9 9 0 0 1-9 8H70a9 9 0 0 1-9-8Z" fill={ink.bun} />
      </Part>
      <Part n={1} enter="fill">
        <path
          d="M55 120c18-10 30 8 46 4 16-3 26-14 44-6l-6 55a9 9 0 0 1-9 8H70a9 9 0 0 1-9-8Z"
          fill={ink.bark}
        />
      </Part>
      <Part n={3} enter="pop">
        <path
          d="M50 78c-6-16 6-28 20-26 2-16 16-24 30-22 14-2 28 6 30 22 14-2 26 10 20 26Z"
          fill={ink.cream}
        />
        <path
          d="M72 68c8 4 18 4 26-2M98 50c8 4 16 2 20-4"
          fill="none"
          stroke={ink.bark}
          strokeOpacity={0.7}
          strokeWidth={5}
          strokeLinecap="round"
        />
      </Part>
      <Part n={2}>
        <rect x="42" y="74" width="116" height="12" rx="6" fill={ink.line} />
      </Part>
      <Part n={6} enter="pop">
        <circle cx="90" cy="30" r="12" fill={ink.clay} />
        <path
          d="M92 20c2-8 8-12 14-13"
          fill="none"
          stroke={ink.leaf}
          strokeWidth={4}
          strokeLinecap="round"
        />
      </Part>
    </>
  )
}

function Brunch() {
  return (
    <>
      <Part n={0} enter="pop">
        <circle cx="100" cy="100" r="86" fill={ink.china2} />
      </Part>
      <Part n={1} enter="rise">
        <path
          d="M18 138c18-12 30 8 48-2s30 8 48-2 30 8 48-2"
          fill="none"
          stroke={ink.clay}
          strokeWidth={19}
          strokeLinecap="round"
        />
        <path
          d="M18 138c18-12 30 8 48-2s30 8 48-2 30 8 48-2"
          fill="none"
          stroke={ink.rose}
          strokeWidth={6}
          strokeLinecap="round"
        />
      </Part>
      <Part n={2} enter="pop">
        <path
          d="M92 26c24-6 40 4 52 18s28 18 28 40-20 28-34 36-30 14-54 10-26-18-38-30-22-26-12-44 34-24 58-30Z"
          fill={ink.cream}
        />
      </Part>
      <Part n={4} enter="pop">
        <circle cx="104" cy="78" r="29" fill={ink.gold} />
        <path
          d="M86 76c1-9 7-15 15-17"
          fill="none"
          stroke={ink.cream}
          strokeOpacity={0.75}
          strokeWidth={6}
          strokeLinecap="round"
        />
      </Part>
      <Part n={5} enter="pop">
        <Leaf x={34} y={166} size={38} turn={-30} />
        <circle cx="132" cy="166" r="11" fill={ink.clay} />
      </Part>
    </>
  )
}

function Croissant() {
  return (
    <>
      <Part n={0} enter="rise">
        <path
          d="M12 142C6 78 50 34 100 34s94 44 88 108c-2 20-26 22-33 4-9-24-29-40-55-40s-46 16-55 40c-7 18-31 16-33-4Z"
          fill={ink.bun}
        />
      </Part>
      <Part n={2} enter="pop">
        <path
          d="M72 40c8-4 18-6 28-6s20 2 28 6c9 22 8 48-4 71-15-7-33-7-48 0-12-23-13-49-4-71Z"
          fill={ink.bun2}
        />
      </Part>
      <Part n={3} enter="pop">
        <path
          d="M41 62c-7 22-2 44 15 59M159 62c7 22 2 44-15 59M18 104c2 14 9 26 23 34M182 104c-2 14-9 26-23 34"
          fill="none"
          stroke={ink.bun2}
          strokeWidth={7}
          strokeLinecap="round"
        />
      </Part>
      <Part n={4} enter="pop">
        <path
          d="M88 52c8-3 16-3 24 0M34 78c2-5 4-9 7-13M166 78c-2-5-4-9-7-13"
          fill="none"
          stroke={ink.cream}
          strokeOpacity={0.6}
          strokeWidth={6}
          strokeLinecap="round"
        />
      </Part>
    </>
  )
}

function Cake() {
  return (
    <>
      <Part n={0} enter="rise">
        <path d="M20 150h160v20a10 10 0 0 1-10 10H30a10 10 0 0 1-10-10Z" fill={ink.bark} />
      </Part>
      <Part n={1}>
        <rect x="20" y="137" width="160" height="14" fill={ink.cream} />
      </Part>
      <Part n={2}>
        <rect x="20" y="114" width="160" height="24" fill={ink.bark} />
      </Part>
      <Part n={3}>
        <path d="M20 98h160v17H20Z" fill={ink.cream} />
      </Part>
      <Part n={4}>
        <path d="M20 94 138 46c24 0 42 20 42 48Z" fill={ink.rose} />
        <path d={`M20 92h160v10${scallops(8, 20, 11)}Z`} fill={ink.rose} />
      </Part>
      <Part n={6}>
        <circle cx="134" cy="46" r="18" fill={ink.clay} />
        <path
          d="M124 40c2-5 5-7 9-8"
          fill="none"
          stroke={ink.cream}
          strokeOpacity={0.6}
          strokeWidth={4}
          strokeLinecap="round"
        />
        <path
          d="M136 30c1-10 8-17 18-19"
          fill="none"
          stroke={ink.leaf}
          strokeWidth={5}
          strokeLinecap="round"
        />
      </Part>
    </>
  )
}

function Wheat() {
  const rows = [148, 122, 96, 70]
  return (
    <>
      <Part n={0} enter="rise">
        <path d="M100 190V60" stroke={ink.bun2} strokeWidth={7} strokeLinecap="round" />
      </Part>
      {rows.map((y, index) => (
        <Part key={y} n={1 + index} enter="pop">
          <path d={`M98 ${y + 14}c-26 2-36-14-34-34 20 0 34 12 34 34Z`} fill={ink.gold} />
          <path d={`M102 ${y + 14}c26 2 36-14 34-34-20 0-34 12-34 34Z`} fill={ink.bun} />
        </Part>
      ))}
      <Part n={5} enter="pop">
        <path d="M100 66c-16-12-16-38 0-54 16 16 16 42 0 54Z" fill={ink.gold} />
      </Part>
      <Part n={7} enter="pop">
        <path d="M34 34l132 132" stroke={ink.ground} strokeWidth={26} strokeLinecap="round" />
        <path d="M34 34l132 132" stroke={ink.line} strokeWidth={11} strokeLinecap="round" />
      </Part>
    </>
  )
}

const DRAWINGS: Readonly<Record<ArtKey, () => ReactNode>> = {
  beer: Beer,
  board: Board,
  bottle: Bottle,
  brunch: Brunch,
  burger: Burger,
  cake: Cake,
  cocktail: Cocktail,
  coffee: Coffee,
  croissant: Croissant,
  flutes: Flutes,
  frappe: Frappe,
  fries: Fries,
  highball: Highball,
  pasta: Pasta,
  pizza: Pizza,
  plate: Plate,
  redWine: () => <Wine fill={ink.wine} />,
  roseWine: () => <Wine fill={ink.rose} />,
  sandwich: Sandwich,
  wheat: Wheat,
  whiteWine: () => <Wine fill={ink.straw} />,
}

/** El dibujo, quieto o en movimiento según quien lo envuelva. Es adorno: los lectores de pantalla lo saltean. */
export function Drawing({
  art,
  className,
}: {
  art: ArtKey
  className?: string
}): React.JSX.Element {
  const Shape = DRAWINGS[art]
  return (
    <svg viewBox="0 0 200 200" className={className} aria-hidden="true" focusable="false">
      <Shape />
    </svg>
  )
}
