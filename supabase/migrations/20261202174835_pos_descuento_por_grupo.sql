-- Descuento a varios productos o a un grupo de la carta (02/12/2026).
--
-- Nacho: «poder poner descuentos por items o grupos, no que sea solo por mesa». Desde la noche anterior se podía
-- descontar de a un producto (`20261202024747_pos_descuento_por_producto`); ahora el botón «Descuento» deja elegir
-- toda la mesa, un grupo de la carta (Hamburguesas) o los productos que hagan falta, todos en un solo descuento.
--
-- Con varios productos en un mismo descuento aparecen dos casos que antes no importaban:
--
-- · **Dar de baja algo que estaba en un descuento.** El monto quedaba fijo, con tope en lo que siguen sumando esos
--   renglones: con un 2x1 de dos hamburguesas, dar de baja una dejaba gratis la otra. Ahora se calcula siempre por su
--   regla sobre lo que sigue en la cuenta (`private.pos_item_rule_cents`): el 2x1 de una sola no descuenta nada y el
--   20 % es el 20 % de lo que queda. El monto guardado es el máximo que se aprobó.
-- · **Poner otro descuento a una parte del grupo.** El nuevo reemplazaba al grupo entero: con 20 % en toda la comida,
--   el 2x1 de las hamburguesas le sacaba el 20 % a las papas. Ahora los demás productos conservan el suyo
--   (`private.pos_trim_item_discounts`).
--
-- `pos_bill` devuelve además la categoría de cada renglón (para ofrecer los grupos), y los que listan descuentos (la
-- cuenta, la factura y el resumen del turno) usan una sola cuenta: `private.pos_discount_amount`.
--
-- Las funciones de siempre se cambian por parches sobre su texto: si el texto no es el esperado, la migración frena
-- sin tocar nada.

-- ─── Lo que baja un descuento de producto, por su regla y sobre lo que sigue en la cuenta ──────────────────
create function private.pos_item_rule_cents(p_session_id uuid, p_item_ids uuid[], p_bp integer)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select case
    -- Un porcentaje, redondeado al peso como el de la mesa.
    when p_bp is not null then least(((s.cents * p_bp + 500000) / 1000000) * 100, s.cents)
    -- 2x1: de la unidad más cara a la más barata, va gratis una de cada dos.
    else least((
      select coalesce(sum(u.unit) filter (where u.rn % 2 = 0), 0)::bigint
        from (
          select x.unit, row_number() over (order by x.unit desc, x.created_at, x.id, x.k) as rn
            from (
              select ti.id, ti.created_at, ti.line_total_cents / greatest(ti.quantity, 1) as unit, g.k
                from public.ticket_items ti
                join public.tickets t on t.id = ti.ticket_id
               cross join lateral generate_series(1, greatest(ti.quantity, 0)) as g(k)
               where ti.id = any (p_item_ids)
                 and t.session_id = p_session_id
                 and t.status <> 'cancelled'
                 and ti.cancelled_at is null
            ) x
        ) u
    ), s.cents)
  end
  from (select private.pos_items_cents(p_session_id, p_item_ids) as cents) s
$$;
revoke all on function private.pos_item_rule_cents(uuid, uuid[], integer) from public, anon, authenticated;

comment on function private.pos_item_rule_cents(uuid, uuid[], integer) is
  'Lo que baja hoy un descuento de producto: p_bp puntos básicos de esos renglones, o el 2x1 (null), sobre lo que sigue en la cuenta.';

-- Lo que bajan los descuentos de producto de la mesa. Nunca más que el monto con el que se pusieron (o se aprobaron).
create or replace function private.pos_item_discounts_cents(p_session_id uuid)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(sum(least(d.value, private.pos_item_rule_cents(p_session_id, d.item_ids, d.item_bp))), 0)::bigint
    from public.pos_discounts d
   where d.session_id = p_session_id and d.status = 'active' and d.item_ids is not null
$$;

-- Lo que baja un descuento en una cuenta de ese consumo. La usan todos los que los listan.
create function private.pos_discount_amount(p_discount public.pos_discounts, p_subtotal_cents bigint)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when p_discount.item_ids is not null then
      least(p_discount.value,
            private.pos_item_rule_cents(p_discount.session_id, p_discount.item_ids, p_discount.item_bp))
    -- El de la mesa va sobre lo que queda después de los de producto.
    when p_discount.kind = 'percent' then
      ((greatest(p_subtotal_cents - private.pos_item_discounts_cents(p_discount.session_id), 0) * p_discount.value
        + 500000) / 1000000) * 100
    else p_discount.value
  end
