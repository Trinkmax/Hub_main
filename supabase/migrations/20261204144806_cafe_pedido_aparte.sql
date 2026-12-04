-- El café pedido aparte también espera a la cocina (audio de los socios, 04/12/2026, docs/features/pos.md):
--
-- • «Nosotros tenemos algunos productos que salen tal cosa más infusión, todo junto. Pero el tipo puede pedir una
--   torta por un lado y una infusión por el otro. ¿El sistema identifica que hay un café en la misma comanda?»
--   Hasta acá no: el café de un combo esperaba «Preparar café» y el pedido suelto salía derecho a la barra.
--
-- 1. Un producto (o un rubro entero) puede ESPERAR A LA COCINA, como ya podía una estación: si la misma tanda trae
--    comida, no entra a la cola de la barra hasta el aviso. El jugo o la gaseosa de esa tanda salen al toque.
-- 2. Lo avisado tiene su propio papel: una comandera anota lo impreso por tanda, y si la barra ya había impreso el
--    jugo, el café avisado después no salía nunca. `pos_kitchen_queue` (la que leen los programas de las
--    comanderas, también los ya instalados) manda lo avisado como una tanda aparte; las pantallas pasan a leer
--    `pos_kitchen_board`, donde la tanda va entera.
-- 3. Si pasan quince minutos y nadie avisó, la bebida sale sola: la cocina no siempre toca la pantalla.

-- ─── 1. Qué productos esperan a la cocina ───────────────────────────────────
alter table public.menu_categories
  add column waits_for_kitchen boolean not null default false;
alter table public.menu_items
  add column waits_for_kitchen boolean;
comment on column public.menu_categories.waits_for_kitchen is
  'Lo de este rubro espera el aviso de cocina si la misma tanda trae comida («Preparar café»). Lo heredan sus rubros hijos.';
comment on column public.menu_items.waits_for_kitchen is
  'Espera el aviso de cocina si la misma tanda trae comida. Vacío = lo que diga su rubro.';

-- Igual que «sale primero» (`pos_item_first`): manda el producto y, si no dice nada, su rubro o el de arriba.
create function private.pos_item_waits(p_item_id uuid)
returns boolean
language sql
stable security definer
set search_path = ''
as $$
  with recursive chain as (
    select c.waits_for_kitchen, c.parent_id as next_id, 0 as depth
      from public.menu_items i
      join public.menu_categories c on c.id = i.category_id
     where i.id = p_item_id
    union all
    select c.waits_for_kitchen, c.parent_id, ch.depth + 1
      from chain ch
      join public.menu_categories c on c.id = ch.next_id
     where ch.depth < 12
  )
  select coalesce(
    (select i.waits_for_kitchen from public.menu_items i where i.id = p_item_id),
    (select bool_or(chain.waits_for_kitchen) from chain),
    false
  );
$$;
revoke all on function private.pos_item_waits(uuid) from public, anon, authenticated;

-- ¿Este renglón está esperando a la cocina AHORA? Una sola regla para la cola, el aviso y lo que sale solo.
create function private.pos_item_waiting(p_ticket_item_id uuid)
returns boolean
language sql
stable security definer
set search_path = ''
as $$
  select exists (
    select 1
      from public.ticket_items ti
      join public.kitchen_stations ks on ks.id = ti.station_id
     where ti.id = p_ticket_item_id
       and ti.cancelled_at is null
       and ti.called_at is null
       and ti.prep_status = 'queued'
       and (ks.waits_for_kitchen or (ks.active and private.pos_item_waits(ti.menu_item_id)))
       and not private.pos_item_first(ti.menu_item_id)
       -- Hay comida por hacer en otra estación, que no espera ella misma.
       and exists (
         select 1
           from public.ticket_items o
           join public.kitchen_stations ok on ok.id = o.station_id
          where o.ticket_id = ti.ticket_id and o.id <> ti.id and o.cancelled_at is null
            and o.station_id is distinct from ti.station_id
            and ok.kind = 'food' and not ok.waits_for_kitchen
            and o.prep_status in ('queued', 'preparing')
            and not private.pos_item_waits(o.menu_item_id)
       )
  );
