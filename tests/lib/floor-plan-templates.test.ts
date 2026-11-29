import { describe, expect, it } from 'vitest'
import {
  busyNote,
  sortTemplates,
  suggestTemplateName,
  templateErrorMessage,
  templateScope,
  templateSize,
} from '@/lib/floor-plan/templates-model'

describe('plantillas del plano', () => {
  it('propone un nombre con el lugar y el día', () => {
    const now = new Date('2026-11-29T03:10:00Z') // 00:10 en Córdoba
    expect(suggestTemplateName('Salón', now, 'America/Argentina/Cordoba')).toBe('Salón · 29/11')
  })

  it('dice el tamaño en palabras', () => {
    expect(templateSize(1, 4)).toBe('1 mesa · 4 lugares')
    expect(templateSize(25, 116)).toBe('25 mesas · 116 lugares')
  })

  it('dice de qué es: un sector o todo el local', () => {
    const names = { a1: 'Salón' }
    expect(templateScope({ area_id: null }, names)).toBe('Todo el local')
    expect(templateScope({ area_id: 'a1' }, names)).toBe('Salón')
    expect(templateScope({ area_id: 'otra' }, names)).toBe('Un sector que ya no está')
  })

  it('avisa qué mesas con gente quedaron donde estaban', () => {
    expect(busyNote([])).toBeNull()
    expect(busyNote(['12'])).toBe('La mesa 12 tiene gente: quedó donde estaba.')
    expect(busyNote(['12', '14', '30'])).toBe(
      'Las mesas 12, 14 y 30 tienen gente: quedaron donde estaban.',
    )
  })

  it('las guardadas primero; las automáticas aparte, la más nueva arriba', () => {
    const rows = [
      { id: 'a', kind: 'auto' as const, updated_at: '2026-11-29T01:00:00Z' },
      { id: 'b', kind: 'saved' as const, updated_at: '2026-11-28T10:00:00Z' },
      { id: 'c', kind: 'saved' as const, updated_at: '2026-11-29T02:00:00Z' },
      { id: 'd', kind: 'auto' as const, updated_at: '2026-11-29T03:00:00Z' },
    ]
    const sorted = sortTemplates(rows)
    expect(sorted.saved.map((row) => row.id)).toEqual(['c', 'b'])
    expect(sorted.auto.map((row) => row.id)).toEqual(['d', 'a'])
  })

  it('traduce los errores de la base', () => {
    expect(templateErrorMessage('owner_required')).toBe(
      'Las plantillas las usan el dueño y la caja.',
    )
    expect(templateErrorMessage('ERROR: sector_name_taken')).toContain('cambiale el nombre')
    expect(templateErrorMessage('algo raro')).toBe('No se pudo completar. Probá de nuevo.')
  })
})
