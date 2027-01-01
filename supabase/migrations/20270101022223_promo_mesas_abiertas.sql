-- ═════════════════════════════════════════════════════════════════════════════
-- Llevar una promo corregida a las mesas que ya están abiertas (31/12/2026)
-- ═════════════════════════════════════════════════════════════════════════════
-- La noche de Año Nuevo, «E - Año Nuevo a $ 70.000» se armó con el mismo precio de la carta: no bajaba nada. La
-- corrigieron a $ 60.000 con el salón lleno, la apagaron y la prendieron, y siguió sin aplicar: una mesa abierta se
-- queda con la promo como estaba cuando pidió, y nada la volvía a mirar. Había que arreglarlas por soporte.
--
-- La regla de siempre no cambia: corregir una promo no toca lo que ya se le prometió a una mesa. Lo nuevo es poder decir
-- que sí. `promo_open_tables` dice qué mesas cambiarían y cuánto (sin tocar nada), y con `p_apply` las deja como si la
-- promo hubiera estado así desde que pidieron.
--
-- No cambia ninguna tabla ni función de las que ya están: si se saca, todo sigue como antes.

set local lock_timeout = '5s';

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. Una mesa, como si la promo hubiera estado así desde que pidió
-- ─────────────────────────────────────────────────────────────────────────────

create function private.pos_retake_promo(
  p_session_id uuid,
  p_promo public.promos,
  p_items uuid[],
  p_timezone text
)
returns void
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_rule jsonb := private.promo_rule(p_promo);
  v_bp integer := case when p_promo.kind = 'percent' then p_promo.bp end;
begin
  -- Lo que anota `pos_send_order` en cada renglón, con la promo de ahora y la hora en que se pidió. Lo que entró por una
  -- promo (`promo_use`) no se anota: ya dice de cuál es.
  update public.ticket_items ti
     -- Sin ninguna queda una lista vacía y no un nulo: con todo en nulo, `pos_refresh_promos` no mira la mesa y el
     -- descuento que tenía no se iría.
     set promo_ids = case when x.runs then array_append(ti.promo_ids, p_promo.id)
                          else array_remove(ti.promo_ids, p_promo.id) end
    from (
      select li.id, coalesce(p_promo.id = any (li.promo_ids), false) as had,
             not p_promo.manual
             and li.menu_item_id = any (p_items)
             and (p_promo.branch_ids is null or s.branch_id = any (p_promo.branch_ids))
             and (private.promo_open_at(p_promo.schedule, p_promo.starts_on, p_promo.ends_on, li.created_at, p_timezone)
                  -- El renglón se escribe un instante después de mirar qué corría: lo que entró justo en la hora la conserva.
                  or (coalesce(p_promo.id = any (li.promo_ids), false)
                      and private.promo_open_at(p_promo.schedule, p_promo.starts_on, p_promo.ends_on,
                                                li.created_at - interval '1 minute', p_timezone))) as runs
        from public.ticket_items li
        join public.tickets t on t.id = li.ticket_id
        join public.table_sessions s on s.id = t.session_id
       where t.session_id = p_session_id and t.status <> 'cancelled' and li.cancelled_at is null and li.promo_use is null
    ) x
   where ti.id = x.id and x.runs <> x.had;

  -- La foto de la regla con la que entró: la de ahora. También la de una que alguien quitó, por si la vuelven a poner.
  update public.pos_discounts d
     set promo_rule = v_rule, methods = p_promo.methods, reason = p_promo.name, item_bp = v_bp
   where d.session_id = p_session_id and d.promo_id = p_promo.id and d.promo_rule ->> 'kind' <> 'combo'
     and (d.promo_rule is distinct from v_rule or d.methods is distinct from p_promo.methods
          or d.reason is distinct from p_promo.name or d.item_bp is distinct from v_bp);

  perform private.pos_refresh_promos(p_session_id);
end;
$function$;

comment on function private.pos_retake_promo(uuid, public.promos, uuid[], text) is
  'Deja una mesa abierta como si esa promo hubiera estado así desde que pidió: qué renglones la llevan, con qué regla y '
  'con qué medios. No mira permisos ni cobros: eso es de promo_open_tables.';

revoke all on function private.pos_retake_promo(uuid, public.promos, uuid[], text) from public, anon, authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. Qué mesas cambian y cuánto; y, si se pide, cambiarlas
-- ─────────────────────────────────────────────────────────────────────────────

create function public.promo_open_tables(p_tenant_id uuid, p_promo_id uuid, p_apply boolean default false)
returns jsonb
language plpgsql
security definer
set search_path to ''
set lock_timeout to '5s'
as $function$
declare
  v_uid uuid := (select auth.uid());
  v_promo public.promos%rowtype;
  v_timezone text;
  v_items uuid[];
  v_id uuid;
  v_session public.table_sessions%rowtype;
  v_paid boolean;
  v_before bigint;
  v_after bigint;
  v_methods_before jsonb;
  v_methods_after jsonb;
  v_tables jsonb := '[]'::jsonb;
  v_branches uuid[] := '{}';
  v_branch uuid;
