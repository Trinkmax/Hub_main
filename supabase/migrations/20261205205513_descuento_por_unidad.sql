-- Descuento a una sola unidad de un producto repetido (HUB, 05/12/2026): «cuando en una misma mesa tenemos el mismo producto
-- repetido no te permite aplicarle un descuento a solo 1 producto, sino que se lo aplica a la totalidad de productos
-- repetidos». Y el audio del 04/12 a las 23:12: «de estas cuatro hamburguesas, algunos las pagan en efectivo y tienen un 10 %
-- de descuento, pero cuando le quiero aplicar a ese producto, me lo aplica sobre las cuatro y yo quiero aplicárselo a una».
--
-- Las 4 hamburguesas suelen ser un solo renglón (cantidad 4). Para descontar una, esa unidad pasa a su propio renglón, como si
-- se hubiera pedido aparte: el cobro por producto, las bajas, las promos y el papel siguen funcionando igual. No se parte lo
-- que se está preparando en una cocina o una barra (la cocina lo vería cambiar), lo que tiene una baja pedida (la baja quedaría
-- a medias) ni lo que está en una promo del bar (la promo se volvería a calcular sobre menos unidades).

set local lock_timeout = '4s';

create function pg_temp.unidad_patch(p_fn regprocedure, p_from text, p_to text)
returns void
language plpgsql
as $$
declare
  v_def text := pg_get_functiondef(p_fn);
begin
  if (length(v_def) - length(replace(v_def, p_from, ''))) <> length(p_from) then
    raise exception 'unidad_patch: % no está una sola vez en %', p_from, p_fn;
  end if;
  execute replace(v_def, p_from, p_to);
end;
$$;

-- Lo que baja un descuento sobre unas unidades (el renglón repetido una vez por unidad, como en los cobros por producto). La
-- misma cuenta que `private.pos_item_rule_cents` sobre renglones enteros.
create function private.pos_unit_rule_cents(p_session_id uuid, p_units uuid[], p_bp integer)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  with units as (
    select ti.id, ti.created_at, ti.line_total_cents / greatest(ti.quantity, 1) as unit,
           row_number() over (partition by ti.id order by ti.id) as k
      from unnest(coalesce(p_units, '{}'::uuid[])) as u(x)
      join public.ticket_items ti on ti.id = u.x
      join public.tickets t on t.id = ti.ticket_id
     where t.session_id = p_session_id and t.status <> 'cancelled' and ti.cancelled_at is null
  ), scope as (
    select coalesce(sum(unit), 0)::bigint as cents from units
  )
  select case
    -- Un porcentaje, redondeado al peso como el de la mesa.
    when p_bp is not null then least(((s.cents * p_bp + 500000) / 1000000) * 100, s.cents)
    -- 2x1: de la unidad más cara a la más barata, va gratis una de cada dos.
    else least((
      select coalesce(sum(r.unit) filter (where r.rn % 2 = 0), 0)::bigint
        from (select x.unit, row_number() over (order by x.unit desc, x.created_at, x.id, x.k) as rn from units x) r
    ), s.cents)
  end
  from scope s
$$;
revoke all on function private.pos_unit_rule_cents(uuid, uuid[], integer) from public, anon, authenticated;

-- Las unidades, en renglones propios: un renglón que se toma entero queda como está; de uno que se toma en parte, esa parte pasa
-- a un renglón nuevo, igual al de origen (misma tanda, mismo estado, mismas aclaraciones). Devuelve los renglones que cubren
-- exactamente esas unidades. Lo cobrado por producto queda en el de origen.
create function private.pos_take_units(p_session_id uuid, p_units uuid[])
returns uuid[]
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row record;
  v_item public.ticket_items%rowtype;
  v_fired boolean;
  v_new uuid;
  v_out uuid[] := '{}';
