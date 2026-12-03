import type { CSSProperties, ReactNode } from 'react'
import type { BranchScene } from '@/lib/menu/carta-branch'
import { cn } from '@/lib/utils'

/**
 * El paisaje de la tarjeta de una sucursal en el selector: las sierras para el Cerro, el barrio con su
 * estación para las demás. Todo en el color de la sucursal, más claro lo de lejos y más oscuro lo de cerca
 * (`.carta-sky` en `carta.css`). De noche sale la luna y se prenden las ventanas; de día hay sol.
 */

function Layer({ n, children }: { n: number; children: ReactNode }) {
  return (
    <g className="art-part" data-enter="rise" style={{ '--p': n } as CSSProperties}>
      {children}
    </g>
  )
}

function Lit({ n, children }: { n: number; children: ReactNode }) {
  return (
    <g className="art-part" data-enter="pop" style={{ '--p': n } as CSSProperties}>
      {children}
    </g>
  )
}

const CREAM = 'oklch(0.975 0.018 88)'

function Cypress({ x, y, tall }: { x: number; y: number; tall: number }) {
  return (
    <path
      d={`M${x} ${y - tall}c${tall * 0.24} ${tall * 0.36} ${tall * 0.26} ${tall} 0 ${tall}s${-tall * 0.24} ${-tall * 0.64} 0 ${-tall}Z`}
      fill="var(--near)"
    />
  )
}

function Hills() {
  return (
    <>
      <Layer n={1}>
        <path
          d="M-240 210c50-30 90-40 130-22 40 16 70 26 110 18 34-44 68-72 102-60 30 11 44 46 74 42 38-5 60-74 104-70 36 3 58 40 80 62 40 26 80 10 120-14s80-20 120 4v130h-840Z"
          fill="var(--far)"
        />
      </Layer>
      <Layer n={3}>
        <Cypress x={250} y={208} tall={34} />
        <Cypress x={264} y={206} tall={24} />
        {/* El bar, en la ladera, con la luz prendida. */}
        <path d="M196 182h34v34h-34Z" fill={CREAM} />
        <path d="M190 184l23-18 23 18Z" fill="var(--near)" />
        <path
          d="M-240 250c60-20 120-26 240-10 44-32 86-42 128-24 40 17 62 18 102-6 44-27 92-30 130-8 60 26 150 34 240 10v88h-840Z"
          fill="var(--mid)"
        />
      </Layer>
      <Layer n={5}>
        <Cypress x={48} y={262} tall={44} />
        <Cypress x={66} y={260} tall={32} />
        <Cypress x={318} y={258} tall={38} />
        <path
          d="M-240 262c80 20 160 24 240 6 60-28 120-22 176-8s124 8 184-22c70-10 160 0 240 22v40h-840Z"
          fill="var(--near)"
        />
      </Layer>
      <Lit n={10}>
        <rect x="207" y="190" width="12" height="12" rx="1.5" fill="var(--lamp-on)" />
      </Lit>
    </>
  )
}

const ARCHES = [82, 116, 220, 254]