begin
  if v_uid is null or not public.user_can(p_tenant_id, 'promos') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select * into v_promo
    from public.promos p
   where p.id = p_promo_id and p.tenant_id = p_tenant_id and p.archived_at is null;
  if not found then
    raise exception 'promo_not_found' using errcode = 'P0002';
  end if;
  -- Un combo tiene el precio en sus renglones: la mesa paga el que le dijeron. Y una apagada no entra ni sale de ninguna.
  if v_promo.kind = 'combo' or not v_promo.active then
    return jsonb_build_object('tables', v_tables);
  end if;
  select t.timezone into v_timezone from public.tenants t where t.id = p_tenant_id;
  v_items := private.promo_scope_items(p_tenant_id, v_promo.scope);

  for v_id in
    select s.id
      from public.table_sessions s
     where s.tenant_id = p_tenant_id and s.status = 'open'
       and (exists (
              select 1
                from public.tickets t
                join public.ticket_items ti on ti.ticket_id = t.id
               where t.session_id = s.id and t.status <> 'cancelled' and ti.cancelled_at is null
                 and (ti.menu_item_id = any (v_items) or v_promo.id = any (ti.promo_ids) or ti.promo_id = v_promo.id))
            or exists (
              select 1 from public.pos_discounts d
               where d.session_id = s.id and d.promo_id = v_promo.id and d.status = 'active'))
     -- Siempre en el mismo orden, como al juntar dos mesas: nadie queda esperando al otro.
     order by s.id
  loop
    begin
      -- Como un pedido o un cobro: se toma la mesa y recién ahí se mira qué tiene.
      select * into v_session from public.table_sessions s where s.id = v_id for update;
      if v_session.status <> 'open' then
        continue;
      end if;
      v_paid := exists (select 1 from public.pos_payments pp where pp.session_id = v_id and pp.status = 'ok');
      -- Con un cobro hecho, esa mesa ya no se toca: cambiaría lo que alguien ya pagó.
      if p_apply and v_paid then
        continue;
      end if;
      select b.due_cents into v_before from private.pos_bill(v_id) b;
      select to_jsonb(d.methods) into v_methods_before
        from public.pos_discounts d
       where d.session_id = v_id and d.promo_id = v_promo.id and d.status = 'active'
       order by d.created_at desc, d.id limit 1;

      perform private.pos_retake_promo(v_id, v_promo, v_items, v_timezone);

      select b.due_cents into v_after from private.pos_bill(v_id) b;
      select to_jsonb(d.methods) into v_methods_after
        from public.pos_discounts d
       where d.session_id = v_id and d.promo_id = v_promo.id and d.status = 'active'
       order by d.created_at desc, d.id limit 1;

      -- Mirar no cambia nada: se hizo la cuenta de verdad y se deshace, mesa por mesa.
      if not p_apply then
        raise exception 'promo_dry_run' using errcode = 'PRDRY';
      end if;
    exception when sqlstate 'PRDRY' then
      null;
    end;

    if v_after is distinct from v_before or v_methods_after is distinct from v_methods_before then
      v_tables := v_tables || jsonb_build_object(
        'label', coalesce((select pt.label from public.physical_tables pt where pt.id = v_session.physical_table_id),
                          private.pos_session_place(v_session), ''),
        'quick', v_session.kind = 'quick',
        'cents', v_after - v_before,
        'asked', v_session.bill_requested_at is not null,
        'paid', v_paid,
        -- Alguien ya le bajó algo a mano a toda la mesa: puede haber sido por esto mismo.
        'hand', exists (
          select 1 from public.pos_discounts d
           where d.session_id = v_id and d.status = 'active' and d.promo_id is null and d.item_ids is null));
      if not v_session.branch_id = any (v_branches) then
        v_branches := v_branches || v_session.branch_id;
      end if;
    end if;
  end loop;

  if p_apply and jsonb_array_length(v_tables) > 0 then
    insert into public.audit_log (tenant_id, user_id, action, entity, entity_id, payload)
    values (p_tenant_id, v_uid, 'promo.refreshed', 'promo', v_promo.id,
            jsonb_build_object('name', v_promo.name, 'promo', private.promo_json(v_promo), 'tables', v_tables));
    -- Un solo aviso por sucursal, y no uno por mesa: cada pantalla vuelve a leer lo suyo una vez.
    foreach v_branch in array v_branches loop
      perform private.pos_poke(v_branch, 'floor', null);
    end loop;
  end if;
  return jsonb_build_object('tables', v_tables);
end;
$function$;

comment on function public.promo_open_tables(uuid, uuid, boolean) is
  'Las mesas abiertas que cambiarían si esta promo hubiera estado así desde que pidieron, y cuánto (cents: negativo = '
  'paga menos). Con p_apply, las cambia: salvo las que ya tienen un cobro (paid). Un combo o una promo apagada: ninguna.';

revoke all on function public.promo_open_tables(uuid, uuid, boolean) from public, anon;
grant execute on function public.promo_open_tables(uuid, uuid, boolean) to authenticated, service_role;
