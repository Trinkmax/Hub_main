import { svg } from './dom'

/** Los de lucide que usan las tarjetas (ISC), copiados: importarlos traería React. */
const PATHS = {
  arrowRight: ['M5 12h14', 'm12 5 7 7-7 7'],
  arrowUpRight: ['M7 7h10v10', 'M7 17 17 7'],
  chevronDown: ['m6 9 6 6 6-6'],
  copy: [
    'M10 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2z',
    'M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2',
  ],
  message: [
    'M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719',
  ],
  undo: ['M9 14 4 9l5-5', 'M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11'],
  refresh: ['M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8', 'M21 3v5h-5'],
  loader: [
    'M12 2v4',
    'm16.2 7.8 2.9-2.9',
    'M18 12h4',
    'm16.2 16.2 2.9 2.9',
    'M12 18v4',
    'm4.9 19.1 2.9-2.9',
    'M2 12h4',
    'm4.9 4.9 2.9 2.9',
  ],
} as const

export type IconName = keyof typeof PATHS

export function icon(name: IconName, className = ''): SVGElement {
  return svg(
    'svg',
    { viewBox: '0 0 24 24', class: `icon ${className}`.trim(), 'aria-hidden': 'true' },
    ...PATHS[name].map((d) => svg('path', { d })),
  )
}
