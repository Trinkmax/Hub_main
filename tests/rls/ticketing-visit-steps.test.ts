import type { SupabaseClient } from '@supabase/supabase-js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  createTenant,
  createUserClient,
  deleteUser,
  getAnonClient,
  getServiceClient,
  RLS_TESTS_ENABLED,
  uniqueEmail,
  uniqueSlug,
} from './setup'

const describeIfRls = RLS_TESTS_ENABLED ? describe : describe.skip

type UserClient = Awaited<ReturnType<typeof createUserClient>>

const HOOK_TIMEOUT = 180_000
const TEST_TIMEOUT = 60_000

/**
 * Lo que mide el píxel, contado acá (20261211154945, Marketing › Píxel).
 *
 * 1. Los pasos de las visitas los ve solo el dueño de su bar; el resto del equipo, otro bar y `anon`, nada.
 * 2. Nadie los escribe desde la API: solo el servidor (service_role, /api/entradas/paso).
 * 3. El resumen respeta lo mismo: a otro le da todo en cero y `anon` no lo puede pedir.
 * 4. Un paso solo puede apuntar a una película de su propio bar.
 */
describeIfRls('RLS — los pasos de las visitas a la cartelera', () => {
  let service: SupabaseClient
  let ownerA: UserClient
  let cashierA: UserClient
  let ownerB: UserClient
  let tenantA: { id: string; slug: string }
  let tenantB: { id: string; slug: string }
  let experienceA: string
  let experienceB: string

  async function createExperience(tenantId: string): Promise<string> {
    const { data: template, error: templateError } = await service
      .from('scheduled_event_templates')
      .insert({
        tenant_id: tenantId,
        name: 'Cine Test',
        slug: uniqueSlug('visit-tpl'),
        color_hex: '#2f4f7f',
        default_capacity: 40,
        default_meal_type: 'dinner',
        active: true,
      })
      .select('id')
      .single()
    if (templateError || !template) throw new Error(`template: ${templateError?.message}`)
    const { data, error } = await service
      .from('event_experiences')
      .insert({
        tenant_id: tenantId,
        template_id: template.id,
        slug: 'cine-test',
        title: 'Cine Test',
        price_cents: 4_500_000,
        deposit_cents: 2_000_000,
        published: true,
        listed: true,
      })
      .select('id')
      .single()
    if (error || !data) throw new Error(`experience: ${error?.message}`)
    return data.id as string
  }

  /** Un paso suelto, con todas las claves. */
  function step(
    tenantId: string,
    experienceId: string | null,
    visitId: string,
    kind: 'view' | 'content' | 'checkout',
  ) {
    return {
      tenant_id: tenantId,
      visit_id: visitId,
      step: kind,
      experience_id: experienceId,
      channel: 'meta_ads',
      campaign: 'Navidad',
      ad: 'Anuncio 1',
      mobile: true,
    }
  }

  /** Los pasos de una visita, todos con las mismas claves (en un insert de varias filas, la que falta llega null). */
  function steps(tenantId: string, experienceId: string, visitId: string) {
    return (['view', 'content', 'checkout'] as const).map((step) => ({
      tenant_id: tenantId,
      visit_id: visitId,
      step,
      experience_id: step === 'view' ? null : experienceId,
      channel: 'meta_ads',
      campaign: 'Navidad',
      ad: 'Anuncio 1',
      mobile: true,
    }))
  }

  beforeAll(async () => {
    service = getServiceClient()
    ownerA = await createUserClient({ email: uniqueEmail('visit-owner-a') })
    cashierA = await createUserClient({ email: uniqueEmail('visit-cashier-a') })
    ownerB = await createUserClient({ email: uniqueEmail('visit-owner-b') })
    tenantA = await createTenant({
      name: 'Bar Visitas A',
      slug: uniqueSlug('visit-a'),
      ownerId: ownerA.userId,
    })
    tenantB = await createTenant({
      name: 'Bar Visitas B',
      slug: uniqueSlug('visit-b'),
      ownerId: ownerB.userId,
    })
    const { error } = await service
      .from('memberships')
      .insert({ tenant_id: tenantA.id, user_id: cashierA.userId, role: 'cashier' })
    if (error) throw new Error(`membership: ${error.message}`)
    experienceA = await createExperience(tenantA.id)
    experienceB = await createExperience(tenantB.id)
    const a = await service
      .from('ticketing_visit_steps')
      .insert([
        ...steps(tenantA.id, experienceA, '0b1f2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c41'),
        ...steps(tenantA.id, experienceA, '0b1f2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c42'),
      ])
    if (a.error) throw new Error(`steps A: ${a.error.message}`)
    const b = await service
      .from('ticketing_visit_steps')
      .insert(steps(tenantB.id, experienceB, '0b1f2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c43'))
    if (b.error) throw new Error(`steps B: ${b.error.message}`)
  }, HOOK_TIMEOUT)

  afterAll(async () => {
    // Primero los bares (cascada) y después los usuarios.
    const ids = [tenantA?.id, tenantB?.id].filter(Boolean)
    if (service && ids.length > 0) await service.from('tenants').delete().in('id', ids)
    for (const user of [ownerA, cashierA, ownerB]) if (user) await deleteUser(user.userId)
  }, HOOK_TIMEOUT)

  it(
    'cada dueño ve los pasos de su bar y nadie más ve nada',
    async () => {
      const own = await ownerA.client.from('ticketing_visit_steps').select('tenant_id')
      expect(own.error).toBeNull()
      expect(own.data).toHaveLength(6)
      expect(new Set(own.data?.map((row) => row.tenant_id))).toEqual(new Set([tenantA.id]))

      const otherOwner = await ownerB.client.from('ticketing_visit_steps').select('tenant_id')
      expect(otherOwner.data).toHaveLength(3)
      expect(new Set(otherOwner.data?.map((row) => row.tenant_id))).toEqual(new Set([tenantB.id]))

      const cashier = await cashierA.client.from('ticketing_visit_steps').select('id')
      expect(cashier.data ?? []).toHaveLength(0)

      const anon = await getAnonClient().from('ticketing_visit_steps').select('id')
      expect(anon.data ?? []).toHaveLength(0)
    },
    TEST_TIMEOUT,
  )

  it(
    'nadie los escribe desde la API, ni el dueño',
    async () => {
      const row = step(tenantA.id, null, '0b1f2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c44', 'view')
      const owner = await ownerA.client.from('ticketing_visit_steps').insert(row)
      expect(owner.error?.code).toBe('42501')
      const anon = await getAnonClient().from('ticketing_visit_steps').insert(row)
      expect(anon.error?.code).toBe('42501')
      const erase = await ownerA.client
        .from('ticketing_visit_steps')
        .delete()
        .eq('tenant_id', tenantA.id)
        .select('id')
      expect(erase.data ?? []).toHaveLength(0)
      const still = await service
        .from('ticketing_visit_steps')
        .select('id', { count: 'exact', head: true })
        .eq('tenant_id', tenantA.id)
      expect(still.count).toBe(6)
    },
    TEST_TIMEOUT,
  )

  it(
    'el resumen: el dueño ve el suyo, otro lo ve en cero y anon no lo puede pedir',
    async () => {
      const args = {
        p_tenant_id: tenantA.id,
        p_from: new Date(Date.now() - 24 * 60 * 60_000).toISOString(),
        p_to: new Date(Date.now() + 60 * 60_000).toISOString(),
      }
      const own = await ownerA.client.rpc('ticketing_visit_report', args)
      expect(own.error).toBeNull()
      expect(own.data).toMatchObject({ visits: 2, content: 2, checkout: 2, mobile: 2, orders: 0 })
      expect(own.data.channels).toEqual([
        expect.objectContaining({ channel: 'meta_ads', visits: 2, checkout: 2 }),
      ])
      expect(own.data.campaigns).toEqual([
        expect.objectContaining({ campaign: 'Navidad', ad: 'Anuncio 1', visits: 2 }),
      ])
      expect(own.data.experiences).toEqual([
        expect.objectContaining({ experience_id: experienceA, content: 2, checkout: 2 }),
      ])

      const other = await ownerB.client.rpc('ticketing_visit_report', args)
      expect(other.error).toBeNull()
      expect(other.data).toMatchObject({ visits: 0, orders: 0, first_at: null, channels: [] })

      const cashier = await cashierA.client.rpc('ticketing_visit_report', args)
      expect(cashier.data).toMatchObject({ visits: 0, first_at: null })

      const anon = await getAnonClient().rpc('ticketing_visit_report', args)
      expect(anon.error).not.toBeNull()
    },
    TEST_TIMEOUT,
  )

  it(
    'un paso solo apunta a una película de su bar, y borrarla no borra el paso',
    async () => {
      const foreign = await service
        .from('ticketing_visit_steps')
        .insert(step(tenantA.id, experienceB, '0b1f2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c45', 'content'))
      expect(foreign.error?.code).toBe('23503')

      const bad = await service.from('ticketing_visit_steps').insert({
        ...step(tenantA.id, null, '0b1f2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c46', 'view'),
        channel: 'tiktok',
      })
      expect(bad.error?.code).toBe('23514')

      const removed = await service.from('event_experiences').delete().eq('id', experienceB)
      expect(removed.error).toBeNull()
      const left = await service
        .from('ticketing_visit_steps')
        .select('experience_id')
        .eq('tenant_id', tenantB.id)
      expect(left.data).toHaveLength(3)
      expect(left.data?.every((row) => row.experience_id === null)).toBe(true)
    },
    TEST_TIMEOUT,
  )
})
