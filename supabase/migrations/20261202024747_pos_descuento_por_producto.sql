-- Descuento por producto (01/12/2026).
--
-- En el Cerro, con «2x1 en hamburguesas esta semana», no había cómo descontar un producto: la mesa tiene un
-- solo descuento (28/11/2026) y poner el 2x1 de las Clásicas reemplazaba el de las Triple. Nacho:
-- «que se pueda aplicar descuento por items, en porcentajes, como pasa cuando apretás el botón descuento».
--
-- · `pos_discounts.item_ids`: a qué renglones va el descuento (null = toda la mesa, como siempre).
--   Se guarda como monto (`kind = 'amount'`), calculado al ponerlo, y nunca baja más de lo que hoy suman esos
--   renglones (si se da de baja uno, el descuento se achica solo). `item_bp` guarda el porcentaje elegido,
--   para mostrarlo; null es el 2x1.
-- · Descuentos de productos distintos se suman. Uno nuevo sobre el mismo producto reemplaza al que tenía.
--   El de la mesa sigue siendo uno solo y va sobre lo que queda después de los de producto.
-- · `pos_add_item_discount`: lo pone (o lo pide, si quien carga no aprueba). `pos_decide_approval` lo aprueba.
--
-- Las funciones de siempre se cambian por parches sobre su texto: si el texto no es el esperado, la migración
-- frena sin tocar nada.

alter table public.pos_discounts
  add column item_ids uuid[],
  add column item_bp integer;

alter table public.pos_discounts
  add constraint pos_discounts_item_ids_chk
    check (item_ids is null or cardinality(item_ids) between 1 and 400),
  add constraint pos_discounts_item_bp_chk
    check (item_bp is null or (item_ids is not null and item_bp between 1 and 10000)),
  add constraint pos_discounts_item_amount_chk
    check (item_ids is null or kind = 'amount');

comment on column public.pos_discounts.item_ids is
  'Descuento por producto: los renglones (ticket_items) a los que va. Null = toda la mesa.';
comment on column public.pos_discounts.item_bp is
  'Descuento por producto: el porcentaje elegido (puntos básicos), para mostrarlo. Null = 2x1.';

-- Lo que hoy suman esos renglones de la mesa (sin los dados de baja).
create function private.pos_items_cents(p_session_id uuid, p_item_ids uuid[])
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(sum(ti.line_total_cents), 0)::bigint
    from public.ticket_items ti
    join public.tickets t on t.id = ti.ticket_id
   where ti.id = any (p_item_ids)
     and t.session_id = p_session_id
     and t.status <> 'cancelled'
     and ti.cancelled_at is null
$$;
revoke all on function private.pos_items_cents(uuid, uuid[]) from public, anon, authenticated;

-- Lo que bajan los descuentos por producto de la mesa.
create function private.pos_item_discounts_cents(p_session_id uuid)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(sum(least(d.value, private.pos_items_cents(p_session_id, d.item_ids))), 0)::bigint
    from public.pos_discounts d
   where d.session_id = p_session_id and d.status = 'active' and d.item_ids is not null
$$;
revoke all on function private.pos_item_discounts_cents(uuid) from public, anon, authenticated;

-- ─── La cuenta: primero los de producto, después el de la mesa sobre lo que queda ─────────────────────────
do $patch$
declare
  v_def text := pg_get_functiondef('private.pos_bill(uuid)'::regprocedure);
  v_new text := v_def;
  v_old text;
begin
  v_old := v_new;
  v_new := replace(v_new, $a$  v_deposit bigint := 0;
begin$a$, $b$  v_deposit bigint := 0;
  v_item_off bigint := 0;
  v_base bigint;
begin$b$);
  if v_new = v_old then raise exception 'private.pos_bill: no está el declare esperado'; end if;

  v_old := v_new;
  v_new := replace(v_new, $a$  select coalesce(sum(d.value) filter (where d.kind = 'percent'), 0),
         coalesce(sum(d.value) filter (where d.kind = 'amount'), 0)
    into v_pct, v_off
    from public.pos_discounts d
   where d.session_id = p_session_id and d.status = 'active';
  discount_cents := least(
    subtotal_cents,
    ((subtotal_cents * least(v_pct, 10000) + 500000) / 1000000) * 100 + v_off
  );$a$, $b$  -- Descuento por producto (01/12/2026): un monto sobre esos renglones, nunca más de lo que hoy suman.
  -- El de la mesa (porcentaje o monto) va sobre lo que queda después de esos.
  v_item_off := private.pos_item_discounts_cents(p_session_id);
  select coalesce(sum(d.value) filter (where d.kind = 'percent'), 0),
         coalesce(sum(d.value) filter (where d.kind = 'amount'), 0)
    into v_pct, v_off
    from public.pos_discounts d
   where d.session_id = p_session_id and d.status = 'active' and d.item_ids is null;
  v_base := greatest(subtotal_cents - v_item_off, 0);
  discount_cents := least(
    subtotal_cents,
    v_item_off + ((v_base * least(v_pct, 10000) + 500000) / 1000000) * 100 + v_off
  );$b$);
  if v_new = v_old then raise exception 'private.pos_bill: no está el cálculo de descuentos esperado'; end if;

  execute v_new;
