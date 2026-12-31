# CLAUDE.md — Plataforma HUB

> Este archivo es el contexto permanente del proyecto. **Léelo siempre antes de cualquier tarea.** Si algo en un prompt de fase contradice este archivo, este archivo gana.

---

## 1. Contexto

Estamos construyendo una **plataforma SaaS multi-tenant tipo CRM para bares**. El bar semilla es **HUB** (Córdoba, Argentina), pero la plataforma debe servir a cualquier bar desde el día 1.

**Problema que resuelve:** los bares no saben quién es su cliente. La plataforma captura datos de cliente al momento de cobrar, los fideliza con un sistema de puntos, gestiona eventos del calendario mensual y permite hacer marketing por WhatsApp e Instagram con difusiones y flows automáticos.

**Usuarios:**
- **Dueño (`owner`)**: configura el bar, ve estadísticas, gestiona staff, lanza difusiones.
- **Cajero (`cashier`)**: cierra mesas, carga consumo, registra clientes nuevos.
- **Mozo (`waiter`)**: registra clientes, marca check-in en eventos.

**Cliente final del bar:** carga sus datos (nombre, apellido, teléfono) escaneando un QR en la mesa o lo carga el staff manualmente.

---

## 2. Stack (cerrado, no cambiar sin autorización)

- **Next.js 16.2+** App Router, React Server Components, Server Actions.
  **Turbopack es default** en `next dev` y `next build` — no agregar
  `--turbopack` a los scripts. **No activar React Compiler** al inicio
  (queda como optimización futura).
- **React 19.2+** (incluido por Next.js 16). Hooks `useActionState`,
  `useFormStatus`, `useEffectEvent` estables.
- **TypeScript** estricto (`strict: true`, `noUncheckedIndexedAccess: true`)
- **Tailwind CSS v4.2+** + **shadcn/ui** estilo **`new-york`** (es el nuevo
  default desde la migración a v4), colores en OKLCH. Usar
  **`tw-animate-css`** — `tailwindcss-animate` está deprecado.
- **Supabase**: Postgres 15+ + Auth + Storage + Realtime + pg_cron.
  `@supabase/supabase-js` v2 (≥ 2.105) y `supabase` CLI v2 (≥ 2.98)
  como dev-dependency local.
- **Vercel** para deploy (web + API + cron jobs)
- **WhatsApp Business Platform (Cloud API)** + **Instagram Graph API** vía Meta Graph
- **react-hook-form** + **zod** para formularios y validación
- **TanStack Query** solo donde sea necesario revalidación granular en cliente; preferir RSC + Server Actions
- **sonner** para toasts (el `Toast` original de shadcn está deprecado)
- **date-fns** + `America/Argentina/Cordoba`
- **Vitest** (unit) — sin E2E automatizado en MVP, validación con smoke manual
- **npm** + **Biome** (lint+format) + **husky** (pre-commit)
- **Conventional Commits**

> Las versiones mínimas listadas son las que ya están en producción al inicio
> del proyecto. **Antes de instalar cualquier dependencia, consultá Context7**
> (sección 13) para confirmar la versión exacta vigente y revisar breaking
> changes recientes.

**Idioma:** UI en español rioplatense (`es-AR`). Moneda **ARS**. Fechas `dd/MM/yyyy HH:mm`. Plata siempre en **centavos** (`bigint`).

---

## 3. Estructura de carpetas

Desde el rediseño 2026 hay **dos workspaces por rol** bajo el mismo
`/[tenantSlug]`: `(manager)` (owner, desktop-first) y `(salon)` (staff,
mobile PWA). El `proxy.ts` redirige al workspace correcto en login y
bloquea a staff fuera de `/salon` — ver §4 punto 6.

