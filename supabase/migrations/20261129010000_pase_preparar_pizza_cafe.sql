-- «Preparar pizza» y «Preparar café» en el pase (pedido de Nacho, 28/11/2026, docs/features/pos.md):
--
-- • «Cuando se comande una mesa que incluya pizza, la cocina general tiene que tener un botón de “preparar
--   pizza” antes del “listo para retirar”. Buscamos que la cocina pueda avisar al pizzero cuando está por salir
--   la comida, para que salga toda la comida junta.»
-- • «Cuando se comande un producto que va con café, la cocina general tiene que tener un botón para decirle a
--   barra “preparar café”, cuando falten x minutos para que salga la comida.» Eligió: solo los combos que traen
--   infusión («Infusión + …», Clásico en Córdoba…): hoy van enteros a Cocina y la barra ni se entera del café.
--
-- Dos piezas:
-- 1. Una estación puede ESPERAR EL AVISO DE COCINA (`kitchen_stations.waits_for_kitchen`, Pizzeros en HUB): lo
--    suyo, si la misma tanda trae comida de otra estación que no espera, no entra a su cola hasta que la cocina
--    lo llama (`ticket_items.called_at`). Mientras tanto la cola lo manda aparte (`waiting`): las pantallas lo
--    muestran «en espera» y las comanderas, que imprimen lo de `items`, lo imprimen recién al aviso. Si la
--    cocina termina lo suyo sin avisar, se libera solo: nunca queda olvidado.
-- 2. Un producto puede traer algo que prepara OTRA estación (`menu_items.kitchen_companion_station_id`: el café
--    del combo, en la Barra). Esa parte no es un renglón de la cuenta: vive en `ticket_item_companions`, con su
--    propio paso (en cola → en preparación → listo), y nace cuando la cocina toca «Preparar café».
--
-- Todo se escribe por RPC (`pos_kitchen_call`, `pos_kitchen_companion_move`); las tablas no tienen escritura
-- directa, como el resto del punto de venta.

-- ─── 1. La estación que espera el aviso de cocina ───────────────────────────
alter table public.kitchen_stations
  add column waits_for_kitchen boolean not null default false;
comment on column public.kitchen_stations.waits_for_kitchen is
  'Lo de esta estación espera el aviso de cocina si la misma tanda trae comida de otra estación (la pizza que sale con el resto).';

-- ─── 2. El producto que trae algo de otra estación ──────────────────────────
alter table public.menu_items
  add column kitchen_companion_station_id uuid;
alter table public.menu_items
  add constraint menu_items_companion_station_fk
  foreign key (kitchen_companion_station_id, tenant_id)
  references public.kitchen_stations (id, tenant_id)
  on delete set null (kitchen_companion_station_id);
comment on column public.menu_items.kitchen_companion_station_id is
  'La estación que prepara la parte del producto que no hace su estación (el café de un combo, en la barra). La cocina la llama con «Preparar café».';

-- ─── 3. El aviso a un renglón que esperaba ──────────────────────────────────
alter table public.ticket_items
  add column called_at timestamptz,
  add column called_by uuid references auth.users (id) on delete set null;
comment on column public.ticket_items.called_at is
  'Cuándo la cocina avisó que arranque (la pizza que esperaba). Vacío = nadie avisó todavía.';

-- ─── 4. La parte que prepara otra estación (el café del combo) ──────────────
create table public.ticket_item_companions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  ticket_item_id uuid not null references public.ticket_items (id) on delete cascade,
  station_id uuid not null,
  prep_status text not null default 'queued' check (prep_status in ('queued', 'preparing', 'ready')),
  called_at timestamptz not null default now(),
  called_by uuid references auth.users (id) on delete set null,
  started_at timestamptz,
  ready_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint ticket_item_companions_item_uq unique (ticket_item_id),
  constraint ticket_item_companions_station_fk foreign key (station_id, tenant_id)
    references public.kitchen_stations (id, tenant_id) on delete cascade
);
create index ticket_item_companions_tenant_idx on public.ticket_item_companions (tenant_id);
create index ticket_item_companions_station_idx on public.ticket_item_companions (station_id);
create trigger ticket_item_companions_updated_at before update on public.ticket_item_companions
  for each row execute function public.set_updated_at();
