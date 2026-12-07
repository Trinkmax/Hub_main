import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { BranchDays } from '@/components/purchasing/catalog/supplier-editor'

/**
 * Los días de entrega de cada sucursal en la ficha del proveedor (Tomás, 07/12/2026: «San José entrega martes y viernes en
 * el Cerro, y en Alta Córdoba martes y jueves»). La principal usa los del proveedor; las otras, los suyos o esos.
 */

const ALTA = { id: 'b-alta', name: 'Alta Córdoba', isDefault: true }
const CERRO = { id: 'b-cerro', name: 'Cerro', isDefault: false }
const BRANCHES = [CERRO, ALTA]

const textOf = (html: string) =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

function render(input: {
  viewBranchId: string | null
  own: Record<string, number[] | null>
  principalDays: number[]
}): string {
  const daysOf = (id: string) =>
    id === ALTA.id ? input.principalDays : (input.own[id] ?? input.principalDays)
  return renderToStaticMarkup(
    <BranchDays
      branches={BRANCHES}
      principalId={ALTA.id}
      viewBranchId={input.viewBranchId}
      daysOf={daysOf}
      ownOf={(id) => input.own[id] ?? null}
      onChange={() => {}}
      hintId="h"
    />,
  )
}

describe('los días de entrega por sucursal en la ficha', () => {
  it('con el Cerro elegido arriba: los del Cerro, y una línea con los de Alta Córdoba', () => {
    const text = textOf(
      render({ viewBranchId: CERRO.id, own: { [CERRO.id]: [2, 5] }, principalDays: [2, 4] }),
    )
    expect(text).toContain('Días de entrega en Cerro')
    expect(text).not.toContain('Días de entrega en Alta Córdoba')
    expect(text).toContain('Le trae martes y viernes.')
    expect(text).toContain('Usar los de Alta Córdoba')
    expect(text).toContain('En Alta Córdoba: martes y jueves.')
  })

  it('el Cerro sin días propios usa los de la principal y lo dice', () => {
    const text = textOf(render({ viewBranchId: CERRO.id, own: {}, principalDays: [2, 4] }))
    expect(text).toContain('Le trae martes y jueves. Los mismos que Alta Córdoba.')
    expect(text).not.toContain('Usar los de')
  })

  it('en «Todas»: un renglón por sucursal, la principal primero', () => {
    const html = render({ viewBranchId: null, own: { [CERRO.id]: [2, 5] }, principalDays: [2, 4] })
    const text = textOf(html)
    expect(text.indexOf('Días de entrega en Alta Córdoba')).toBeLessThan(
      text.indexOf('Días de entrega en Cerro'),
    )
    expect(text).not.toContain('En Alta Córdoba:')
  })
})