```
/proxy.ts                          ← Next 16 (ex middleware.ts); auth + redirect-by-role
/app
  /layout.tsx                      ← root + ThemeProvider + no-flash script
  /(auth)/{login,forgot-password}
  /(manager)/[tenantSlug]          ← panel del dueño (sidebar + topbar + ⌘K + Tex)
    /page.tsx                      ← Resumen: hoy, últimos 30 días y la guía de arranque
    /reservas /operativo /eventos/programados /ventas-online   ← Reservas (pestañas)
    /clientes /club                ← Clientes (Personas · Club)
    /mensajeria                    ← WhatsApp e Instagram: bandeja, difusiones, flows, plantillas
    /menu                          ← Carta (Carta · Promos · Precios · Cocina y aclaraciones)
    /tareas                        ← Tareas: el tablero del equipo (grupos de los socios y de todos)
    /enlaces /paginas /entradas    ← Marketing
    /estadisticas /reviews         ← Estadísticas (/mis-numeros para los roles acotados)
    /tutoriales                    ← videos de cómo se usa, cada uno los de su rol (también en /salon/tutoriales)
    /claude                        ← HUB en Claude: conectarlo y confirmar lo que dejó preparado (interruptor y permiso `claude`)
    /compras /administracion       ← por interruptor (`purchasing`, `accounting`; la contabilidad, `books`)
    /configuracion                 ← Ajustes: Equipo (Miembros · Roles), Reservas, Salón, Reseñas, Apariencia
    /local/{sucursales,mesas,hoy}  ← del punto de venta (`pos`): sucursales, plano, el día cobro por cobro
  /(salon)/[tenantSlug]/salon      ← staff (bottom-tab, PWA)
    /reservas-operativo /escanear /qr-club /puerta /stock
    /mapa /mesa /mostrador /caja /tele   ← punto de venta (`pos`)
  /(platform)/admin                ← superadmin: bares e interruptores
  /mcp/[tenantSlug]                ← el conector de Claude (servidor MCP; entra con el token de la persona, nunca `service_role`)
  /oauth/consent                   ← el permiso para conectarlo (+ /.well-known/oauth-protected-resource)
  /onboarding                      ← primer login: crear el bar
  /auth/{callback,update-password} ← Supabase auth flow
  /carta/[tenantSlug]              ← carta pública única, con el club y la billetera
  /c/[token]                       ← billetera del cliente (puntos, QR)
  /capture/[linkSlug]              ← captura pública del cliente (QR genérico)
  /entradas/[tenantSlug]/…         ← cartelera y venta de entradas (…/[slug]/comprar: la compra directa de las páginas); /e/[code] es el QR de la entrada
  /v/[token] /r/[token] /l/[tenantSlug] /p/[slug] /subir/[token]
                                   ← canje, reseña, link de la bio, landings, foto del comprobante
  /m/[qrToken]                     ← QR de mesa del servicio anterior: solo redirige a la carta
  /print/{c-qr,carta,comprobante-interno,factura}
  /api
    /webhooks/{whatsapp,instagram,mercadopago,meta-verify}
    /meta/{whatsapp,instagram}     ← OAuth/Embedded Signup callbacks
    /audiences /stats /tex /wallet /reservas /senas /como-nos-fue /compras /administracion
    /cron                          ← todos validan CRON_SECRET
/components
  /ui                              ← shadcn new-york (no editar a mano)
  /shell                           ← AppShell, sidebar, pestañas de sección, dock, salon nav
  /command-palette                 ← ⌘K
  /charts /theme /tour
  /loyalty                         ← sumar puntos (una sola hoja), escáner, QR del club
  /<dominio>                       ← componentes de negocio
/lib
  /supabase   server | browser | service | middleware (helper SSR) | acting (el pedido que trae el token de Claude)
  /tenant     access (requireTenantAccess, requirePermission, requireRole) | permissions | team-roles | roles | actions | slugify
  /platform   features (interruptores por bar) | guards
  /auth       actions + recovery-cookie + schemas
  /meta       whatsapp instagram templates webhook-parser signature crypto oauth …
  /points /punch-cards /redemptions /wallet /welcome-reward        ← club
  /salon /floor-plan /tables /pos /ticketing /commissions          ← reservas, plano, punto de venta, entradas
  /promos                                                          ← promos: comanda, cuenta, carta y armador
  /broadcasts /flows /audiences /bandeja /marketing /public-links /landings
  /accounting /arca /fiscal /imports /purchasing /mercadopago      ← Administración y Compras
  /mcp                             ← HUB en Claude: las herramientas de Tex, los tiques y las tarjetas (docs/features/claude.md)
  /stats /tutorials /onboarding /tex /customers /menu /capture /visits /reviews /jobs /email /realtime /theme
  env.ts phone.ts qr.ts rate-limit.ts audit.ts ip.ts utils.ts
/supabase
  /migrations                      ← versionado, NO editar las aplicadas
  config.toml
  seed.sql                         ← idempotente, crea HUB + 40 clientes demo
/tests
  /lib                             ← unit tests (Vitest, environment: node)
  /rls                             ← integración contra Supabase local (CI separado)
  /__mocks__                       ← incluye stub de `server-only`
/types
  database.ts                      ← generado por `npm run db:types`
/docs                              ← design-system, redesign-2026, reservas, …
```