$$;
revoke all on function private.pos_item_waiting(uuid) from public, anon, authenticated;

-- ─── 2. La cola de las pantallas ────────────────────────────────────────────
create or replace function public.pos_kitchen_board(p_branch_id uuid)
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
            where ti.ticket_id = t.id and ti.cancelled_at is null
              and not private.pos_item_waiting(ti.id)
            union all
            select c.called_at, c.id::text,
              jsonb_build_object(
                'id', c.id, 'companion_of', ti.id, 'menu_item_id', ti.menu_item_id,
                'name', 'Infusión · ' || btrim(regexp_replace(regexp_replace(
                          coalesce(nullif(btrim(mi.kitchen_name), ''), mi.name),
                          '^\s*infusi[oó]n\s*(\+|con|y)\s*', '', 'i'),
                          '\s*(\+|mas|más|con|y)\s*infusi[oó]n\s*$', '', 'i')),
                'quantity', ti.quantity, 'notes', ti.notes, 'modifiers', ti.modifiers, 'station_id', c.station_id,
                -- El café listo queda listo (en «Listos» de la barra sus diez minutos), aunque el combo ya salió.
                'prep_status', c.prep_status,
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
        -- Lo que espera el aviso de cocina: la pizza y el café que salen con el resto, y el café del combo sin llamar.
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
            where ti.ticket_id = t.id and private.pos_item_waiting(ti.id)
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
revoke all on function public.pos_kitchen_board(uuid) from public, anon;
grant execute on function public.pos_kitchen_board(uuid) to authenticated, service_role;

-- ─── 3. La cola de las comanderas ───────────────────────────────────────────
-- Cada aviso es una tanda aparte, con su hora: la comandera anota lo impreso por tanda y así el café avisado sale
-- aunque la barra ya haya impreso el jugo. El id nuevo solo lo usa el papel (no se manda a ninguna función).
create function private.pos_paper_tickets(p_tickets jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select coalesce(jsonb_agg(p.ticket order by p.fired, p.ord, p.called nulls first), '[]'::jsonb)
  from (
    select (t.ticket ->> 'fired_at')::timestamptz as fired, t.ord, null::timestamptz as called,
           t.ticket || jsonb_build_object('items', (
             select coalesce(jsonb_agg(i.item order by i.ord), '[]'::jsonb)
               from jsonb_array_elements(t.ticket -> 'items') with ordinality i(item, ord)
              where i.item ->> 'called_at' is null
           )) as ticket
      from jsonb_array_elements(p_tickets) with ordinality t(ticket, ord)
    union all
    select g.called, t.ord, g.called,
           t.ticket || jsonb_build_object(
             'id', (t.ticket ->> 'id') || ':aviso:' || floor(extract(epoch from g.called) * 1000)::bigint,
             'fired_at', g.called, 'items', g.items, 'waiting', '[]'::jsonb)
      from jsonb_array_elements(p_tickets) with ordinality t(ticket, ord)
      cross join lateral (
        select (i.item ->> 'called_at')::timestamptz as called, jsonb_agg(i.item order by i.ord) as items
          from jsonb_array_elements(t.ticket -> 'items') with ordinality i(item, ord)
         where i.item ->> 'called_at' is not null
         group by 1
      ) g
  ) p;
$$;
revoke all on function private.pos_paper_tickets(jsonb) from public, anon, authenticated;

create or replace function public.pos_kitchen_queue(p_branch_id uuid)
returns jsonb
language plpgsql
stable security definer
set search_path = ''
as $function$
declare
  v_board jsonb := public.pos_kitchen_board(p_branch_id);
begin
  return jsonb_set(v_board, '{tickets}', private.pos_paper_tickets(v_board -> 'tickets'));
end;
$function$;

-- ─── 4. El aviso ────────────────────────────────────────────────────────────
create or replace function public.pos_kitchen_call(
  p_ticket_ids uuid[],
  p_station_id uuid,
  p_undo boolean default false,
  p_parent_ids uuid[] default null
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
  if cardinality(p_ticket_ids) > 50 or coalesce(cardinality(p_parent_ids), 0) > 400 then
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
    select 1 from public.kitchen_stations ks
     where ks.id = p_station_id and ks.tenant_id = v_tenant and ks.active
  ) then
    raise exception 'station_not_found' using errcode = 'P0002';
  end if;

  perform 1 from public.tickets t where t.id = any (p_ticket_ids) order by t.id for update;

  if not p_undo then
    update public.ticket_items ti
       set called_at = now(), called_by = (select auth.uid())
      from public.tickets t
     where t.id = ti.ticket_id
       and t.id = any (p_ticket_ids)
       and t.fired_at is not null
       and t.status <> 'cancelled'
       and ti.station_id = p_station_id
       -- Solo lo que de verdad esperaba: el jugo de la misma tanda ya salió (y ya se imprimió).
       and private.pos_item_waiting(ti.id);
    get diagnostics v_called = row_count;

    insert into public.ticket_item_companions (tenant_id, ticket_item_id, station_id, called_by)
    select v_tenant, ti.id, p_station_id, (select auth.uid())
      from public.ticket_items ti
      join public.tickets t on t.id = ti.ticket_id
      join public.menu_items mi on mi.id = ti.menu_item_id
     where t.id = any (p_ticket_ids)
       and t.fired_at is not null
       and t.status <> 'cancelled'
       and ti.cancelled_at is null
       and ti.prep_status <> 'served'
       and mi.kitchen_companion_station_id = p_station_id
       and (p_parent_ids is null or ti.id = any (p_parent_ids))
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
       and c.prep_status = 'queued'
       and (p_parent_ids is null or ti.id = any (p_parent_ids));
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

-- ─── 5. Se libera solo cuando la cocina terminó ─────────────────────────────
create or replace function private.pos_tg_kitchen_release()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Un disparador por sentencia corre aunque la sentencia no haya tocado ninguna fila (también la de abajo, que
  -- marca avisado): sin esto se llamaría a sí mismo sin fin.
  if not exists (select 1 from new_rows) then
    return null;
  end if;

  -- El combo llegó a listo o servido y su café nunca se pidió: nace ahora.
  insert into public.ticket_item_companions (tenant_id, ticket_item_id, station_id)
  select t.tenant_id, n.id, mi.kitchen_companion_station_id
    from new_rows n
    join old_rows o on o.id = n.id
    join public.tickets t on t.id = n.ticket_id
    join public.menu_items mi on mi.id = n.menu_item_id
    join public.kitchen_stations cs on cs.id = mi.kitchen_companion_station_id and cs.active
   where n.cancelled_at is null
     and n.prep_status in ('ready', 'served')
     and o.prep_status not in ('ready', 'served')
  on conflict (ticket_item_id) do nothing;

  -- Lo que esperaba el aviso en una tanda que ya no tiene comida por hacer en otra estación: queda avisado.
  update public.ticket_items w
     set called_at = now()
    from public.kitchen_stations ws
   where ws.id = w.station_id
     and (ws.waits_for_kitchen or private.pos_item_waits(w.menu_item_id))
     -- Lo que «sale primero» nunca esperó.
     and not private.pos_item_first(w.menu_item_id)
     -- Solo las tandas donde algo cambió de paso, de estación o se anuló (no las que solo recibieron el aviso).
     and w.ticket_id in (
       select distinct n.ticket_id
         from new_rows n
         join old_rows o on o.id = n.id
        where n.prep_status is distinct from o.prep_status
           or n.cancelled_at is distinct from o.cancelled_at
           or n.station_id is distinct from o.station_id
     )
     and w.called_at is null
     and w.prep_status = 'queued'
     and w.cancelled_at is null
     -- Esperaba de verdad: la tanda tiene (o tuvo) comida de otra estación que no espera.
     and exists (
       select 1 from public.ticket_items h
       join public.kitchen_stations hk on hk.id = h.station_id
       where h.ticket_id = w.ticket_id and h.id <> w.id
         and h.station_id is distinct from w.station_id
         and hk.kind = 'food' and not hk.waits_for_kitchen
         and not private.pos_item_waits(h.menu_item_id)
     )
     and not exists (
       select 1 from public.ticket_items p
       join public.kitchen_stations pk on pk.id = p.station_id
       where p.ticket_id = w.ticket_id and p.id <> w.id and p.cancelled_at is null
         and p.station_id is distinct from w.station_id
         and pk.kind = 'food' and not pk.waits_for_kitchen
         and not private.pos_item_waits(p.menu_item_id)
         and p.prep_status in ('queued', 'preparing')
     );
  return null;
end;
$$;

-- ─── 6. Y si a los quince minutos nadie avisó ───────────────────────────────
-- La mediana de un desayuno en HUB es de 15 minutos: para entonces el café tiene que estar en marcha. Solo
-- bebidas (la pizza espera a la cocina lo que haga falta) y solo mesas abiertas.
create function private.pos_kitchen_overdue_drinks()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tickets uuid[];
  v_called integer := 0;
  v_parts integer := 0;
  v_poke record;
begin
  select array_agg(t.id) into v_tickets
    from public.tickets t
    join public.table_sessions s on s.id = t.session_id
   where s.status = 'open'
     and t.status in ('accepted', 'preparing')
     and t.fired_at <= now() - interval '15 minutes'
     and t.fired_at > now() - interval '3 hours';
  if v_tickets is null then
    return 0;
  end if;

  update public.ticket_items ti
     set called_at = now()
    from public.kitchen_stations ks
   where ti.ticket_id = any (v_tickets)
     and ti.called_at is null
     and ti.prep_status = 'queued'
     and ks.id = ti.station_id
     and ks.kind = 'drink'
     and private.pos_item_waiting(ti.id);
  get diagnostics v_called = row_count;

  insert into public.ticket_item_companions (tenant_id, ticket_item_id, station_id)
  select t.tenant_id, ti.id, mi.kitchen_companion_station_id
    from public.ticket_items ti
    join public.tickets t on t.id = ti.ticket_id
    join public.menu_items mi on mi.id = ti.menu_item_id
    join public.kitchen_stations cs on cs.id = mi.kitchen_companion_station_id and cs.active and cs.kind = 'drink'
   where ti.ticket_id = any (v_tickets)
     and ti.cancelled_at is null
     and ti.prep_status in ('queued', 'preparing')
  on conflict (ticket_item_id) do nothing;
  get diagnostics v_parts = row_count;

  if v_called + v_parts > 0 then
    for v_poke in
      select distinct s.branch_id, s.id as session_id
        from public.tickets t
        join public.table_sessions s on s.id = t.session_id
        join public.ticket_items ti on ti.ticket_id = t.id
        left join public.ticket_item_companions c on c.ticket_item_id = ti.id
       where t.id = any (v_tickets)
         and (ti.called_at = now() or c.called_at = now())
    loop
      perform private.pos_poke(v_poke.branch_id, 'kitchen', v_poke.session_id);
    end loop;
  end if;
  return v_called + v_parts;
end;
$$;
revoke all on function private.pos_kitchen_overdue_drinks() from public, anon, authenticated;

select cron.schedule('hub-pos-cafe', '* * * * *', 'select private.pos_kitchen_overdue_drinks()');
