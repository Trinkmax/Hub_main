-- ═════════════════════════════════════════════════════════════════════════════
-- Compras: la planilla de pedidos, producto por producto (reunión con Tomás Burgos, 02/12/2026)
-- ═════════════════════════════════════════════════════════════════════════════
-- Lo que se habló: «me gustaría ver una tabla producto por producto, y que una columna sea el proveedor, con un desplegable
-- de los que ya tengo registrados»; «azúcar Waggon no tiene, se la voy a pedir a Dulcar»; «que si Facio lo cambio por
-- Barracuda se me ordene con todo lo de Barracuda».
--
-- Dos funciones para que la planilla se guarde sola sin pisar a nadie:
--   · `pur_set_draft_packs`: cuánto se pide de varios renglones, solo si su pedido sigue para revisar.
--   · `pur_move_draft_line`: un renglón pasa al pedido para revisar de otro proveedor, en la misma sucursal (si no tiene uno,
--     se le arma). Solo este pedido; con `p_remember`, el insumo queda con ese proveedor.
-- No borra ni reescribe nada al aplicarse.

create function public.pur_set_draft_packs(p_tenant_id uuid, p_lines jsonb)
returns integer
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_orders uuid[];
  v_found integer;
  v_n integer;
begin
  if (select auth.uid()) is null or not public.user_can(p_tenant_id, 'purchasing') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) not between 1 and 500 then
    raise exception 'invalid_lines' using errcode = '22023';
  end if;
  select array_agg(distinct l.order_id), count(*) into v_orders, v_found
    from public.pur_order_lines l
    join jsonb_to_recordset(p_lines) as x(id uuid, packs numeric) on x.id = l.id
   where l.tenant_id = p_tenant_id;
  -- Con candado: si otro lo está mandando, se espera y después se mira cómo quedó.
  perform 1 from public.pur_orders o where o.id = any (v_orders) order by o.id for update;
  if coalesce(v_found, 0) <> jsonb_array_length(p_lines)
     or exists (select 1 from public.pur_orders o where o.id = any (v_orders) and o.status <> 'draft') then
    raise exception 'order_moved' using errcode = 'P0001';
  end if;
  -- Solo en sus sucursales.
  perform private.branch_scope(p_tenant_id, b.branch_id)
     from (select distinct o.branch_id from public.pur_orders o where o.id = any (v_orders)) b;
  update public.pur_order_lines l
     set ordered_packs = x.packs
    from jsonb_to_recordset(p_lines) as x(id uuid, packs numeric)
   where l.id = x.id and l.tenant_id = p_tenant_id and l.ordered_packs is distinct from x.packs;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

create function public.pur_move_draft_line(
  p_tenant_id uuid, p_line_id uuid, p_supplier_id uuid, p_expected_date date, p_remember boolean
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_line public.pur_order_lines;
  v_order public.pur_orders;
  v_target uuid;
  v_same uuid;
begin
  if v_uid is null or not public.user_can(p_tenant_id, 'purchasing') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select * into v_line from public.pur_order_lines l where l.id = p_line_id and l.tenant_id = p_tenant_id;
  if not found then
    raise exception 'line_not_found' using errcode = 'P0001';
  end if;
  select * into v_order from public.pur_orders o where o.id = v_line.order_id for update;
  if v_order.status <> 'draft' then
    raise exception 'order_moved' using errcode = 'P0001';
  end if;
  -- Solo en una sucursal suya.
  perform private.branch_scope(p_tenant_id, v_order.branch_id);
  if p_supplier_id is not null and not exists (
       select 1 from public.pur_suppliers s where s.id = p_supplier_id and s.tenant_id = p_tenant_id and s.active) then
    raise exception 'supplier_not_found' using errcode = 'P0001';
  end if;

  if v_order.supplier_id is distinct from p_supplier_id then
    select o.id into v_target
      from public.pur_orders o
     where o.tenant_id = p_tenant_id and o.branch_id = v_order.branch_id and o.status = 'draft'
       and o.supplier_id is not distinct from p_supplier_id
     order by o.created_at desc
     limit 1
     for update;
    if v_target is null then
      insert into public.pur_orders (tenant_id, branch_id, count_id, supplier_id, status, expected_date, created_by)
      values (p_tenant_id, v_order.branch_id, v_order.count_id, p_supplier_id, 'draft', p_expected_date, v_uid)
      returning id into v_target;
    end if;

    -- Si ese pedido ya llevaba el mismo insumo, se suman: dos renglones iguales serían dos veces lo mismo en el WhatsApp.
    if v_line.item_id is not null then
      select l.id into v_same from public.pur_order_lines l where l.order_id = v_target and l.item_id = v_line.item_id limit 1;
    end if;
    if v_same is null then
      update public.pur_order_lines l
         set order_id = v_target,
             sort_order = (select coalesce(max(x.sort_order), 0) + 1 from public.pur_order_lines x where x.order_id = v_target)
       where l.id = v_line.id;
    else
      update public.pur_order_lines l
         set ordered_packs = case when l.ordered_packs is null and v_line.ordered_packs is null then null
                                  else coalesce(l.ordered_packs, 0) + coalesce(v_line.ordered_packs, 0) end,
             event_qty = greatest(l.event_qty, v_line.event_qty),
             event_names = array(select distinct e from unnest(l.event_names || v_line.event_names) e order by e)
       where l.id = v_same;
      delete from public.pur_order_lines l where l.id = v_line.id;
    end if;

    -- El que se quedó sin nada se va: no es un «hoy no pido», no hay nada que contar en el historial.
    delete from public.pur_orders o
     where o.id = v_order.id and not exists (select 1 from public.pur_order_lines l where l.order_id = o.id);
  end if;

  if p_remember and v_line.item_id is not null then
    update public.pur_items i set supplier_id = p_supplier_id, updated_by = v_uid
     where i.id = v_line.item_id and i.tenant_id = p_tenant_id and i.supplier_id is distinct from p_supplier_id;
  end if;

  insert into public.audit_log (tenant_id, user_id, action, entity, entity_id, payload)
  values (p_tenant_id, v_uid, 'purchasing.line_moved', 'pur_order', coalesce(v_target, v_order.id),
          jsonb_build_object('item_id', v_line.item_id, 'from_supplier', v_order.supplier_id, 'to_supplier', p_supplier_id,
                             'remembered', coalesce(p_remember, false), 'merged', v_same is not null));
  return jsonb_build_object('order_id', coalesce(v_target, v_order.id), 'line_id', coalesce(v_same, v_line.id),
                            'merged', v_same is not null);
end;
$$;

revoke all on function public.pur_set_draft_packs(uuid, jsonb), public.pur_move_draft_line(uuid, uuid, uuid, date, boolean)
  from public, anon;
grant execute on function public.pur_set_draft_packs(uuid, jsonb), public.pur_move_draft_line(uuid, uuid, uuid, date, boolean)
  to authenticated, service_role;