**Retirado el 18/11/2026 — no recrear.** El servicio de mesa anterior
(`/salon/{mesas,cocina,mi-turno,validar}`, `/api/{kitchen,sessions}`,
`/print/{qr,qrs}`, la carta de `/m`) lo reemplaza el punto de venta (`pos`).
Tampoco existen más `/acreditar`, `/visitas`, `/local/captura`, `/menu/tags`,
`/docs`, `/[slug]/onboarding` ni `/accept-invite`: sumar puntos es la hoja de
`components/loyalty/award-points-sheet.tsx` (se abre desde Resumen, Clientes,
la ficha y el Operativo), el QR del club es un diálogo de `/club`, las etiquetas
de la carta un diálogo de `/menu` y la guía de arranque vive en el Resumen. Las
direcciones viejas redirigen desde `lib/tenant/legacy-redirects.ts` (con
pruebas): al retirar una pantalla se suma su regla ahí.

---

## 4. LEY multi-tenant (no negociable)

Estas reglas se aplican **siempre**. Romperlas es bloqueante para mergear.

1. **Toda tabla de negocio lleva `tenant_id uuid not null references tenants(id) on delete cascade`.** Sin excepciones.
2. **Toda tabla de negocio tiene RLS habilitada** y políticas que filtran por membresía del usuario.
3. **El cliente browser nunca usa `service_role`.** Solo `anon` con sesión.
4. **`service_role` solo en**: webhooks (`/api/webhooks/*`), cron (`/api/cron/*`), y scripts admin. Siempre con `tenant_id` explícito en cada query.
5. **Cada Server Action y Route Handler valida**: usuario autenticado + membership con role suficiente para esa acción. Helpers obligatorios:
   ```ts
   const access = await requireTenantAccess(tenantSlug)
   requirePermission(access, 'reservations')   // lo que se puede delegar: un permiso (lib/tenant/permissions.ts)
   requireRole(access.role, ['owner'])         // lo que es solo del dueño
   ```
   Cada bar edita qué puede cada rol y arma los suyos (Configuración › Equipo › Roles): **no preguntar por una lista de
   roles** para decidir qué ve o hace alguien. En la base, `user_can(tenant_id, 'permiso')` y
   `my_tenants_with('permiso')`. Cómo sumar uno: `docs/features/roles-y-permisos.md`.
6. **Las URLs scopean al tenant**: `/{tenantSlug}/clientes`. El `proxy.ts` (Next 16; ex `middleware.ts`) valida sesión y redirige según rol — `owner` → `/[slug]`, staff (`cashier`/`waiter`/`kitchen`) → `/[slug]/salon`. Si el usuario no tiene membership en el slug pedido, no se sirve la página. Slugs reservados (`login`, `auth`, `capture`, `accept-invite`, `onboarding`, `api`, `m`, `print`) nunca se tratan como tenant.
7. **El JWT lleva el `tenant_id` activo** como custom claim para que las RLS puedan leerlo sin hop a la DB. Función `set_active_tenant(uuid)` que actualiza el claim.
8. **Auditoría**: toda mutación sensible (crear cliente, enviar broadcast, canjear puntos) escribe en `audit_log`.

### RLS pattern estándar

