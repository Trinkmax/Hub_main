-- Compras por sucursal, entrega 1 (docs/features/compras.md › Por sucursal).
--
-- Pedido de Nacho (30/11/2026): «hazlo en compras también» (después de la Carta y Ventas por sucursal). Cada
-- sucursal cuenta, pide y recibe lo suyo: un conteo del Cerro arma y reemplaza borradores del Cerro, nunca los de
-- Alta Córdoba. Insumos, proveedores, recetas, zonas y ajustes siguen siendo del bar (las zonas y el stock deseado
-- de cada sucursal son la entrega 2). Lo que ya existe queda en la principal.
--
-- Lo viejo sigue andando mientras sube la app nueva: un conteo o un pedido sin sucursal toma la de su conteo o la
-- principal (disparadores), y `pur_events_between` acepta los mismos tres parámetros de antes.

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. La sucursal de cada conteo y de cada pedido (siempre una de su bar: FK compuesta, como Administración).
--    Sin `on delete restrict`: borrar un bar entero cascadea.
-- ─────────────────────────────────────────────────────────────────────────────

alter table public.pur_counts add column branch_id uuid;
alter table public.pur_orders add column branch_id uuid;

-- El relleno no es una modificación: el panel ordena el historial por `updated_at` y 40 pedidos viejos no
-- pueden aparecer como de esta semana.
alter table public.pur_counts disable trigger pur_counts_updated_at;
alter table public.pur_orders disable trigger pur_orders_updated_at;

update public.pur_counts c
   set branch_id = b.id
  from public.branches b
 where b.tenant_id = c.tenant_id and b.is_default and c.branch_id is null;

update public.pur_orders o
   set branch_id = coalesce(
         (select c.branch_id from public.pur_counts c where c.id = o.count_id and c.tenant_id = o.tenant_id),
         (select b.id from public.branches b where b.tenant_id = o.tenant_id and b.is_default))
 where o.branch_id is null;

alter table public.pur_counts enable trigger pur_counts_updated_at;
alter table public.pur_orders enable trigger pur_orders_updated_at;

alter table public.pur_counts alter column branch_id set not null;
alter table public.pur_orders alter column branch_id set not null;

alter table public.pur_counts
  add constraint pur_counts_branch_fk foreign key (branch_id, tenant_id) references public.branches (id, tenant_id);
alter table public.pur_orders
  add constraint pur_orders_branch_fk foreign key (branch_id, tenant_id) references public.branches (id, tenant_id);

comment on column public.pur_counts.branch_id is
  'Sucursal donde se contó (la del equipo de la cocina). Sus pedidos son de la misma sucursal.';
comment on column public.pur_orders.branch_id is
  'Sucursal a la que va el pedido (la de su conteo; a mano, la que se mira). Un borrador por proveedor y sucursal.';

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. Sin sucursal (la app vieja, Tex viejo): la de su conteo o la principal.
-- ─────────────────────────────────────────────────────────────────────────────

create function private.pur_tg_order_branch()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.branch_id is null and new.count_id is not null then
    select c.branch_id into new.branch_id
      from public.pur_counts c
     where c.id = new.count_id and c.tenant_id = new.tenant_id;
  end if;
  if new.branch_id is null then
    select b.id into new.branch_id
      from public.branches b
     where b.tenant_id = new.tenant_id and b.is_default;
  end if;
  return new;
end;
$$;

create trigger pur_counts_00_branch
  before insert on public.pur_counts
  for each row execute function private.pos_tg_default_branch();

create trigger pur_orders_00_branch
  before insert on public.pur_orders
  for each row execute function private.pur_tg_order_branch();

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. Un conteo abierto por sucursal (antes, uno por bar) e índices de lectura por sucursal.
-- ─────────────────────────────────────────────────────────────────────────────

