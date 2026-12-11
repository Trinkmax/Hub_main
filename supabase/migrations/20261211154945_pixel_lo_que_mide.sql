-- ═════════════════════════════════════════════════════════════════════════════
-- Lo que mide el píxel, contado también acá (11/12/2026)
-- ═════════════════════════════════════════════════════════════════════════════
-- Pedido de Nacho Badra (11/12): el píxel de Meta en hubbar.com.ar/entradas/hub. Y de Nacho Baldovino: «integrá la info que
-- se recibe en alguna parte de Marketing».
--
-- Meta no le devuelve al bar lo que recibe su píxel: eso se ve solo en su Administrador de eventos. Así que la cartelera
-- cuenta cada paso también acá, en el mismo momento en que se lo cuenta a Meta, y Marketing › Píxel lo muestra:
--   · entró a la cartelera (PageView) → miró una función (ViewContent) → empezó a comprar (InitiateCheckout) → compró.
--   · de dónde vino cada visita: un anuncio de Meta, Instagram o Facebook, una página del bar, Google, un link directo…
--
-- Cómo queda:
--   · `ticketing_visit_steps`: cada paso de cada visita. Una visita es una pestaña hasta 30 minutos sin moverse; su id lo
--     inventa el navegador y no dice quién es nadie. Ni nombre, ni teléfono, ni IP. No se cuenta a quien tiene sesión del
--     equipo (lo mismo que el píxel).
--   · `ticket_orders.visit_*`: de dónde vino la visita que terminó en esa compra.
--   · `ticketing_visit_report(...)`: el resumen de un período, con la sesión de quien mira (la RLS decide: el dueño).
-- Los pasos los escribe solo el servidor (`/api/entradas/paso`, con service_role).
--
-- Solo agrega. No cambia ninguna fila.

-- Si en ese momento alguien está comprando, espera medio segundo y cede esta: se vuelve a correr.
set local lock_timeout = '500ms';

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. Los pasos de cada visita
-- ─────────────────────────────────────────────────────────────────────────────

create table public.ticketing_visit_steps (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  visit_id uuid not null,
  step text not null
    constraint ticketing_visit_steps_step_check check (step in ('view', 'content', 'checkout')),
  -- La película o el evento que se miró (content) o se empezó a comprar (checkout).
  experience_id uuid,
  channel text not null
    constraint ticketing_visit_steps_channel_check
    check (channel in ('meta_ads', 'meta', 'pages', 'google', 'whatsapp', 'site', 'direct', 'other')),
  campaign text constraint ticketing_visit_steps_campaign_check check (char_length(campaign) between 1 and 120),
  ad text constraint ticketing_visit_steps_ad_check check (char_length(ad) between 1 and 120),
  landing_page_id uuid,
  mobile boolean,
  created_at timestamptz not null default now(),
  constraint ticketing_visit_steps_experience_same_tenant
    foreign key (experience_id, tenant_id)
    references public.event_experiences (id, tenant_id)
    on delete set null (experience_id),
  constraint ticketing_visit_steps_landing_same_tenant
    foreign key (landing_page_id, tenant_id)
    references public.landing_pages (id, tenant_id)
    on delete set null (landing_page_id)
);

create index ticketing_visit_steps_tenant_time_idx
  on public.ticketing_visit_steps (tenant_id, created_at);
-- Para que borrar una película o una página (que deja estos en null) no recorra la tabla entera.
create index ticketing_visit_steps_experience_idx
  on public.ticketing_visit_steps (experience_id)
  where experience_id is not null;
create index ticketing_visit_steps_landing_idx
  on public.ticketing_visit_steps (landing_page_id)
  where landing_page_id is not null;

comment on table public.ticketing_visit_steps is
  'Cada paso de cada visita a las páginas de entradas: lo mismo que se le cuenta al píxel de Meta, contado también acá. Sin datos de nadie.';
comment on column public.ticketing_visit_steps.visit_id is
  'La visita: una pestaña hasta 30 minutos sin moverse. La inventa el navegador; no identifica a nadie.';
comment on column public.ticketing_visit_steps.step is
  'view = entró a una pantalla (PageView) · content = miró una película o un evento (ViewContent) · checkout = empezó a comprar (InitiateCheckout).';
comment on column public.ticketing_visit_steps.channel is
  'De dónde vino la visita: meta_ads = anuncio de Meta (con utm de pago) · meta = Instagram o Facebook · pages = una página del bar · google · whatsapp (con utm) · site = la carta u otra pantalla del bar · direct = link directo (WhatsApp, guardado) · other.';
comment on column public.ticketing_visit_steps.campaign is 'utm_campaign del link por el que llegó, si traía.';
comment on column public.ticketing_visit_steps.ad is 'utm_content del link por el que llegó (el anuncio), si traía.';

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. De dónde vino cada compra
-- ─────────────────────────────────────────────────────────────────────────────

