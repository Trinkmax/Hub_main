import { describe, expect, it } from 'vitest'
import { openTableRemovalMessage } from '@/lib/floor-plan/errors'

describe('una mesa con la cuenta abierta no sale del plano', () => {
  it('dice qué mesa es y qué hacer', () => {
    expect(openTableRemovalMessage('97')).toBe(
      'La mesa 97 tiene una cuenta abierta: cobrala o liberala y después sacala del plano.',
    )
  })

  it('sin número, igual se entiende', () => {
    expect(openTableRemovalMessage(null)).toBe(
      'Esa mesa tiene una cuenta abierta: cobrala o liberala y después sacala del plano.',
    )
    expect(openTableRemovalMessage('  ')).toMatch(/^Esa mesa /)
  })

  it('limpia los espacios del número', () => {
    expect(openTableRemovalMessage(' 102 ')).toMatch(/^La mesa 102 tiene/)
  })
})