end
$patch$;

-- ─── La cuenta para la pantalla: cada descuento con lo que baja y a qué productos va ───────────────────────
do $patch$
declare
  v_def text := pg_get_functiondef('public.pos_bill(uuid)'::regprocedure);
  v_new text := v_def;
  v_old text;
begin
  v_old := v_new;
  v_new := replace(v_new, $a$  v_bill record;
begin$a$, $b$  v_bill record;
  v_item_off bigint;
begin$b$);
  if v_new = v_old then raise exception 'public.pos_bill: no está el declare esperado'; end if;

  v_old := v_new;
  v_new := replace(v_new, $a$  select * into v_bill from private.pos_bill(p_session_id);

  return jsonb_build_object($a$, $b$  select * into v_bill from private.pos_bill(p_session_id);
  v_item_off := private.pos_item_discounts_cents(p_session_id);

  return jsonb_build_object($b$);
  if v_new = v_old then raise exception 'public.pos_bill: no está la lectura de la cuenta esperada'; end if;

  v_old := v_new;
  v_new := replace(v_new, $a$        'id', d.id, 'kind', d.kind, 'value', d.value, 'reason', d.reason,
        'amount_cents', case
          when d.kind = 'percent' then ((v_bill.subtotal_cents * d.value + 500000) / 1000000) * 100
          else d.value
        end,$a$, $b$        'id', d.id, 'kind', d.kind, 'value', d.value, 'reason', d.reason,
        'item_ids', d.item_ids, 'item_bp', d.item_bp,
        'amount_cents', case
          when d.item_ids is not null then least(d.value, private.pos_items_cents(v_session.id, d.item_ids))
          when d.kind = 'percent'
            then ((greatest(v_bill.subtotal_cents - v_item_off, 0) * d.value + 500000) / 1000000) * 100
          else d.value
        end,$b$);
  if v_new = v_old then raise exception 'public.pos_bill: no está la lista de descuentos esperada'; end if;

  execute v_new;
end
$patch$;

-- ─── El descuento de la mesa no toca los de producto ──────────────────────────────────────────────────────
do $patch$
declare
  v_def text := pg_get_functiondef('public.pos_add_discount(uuid, text, bigint, text)'::regprocedure);
  v_new text := v_def;
  v_old text;
begin
  v_old := v_new;
  v_new := replace(v_new, $a$    from public.pos_discounts d
   where d.session_id = p_session_id and d.status = 'active';

  if not v_closes then$a$, $b$    from public.pos_discounts d
   where d.session_id = p_session_id and d.status = 'active' and d.item_ids is null;

  if not v_closes then$b$);
  if v_new = v_old then raise exception 'pos_add_discount: no está la lectura del descuento actual'; end if;

  v_old := v_new;
  v_new := replace(v_new, $a$     where d.session_id = p_session_id and d.status = 'active' and d.kind = p_kind and d.value = p_value
       and (select count(*) from public.pos_discounts x where x.session_id = p_session_id and x.status = 'active') = 1$a$,
    $b$     where d.session_id = p_session_id and d.status = 'active' and d.item_ids is null
       and d.kind = p_kind and d.value = p_value
       and (select count(*) from public.pos_discounts x
             where x.session_id = p_session_id and x.status = 'active' and x.item_ids is null) = 1$b$);
  if v_new = v_old then raise exception 'pos_add_discount: no está la regla de «el mismo»'; end if;

  v_old := v_new;
  v_new := replace(v_new, $a$     where d.session_id = p_session_id and d.status = 'active' and d.approval_id is null$a$,
    $b$     where d.session_id = p_session_id and d.status = 'active' and d.approval_id is null and d.item_ids is null$b$);
  if v_new = v_old then raise exception 'pos_add_discount: no está el control de doble toque'; end if;

  v_old := v_new;
  v_new := replace(v_new, $a$         where d.session_id = p_session_id and d.status = 'active'
        returning d.id, d.kind, d.value, d.reason$a$, $b$         where d.session_id = p_session_id and d.status = 'active' and d.item_ids is null
        returning d.id, d.kind, d.value, d.reason$b$);
  if v_new = v_old then raise exception 'pos_add_discount: no está el reemplazo'; end if;

  execute v_new;
end
$patch$;

-- ─── Aprobar: el de producto reemplaza solo al de esos productos ──────────────────────────────────────────
do $patch$
declare
  v_def text := pg_get_functiondef('public.pos_decide_approval(uuid, boolean, text)'::regprocedure);
  v_new text := v_def;
  v_old text;
begin
  v_old := v_new;
  v_new := replace(v_new, $a$  v_closes boolean;
begin$a$, $b$  v_closes boolean;
  v_items uuid[];
begin$b$);
  if v_new = v_old then raise exception 'pos_decide_approval: no está el declare esperado'; end if;

  v_old := v_new;
  v_new := replace(v_new, $a$    if v_approval.kind = 'discount' then
      select * into v_bill from private.pos_bill(v_approval.session_id);
      v_closes := (v_approval.payload ->> 'kind') = 'amount' and v_bill.remaining_cents > 0
                  and (v_approval.payload ->> 'value')::bigint >= v_bill.remaining_cents;
      if not v_closes then
        update public.pos_discounts d
           set status = 'removed', removed_at = now(), removed_by = v_uid, removed_by_name = v_name
         where d.session_id = v_approval.session_id and d.status = 'active';
      end if;
      insert into public.pos_discounts (
        tenant_id, branch_id, session_id, kind, value, reason, approval_id, created_by, created_by_name, approved_by_name
      ) values (
        v_approval.tenant_id, v_approval.branch_id, v_approval.session_id, v_approval.payload ->> 'kind',
        (v_approval.payload ->> 'value')::bigint, v_approval.payload ->> 'reason', v_approval.id,
        v_approval.requested_by, v_approval.requested_by_name, v_name
      );$a$, $b$    if v_approval.kind = 'discount' then
      -- Descuento por producto (01/12/2026): reemplaza solo al que ya tenían esos productos.
      if jsonb_typeof(v_approval.payload -> 'item_ids') = 'array' then
        select array_agg(e.x::uuid order by e.x::uuid) into v_items
          from jsonb_array_elements_text(v_approval.payload -> 'item_ids') as e(x);
      end if;
      select * into v_bill from private.pos_bill(v_approval.session_id);
      v_closes := v_items is null and (v_approval.payload ->> 'kind') = 'amount' and v_bill.remaining_cents > 0
                  and (v_approval.payload ->> 'value')::bigint >= v_bill.remaining_cents;
      if v_items is not null then
        update public.pos_discounts d
           set status = 'removed', removed_at = now(), removed_by = v_uid, removed_by_name = v_name
         where d.session_id = v_approval.session_id and d.status = 'active' and d.item_ids && v_items;
      elsif not v_closes then
        update public.pos_discounts d
           set status = 'removed', removed_at = now(), removed_by = v_uid, removed_by_name = v_name
         where d.session_id = v_approval.session_id and d.status = 'active' and d.item_ids is null;
      end if;
      insert into public.pos_discounts (
        tenant_id, branch_id, session_id, kind, value, reason, approval_id, created_by, created_by_name, approved_by_name,
        item_ids, item_bp
      ) values (
        v_approval.tenant_id, v_approval.branch_id, v_approval.session_id, v_approval.payload ->> 'kind',
        (v_approval.payload ->> 'value')::bigint, v_approval.payload ->> 'reason', v_approval.id,
        v_approval.requested_by, v_approval.requested_by_name, v_name,
        v_items, case when v_items is not null then (v_approval.payload ->> 'item_bp')::integer end
      );$b$);
  if v_new = v_old then raise exception 'pos_decide_approval: no está la rama del descuento esperada'; end if;

  execute v_new;
end
$patch$;

-- ─── Poner (o pedir) un descuento a productos de la cuenta ────────────────────────────────────────────────
create function public.pos_add_item_discount(
  p_session_id uuid,
  p_item_ids uuid[],
  p_rule text,
  p_bp integer,
  p_reason text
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
  v_scope bigint;
  v_amount bigint;
  v_bp integer;
  v_reason text;
  v_items text;
  v_label text;
  v_payload jsonb;
  v_discount_id uuid;
  v_approval_id uuid;
  v_bill record;
  v_replaced jsonb := '[]'::jsonb;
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
  if v_ids is null or cardinality(v_ids) > 400 then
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

  v_scope := private.pos_items_cents(p_session_id, v_ids);
  if p_rule = 'percent' then
    v_bp := p_bp;
    -- Redondeado al peso, como el descuento de la mesa.
    v_amount := ((v_scope * p_bp + 500000) / 1000000) * 100;
  else
    -- 2x1: de la más cara a la más barata, va gratis una de cada dos.
    v_bp := null;
    select coalesce(sum(u.unit) filter (where u.rn % 2 = 0), 0)
      into v_amount
      from (
        select x.unit, row_number() over (order by x.unit desc, x.created_at, x.id, x.k) as rn
          from (
            select ti.id, ti.created_at, ti.line_total_cents / greatest(ti.quantity, 1) as unit, g.k
              from public.ticket_items ti
              join public.tickets t on t.id = ti.ticket_id
             cross join lateral generate_series(1, greatest(ti.quantity, 0)) as g(k)
             where ti.id = any (v_ids) and t.session_id = p_session_id
               and t.status <> 'cancelled' and ti.cancelled_at is null
          ) x
      ) u;
  end if;
  v_amount := least(v_amount, v_scope);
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
  select string_agg(s.q || ' × ' || s.name, ', ' order by s.first_at)
    into v_items
    from (
      select mi.name, sum(ti.quantity) as q, min(ti.created_at) as first_at
        from public.ticket_items ti
        join public.menu_items mi on mi.id = ti.menu_item_id
       where ti.id = any (v_ids)
       group by mi.name
    ) s;
  v_label := case when p_rule = '2x1' then '2x1' else private.pos_discount_label('percent', v_bp) end;

  -- Ese producto ya tiene ese mismo descuento: no se pone otra vez.
  select d.id into v_discount_id
    from public.pos_discounts d
   where d.session_id = p_session_id and d.status = 'active' and d.item_ids = v_ids
     and d.value = v_amount and d.item_bp is not distinct from v_bp
   limit 1;
  if v_discount_id is not null then
    return jsonb_build_object('applied', true, 'discount_id', v_discount_id, 'approval_id', null, 'duplicate', true,
                              'same', true, 'replaced', '[]'::jsonb)
           || private.pos_session_result(p_session_id);
  end if;

  if v_role = 'owner' or v_role::text = any (v_settings.approver_roles) or not v_settings.discount_needs_approval then
    -- Uno nuevo sobre el mismo producto reemplaza al que tenía. Los de otros productos y el de la mesa siguen.
    with gone as (
      update public.pos_discounts d
         set status = 'removed', removed_at = now(), removed_by = v_uid, removed_by_name = v_name
       where d.session_id = p_session_id and d.status = 'active' and d.item_ids && v_ids
      returning d.id, d.kind, d.value, d.reason, d.item_ids, d.item_bp
    )
    select coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'kind', g.kind, 'value', g.value, 'reason', g.reason,
                                                 'item_ids', g.item_ids, 'item_bp', g.item_bp)), '[]'::jsonb)
      into v_replaced
      from gone g;
    insert into public.pos_discounts (
      tenant_id, branch_id, session_id, kind, value, reason, created_by, created_by_name, item_ids, item_bp
    ) values (
      v_tenant, v_session.branch_id, p_session_id, 'amount', v_amount, v_reason, v_uid, v_name, v_ids, v_bp
    ) returning id into v_discount_id;
    select * into v_bill from private.pos_bill(p_session_id);
    if v_bill.overpaid_cents > 0 then
      raise exception 'discount_exceeds_remaining' using errcode = '22023';
    end if;
    perform private.pos_poke(v_session.branch_id, 'floor', p_session_id);
    return jsonb_build_object('applied', true, 'discount_id', v_discount_id, 'approval_id', null, 'duplicate', false,
                              'same', false, 'replaced', v_replaced)
           || private.pos_session_result(p_session_id);
  end if;

  v_payload := jsonb_build_object('kind', 'amount', 'value', v_amount, 'reason', v_reason,
                                  'item_ids', to_jsonb(v_ids), 'item_bp', v_bp, 'items', v_items);
  select a.id into v_approval_id
    from public.pos_approvals a
   where a.session_id = p_session_id and a.kind = 'discount' and a.status = 'pending' and a.requested_by = v_uid
     and a.payload = v_payload
   limit 1;
  if v_approval_id is not null then
    return jsonb_build_object('applied', false, 'discount_id', null, 'approval_id', v_approval_id, 'duplicate', true,
                              'same', false, 'replaced', '[]'::jsonb)
           || private.pos_session_result(p_session_id);
  end if;

  insert into public.pos_approvals (tenant_id, branch_id, kind, session_id, payload, summary, requested_by, requested_by_name)
  values (
    v_tenant, v_session.branch_id, 'discount', p_session_id, v_payload,
    left(v_label || ' · ' || v_reason || ' · ' || coalesce(v_items, ''), 200), v_uid, v_name
  ) returning id into v_approval_id;
  perform private.pos_poke(v_session.branch_id, 'approvals', p_session_id);
  return jsonb_build_object('applied', false, 'discount_id', null, 'approval_id', v_approval_id, 'duplicate', false,
                            'same', false, 'replaced', '[]'::jsonb)
         || private.pos_session_result(p_session_id);
end;
$$;
revoke all on function public.pos_add_item_discount(uuid, uuid[], text, integer, text) from public, anon;
grant execute on function public.pos_add_item_discount(uuid, uuid[], text, integer, text) to authenticated;