$$;
revoke all on function private.pos_discount_amount(public.pos_discounts, bigint) from public, anon, authenticated;

-- ─── Poner otro descuento a una parte: los demás productos conservan el suyo ───────────────────────────────
-- Saca esos renglones de los descuentos de producto que ya los tenían. El que se queda sin nada (o con una sola
-- unidad de un 2x1) queda quitado; el resto sigue con los productos que le quedan.
create function private.pos_trim_item_discounts(p_session_id uuid, p_item_ids uuid[], p_uid uuid, p_name text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.pos_discounts%rowtype;
  v_rest uuid[];
  v_value bigint;
  v_replaced jsonb := '[]'::jsonb;
  v_trimmed jsonb := '[]'::jsonb;
begin
  for v_row in
    select *
      from public.pos_discounts d
     where d.session_id = p_session_id and d.status = 'active' and d.item_ids && p_item_ids
     order by d.created_at, d.id
       for update
  loop
    select array_agg(u.x order by u.x) into v_rest
      from unnest(v_row.item_ids) as u(x)
     where not (u.x = any (p_item_ids));
    v_value := case
      when v_rest is null then 0
      else least(v_row.value, private.pos_item_rule_cents(p_session_id, v_rest, v_row.item_bp))
    end;
    if v_value < 1 then
      update public.pos_discounts
         set status = 'removed', removed_at = now(), removed_by = p_uid, removed_by_name = p_name
       where id = v_row.id;
      v_replaced := v_replaced || jsonb_build_object(
        'id', v_row.id, 'kind', v_row.kind, 'value', v_row.value, 'reason', v_row.reason,
        'item_ids', v_row.item_ids, 'item_bp', v_row.item_bp);
    else
      update public.pos_discounts set item_ids = v_rest, value = v_value where id = v_row.id;
      v_trimmed := v_trimmed || jsonb_build_object(
        'id', v_row.id, 'value', v_row.value, 'item_ids', v_row.item_ids, 'item_bp', v_row.item_bp);
    end if;
  end loop;
  return jsonb_build_object('replaced', v_replaced, 'trimmed', v_trimmed);
end;
$$;
revoke all on function private.pos_trim_item_discounts(uuid, uuid[], uuid, text) from public, anon, authenticated;

-- ─── Poner (o pedir) un descuento a productos de la cuenta ────────────────────────────────────────────────
create or replace function public.pos_add_item_discount(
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

  v_bp := case when p_rule = 'percent' then p_bp end;
  v_amount := private.pos_item_rule_cents(p_session_id, v_ids, v_bp);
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

  -- Esos productos ya tienen ese mismo descuento: no se pone otra vez.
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

  if v_role = 'owner' or v_role::text = any (v_settings.approver_roles) or not v_settings.discount_needs_approval then
    -- Cada producto tiene un solo descuento: el nuevo reemplaza al que tenían estos. Los de otros productos (también
    -- los que compartían descuento con estos) y el de la mesa siguen.
    v_gone := private.pos_trim_item_discounts(p_session_id, v_ids, v_uid, v_name);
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
                              'same', false)
           || v_gone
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
                              'same', false, 'replaced', '[]'::jsonb, 'trimmed', '[]'::jsonb)
           || private.pos_session_result(p_session_id);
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
revoke all on function public.pos_add_item_discount(uuid, uuid[], text, integer, text) from public, anon;
grant execute on function public.pos_add_item_discount(uuid, uuid[], text, integer, text) to authenticated;

-- ─── Aprobar: la misma regla que al ponerlo directo ────────────────────────────────────────────────────────
do $patch$
declare
  v_def text := pg_get_functiondef('public.pos_decide_approval(uuid, boolean, text)'::regprocedure);
  v_new text;
begin
  v_new := replace(v_def, $a$      if v_items is not null then
        update public.pos_discounts d
           set status = 'removed', removed_at = now(), removed_by = v_uid, removed_by_name = v_name
         where d.session_id = v_approval.session_id and d.status = 'active' and d.item_ids && v_items;
      elsif not v_closes then$a$, $b$      if v_items is not null then
        -- Los productos que compartían descuento con estos conservan el suyo (02/12/2026).
        perform private.pos_trim_item_discounts(v_approval.session_id, v_items, v_uid, v_name);
      elsif not v_closes then$b$);
  if v_new = v_def then raise exception 'pos_decide_approval: no está el reemplazo por producto esperado'; end if;
  execute v_new;