drop index public.pur_counts_one_open;
create unique index pur_counts_one_open on public.pur_counts (tenant_id, branch_id) where status = 'open';
create index pur_counts_branch_idx on public.pur_counts (tenant_id, branch_id, status, count_date desc);
create index pur_orders_branch_status_idx on public.pur_orders (tenant_id, branch_id, status);

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. Mandar un conteo: los borradores que arma, junta, reemplaza y descarta son los de SU sucursal.
--    Igual que antes en todo lo demás.
-- ─────────────────────────────────────────────────────────────────────────────

create or replace function public.pur_submit_count(p_count_id uuid, p_orders jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count public.pur_counts%rowtype;
  v_order jsonb;
  v_supplier uuid;
  v_order_id uuid;
  v_base integer;
  v_created integer := 0;
  v_merged integer := 0;
  v_lines integer := 0;
  v_replaced integer := 0;
  v_emptied integer := 0;
  v_n integer;
begin
  select * into v_count from public.pur_counts where id = p_count_id for update;
  if not found then
    raise exception 'count_not_found' using errcode = 'P0002';
  end if;
  if public.user_role_in_tenant(v_count.tenant_id) is null
     or public.user_role_in_tenant(v_count.tenant_id)::text not in ('owner', 'kitchen', 'cashier') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if v_count.status <> 'open' then
    raise exception 'count_not_open' using errcode = '55000';
  end if;
  if p_orders is null or jsonb_typeof(p_orders) <> 'array' or jsonb_array_length(p_orders) > 200 then
    raise exception 'invalid_orders' using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_orders) o
    where jsonb_typeof(o -> 'lines') <> 'array'
       or jsonb_array_length(o -> 'lines') = 0
       or jsonb_array_length(o -> 'lines') > 500
  ) then
    raise exception 'invalid_order_lines' using errcode = '22023';
  end if;

  delete from public.pur_order_lines ol
   using public.pur_orders o
   where o.id = ol.order_id
     and o.tenant_id = v_count.tenant_id
     and o.branch_id = v_count.branch_id
     and o.status = 'draft'
     and ol.item_id in (
       select cl.item_id from public.pur_count_lines cl where cl.count_id = v_count.id
       union
       select nullif(l ->> 'item_id', '')::uuid
         from jsonb_array_elements(p_orders) o2, jsonb_array_elements(o2 -> 'lines') l
        where nullif(l ->> 'item_id', '') is not null
     );
  get diagnostics v_replaced = row_count;

  for v_order in select * from jsonb_array_elements(p_orders)
  loop
    v_supplier := nullif(v_order ->> 'supplier_id', '')::uuid;
    v_order_id := null;

    select o.id into v_order_id
      from public.pur_orders o
     where o.tenant_id = v_count.tenant_id
       and o.branch_id = v_count.branch_id
       and o.status = 'draft'
       and o.supplier_id is not distinct from v_supplier
     order by o.created_at desc
     limit 1
     for update;

    if v_order_id is null then
      insert into public.pur_orders (tenant_id, branch_id, count_id, supplier_id, status, expected_date, created_by)
      values (
        v_count.tenant_id, v_count.branch_id, v_count.id, v_supplier, 'draft',
        nullif(v_order ->> 'expected_date', '')::date, (select auth.uid())
      )
      returning id into v_order_id;
      v_created := v_created + 1;
    else
      update public.pur_orders
         set count_id = v_count.id,
             expected_date = coalesce(nullif(v_order ->> 'expected_date', '')::date, expected_date)
       where id = v_order_id;
      v_merged := v_merged + 1;
    end if;

    select coalesce(max(sort_order), 0) into v_base from public.pur_order_lines where order_id = v_order_id;

    insert into public.pur_order_lines (
      tenant_id, order_id, item_id, name, unit, pack_label, pack_size, counted_qty, count_state, target_qty,
      event_qty, event_names, in_transit_qty, suggested_packs, ordered_packs, sort_order
    )
    select
      v_count.tenant_id, v_order_id, l.item_id, left(btrim(l.name), 80), left(btrim(l.unit), 20),
      left(l.pack_label, 60), l.pack_size, l.counted_qty, l.count_state, l.target_qty,
      coalesce(l.event_qty, 0), coalesce(l.event_names, '{}'), coalesce(l.in_transit_qty, 0),
      l.suggested_packs, l.ordered_packs, v_base + (row_number() over ())::integer
    from jsonb_to_recordset(v_order -> 'lines') as l(
      item_id uuid, name text, unit text, pack_label text, pack_size numeric, counted_qty numeric,
      count_state text, target_qty numeric, event_qty numeric, event_names text[], in_transit_qty numeric,
      suggested_packs numeric, ordered_packs numeric
    );
    get diagnostics v_n = row_count;
    v_lines := v_lines + v_n;
  end loop;

  update public.pur_orders o
     set status = 'discarded', discard_reason = 'superseded', discarded_at = now(), discarded_by = (select auth.uid())
   where o.tenant_id = v_count.tenant_id
     and o.branch_id = v_count.branch_id
     and o.status = 'draft'
     and not exists (select 1 from public.pur_order_lines ol where ol.order_id = o.id);
  get diagnostics v_emptied = row_count;

  update public.pur_counts
     set status = 'sent', sent_at = now(), sent_by = (select auth.uid())
   where id = v_count.id;

  insert into public.audit_log (tenant_id, user_id, action, entity, entity_id, payload)
  values (
    v_count.tenant_id, (select auth.uid()), 'purchasing.count_sent', 'pur_count', v_count.id,
    jsonb_build_object(
      'created', v_created, 'merged', v_merged, 'lines', v_lines, 'replaced', v_replaced,
      'emptied', v_emptied, 'kind', v_count.kind, 'branch_id', v_count.branch_id
    )
  );

  return jsonb_build_object(
    'created', v_created, 'merged', v_merged, 'lines', v_lines, 'replaced', v_replaced, 'emptied', v_emptied
  );