```sql
-- En toda tabla de negocio:
alter table public.<tabla> enable row level security;

create policy "<tabla>_tenant_isolation" on public.<tabla>
  for all
  using (
    tenant_id in (
      select tenant_id from public.memberships
      where user_id = auth.uid()
    )
  )
  with check (
    tenant_id in (
      select tenant_id from public.memberships
      where user_id = auth.uid()
    )
  );

-- Para escrituras restringidas por rol:
create policy "<tabla>_owner_write" on public.<tabla>
  for insert
  with check (
    tenant_id in (
      select tenant_id from public.memberships
      where user_id = auth.uid() and role = 'owner'
    )
  );
```

---

## 5. Convenciones de DB

- `snake_case`, tablas en plural.
- `id uuid primary key default gen_random_uuid()`.
- `created_at timestamptz not null default now()`, `updated_at timestamptz not null default now()` con trigger.
- Plata: `_cents bigint`.
- Strings sensibles cifrados con `pgcrypto` (tokens de Meta, etc.).
- Soft delete con `deleted_at timestamptz` solo donde haga falta (clientes, eventos cancelados). Default es delete físico.
- Migraciones viven en `supabase/migrations/` (no en `/db`). Crear nuevas con `npx supabase migration new <slug>` o `npm run db:diff -- <slug>` (diff contra schema local). **Nunca** editar migraciones ya aplicadas.
- `npm run db:types` regenera `types/database.ts` desde el schema local. Correrlo después de cada migración nueva.

### IMPORTANTE — Supabase Data API GRANTs (cambio del 30/05/2026)

A partir del **30 de mayo de 2026**, los nuevos proyectos Supabase
requieren GRANT explícito para que las tablas del schema `public` sean
accesibles vía Data API (PostgREST / `supabase-js`). Desde el
**30 de octubre de 2026** esto también aplica a proyectos existentes.

**Toda migración que cree tablas de negocio en `public` debe incluir
los GRANTs al final**:

```sql
-- después de crear la tabla y configurar RLS:
grant select, insert, update, delete on public.<tabla> to authenticated;

-- solo si necesitás acceso anónimo (ej. capture_links, capture_submissions):
grant select on public.<tabla> to anon;
grant insert on public.<tabla> to anon;
```

RLS sigue siendo la única defensa de filas. El GRANT abre el endpoint;
sin políticas RLS, el GRANT no expone datos. Antes de mergear cualquier
migración, **verificar que está el GRANT correspondiente** o las tablas
serán invisibles para `supabase-js`.

---

## 6. Convenciones de código

- **Server Components por defecto.** Marcar `"use client"` solo si hay interactividad.
- **Server Actions** para mutaciones, no Route Handlers (excepto webhooks y endpoints públicos).
- **Validación con zod** en cada borde (Server Action input, webhook payload, form).
- **Error handling**: nunca tragarse errores. Loguear con contexto (sin PII), responder al usuario con mensaje accionable.
- **Imports absolutos** desde `@/`.
- Componentes UI puros en `/components/ui` (shadcn). Componentes de dominio en `/components/<dominio>`.
- Naming: archivos `kebab-case.tsx`, componentes `PascalCase`, hooks `useCamelCase`, server actions `camelCase`.
- Sin `any`. Si hace falta, `unknown` + narrowing.
- Sin lógica de negocio en componentes — extraer a `/lib`.

---

## 7. UI/UX

- **Mobile-first**. El staff usa tablet o celular. El dashboard del owner se ve también en desktop.
- shadcn `default` theme + dark mode opcional vía `next-themes`.
- Skeletons en cualquier suspense > 200ms.
- Optimistic updates en acciones frecuentes (toggle, tag, check-in).
- Accesibilidad: keyboard nav, ARIA labels, contraste AA mínimo.
- Loading states explícitos, error states con CTA de retry.
- Confirmar acciones destructivas con `AlertDialog`.

---

## 8. Meta APIs (WhatsApp + Instagram)

- **Cada tenant conecta su propia cuenta** vía OAuth (Embedded Signup para WhatsApp).
- Tokens guardados en `channels.config` cifrados con `pgp_sym_encrypt` usando una clave en `process.env.META_TOKEN_KEY`.
- **Webhook único** por canal. Ruteo al tenant por `phone_number_id` (WhatsApp) o `ig_account_id` (Instagram).
- **Verificación de firma** obligatoria en todo webhook (`X-Hub-Signature-256`).
- **Templates de WhatsApp**: la plataforma sincroniza con Meta (crear, listar, status). No mandar mensajes fuera de ventana 24h sin template aprobado.
- **Rate limiting**: respetar tier del WABA. Cola con backoff exponencial en errores recuperables.
- **Opt-in registrado** explícitamente con timestamp e IP en `customers.opt_in_at`. No enviar marketing sin opt-in.

