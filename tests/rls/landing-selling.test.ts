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
const PIXEL = '1234567890123456'

/**
 * Páginas que venden y el píxel de Meta (20261204140200).
 *
 * 1. Una página solo se enlaza con algo de su propio bar, y lo enlaza quien maneja las páginas.
 * 2. El píxel y su token los escribe el server: el dueño los ve (menos el token), nadie los cambia desde la API, y otro bar y
 *    `anon` no ven nada.
 * 3. Una venta solo puede venir de una página de su bar, y borrar lo que se vende o la página no borra lo demás.
 */
describeIfRls('RLS — páginas que venden y píxel', () => {
  let service: SupabaseClient
  let ownerA: UserClient
  let cashierA: UserClient
  let ownerB: UserClient
  let tenantA: { id: string; slug: string }
  let tenantB: { id: string; slug: string }
  let experienceA: string
  let experienceB: string
  let pageA: string
  let pageB: string

  async function createExperience(tenantId: string): Promise<string> {
    const { data: template, error: templateError } = await service
      .from('scheduled_event_templates')
      .insert({
        tenant_id: tenantId,
        name: 'Noche Test',
        slug: uniqueSlug('sell-tpl'),
        color_hex: '#b4472f',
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
        slug: 'noche-test',
        title: 'Noche Test',
        price_cents: 3_000_000,
        deposit_cents: 1_000_000,
        published: true,
        listed: false,
      })
      .select('id')
      .single()
    if (error || !data) throw new Error(`experience: ${error?.message}`)
    return data.id as string
  }

  async function createPage(tenantId: string): Promise<string> {
    const { data, error } = await service
      .from('landing_pages')
      .insert({
        tenant_id: tenantId,
        slug: uniqueSlug('sell-page'),
        title: 'Noche Test',
        html: '<!doctype html><p>Hola</p>',
        published: true,
      })
      .select('id')
      .single()
    if (error || !data) throw new Error(`page: ${error?.message}`)
    return data.id as string
  }

  beforeAll(async () => {
    service = getServiceClient()
    ownerA = await createUserClient({ email: uniqueEmail('sell-owner-a') })
    cashierA = await createUserClient({ email: uniqueEmail('sell-cashier-a') })
    ownerB = await createUserClient({ email: uniqueEmail('sell-owner-b') })
    tenantA = await createTenant({
      name: 'Bar Vende A',
      slug: uniqueSlug('sell-a'),
      ownerId: ownerA.userId,
    })
    tenantB = await createTenant({
      name: 'Bar Vende B',
      slug: uniqueSlug('sell-b'),
      ownerId: ownerB.userId,
    })
    const { error } = await service
      .from('memberships')
      .insert({ tenant_id: tenantA.id, user_id: cashierA.userId, role: 'cashier' })
    if (error) throw new Error(`membership: ${error.message}`)
    experienceA = await createExperience(tenantA.id)
    experienceB = await createExperience(tenantB.id)
    pageA = await createPage(tenantA.id)
    pageB = await createPage(tenantB.id)
  }, HOOK_TIMEOUT)

  afterAll(async () => {
    const ids = [tenantA?.id, tenantB?.id].filter(Boolean)
    if (service && ids.length > 0) await service.from('tenants').delete().in('id', ids)
    for (const user of [ownerA, cashierA, ownerB]) if (user) await deleteUser(user.userId)
  }, HOOK_TIMEOUT)

  it(
    'el dueño enlaza su página con algo suyo; con algo de otro bar, la base no deja',
    async () => {
      const own = await ownerA.client
        .from('landing_pages')
        .update({ experience_id: experienceA, buy_bar: 'buy_whatsapp' })
        .eq('id', pageA)
        .select('experience_id, buy_bar, meta_pixel')
        .single()
      expect(own.error).toBeNull()
      expect(own.data).toEqual({
        experience_id: experienceA,
        buy_bar: 'buy_whatsapp',
        meta_pixel: true,
      })
      const foreign = await ownerA.client
        .from('landing_pages')
        .update({ experience_id: experienceB })
        .eq('id', pageA)
        .select('id')
      expect(foreign.error?.code).toBe('23503')
      const bogus = await ownerA.client
        .from('landing_pages')
        .update({ buy_bar: 'cualquiera' })
        .eq('id', pageA)
        .select('id')
      expect(bogus.error?.code).toBe('23514')
    },
    TEST_TIMEOUT,
  )

  it(
    'quien no maneja las páginas no las puede poner a vender, ni las de otro bar',
    async () => {
      const cashier = await cashierA.client
        .from('landing_pages')
        .update({ buy_bar: 'off' })
        .eq('id', pageA)
        .select('id')
      expect(cashier.data ?? []).toHaveLength(0)
      const other = await ownerA.client
        .from('landing_pages')
        .update({ buy_bar: 'buy' })
        .eq('id', pageB)
        .select('id')
      expect(other.data ?? []).toHaveLength(0)
    },
    TEST_TIMEOUT,
  )

  it(
    'el píxel lo escribe el server; el dueño lo ve sin el token y nadie más ve nada',
    async () => {
      const saved = await service.from('ticketing_settings').upsert(
        {
          tenant_id: tenantA.id,
          meta_pixel_id: PIXEL,
          meta_capi_token_enc: 'cifrado',
          meta_capi_connected_at: new Date().toISOString(),
        },
        { onConflict: 'tenant_id' },
      )
      expect(saved.error).toBeNull()

      const read = await ownerA.client
        .from('ticketing_settings')
        .select('meta_pixel_id, meta_capi_connected_at, meta_capi_ok_at, meta_capi_error')
        .eq('tenant_id', tenantA.id)
        .single()
      expect(read.error).toBeNull()
      expect(read.data?.meta_pixel_id).toBe(PIXEL)

      const token = await ownerA.client.from('ticketing_settings').select('meta_capi_token_enc')
      expect(token.error?.code).toBe('42501')
      const write = await ownerA.client
        .from('ticketing_settings')
        .update({ meta_pixel_id: '9999999999999999' })
        .eq('tenant_id', tenantA.id)
      expect(write.error?.code).toBe('42501')

      const other = await ownerB.client
        .from('ticketing_settings')
        .select('meta_pixel_id')
        .eq('tenant_id', tenantA.id)
      expect(other.data ?? []).toHaveLength(0)
      const anon = await getAnonClient().from('ticketing_settings').select('meta_pixel_id')
      expect(anon.data ?? []).toHaveLength(0)
    },
    TEST_TIMEOUT,
  )

  it(
    'un token nunca queda sin su píxel',
    async () => {
      const { error } = await service
        .from('ticketing_settings')
        .update({ meta_pixel_id: null })
        .eq('tenant_id', tenantA.id)
      expect(error?.code).toBe('23514')
    },
    TEST_TIMEOUT,
  )

  it(
    'borrar lo que se vende deja la página en pie, sin nada enlazado',
    async () => {
      const { error } = await service.from('event_experiences').delete().eq('id', experienceA)
      expect(error).toBeNull()
      const { data } = await service
        .from('landing_pages')
        .select('id, tenant_id, experience_id')
        .eq('id', pageA)
        .single()
      expect(data).toEqual({ id: pageA, tenant_id: tenantA.id, experience_id: null })
    },
    TEST_TIMEOUT,
  )
})