comment on table public.ticket_item_companions is
  'Lo que otra estación prepara para un renglón (el café de un combo, en la barra). No se cobra: es parte del renglón. Lo crea «Preparar café» (pos_kitchen_call).';

alter table public.ticket_item_companions enable row level security;
-- La lee quien trabaja en el bar, como la cola de cocina. Nadie escribe directo: todo va por RPC.
create policy ticket_item_companions_read on public.ticket_item_companions
  for select to authenticated
  using (public.user_role_in_tenant(tenant_id) in ('owner', 'cashier', 'waiter', 'kitchen', 'editor', 'host'));
grant select on public.ticket_item_companions to authenticated;
revoke all on public.ticket_item_companions from anon;

-- ─── 5. Avisar (y deshacer el aviso recién dado) ────────────────────────────
-- «Preparar pizza» / «Preparar café»: a la estación `p_station_id`, para esas tandas. Arranca lo que esperaba
-- ahí y crea la parte que esa estación prepara para los productos que la traen. Con `p_undo`, lo que todavía
-- nadie empezó vuelve a esperar (el «−» del teclado, en los segundos siguientes).
create or replace function public.pos_kitchen_call(
  p_ticket_ids uuid[],
  p_station_id uuid,
  p_undo boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tenant uuid;
  v_tenants integer;
  v_called integer := 0;
  v_parts integer := 0;
  v_poke record;
begin
  if coalesce(cardinality(p_ticket_ids), 0) = 0 then
    raise exception 'ticket_not_found' using errcode = 'P0002';
  end if;
  if cardinality(p_ticket_ids) > 50 then
    raise exception 'too_many_tickets' using errcode = '22023';
  end if;
  select count(distinct t.tenant_id), min(t.tenant_id::text)::uuid
    into v_tenants, v_tenant
    from public.tickets t
   where t.id = any (p_ticket_ids);
  if v_tenant is null then
    raise exception 'ticket_not_found' using errcode = 'P0002';
  end if;
  if v_tenants <> 1 then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  perform private.pos_require_role(v_tenant, 'owner', 'kitchen', 'cashier', 'waiter');
  if not exists (
    select 1 from public.kitchen_stations ks where ks.id = p_station_id and ks.tenant_id = v_tenant
  ) then
    raise exception 'station_not_found' using errcode = 'P0002';
  end if;

  perform 1 from public.tickets t where t.id = any (p_ticket_ids) order by t.id for update;

  if not p_undo then
    update public.ticket_items ti
       set called_at = now(), called_by = (select auth.uid())
     where ti.ticket_id = any (p_ticket_ids)
       and ti.station_id = p_station_id
       and ti.cancelled_at is null
       and ti.called_at is null
       and ti.prep_status = 'queued';
    get diagnostics v_called = row_count;

    insert into public.ticket_item_companions (tenant_id, ticket_item_id, station_id, called_by)
    select v_tenant, ti.id, p_station_id, (select auth.uid())
      from public.ticket_items ti
      join public.menu_items mi on mi.id = ti.menu_item_id
     where ti.ticket_id = any (p_ticket_ids)
       and ti.cancelled_at is null
       and ti.prep_status <> 'served'
       and mi.kitchen_companion_station_id = p_station_id
    on conflict (ticket_item_id) do nothing;
    get diagnostics v_parts = row_count;
  else
    update public.ticket_items ti
       set called_at = null, called_by = null
     where ti.ticket_id = any (p_ticket_ids)
       and ti.station_id = p_station_id
       and ti.cancelled_at is null
       and ti.called_at is not null
       and ti.prep_status = 'queued';
    get diagnostics v_called = row_count;

    delete from public.ticket_item_companions c
     using public.ticket_items ti
     where c.ticket_item_id = ti.id
       and ti.ticket_id = any (p_ticket_ids)
       and c.station_id = p_station_id
       and c.prep_status = 'queued';
    get diagnostics v_parts = row_count;
  end if;

  for v_poke in
    select distinct s.branch_id, s.id as session_id
      from public.tickets t
      join public.table_sessions s on s.id = t.session_id
     where t.id = any (p_ticket_ids)
  loop
    perform private.pos_poke(v_poke.branch_id, 'kitchen', v_poke.session_id);
  end loop;

  return jsonb_build_object('called', v_called, 'parts', v_parts);
end;
$$;
revoke all on function public.pos_kitchen_call(uuid[], uuid, boolean) from public, anon;
grant execute on function public.pos_kitchen_call(uuid[], uuid, boolean) to authenticated;

-- ─── 6. Mover la parte que prepara otra estación ────────────────────────────
-- El mismo paso que `pos_kitchen_move`, para el café del combo: en cola → en preparación → listo (y atrás).
create or replace function public.pos_kitchen_companion_move(p_ids uuid[], p_to text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tenant uuid;
  v_tenants integer;
  v_moved integer := 0;
  v_poke record;
begin
  if coalesce(cardinality(p_ids), 0) = 0 then
    raise exception 'item_not_found' using errcode = 'P0002';
  end if;
  if cardinality(p_ids) > 400 then
    raise exception 'too_many_tickets' using errcode = '22023';
  end if;
  if p_to is null or p_to not in ('queued', 'preparing', 'ready') then
    raise exception 'invalid_status' using errcode = '22023';
  end if;
  select count(distinct c.tenant_id), min(c.tenant_id::text)::uuid
    into v_tenants, v_tenant
    from public.ticket_item_companions c
   where c.id = any (p_ids);
  if v_tenant is null then
    raise exception 'item_not_found' using errcode = 'P0002';
  end if;
  if v_tenants <> 1 then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  perform private.pos_require_role(v_tenant, 'owner', 'kitchen', 'cashier', 'waiter');

  update public.ticket_item_companions c
     set prep_status = p_to,
         started_at = case when p_to = 'queued' then null else coalesce(c.started_at, now()) end,
         ready_at = case when p_to = 'ready' then coalesce(c.ready_at, now()) else null end
   where c.id = any (p_ids)
     and c.tenant_id = v_tenant
     and c.prep_status <> p_to;
  get diagnostics v_moved = row_count;

  for v_poke in
    select distinct s.branch_id, s.id as session_id
      from public.ticket_item_companions c
      join public.ticket_items ti on ti.id = c.ticket_item_id
      join public.tickets t on t.id = ti.ticket_id
      join public.table_sessions s on s.id = t.session_id
     where c.id = any (p_ids)
  loop
    perform private.pos_poke(v_poke.branch_id, 'kitchen', v_poke.session_id);
  end loop;

  return jsonb_build_object('moved', v_moved);
end;
$$;
revoke all on function public.pos_kitchen_companion_move(uuid[], text) from public, anon;
grant execute on function public.pos_kitchen_companion_move(uuid[], text) to authenticated;

-- ─── 7. La cola de cocina ───────────────────────────────────────────────────
-- Sobre la vigente (con el nombre en cocina, migración 20261129000000): las estaciones dicen si esperan el
-- aviso; cada tanda trae aparte lo que espera (`waiting`) y suma a `items` el café del combo ya llamado. Una
-- tanda servida sigue en la cola mientras su café no esté listo.
create or replace function public.pos_kitchen_queue(p_branch_id uuid)
returns jsonb
language plpgsql
stable security definer
set search_path = ''
as $function$
declare
  v_branch public.branches%rowtype;
  v_day date;
begin
  select * into v_branch from public.branches where id = p_branch_id;
  if not found then
    raise exception 'branch_not_found' using errcode = 'P0002';
  end if;
  perform private.pos_require_role(v_branch.tenant_id, 'owner', 'kitchen', 'cashier', 'waiter', 'host');
  v_day := private.pos_service_day(v_branch.tenant_id);

  return jsonb_build_object(
    'now', now(),
    'branch', jsonb_build_object('id', v_branch.id, 'name', v_branch.name, 'color', v_branch.color),
    'settings', (
      select jsonb_build_object('kitchen_warn_minutes', s.kitchen_warn_minutes, 'kitchen_late_minutes', s.kitchen_late_minutes)
      from public.pos_settings s where s.tenant_id = v_branch.tenant_id
    ),
    'stations', (
      select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'color', s.color, 'kind', s.kind, 'icon', s.icon,
                                                   'waits_for_kitchen', s.waits_for_kitchen)
                                order by s.position, s.name), '[]'::jsonb)
      from public.kitchen_stations s where s.tenant_id = v_branch.tenant_id and s.active
    ),
    'tickets', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', t.id, 'session_id', t.session_id, 'status', t.status, 'course', t.course,
        'fired_at', t.fired_at, 'ready_at', t.ready_at, 'kitchen_seen_at', t.kitchen_seen_at,
        'is_practice', t.is_practice,
        'table_label', p.label, 'area', a.name, 'alias', s.alias, 'party_size', s.party_size,
        'waiter_id', coalesce(s.waiter_id, t.created_by_user_id),
        'waiter', case when coalesce(s.waiter_id, t.created_by_user_id) is not null
                       then private.pos_actor_name(s.tenant_id, coalesce(s.waiter_id, t.created_by_user_id)) end,
        'kind', s.kind,
        'event', (
          select coalesce(se.name_override, tpl.name)
          from public.salon_reservations r
          join public.scheduled_events se on se.id = r.scheduled_event_id
          join public.scheduled_event_templates tpl on tpl.id = se.template_id
          where r.id = s.reservation_id
        ),
        'alerts', (select r.service_alerts from public.salon_reservations r where r.id = s.reservation_id),
        -- Lo que se prepara ya: los renglones que no esperan el aviso, y el café de los combos ya llamado.
        'items', (
          select coalesce(jsonb_agg(x.line order by x.created_at, x.sort_id), '[]'::jsonb)
          from (
            select ti.created_at, ti.id::text as sort_id,
              jsonb_build_object(
                'id', ti.id, 'menu_item_id', ti.menu_item_id, 'name', coalesce(nullif(btrim(mi.kitchen_name), ''), mi.name), 'quantity', ti.quantity,
                'notes', ti.notes, 'modifiers', ti.modifiers, 'station_id', ti.station_id,
                'prep_status', ti.prep_status, 'started_at', ti.started_at, 'ready_at', ti.ready_at,
                'category_id', mi.category_id,
                'category', (select mc.name from public.menu_categories mc where mc.id = mi.category_id),
                'category_order', private.pos_category_order(mi.category_id),
                'priority', private.pos_item_first(mi.id),
                'called_at', ti.called_at
              ) as line
            from public.ticket_items ti
            join public.menu_items mi on mi.id = ti.menu_item_id
            left join public.kitchen_stations ks on ks.id = ti.station_id
            where ti.ticket_id = t.id and ti.cancelled_at is null
              and not (
                coalesce(ks.waits_for_kitchen, false)
                and ti.called_at is null
                and ti.prep_status = 'queued'
                and exists (
                  select 1 from public.ticket_items o
                  join public.kitchen_stations ok on ok.id = o.station_id
                  where o.ticket_id = ti.ticket_id and o.id <> ti.id and o.cancelled_at is null
                    and o.station_id is distinct from ti.station_id
                    and ok.kind = 'food' and not ok.waits_for_kitchen
                    and o.prep_status in ('queued', 'preparing')
                )
              )
            union all
            select c.called_at, c.id::text,
              jsonb_build_object(
                'id', c.id, 'companion_of', ti.id, 'menu_item_id', ti.menu_item_id,
                'name', 'Infusión · ' || btrim(regexp_replace(regexp_replace(
                          coalesce(nullif(btrim(mi.kitchen_name), ''), mi.name),
                          '^\s*infusi[oó]n\s*(\+|con|y)\s*', '', 'i'),
                          '\s*(\+|mas|más|con|y)\s*infusi[oó]n\s*$', '', 'i')),
                'quantity', ti.quantity, 'notes', ti.notes, 'modifiers', ti.modifiers, 'station_id', c.station_id,
                'prep_status', case when ti.prep_status = 'served' and c.prep_status = 'ready' then 'served' else c.prep_status end,
                'started_at', c.started_at, 'ready_at', c.ready_at,
                'category_id', null, 'category', 'Infusiones de combos', 'category_order', null,
                'priority', false, 'called_at', c.called_at
              )
            from public.ticket_item_companions c
            join public.ticket_items ti on ti.id = c.ticket_item_id
            join public.menu_items mi on mi.id = ti.menu_item_id
            where ti.ticket_id = t.id and ti.cancelled_at is null
          ) x
        ),
        -- Lo que espera el aviso de cocina: la pizza que sale con el resto y el café del combo sin llamar.
        'waiting', (
          select coalesce(jsonb_agg(w.line order by w.created_at, w.sort_id), '[]'::jsonb)
          from (
            select ti.created_at, ti.id::text as sort_id,
              jsonb_build_object(
                'id', ti.id, 'menu_item_id', ti.menu_item_id, 'name', coalesce(nullif(btrim(mi.kitchen_name), ''), mi.name), 'quantity', ti.quantity,
                'notes', ti.notes, 'modifiers', ti.modifiers, 'station_id', ti.station_id,
                'prep_status', ti.prep_status, 'started_at', null, 'ready_at', null,
                'category_id', mi.category_id,
                'category', (select mc.name from public.menu_categories mc where mc.id = mi.category_id),
                'category_order', private.pos_category_order(mi.category_id),
                'priority', false, 'called_at', null
              ) as line
            from public.ticket_items ti
            join public.menu_items mi on mi.id = ti.menu_item_id
            join public.kitchen_stations ks on ks.id = ti.station_id
            where ti.ticket_id = t.id and ti.cancelled_at is null
              and ks.waits_for_kitchen
              and ti.called_at is null
              and ti.prep_status = 'queued'
              and exists (
                select 1 from public.ticket_items o
                join public.kitchen_stations ok on ok.id = o.station_id
                where o.ticket_id = ti.ticket_id and o.id <> ti.id and o.cancelled_at is null
                  and o.station_id is distinct from ti.station_id
                  and ok.kind = 'food' and not ok.waits_for_kitchen
                  and o.prep_status in ('queued', 'preparing')
              )
            union all
            select ti.created_at, ti.id::text,
              jsonb_build_object(
                -- Todavía no existe: se nombra por su combo, con un prefijo para no chocar con el renglón.
                'id', 'cafe:' || ti.id::text, 'companion_of', ti.id, 'menu_item_id', ti.menu_item_id,
                'name', 'Infusión · ' || btrim(regexp_replace(regexp_replace(
                          coalesce(nullif(btrim(mi.kitchen_name), ''), mi.name),
                          '^\s*infusi[oó]n\s*(\+|con|y)\s*', '', 'i'),
                          '\s*(\+|mas|más|con|y)\s*infusi[oó]n\s*$', '', 'i')),
                'quantity', ti.quantity, 'notes', ti.notes, 'modifiers', ti.modifiers,
                'station_id', mi.kitchen_companion_station_id,
                'prep_status', 'queued', 'started_at', null, 'ready_at', null,
                'category_id', null, 'category', 'Infusiones de combos', 'category_order', null,
                'priority', false, 'called_at', null
              )
            from public.ticket_items ti
            join public.menu_items mi on mi.id = ti.menu_item_id
            join public.kitchen_stations cs on cs.id = mi.kitchen_companion_station_id and cs.active
            where ti.ticket_id = t.id and ti.cancelled_at is null
              and ti.prep_status <> 'served'
              and not exists (select 1 from public.ticket_item_companions c where c.ticket_item_id = ti.id)
          ) w
        )
      ) order by t.fired_at, t.id), '[]'::jsonb)
      from public.tickets t
      join public.table_sessions s on s.id = t.session_id
      left join public.physical_tables p on p.id = s.physical_table_id
      left join public.floor_plan_elements e on e.physical_table_id = p.id
      left join public.floor_plan_areas a on a.id = e.area_id
      where s.branch_id = v_branch.id
        and (s.status = 'open' or s.service_day = v_day)
        and t.fired_at is not null
        and (
          t.status in ('accepted', 'preparing')
          or (t.status = 'ready' and t.ready_at > now() - interval '10 minutes')
          -- El combo ya salió pero su café todavía no: la barra lo sigue viendo.
          or exists (
            select 1 from public.ticket_item_companions c
            join public.ticket_items ci on ci.id = c.ticket_item_id
            where ci.ticket_id = t.id and ci.cancelled_at is null
              and (c.prep_status in ('queued', 'preparing') or c.ready_at > now() - interval '10 minutes')
          )
        )
    )
  );
end;
$function$;