begin
  for v_row in
    select u.x as id, count(*)::integer as units
      from unnest(coalesce(p_units, '{}'::uuid[])) as u(x)
     where u.x is not null
     group by u.x
     order by u.x
  loop
    select ti.* into v_item
      from public.ticket_items ti
      join public.tickets t on t.id = ti.ticket_id
     where ti.id = v_row.id and t.session_id = p_session_id and t.status <> 'cancelled' and ti.cancelled_at is null
       for update of ti;
    if not found or v_row.units > v_item.quantity then
      raise exception 'items_invalid' using errcode = '22023';
    end if;
    select t.fired_at is not null into v_fired from public.tickets t where t.id = v_item.ticket_id;
    if v_row.units = v_item.quantity then
      v_out := v_out || v_item.id;
      continue;
    end if;
    if v_item.promo_use is not null then
      raise exception 'promo_has_price' using errcode = '22023';
    end if;
    if v_row.units > v_item.quantity - private.pos_paid_units(p_session_id, v_item.id) then
      raise exception 'items_already_paid' using errcode = '55000';
    end if;
    -- Lo que se está preparando en una cocina o una barra no se parte: la cocina lo vería cambiar. (Lo que todavía no se marchó,
    -- como una venta de mostrador o un segundo paso, no está en ninguna pantalla.)
    if v_fired and v_item.station_id is not null and v_item.prep_status in ('queued', 'preparing') then
      raise exception 'item_in_kitchen' using errcode = '55000';
    end if;
    -- Con su café (combos): solo servido y con el café ya hecho; si no, la barra vería un café de más o de menos.
    if exists (
      select 1 from public.ticket_item_companions c
       where c.ticket_item_id = v_item.id and (c.prep_status in ('queued', 'preparing') or v_item.prep_status <> 'served')
    ) then
      raise exception 'item_in_kitchen' using errcode = '55000';
    end if;
    -- Con una baja pedida, la baja quedaría a medias.
    if exists (
      select 1 from public.pos_approvals a
       where a.session_id = p_session_id and a.kind = 'void_item' and a.status = 'pending'
         and (a.payload ->> 'item_id') = v_item.id::text
    ) then
      raise exception 'item_void_pending' using errcode = '55000';
    end if;
    -- En una promo del bar (el 2x1 de las hamburguesas), la promo se volvería a calcular sobre menos unidades.
    if exists (
      select 1 from public.pos_discounts d
       where d.session_id = p_session_id and d.status = 'active' and d.promo_rule is not null
         and v_item.id = any (d.item_ids)
    ) then
      raise exception 'item_in_promo' using errcode = '55000';
    end if;
    update public.ticket_items
       set quantity = v_item.quantity - v_row.units,
           line_total_cents = v_item.unit_price_cents * (v_item.quantity - v_row.units)
     where id = v_item.id;
    insert into public.ticket_items (
      ticket_id, menu_item_id, quantity, unit_price_cents, line_total_cents, assigned_to_guest_id, notes, created_at,
      station_id, prep_status, started_at, ready_at, served_at, modifiers, called_at, called_by, promo_id, promo_use,
      promo_part, promo_refill, list_price_cents, promo_ids
    ) values (
      v_item.ticket_id, v_item.menu_item_id, v_row.units, v_item.unit_price_cents, v_item.unit_price_cents * v_row.units,
      v_item.assigned_to_guest_id, v_item.notes, v_item.created_at, v_item.station_id, v_item.prep_status,
      v_item.started_at, v_item.ready_at, v_item.served_at, v_item.modifiers, v_item.called_at, v_item.called_by,
      v_item.promo_id, v_item.promo_use, v_item.promo_part, v_item.promo_refill, v_item.list_price_cents, v_item.promo_ids
    ) returning id into v_new;
    v_out := v_out || v_new;
  end loop;
  return v_out;
end;
$$;
revoke all on function private.pos_take_units(uuid, uuid[]) from public, anon, authenticated;

-- Con el OK: un pedido por unidades se parte recién al aprobarlo.
select pg_temp.unidad_patch('public.pos_decide_approval(uuid, boolean, text)'::regprocedure,
  $a$          from jsonb_array_elements_text(v_approval.payload -> 'item_ids') as e(x);
      end if;$a$,
  $b$          from jsonb_array_elements_text(v_approval.payload -> 'item_ids') as e(x);
        -- Por unidades (05/12/2026): las que se eligieron pasan a su renglón al aprobar.
        if coalesce((v_approval.payload ->> 'per_unit')::boolean, false) then
          v_items := private.pos_take_units(v_approval.session_id, v_items);
        end if;
      end if;$b$);

-- El descuento a productos, ahora también a unas unidades (`p_units`: el renglón repetido una vez por unidad). Sin `p_units`,
-- como siempre: renglones enteros. Cambian los parámetros: se reemplaza entero.
drop function public.pos_add_item_discount(uuid, uuid[], text, integer, text);