alter table public.ticket_orders
  add column visit_channel text
    constraint ticket_orders_visit_channel_check
    check (visit_channel in ('meta_ads', 'meta', 'pages', 'google', 'whatsapp', 'site', 'direct', 'other')),
  add column visit_campaign text
    constraint ticket_orders_visit_campaign_check check (char_length(visit_campaign) between 1 and 120),
  add column visit_ad text constraint ticket_orders_visit_ad_check check (char_length(visit_ad) between 1 and 120);

comment on column public.ticket_orders.visit_channel is
  'De dónde vino la visita que terminó en esta compra (los mismos valores que ticketing_visit_steps.channel). null = la hizo alguien del equipo o es de antes del 11/12/2026.';
comment on column public.ticket_orders.visit_campaign is 'utm_campaign de esa visita, si traía.';
comment on column public.ticket_orders.visit_ad is 'utm_content de esa visita (el anuncio), si traía.';

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. Quién lo ve: el dueño (igual que las compras y el píxel)
-- ─────────────────────────────────────────────────────────────────────────────

alter table public.ticketing_visit_steps enable row level security;

create policy ticketing_visit_steps_owner_select on public.ticketing_visit_steps
  for select to authenticated
  using (public.user_role_in_tenant(tenant_id) = 'owner');

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. El resumen de un período
-- ─────────────────────────────────────────────────────────────────────────────
-- Con la sesión de quien pregunta: la RLS deja ver solo los bares de los que es dueño (a otro le da todo en cero).
-- Una visita se cuenta una vez por paso aunque haya mirado tres películas. Las compras son las aprobadas que empezaron en el
-- período y vienen de una visita medida; su valor es el de la compra entera (precio por persona × personas), como se lo
-- cuenta al píxel, aunque ese día se haya pagado solo la seña.