---

## 9. Seguridad

- Nunca loguear PII (teléfono, email, nombre completo) en cleartext. Usar hash o redactar.
- Secretos solo en `.env.local` y Vercel env. Nunca en código ni repo.
- Rate limit en `/capture/[slug]` (10 req/min por IP) y webhooks.
- CSRF: usar Server Actions (Next.js lo maneja).
- Headers: `Strict-Transport-Security`, `X-Content-Type-Options`, `Referrer-Policy: strict-origin`.
- Cookies de sesión: `httpOnly`, `secure`, `sameSite=lax`.
- Validar **todo** input con zod, incluyendo webhooks.

---

## 10. Testing

- **Unit (Vitest)** obligatorio para toda lógica de negocio: motor de puntos,
  evaluador de audiences, runtime de flows, normalización de phone, cifrado
  de tokens, parsers de webhook, lógica de reservations.
- **Tests de RLS**: SQL que simula otro tenant y verifica que NO ve datos.
  Usar `set_config('request.jwt.claims', ...)` en tests.
- **Sin E2E (Playwright) en MVP** para acelerar entrega. Cada feature se
  valida con un **smoke manual documentado en su PR** (pasos exactos +
  resultado esperado + screenshots). Los happy paths que normalmente
  serían E2E quedan listados explícitamente en cada fase para retomarlos
  cuando se agregue Playwright post-MVP.
- CI: lint + typecheck + unit tests en cada PR.

---

## 11. Definition of Done

Una tarea está terminada cuando:

1. UI accesible y mobile-friendly.
2. Migraciones generadas y aplicadas localmente.
3. RLS configurada y testeada (SQL).
4. Tipos regenerados (`types/database.ts`).
5. Zod schemas en cada borde.
6. Tests unit verdes.
7. **Smoke manual del happy path documentado en el PR** (pasos exactos
   ejecutados + resultado obtenido + screenshots o video corto si hay UI).
8. Sin errores TS, sin warnings de lint.
9. README de la feature actualizado.
10. PR con descripción completa.
11. Conventional commit.

---

## 12. NUNCA

- ❌ Usar `service_role` desde un Client Component o Server Action de browser.
- ❌ Quitar o comentar checks de tenant/role.
- ❌ Hardcodear secretos, IDs de tenant, slugs.
- ❌ Hacer queries cross-tenant sin justificación + revisión.
- ❌ Editar migraciones ya commiteadas.
- ❌ Mergear sin tests verdes.
- ❌ Enviar mensajes de WhatsApp sin opt-in + template aprobado fuera de ventana.
- ❌ Loguear PII en cleartext.
- ❌ Usar `any` o `@ts-ignore` sin comentario justificando.
- ❌ Avanzar con ambigüedad; preguntar antes.

---

## 13. Documentación: Context7 (obligatorio)

**Antes de implementar contra cualquier librería, framework o API externa,
consultá el MCP `context7` para tener documentación actualizada en lugar
de depender de tu conocimiento embebido.** Las APIs y librerías cambian
rápido; tu memoria puede estar desactualizada.

Casos donde Context7 es **obligatorio** antes de codear:
- APIs de Meta (WhatsApp Business Cloud, Instagram Graph, Webhooks,
  Embedded Signup, verificación de firma)
- Supabase (Auth, RLS patterns, Realtime, Storage, pg_cron, CLI, JS client v2)
- Next.js 15 (App Router, Server Actions, middleware, caching, route handlers,
  cookies API)
- shadcn/ui (registro de componentes, variantes, theming en v4)
- Tailwind CSS v4 (sintaxis nueva vs v3 — hay breaking changes en `@theme`,
  `@import`, configuración)
- react-hook-form + zod (resolvers, transforms, async)
- date-fns + manejo de timezones
- recharts (configuración de charts)
- dnd-kit (drag and drop)
- qrcode (generación)

