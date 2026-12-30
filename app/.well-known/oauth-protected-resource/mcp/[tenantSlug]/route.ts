import type { NextRequest } from 'next/server'
import { canonicalAppUrl } from '@/lib/canonical-url'
import { getSupabaseClientEnv } from '@/lib/env'
import { CONNECTOR_SCOPES } from '@/lib/mcp/gate'
import { authorizationServer, connectorUrl, requestOrigin, slugOfConnector } from '@/lib/mcp/url'

/** Le dice a Claude dónde se entra (RFC 9728). Es igual para cualquier bar: no cuenta si existe. */

export const dynamic = 'force-dynamic'

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ tenantSlug: string }> },
): Promise<Response> {
  const { tenantSlug } = await params
  const origin = requestOrigin(request.headers, canonicalAppUrl())
  const resource = connectorUrl(origin, tenantSlug)
  if (slugOfConnector(resource, origin) === null) {
    return Response.json({ error: 'not_found' }, { status: 404 })
  }
  return Response.json(
    {
      resource,
      resource_name: 'HUB',
      authorization_servers: [authorizationServer(getSupabaseClientEnv().url)],
      bearer_methods_supported: ['header'],
      scopes_supported: [...CONNECTOR_SCOPES],
    },
    { headers: { 'cache-control': 'public, max-age=300', 'access-control-allow-origin': '*' } },
  )
}