end;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 5. Las fechas del calendario de una sucursal (las de Compras: lo que piden sus recetas). Sin sucursal, las de
--    todo el bar, como antes. Devuelve también la sucursal de cada fecha.
-- ─────────────────────────────────────────────────────────────────────────────

drop function public.pur_events_between(uuid, date, date);

create function public.pur_events_between(
  p_tenant_id uuid,
  p_from date,
  p_to date,
  p_branch_id uuid default null
)
returns table (
  scheduled_event_id uuid,
  event_date date,
  starts_at_local time without time zone,
  name text,
  template_id uuid,
  capacity integer,
  reserved_guests integer,
  branch_id uuid
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if public.user_role_in_tenant(p_tenant_id) is null
     or public.user_role_in_tenant(p_tenant_id)::text not in ('owner', 'kitchen', 'cashier') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_to < p_from or p_to > p_from + 62 then
    raise exception 'invalid_range' using errcode = '22023';
  end if;

  return query
  select
    se.id,
    se.event_date,
    se.starts_at_local,
    coalesce(nullif(btrim(se.name_override), ''), st.name, 'Evento')::text,
    se.template_id,
    se.capacity,
    coalesce((
      select sum(coalesce(r.actual_guests, r.estimated_guests, 0))::integer
      from public.salon_reservations r
      where r.scheduled_event_id = se.id
        and r.tenant_id = p_tenant_id
        and r.status::text not in ('cancelled', 'no_show')
    ), 0),
    se.branch_id
  from public.scheduled_events se
  left join public.scheduled_event_templates st on st.id = se.template_id
  where se.tenant_id = p_tenant_id
    and se.event_date between p_from and p_to
    and (p_branch_id is null or se.branch_id = p_branch_id)
  order by se.event_date, se.starts_at_local nulls last;
end;
$$;

revoke execute on function public.pur_events_between(uuid, date, date, uuid) from public, anon;
grant execute on function public.pur_events_between(uuid, date, date, uuid) to authenticated, service_role;