Cómo usarlo:
1. Identificar la librería/tema **antes** de escribir código.
2. Pedir docs explícitamente al agente, p. ej.: "consultá context7 para
   `next.js 15 app router server actions cookies`".
3. Confirmar que la versión devuelta coincide con la del `package.json`.
4. Si Context7 contradice este `CLAUDE.md` o el prompt de fase, gana lo
   que diga la documentación actual de la librería — pero **avisame antes**
   de aplicar el cambio.

Si Context7 no está configurado o no responde, **preguntame** antes de
inventar firmas de API o configuraciones. Nunca asumir.

---

## 14. Cómo trabajar en cada tarea

1. Leer este archivo + el prompt de la fase.
2. Para cualquier librería/API que vayas a tocar: **consultar Context7** primero.
3. Si hay ambigüedad funcional o de UX, **preguntar**, no asumir.
4. Plan mode primero: proponer approach + archivos a tocar + migraciones necesarias.
5. Implementar en commits chicos (Conventional Commits).
6. Cerrar con tests unit + DoD checklist + smoke manual documentado.
7. Si descubrís un problema fuera del scope, **anotalo en `BACKLOG.md`** y seguí con la tarea.

---

## 15. Variables de entorno

```
# Supabase
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_ANON_KEY=
SUPABASE_SERVICE_ROLE_KEY=

# App
NEXT_PUBLIC_APP_URL=
NEXTAUTH_URL=

# Cifrado
META_TOKEN_KEY=                    # 32 bytes para pgp_sym_encrypt

# Meta
META_APP_ID=
META_APP_SECRET=
META_WEBHOOK_VERIFY_TOKEN=
META_GRAPH_VERSION=                # consultar Context7 al configurar — la versión cambia frecuentemente

# Vercel Cron
CRON_SECRET=                       # validar header en /api/cron/*

# Tex, el asistente de Administración (docs/features/tex.md). Sin esta clave, Tex no aparece.
ANTHROPIC_API_KEY=
```

---

## 16. Comandos comunes

Package manager: **npm** (no usar pnpm/yarn — el lockfile es `package-lock.json`).

### Dev loop

```bash
npm install
cp .env.example .env.local            # completar variables
npx supabase start                    # levanta Postgres local + Studio
npm run db:reset                      # corre migraciones + seed.sql (idempotente)
npm run dev                           # http://localhost:3000 (Turbopack default en Next 16)
```

### Calidad

```bash
npm run lint           # Biome check (lint + format check)
npm run lint:fix       # Biome con --write
npm run format         # solo format
npm run typecheck      # tsc --noEmit
npm test               # Vitest watch
npm run test:ci        # Vitest run (single pass) — lo que corre CI
```

### Correr un solo test

```bash
npx vitest run tests/lib/points-engine.test.ts        # archivo puntual
npx vitest run tests/lib/points-engine.test.ts -t "regla X"   # un caso por nombre
npx vitest tests/lib/points-engine.test.ts            # watch sobre un archivo
```

### Supabase / DB

```bash
npm run db:start / db:stop / db:reset       # ciclo local
npm run db:diff -- <slug>                   # migración a partir del diff actual
npx supabase migration new <slug>           # migración vacía
npm run db:types                            # regenera types/database.ts
npm run db:push                             # push a remote (cuidado: usar solo si sabés)
```

### Calidad en pre-commit y CI

- **Husky pre-commit** corre `npm run typecheck && npm run lint && npm run test:ci`. Si falla, el commit se aborta — no usar `--no-verify`, arreglar la causa.
- **GitHub Actions** (`.github/workflows/ci.yml`) tiene dos jobs:
  - `quality`: lint + typecheck + test:ci en Node 22.
  - `rls`: levanta Supabase local (`supabase start --exclude=studio,inbucket,vector`), exporta `SUPABASE_URL/ANON_KEY/SERVICE_ROLE_KEY` al env, y corre `npx vitest run tests/rls`. Estos tests crean tenants y usuarios reales contra el Postgres local — no se pueden mockear.
- Para reproducir el job de RLS en local: `npx supabase start`, exportar las mismas envs (mirar `npx supabase status -o json`), y `npx vitest run tests/rls`.