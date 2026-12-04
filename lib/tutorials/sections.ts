/**
 * De qué parte del sistema es un tutorial: los bloques en que se ven, en este orden. Los nombres son los del menú, así
 * quien busca «cómo se hace tal cosa» mira donde ya sabe que está.
 *
 * La base guarda la clave (`tutorials.section`) y acepta cualquiera con esa forma: una nueva se suma acá, sin migración.
 */
export const TUTORIAL_SECTIONS = [
  { key: 'general', label: 'Para empezar' },
  { key: 'salon', label: 'Salón' },
  { key: 'reservas', label: 'Reservas' },
  { key: 'ventas', label: 'Ventas online' },
  { key: 'clientes', label: 'Clientes y club' },
  { key: 'mensajeria', label: 'Mensajería' },
  { key: 'carta', label: 'Carta' },
  { key: 'marketing', label: 'Marketing' },
  { key: 'numeros', label: 'Estadísticas' },
  { key: 'compras', label: 'Compras' },
  { key: 'administracion', label: 'Administración' },
  { key: 'configuracion', label: 'Configuración' },
] as const

export type TutorialSection = (typeof TUTORIAL_SECTIONS)[number]['key']

export const TUTORIAL_SECTION_KEYS = TUTORIAL_SECTIONS.map((section) => section.key) as [
  TutorialSection,
  ...TutorialSection[],
]

const LABELS: ReadonlyMap<string, string> = new Map(
  TUTORIAL_SECTIONS.map((section) => [section.key, section.label]),
)

/** Lo que llega de la base. Una clave que este código todavía no conoce cae en «Para empezar» en vez de perderse. */
export function toTutorialSection(value: unknown): TutorialSection {
  return typeof value === 'string' && LABELS.has(value) ? (value as TutorialSection) : 'general'
}

export function tutorialSectionLabel(section: TutorialSection): string {
  return LABELS.get(section) ?? 'Para empezar'
}