end
$patch$;

-- ─── La cuenta para la pantalla: la categoría de cada renglón y lo que baja cada descuento ─────────────────
do $patch$
declare
  v_def text := pg_get_functiondef('public.pos_bill(uuid)'::regprocedure);
  v_new text := v_def;
  v_old text;
begin
  v_old := v_new;
  v_new := replace(v_new, $a$        'line_total_cents', ti.line_total_cents, 'modifiers', ti.modifiers, 'notes', ti.notes,
        'paid_units', private.pos_paid_units(v_session.id, ti.id)
      ) order by t.submitted_at, ti.created_at, ti.id), '[]'::jsonb)
      from public.tickets t
      join public.ticket_items ti on ti.ticket_id = t.id
      join public.menu_items mi on mi.id = ti.menu_item_id
      where$a$, $b$        'line_total_cents', ti.line_total_cents, 'modifiers', ti.modifiers, 'notes', ti.notes,
        'paid_units', private.pos_paid_units(v_session.id, ti.id),
        -- El grupo de la carta, para descontar «Hamburguesas» de una (02/12/2026).
        'category_id', mi.category_id, 'category', mc.name
      ) order by t.submitted_at, ti.created_at, ti.id), '[]'::jsonb)
      from public.tickets t
      join public.ticket_items ti on ti.ticket_id = t.id
      join public.menu_items mi on mi.id = ti.menu_item_id
      left join public.menu_categories mc on mc.id = mi.category_id
      where$b$);
  if v_new = v_old then raise exception 'public.pos_bill: no están los renglones esperados'; end if;

  v_old := v_new;
  v_new := replace(v_new, $a$        'amount_cents', case
          when d.item_ids is not null then least(d.value, private.pos_items_cents(v_session.id, d.item_ids))
          when d.kind = 'percent'
            then ((greatest(v_bill.subtotal_cents - v_item_off, 0) * d.value + 500000) / 1000000) * 100
          else d.value
        end,$a$, $b$        'amount_cents', private.pos_discount_amount(d, v_bill.subtotal_cents),$b$);
  if v_new = v_old then raise exception 'public.pos_bill: no está el monto de cada descuento esperado'; end if;

  -- Lo que bajan los de producto ya lo calcula `pos_discount_amount`.
  v_old := v_new;
  v_new := replace(v_new, $a$  v_bill record;
  v_item_off bigint;
begin$a$, $b$  v_bill record;
begin$b$);
  if v_new = v_old then raise exception 'public.pos_bill: no está el declare esperado'; end if;

  v_old := v_new;
  v_new := replace(v_new, $a$  select * into v_bill from private.pos_bill(p_session_id);
  v_item_off := private.pos_item_discounts_cents(p_session_id);
$a$, $b$  select * into v_bill from private.pos_bill(p_session_id);
$b$);
  if v_new = v_old then raise exception 'public.pos_bill: no está la lectura de la cuenta esperada'; end if;

  execute v_new;
end
$patch$;

-- ─── La factura y el resumen del turno: el mismo monto por descuento que la cuenta ─────────────────────────
-- Con uno de producto y uno de la mesa a la vez, calculaban el de la mesa sobre todo el consumo: la lista no sumaba lo
-- que se descontó.
do $patch$
declare
  v_def text := pg_get_functiondef('public.pos_invoice_context(uuid)'::regprocedure);
  v_new text;
begin
  v_new := replace(v_def, $a$        'amount_cents', case
          when d.kind = 'percent' then ((v_bill.subtotal_cents * d.value + 500000) / 1000000) * 100
          else d.value
        end$a$, $b$        'amount_cents', private.pos_discount_amount(d, v_bill.subtotal_cents)$b$);
  if v_new = v_def then raise exception 'pos_invoice_context: no está el monto de cada descuento esperado'; end if;
  execute v_new;
end
$patch$;

do $patch$
declare
  v_def text := pg_get_functiondef('private.pos_shift_summary(uuid)'::regprocedure);
  v_new text;
begin
  v_new := replace(v_def, $a$        'amount_cents', case
          when d.kind = 'percent' then ((cb.subtotal_cents * d.value + 500000) / 1000000) * 100
          else d.value
        end,$a$, $b$        'amount_cents', private.pos_discount_amount(d, cb.subtotal_cents),$b$);
  if v_new = v_def then raise exception 'pos_shift_summary: no está el monto de cada descuento esperado'; end if;
  execute v_new;
end
$patch$;