create function public.ticketing_visit_report(
  p_tenant_id uuid,
  p_from timestamptz,
  p_to timestamptz,
  p_tz text default 'America/Argentina/Cordoba'
)
returns jsonb
language sql
stable
security invoker
set search_path to ''
as $$
  with steps as (
    select s.visit_id, s.step, s.experience_id, s.channel, s.campaign, s.ad, s.landing_page_id, s.mobile,
           s.created_at
      from public.ticketing_visit_steps s
     where s.tenant_id = p_tenant_id
       and s.created_at >= p_from
       and s.created_at < p_to
  ),
  visits as (
    -- Todos los pasos de una visita traen el mismo origen: se toma el de la primera pantalla.
    select v.visit_id,
           (array_agg(v.channel order by v.created_at))[1] as channel,
           (array_agg(v.campaign order by v.created_at))[1] as campaign,
           (array_agg(v.ad order by v.created_at))[1] as ad,
           (array_agg(v.landing_page_id order by v.created_at) filter (where v.landing_page_id is not null))[1]
             as landing_page_id,
           coalesce(bool_or(v.mobile), false) as mobile,
           min(v.created_at) as started_at,
           bool_or(v.step = 'content') as content,
           bool_or(v.step = 'checkout') as checkout
      from steps v
     group by v.visit_id
  ),
  orders as (
    select o.visit_channel as channel, o.visit_campaign as campaign, o.visit_ad as ad, o.landing_page_id,
           o.experience_id, o.party_size, o.full_price_cents * o.party_size as value_cents, o.created_at
      from public.ticket_orders o
     where o.tenant_id = p_tenant_id
       and o.status = 'approved'
       and o.visit_channel is not null
       and o.created_at >= p_from
       and o.created_at < p_to
  ),
  by_channel as (
    select coalesce(v.channel, o.channel) as channel,
           coalesce(v.visits, 0) as visits, coalesce(v.content, 0) as content, coalesce(v.checkout, 0) as checkout,
           coalesce(o.orders, 0) as orders, coalesce(o.tickets, 0) as tickets, coalesce(o.value_cents, 0) as value_cents
      from (select channel, count(*) as visits, count(*) filter (where content) as content,
                   count(*) filter (where checkout) as checkout
              from visits group by channel) v
      full join (select channel, count(*) as orders, sum(party_size) as tickets, sum(value_cents) as value_cents
                   from orders group by channel) o
        on o.channel = v.channel
  ),
  by_campaign as (
    select coalesce(v.channel, o.channel) as channel, coalesce(v.campaign, o.campaign) as campaign,
           coalesce(v.ad, o.ad) as ad,
           coalesce(v.visits, 0) as visits, coalesce(v.checkout, 0) as checkout,
           coalesce(o.orders, 0) as orders, coalesce(o.tickets, 0) as tickets, coalesce(o.value_cents, 0) as value_cents
      from (select channel, campaign, ad, count(*) as visits, count(*) filter (where checkout) as checkout
              from visits where campaign is not null or ad is not null group by channel, campaign, ad) v
      full join (select channel, campaign, ad, count(*) as orders, sum(party_size) as tickets,
                        sum(value_cents) as value_cents
                   from orders where campaign is not null or ad is not null group by channel, campaign, ad) o
        on o.channel = v.channel
       and o.campaign is not distinct from v.campaign
       and o.ad is not distinct from v.ad
  ),
  by_experience as (
    select coalesce(s.experience_id, o.experience_id) as experience_id,
           coalesce(s.content, 0) as content, coalesce(s.checkout, 0) as checkout,
           coalesce(o.orders, 0) as orders, coalesce(o.tickets, 0) as tickets, coalesce(o.value_cents, 0) as value_cents
      from (select experience_id,
                   count(distinct visit_id) filter (where step = 'content') as content,
                   count(distinct visit_id) filter (where step = 'checkout') as checkout
              from steps where experience_id is not null group by experience_id) s
      full join (select experience_id, count(*) as orders, sum(party_size) as tickets, sum(value_cents) as value_cents
                   from orders where experience_id is not null group by experience_id) o
        on o.experience_id = s.experience_id
  ),
  by_landing as (
    -- El desglose de «Tus páginas»: solo lo que llegó por una página. Un anuncio que pasó por una página es del anuncio.
    select coalesce(v.landing_page_id, o.landing_page_id) as landing_page_id,
           coalesce(v.visits, 0) as visits, coalesce(o.orders, 0) as orders, coalesce(o.tickets, 0) as tickets,
           coalesce(o.value_cents, 0) as value_cents
      from (select landing_page_id, count(*) as visits from visits
             where landing_page_id is not null and channel = 'pages' group by landing_page_id) v
      full join (select landing_page_id, count(*) as orders, sum(party_size) as tickets, sum(value_cents) as value_cents
                   from orders where landing_page_id is not null and channel = 'pages' group by landing_page_id) o
        on o.landing_page_id = v.landing_page_id
  ),
  by_day as (
    select coalesce(v.day, o.day) as day, coalesce(v.visits, 0) as visits, coalesce(o.orders, 0) as orders,
           coalesce(o.tickets, 0) as tickets
      from (select (started_at at time zone p_tz)::date as day, count(*) as visits from visits group by 1) v
      full join (select (created_at at time zone p_tz)::date as day, count(*) as orders, sum(party_size) as tickets
                   from orders group by 1) o
        on o.day = v.day
  ),
  ever as (
    -- Desde cuándo se mide en este bar y la última visita (para «medimos desde» y «la última, hace 3 minutos»).
    select min(e.created_at) as first_at, max(e.created_at) as last_at
      from public.ticketing_visit_steps e
     where e.tenant_id = p_tenant_id
  )
  select jsonb_build_object(
    'first_at', (select first_at from ever),
    'last_at', (select last_at from ever),
    'visits', (select count(*) from visits),
    'content', (select count(*) from visits where content),
    'checkout', (select count(*) from visits where checkout),
    'mobile', (select count(*) from visits where mobile),
    'orders', (select count(*) from orders),
    'tickets', (select coalesce(sum(party_size), 0) from orders),
    'value_cents', (select coalesce(sum(value_cents), 0) from orders),
    'channels', coalesce((select jsonb_agg(to_jsonb(c) order by c.visits desc, c.orders desc) from by_channel c),
                         '[]'::jsonb),
    'campaigns', coalesce((select jsonb_agg(to_jsonb(c) order by c.orders desc, c.visits desc)
                             from (select * from by_campaign order by orders desc, visits desc limit 40) c),
                          '[]'::jsonb),
    'experiences', coalesce((select jsonb_agg(to_jsonb(e) order by e.orders desc, e.content desc)
                               from (select * from by_experience order by orders desc, content desc limit 40) e),
                            '[]'::jsonb),
    'landings', coalesce((select jsonb_agg(to_jsonb(l) order by l.orders desc, l.visits desc)
                            from (select * from by_landing order by orders desc, visits desc limit 40) l),
                         '[]'::jsonb),
    'days', coalesce((select jsonb_agg(to_jsonb(d) order by d.day) from by_day d), '[]'::jsonb)
  )
$$;

comment on function public.ticketing_visit_report(uuid, timestamptz, timestamptz, text) is
  'Marketing › Píxel: visitas, pasos y compras de un período, por origen, campaña, película, página y día. Con la sesión de quien mira.';

-- ─────────────────────────────────────────────────────────────────────────────
-- 5. Permisos de la API
-- ─────────────────────────────────────────────────────────────────────────────
-- El dueño lee (la política de arriba). Escribe solo el servidor. Nadie sin sesión.

revoke all on public.ticketing_visit_steps from anon, authenticated;
grant select on public.ticketing_visit_steps to authenticated;
grant select, insert, update, delete on public.ticketing_visit_steps to service_role;

revoke all on function public.ticketing_visit_report(uuid, timestamptz, timestamptz, text) from public, anon;
grant execute on function public.ticketing_visit_report(uuid, timestamptz, timestamptz, text)
  to authenticated, service_role;
