import { describe, expect, it } from 'vitest'
import { createBackStack } from '@/lib/menu/back-stack'

/** Un historial de mentira: los pasos, y el «atrás» que llega después (como en el navegador). */
function setup() {
  const steps: string[] = ['carta']
  const pending: Array<() => void> = []
  const timers: Array<() => void> = []
  const stack = createBackStack(
    {
      pushState: () => steps.push('hoja'),
      back: () => {
        pending.push(() => {
          steps.pop()
          stack.pop()
        })
      },
    },
    (run) => timers.push(run),
  )
  return {
    stack,
    steps,
    /** Llegan los «atrás» que se pidieron por código. */
    settle: () => {
      while (pending.length > 0) pending.shift()?.()
    },
    /** La persona toca «atrás». */
    press: () => {
      steps.pop()
      stack.pop()
    },
    expire: () => {
      while (timers.length > 0) timers.shift()?.()
    },
    dropPending: () => pending.splice(0),
  }
}

/** Una hoja como las de la carta: cerrarse por cualquier motivo suelta lo que abrió. */
function sheet(stack: ReturnType<typeof createBackStack>) {
  const state = { open: true, release: () => {} }
  state.release = stack.open({
    close: () => {
      state.open = false
      state.release()
    },
  })
  return {
    state,
    closeByButton: () => {
      state.open = false
      state.release()
    },
  }
}

describe('«atrás» con hojas abiertas', () => {
  it('una hoja: «atrás» la cierra y queda la carta', () => {
    const { stack, steps, press, settle } = setup()
    const dish = sheet(stack)
    expect(steps).toEqual(['carta', 'hoja'])
    press()
    settle()
    expect(dish.state.open).toBe(false)
    expect(steps).toEqual(['carta'])
    expect(stack.depth).toBe(0)
  })

  it('cerrarla con su botón saca el paso que había sumado', () => {
    const { stack, steps, settle } = setup()
    sheet(stack).closeByButton()
    settle()
    expect(steps).toEqual(['carta'])
  })

  it('un plato abierto desde el buscador: cerrarlo con su botón deja el buscador abierto', () => {
    const { stack, steps, settle } = setup()
    const search = sheet(stack)
    const dish = sheet(stack)
    dish.closeByButton()
    settle()
    expect(search.state.open).toBe(true)
    expect(steps).toEqual(['carta', 'hoja'])
  })

  it('y con «atrás», primero se va el plato, después el buscador, y nunca la carta', () => {
    const { stack, steps, press, settle } = setup()
    const search = sheet(stack)
    const dish = sheet(stack)
    press()
    settle()
    expect([dish.state.open, search.state.open]).toEqual([false, true])
    press()
    settle()
    expect(search.state.open).toBe(false)
    expect(steps).toEqual(['carta'])
  })

  it('si el aviso de un «atrás» propio no llega, el próximo de verdad no se pierde', () => {
    const { stack, press, expire, dropPending } = setup()
    const search = sheet(stack)
    const dish = sheet(stack)
    dish.closeByButton()
    dropPending()
    expire()
    press()
    expect(search.state.open).toBe(false)
  })

  it('abrir dos veces seguidas (React en desarrollo) deja una sola hoja y un solo paso', () => {
    const { stack, steps, settle, press } = setup()
    const first = sheet(stack)
    first.closeByButton()
    const second = sheet(stack)
    settle()
    expect(second.state.open).toBe(true)
    expect(steps).toEqual(['carta', 'hoja'])
    press()
    expect(second.state.open).toBe(false)
    expect(steps).toEqual(['carta'])
  })
})