function Town() {
  return (
    <>
      <Layer n={1}>
        <path
          d="M-240 300v-86h44v-30h38v46h40v-60h34v44h46v-24h38v0h36v-28h36v44h24v-66h38v60h92v-44h34v36h26v-60h38v60h36v-26h40v44h34v-50h44v36h40v-22h82V300Z"
          fill="var(--far)"
        />
      </Layer>
      <Layer n={3}>
        {/* La estación: el cuerpo largo con sus arcos y la torre del reloj. */}
        <path d="M144 128l36-40 36 40Z" fill="var(--near)" />
        <rect x="152" y="126" width="56" height="150" fill="var(--mid)" />
        <rect x="66" y="204" width="228" height="72" fill="var(--mid)" />
        <rect x="56" y="196" width="248" height="11" rx="3" fill="var(--near)" />
        <circle cx="180" cy="154" r="17" fill={CREAM} />
        <path
          d="M180 154v-10M180 154l8 5"
          stroke="var(--near)"
          strokeWidth={3.6}
          strokeLinecap="round"
        />
      </Layer>
      <Layer n={5}>
        <path d="M-240 270h840v30h-840Z" fill="var(--near)" />
        <path
          d="M-240 285h840"
          stroke={CREAM}
          strokeOpacity={0.3}
          strokeWidth={3}
          strokeDasharray="14 9"
        />
      </Layer>
      {ARCHES.map((x, index) => (
        <Lit key={x} n={9 + index}>
          <path d={`M${x} 270v-30a12 12 0 0 1 24 0v30Z`} fill="var(--lamp-on)" />
        </Lit>
      ))}
      <Lit n={14}>
        <path d="M166 270v-36a14 14 0 0 1 28 0v36Z" fill="var(--lamp-on)" />
      </Lit>
      <Lit n={15}>
        <path
          d="M108 160h9v11h-9ZM108 180h9v11h-9ZM267 158h9v11h-9ZM267 178h9v11h-9ZM14 206h9v11h-9ZM334 212h9v11h-9Z"
          fill="var(--lamp-on)"
        />
      </Lit>
    </>
  )
}

/** Lejos del nombre y de la dirección, que van arriba a la izquierda. */
const STARS = [
  [257, 15, 1.6],
  [247, 98, 2],
  [288, 117, 1.6],
  [345, 104, 2],
  [208, 121, 1.5],
  [348, 14, 1.6],
] as const

export function BranchLandscape({
  scene,
  night,
  index,
  className,
}: {
  scene: BranchScene
  night: boolean
  /** El turno de la tarjeta: la segunda se arma un poco después que la primera. */
  index: number
  className?: string
}): React.JSX.Element {
  return (
    <span
      aria-hidden
      data-art="in"
      data-night={night ? '' : undefined}
      style={
        {
          '--i': index,
          '--art-delay': `${180 + index * 160}ms`,
          '--lamp-on': 'var(--lamp)',
        } as CSSProperties
      }
      className={cn('carta-sky overflow-hidden', className)}
    >
      {night ? (
        <svg
          viewBox="0 0 360 160"
          preserveAspectRatio="xMidYMin slice"
          className="absolute inset-x-0 top-0 h-[10rem] w-full overflow-visible"
          aria-hidden="true"
        >
          {STARS.map(([cx, cy, r], star) => (
            <circle
              key={cx}
              className="carta-star"
              style={{ '--p': star } as CSSProperties}
              cx={cx}
              cy={cy}
              r={r}
              fill={CREAM}
            />
          ))}
        </svg>
      ) : null}

      <svg
        viewBox="0 0 100 100"
        className="carta-orb absolute right-5 top-5 size-[4.25rem]"
        aria-hidden="true"
      >
        {night ? (
          <>
            <circle cx="50" cy="50" r="44" fill={CREAM} fillOpacity={0.12} />
            <path d="M62 18a34 34 0 1 0 20 46A28 28 0 0 1 62 18Z" fill={CREAM} />
          </>
        ) : (
          <>
            <circle cx="50" cy="50" r="46" fill="oklch(0.855 0.13 88)" fillOpacity={0.22} />
            <circle cx="50" cy="50" r="32" fill="oklch(0.855 0.13 88)" />
          </>
        )}
      </svg>

      {/* Mide siempre lo mismo respecto del alto de la tarjeta, así nunca llega al texto de arriba; a los
          costados está dibujado de más y se asoma lo que haga falta según el ancho. */}
      <svg
        viewBox="0 88 360 212"
        preserveAspectRatio="xMidYMax meet"
        className="absolute inset-x-0 bottom-0 h-[60%] w-full overflow-visible"
        aria-hidden="true"
      >
        {scene === 'hills' ? <Hills /> : <Town />}
      </svg>
    </span>
  )
}