create function public.pos_add_item_discount(
  p_session_id uuid, p_item_ids uuid[], p_rule text, p_bp integer, p_reason text, p_units boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tenant uuid;
  v_session public.table_sessions%rowtype;
  v_role public.tenant_role;
  v_settings public.pos_settings%rowtype;
  v_uid uuid := (select auth.uid());
  v_name text;
  v_ids uuid[];
  -- Por unidades: el renglón repetido una vez por unidad.
  v_units uuid[];
  v_per_unit boolean := coalesce(p_units, false);
  v_amount bigint;
  v_bp integer;
  v_reason text;
  v_items text;
  v_label text;
  v_payload jsonb;
  v_discount_id uuid;
  v_approval_id uuid;
  v_bill record;
  v_gone jsonb;
  -- Por unidades: los renglones que se parten (su descuento, si tenían, cubre una unidad menos).
  v_split uuid[];
begin
  select s.tenant_id into v_tenant from public.table_sessions s where s.id = p_session_id;
  if v_tenant is null then
    raise exception 'session_not_found' using errcode = 'P0002';
  end if;
  v_role := private.pos_require_role(v_tenant, 'owner', 'cashier', 'waiter', 'host');
  if p_rule is null or p_rule not in ('percent', '2x1')
     or (p_rule = 'percent' and (p_bp is null or p_bp < 1 or p_bp > 10000)) then
    raise exception 'discount_invalid' using errcode = '22023';
  end if;
  select array_agg(distinct u.x order by u.x) into v_ids
    from unnest(coalesce(p_item_ids, '{}'::uuid[])) as u(x)
   where u.x is not null;
  if v_per_unit then
    select array_agg(u.x order by u.x) into v_units
      from unnest(coalesce(p_item_ids, '{}'::uuid[])) as u(x)
     where u.x is not null;
  end if;
  if v_ids is null or cardinality(v_ids) > 400 or coalesce(cardinality(v_units), 0) > 400 then
    raise exception 'items_invalid' using errcode = '22023';
  end if;

  select * into v_session from public.table_sessions s where s.id = p_session_id for update;
  if v_session.status <> 'open' then
    raise exception 'session_not_open' using errcode = '55000';
  end if;
  -- Cada renglón tiene que ser de esta mesa y estar vivo.
  if exists (
    select 1
      from unnest(v_ids) as w(id)
     where not exists (
       select 1
         from public.ticket_items ti
         join public.tickets t on t.id = ti.ticket_id
        where ti.id = w.id and t.session_id = p_session_id and t.status <> 'cancelled' and ti.cancelled_at is null
     )
  ) then
    raise exception 'items_invalid' using errcode = '22023';
  end if;
  -- Por unidades: nunca más unidades de las que tiene el renglón.
  if v_per_unit and exists (
    select 1
      from (select u.x as id, count(*) as n from unnest(v_units) as u(x) group by u.x) w
      join public.ticket_items ti on ti.id = w.id
     where w.n > ti.quantity
  ) then
    raise exception 'items_invalid' using errcode = '22023';
  end if;

  if exists (select 1 from public.ticket_items ti where ti.id = any (v_ids) and ti.promo_use is not null) then
    raise exception 'promo_has_price' using errcode = '22023';
  end if;

  v_bp := case when p_rule = 'percent' then p_bp end;
  v_amount := case
    when v_per_unit then private.pos_unit_rule_cents(p_session_id, v_units, v_bp)
    else private.pos_item_rule_cents(p_session_id, v_ids, v_bp)
  end;
  if v_amount < 1 then
    raise exception 'discount_invalid' using errcode = '22023';
  end if;

  v_reason := nullif(left(btrim(coalesce(p_reason, '')), 200), '');
  if v_reason is null and p_rule = '2x1' then
    v_reason := 'Promo 2x1';
  end if;
  if v_reason is null then
    raise exception 'reason_required' using errcode = '22023';
  end if;

  v_settings := private.pos_settings_for(v_tenant);
  v_name := private.pos_actor_name(v_tenant, v_uid);
  -- «1 × Bacon burger TRIPLE»: por unidades, las que se eligieron.
  select string_agg(s.q || ' × ' || s.name, ', ' order by s.first_at)
    into v_items
    from (
      select mi.name, sum(case when v_per_unit then w.n else ti.quantity end) as q, min(ti.created_at) as first_at
        from (
          select u.x as id, count(*) as n
            from unnest(case when v_per_unit then v_units else v_ids end) as u(x)
           group by u.x
        ) w
        join public.ticket_items ti on ti.id = w.id
        join public.menu_items mi on mi.id = ti.menu_item_id
       group by mi.name
    ) s;
  v_label := case when p_rule = '2x1' then '2x1' else private.pos_discount_label('percent', v_bp) end;

  -- Esos productos ya tienen ese mismo descuento: no se pone otra vez (por unidades no: siempre son unidades nuevas).
  if not v_per_unit then
    select d.id into v_discount_id
      from public.pos_discounts d
     where d.session_id = p_session_id and d.status = 'active' and d.item_ids = v_ids
       and d.value = v_amount and d.item_bp is not distinct from v_bp
     limit 1;
    if v_discount_id is not null then
      return jsonb_build_object('applied', true, 'discount_id', v_discount_id, 'approval_id', null, 'duplicate', true,
                                'same', true, 'replaced', '[]'::jsonb, 'trimmed', '[]'::jsonb)
             || private.pos_session_result(p_session_id);
    end if;
  end if;

  if v_role = 'owner' or v_role::text = any (v_settings.approver_roles) or not v_settings.discount_needs_approval then
    -- Por unidades: esas unidades pasan a su propio renglón.
    if v_per_unit then
      select array_agg(w.id) into v_split
        from (select u.x as id, count(*) as n from unnest(v_units) as u(x) group by u.x) w
        join public.ticket_items ti on ti.id = w.id
       where w.n < ti.quantity;
      v_ids := private.pos_take_units(p_session_id, v_units);
      v_amount := private.pos_item_rule_cents(p_session_id, v_ids, v_bp);
    end if;
    -- Cada producto tiene un solo descuento: el nuevo reemplaza al que tenían estos. Los de otros productos (también
    -- los que compartían descuento con estos) y el de la mesa siguen.
    v_gone := private.pos_trim_item_discounts(p_session_id, v_ids, v_uid, v_name);
    -- El de un renglón partido ahora cubre una parte: cambió (y «Deshacer» no lo devolvería como estaba).
    if v_split is not null then
      v_gone := jsonb_set(v_gone, '{trimmed}', coalesce(v_gone -> 'trimmed', '[]'::jsonb) || coalesce((
        select jsonb_agg(jsonb_build_object('id', d.id, 'value', d.value, 'item_ids', d.item_ids, 'item_bp', d.item_bp))
          from public.pos_discounts d
         where d.session_id = p_session_id and d.status = 'active' and d.promo_rule is null and d.item_ids && v_split
      ), '[]'::jsonb));
    end if;
    insert into public.pos_discounts (
      tenant_id, branch_id, session_id, kind, value, reason, created_by, created_by_name, item_ids, item_bp
    ) values (
      v_tenant, v_session.branch_id, p_session_id, 'amount', v_amount, v_reason, v_uid, v_name, v_ids, v_bp
    ) returning id into v_discount_id;
    perform private.pos_refresh_promos(p_session_id);
    select * into v_bill from private.pos_bill(p_session_id);
    if v_bill.overpaid_cents > 0 then
      raise exception 'discount_exceeds_remaining' using errcode = '22023';
    end if;
    perform private.pos_poke(v_session.branch_id, 'floor', p_session_id);
    return jsonb_build_object('applied', true, 'discount_id', v_discount_id, 'approval_id', null, 'duplicate', false,
                              'same', false)
           || v_gone
           || private.pos_session_result(p_session_id);
  end if;

  v_payload := jsonb_build_object('kind', 'amount', 'value', v_amount, 'reason', v_reason,
                                  'item_ids', to_jsonb(case when v_per_unit then v_units else v_ids end),
                                  'item_bp', v_bp, 'items', v_items)
               || case when v_per_unit then jsonb_build_object('per_unit', true) else '{}'::jsonb end;
  -- Por unidades no: dos que piden lo mismo para una unidad cada uno son dos pedidos.
  if not v_per_unit then
    select a.id into v_approval_id
      from public.pos_approvals a
     where a.session_id = p_session_id and a.kind = 'discount' and a.status = 'pending' and a.requested_by = v_uid
       and a.payload = v_payload
     limit 1;
    if v_approval_id is not null then
      return jsonb_build_object('applied', false, 'discount_id', null, 'approval_id', v_approval_id, 'duplicate', true,
                                'same', false, 'replaced', '[]'::jsonb, 'trimmed', '[]'::jsonb)
             || private.pos_session_result(p_session_id);
    end if;
  end if;

  insert into public.pos_approvals (tenant_id, branch_id, kind, session_id, payload, summary, requested_by, requested_by_name)
  values (
    v_tenant, v_session.branch_id, 'discount', p_session_id, v_payload,
    left(v_label || ' · ' || v_reason || ' · ' || coalesce(v_items, ''), 200), v_uid, v_name
  ) returning id into v_approval_id;
  perform private.pos_poke(v_session.branch_id, 'approvals', p_session_id);
  return jsonb_build_object('applied', false, 'discount_id', null, 'approval_id', v_approval_id, 'duplicate', false,
                            'same', false, 'replaced', '[]'::jsonb, 'trimmed', '[]'::jsonb)
         || private.pos_session_result(p_session_id);
end;
$$;
revoke all on function public.pos_add_item_discount(uuid, uuid[], text, integer, text, boolean) from public, anon;
grant execute on function public.pos_add_item_discount(uuid, uuid[], text, integer, text, boolean)
  to authenticated, service_role;
