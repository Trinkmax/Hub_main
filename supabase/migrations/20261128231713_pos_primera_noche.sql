-- La primera noche con el salón completo (27/11/2026, inauguración del Cerro). Nacho, 28/11:
--   «No haya bloqueos operativos de mozo […] que cualquier mozo pueda atender cualquier mesa.»
--   «Se acumulaban descuentos, esto no puede pasar nunca.»
--
-- 1. pos_add_discount / pos_decide_approval: una mesa tiene UN descuento. Poner otro lo reemplaza (el que
--    estaba queda «quitado», con quién y cuándo). Lo único que va encima es lo que bonifica todo lo que falta
--    («No se cobra»): deja la mesa en cero y la cierra. El mismo descuento que ya tiene no se vuelve a poner.
-- 2. pos_assign_waiter: un mozo puede tomar cualquier mesa abierta (aunque la atienda otro) y pasar la que
--    atiende. Dejarla sin nadie sigue siendo del encargado.
-- 3. private.pos_tg_items_progress: el aviso de «para retirar» le llega a quien atiende la mesa y, si es otro
--    mozo, también a quien cargó ese pedido.
--
-- Solo create or replace de funciones que ya existen (los permisos quedan como están). Sin cambios de tablas.

CREATE OR REPLACE FUNCTION public.pos_add_discount(p_session_id uuid, p_kind text, p_value bigint, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_tenant uuid;
  v_session public.table_sessions%rowtype;
  v_role public.tenant_role;
  v_settings public.pos_settings%rowtype;
  v_uid uuid := (select auth.uid());
  v_name text;
  v_reason text := nullif(left(btrim(coalesce(p_reason, '')), 200), '');
  v_discount_id uuid;
  v_approval_id uuid;
  v_bill record;
  v_closes boolean;
  v_current text;
  v_replaced jsonb := '[]'::jsonb;
begin
  select s.tenant_id into v_tenant from public.table_sessions s where s.id = p_session_id;
  if v_tenant is null then
    raise exception 'session_not_found' using errcode = 'P0002';
  end if;
  v_role := private.pos_require_role(v_tenant, 'owner', 'cashier', 'waiter', 'host');
  if p_kind is null or p_kind not in ('percent', 'amount') or p_value is null or p_value < 1
     or p_value > 100000000000 or (p_kind = 'percent' and p_value > 10000) then
    raise exception 'discount_invalid' using errcode = '22023';
  end if;
  if v_reason is null then
    raise exception 'reason_required' using errcode = '22023';
  end if;

  select * into v_session from public.table_sessions s where s.id = p_session_id for update;
  if v_session.status <> 'open' then
    raise exception 'session_not_open' using errcode = '55000';
  end if;
  v_settings := private.pos_settings_for(v_tenant);
  v_name := private.pos_actor_name(v_tenant, v_uid);

  select * into v_bill from private.pos_bill(p_session_id);
  v_closes := p_kind = 'amount' and v_bill.remaining_cents > 0 and p_value >= v_bill.remaining_cents;
  select string_agg(private.pos_discount_label(d.kind, d.value) || ' · ' || d.reason, ' + ' order by d.created_at)
    into v_current
    from public.pos_discounts d
   where d.session_id = p_session_id and d.status = 'active';

  if not v_closes then
    select d.id into v_discount_id
      from public.pos_discounts d
     where d.session_id = p_session_id and d.status = 'active' and d.kind = p_kind and d.value = p_value
       and (select count(*) from public.pos_discounts x where x.session_id = p_session_id and x.status = 'active') = 1
     limit 1;
    if v_discount_id is not null then
      return jsonb_build_object('applied', true, 'discount_id', v_discount_id, 'approval_id', null, 'duplicate', true,
                                'same', true, 'replaced', '[]'::jsonb)
             || private.pos_session_result(p_session_id);
    end if;
  end if;

  if v_role = 'owner' or v_role::text = any (v_settings.approver_roles) or not v_settings.discount_needs_approval then
    select d.id into v_discount_id
      from public.pos_discounts d
     where d.session_id = p_session_id and d.status = 'active' and d.approval_id is null
       and d.kind = p_kind and d.value = p_value and d.reason = v_reason and d.created_by = v_uid
       and d.created_at > now() - interval '2 minutes'
     limit 1;
    if v_discount_id is not null then
      return jsonb_build_object('applied', true, 'discount_id', v_discount_id, 'approval_id', null, 'duplicate', true,
                                'same', false, 'replaced', '[]'::jsonb)
             || private.pos_session_result(p_session_id);
    end if;
    if not v_closes then
      with gone as (
        update public.pos_discounts d
           set status = 'removed', removed_at = now(), removed_by = v_uid, removed_by_name = v_name
         where d.session_id = p_session_id and d.status = 'active'
        returning d.id, d.kind, d.value, d.reason
      )
      select coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'kind', g.kind, 'value', g.value, 'reason', g.reason)),
                      '[]'::jsonb)
        into v_replaced
        from gone g;
    end if;
    insert into public.pos_discounts (tenant_id, branch_id, session_id, kind, value, reason, created_by, created_by_name)
    values (v_tenant, v_session.branch_id, p_session_id, p_kind, p_value, v_reason, v_uid, v_name)
    returning id into v_discount_id;
    select * into v_bill from private.pos_bill(p_session_id);
    if v_bill.overpaid_cents > 0 then
      raise exception 'discount_exceeds_remaining' using errcode = '22023';
    end if;
    perform private.pos_poke(v_session.branch_id, 'floor', p_session_id);
    return jsonb_build_object('applied', true, 'discount_id', v_discount_id, 'approval_id', null, 'duplicate', false,
                              'same', false, 'replaced', v_replaced)
           || private.pos_session_result(p_session_id);
  end if;

  select a.id into v_approval_id
    from public.pos_approvals a
   where a.session_id = p_session_id and a.kind = 'discount' and a.status = 'pending' and a.requested_by = v_uid
     and a.payload = jsonb_build_object('kind', p_kind, 'value', p_value, 'reason', v_reason)
   limit 1;
  if v_approval_id is not null then
    return jsonb_build_object('applied', false, 'discount_id', null, 'approval_id', v_approval_id, 'duplicate', true,
                              'same', false, 'replaced', '[]'::jsonb)
           || private.pos_session_result(p_session_id);
  end if;

  insert into public.pos_approvals (tenant_id, branch_id, kind, session_id, payload, summary, requested_by, requested_by_name)
  values (
    v_tenant, v_session.branch_id, 'discount', p_session_id,
    jsonb_build_object('kind', p_kind, 'value', p_value, 'reason', v_reason),
    left(private.pos_discount_label(p_kind, p_value) || ' · ' || v_reason
         || case when v_current is not null and not v_closes then ' (cambia ' || v_current || ')' else '' end, 200),
    v_uid, v_name
  ) returning id into v_approval_id;
  perform private.pos_poke(v_session.branch_id, 'approvals', p_session_id);
  return jsonb_build_object('applied', false, 'discount_id', null, 'approval_id', v_approval_id, 'duplicate', false,
                            'same', false, 'replaced', '[]'::jsonb)
         || private.pos_session_result(p_session_id);
end;
$function$;

CREATE OR REPLACE FUNCTION public.pos_decide_approval(p_approval_id uuid, p_approve boolean, p_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_approval public.pos_approvals%rowtype;
  v_session public.table_sessions%rowtype;
  v_role public.tenant_role;
  v_uid uuid := (select auth.uid());
  v_name text;
  v_note text := nullif(left(btrim(coalesce(p_note, '')), 200), '');
  v_can boolean;
  v_status text;
  v_item_id uuid;
  v_bill record;
  v_closes boolean;
begin
  select * into v_approval from public.pos_approvals a where a.id = p_approval_id;
  if not found then
    raise exception 'approval_not_found' using errcode = 'P0002';
  end if;
  v_role := private.pos_require_role(v_approval.tenant_id, 'owner', 'cashier', 'waiter', 'host');
  select * into v_session from public.table_sessions s where s.id = v_approval.session_id for update;
  select * into v_approval from public.pos_approvals a where a.id = p_approval_id for update;

  if v_approval.status <> 'pending' then
    return jsonb_build_object('approval_id', v_approval.id, 'status', v_approval.status, 'kind', v_approval.kind,
                              'duplicate', true);
  end if;
  v_can := private.pos_is_approver(v_approval.tenant_id, v_role);
  v_name := private.pos_actor_name(v_approval.tenant_id, v_uid);

  if not coalesce(p_approve, false) then
    if v_can then
      v_status := 'rejected';
    elsif v_approval.requested_by = v_uid then
      v_status := 'cancelled';
    else
      raise exception 'forbidden' using errcode = '42501';
    end if;
  elsif not v_can then
    raise exception 'forbidden' using errcode = '42501';
  elsif v_session.status <> 'open' then
    v_status := 'cancelled';
    v_note := coalesce(v_note, 'La mesa ya se cerró');
  else
    v_status := 'approved';
    if v_approval.kind = 'discount' then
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
      );
      select * into v_bill from private.pos_bill(v_approval.session_id);
      if v_bill.overpaid_cents > 0 then
        raise exception 'discount_exceeds_remaining' using errcode = '22023';
      end if;
      perform private.pos_poke(v_approval.branch_id, 'floor', v_approval.session_id);
    else
      v_item_id := (v_approval.payload ->> 'item_id')::uuid;
      if not exists (
        select 1
          from public.ticket_items ti
          join public.tickets t on t.id = ti.ticket_id
         where ti.id = v_item_id and t.session_id = v_approval.session_id
      ) then
        raise exception 'item_not_found' using errcode = 'P0002';
      end if;
      if private.pos_paid_units(v_approval.session_id, v_item_id) > 0 then
        raise exception 'item_already_paid' using errcode = '55000';
      end if;
      perform private.pos_cancel_item_core(v_item_id, v_approval.payload ->> 'reason', v_approval.requested_by);
      perform private.pos_poke(v_approval.branch_id, 'kitchen', v_approval.session_id);
    end if;
  end if;

  update public.pos_approvals
     set status = v_status, decided_by = v_uid, decided_by_name = v_name, decided_at = now(), decision_note = v_note
   where id = p_approval_id;

  perform private.pos_poke(v_approval.branch_id, 'approvals', v_approval.session_id);
  return jsonb_build_object('approval_id', v_approval.id, 'status', v_status, 'kind', v_approval.kind,
                            'duplicate', false);
end;
$function$;

CREATE OR REPLACE FUNCTION public.pos_assign_waiter(p_session_id uuid, p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_session public.table_sessions%rowtype;
  v_role public.tenant_role;
  v_me uuid := (select auth.uid());
  v_target public.tenant_role;
  v_changed boolean;
begin
  select * into v_session from public.table_sessions where id = p_session_id for update;
  if not found then
    raise exception 'session_not_found' using errcode = 'P0002';
  end if;
  v_role := private.pos_require_role(v_session.tenant_id, 'owner', 'cashier', 'waiter', 'host');
  if v_session.status <> 'open' then
    raise exception 'session_not_open' using errcode = '55000';
  end if;

  if p_user_id is not null then
    select m.role into v_target
      from public.memberships m
     where m.tenant_id = v_session.tenant_id and m.user_id = p_user_id;
    if v_target is null or v_target not in ('owner', 'cashier', 'waiter') then
      raise exception 'waiter_not_found' using errcode = 'P0002';
    end if;
  end if;

  if v_role = 'waiter' then
    if p_user_id is null then
      raise exception 'not_your_table' using errcode = '42501';
    end if;
    if p_user_id <> v_me and v_session.waiter_id is distinct from v_me then
      raise exception 'not_your_table' using errcode = '42501';
    end if;
  end if;

  v_changed := v_session.waiter_id is distinct from p_user_id;
  if v_changed then
    update public.table_sessions set waiter_id = p_user_id where id = p_session_id;
    perform private.pos_poke(v_session.branch_id, 'floor', p_session_id);
  end if;
  return jsonb_build_object(
    'session_id', p_session_id,
    'waiter_id', p_user_id,
    'waiter', case when p_user_id is not null then private.pos_actor_name(v_session.tenant_id, p_user_id) end,
    'previous_id', v_session.waiter_id,
    'changed', v_changed
  );
end;
$function$;

CREATE OR REPLACE FUNCTION private.pos_tg_items_progress()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_notice record;
  v_ids uuid[] := '{}'::uuid[];
  v_users uuid[] := '{}'::uuid[];
  v_me uuid := (select auth.uid());
begin
  for v_notice in
    with moved as (
      select n.ticket_id, n.station_id, n.menu_item_id, n.quantity,
             case
               when n.prep_status = 'ready' and o.prep_status in ('queued', 'preparing') then 'ready'
               when n.prep_status = 'preparing' and o.prep_status = 'queued' then 'preparing'
               when o.prep_status = 'ready' and n.prep_status in ('queued', 'preparing') then 'not_ready'
             end as kind
        from new_items n
        join old_items o on o.id = n.id
       where n.prep_status is distinct from o.prep_status
         and n.cancelled_at is null
    ),
    lines as (
      select s.id as session_id, m.station_id, m.kind, u.user_id,
             m.menu_item_id, sum(m.quantity)::integer as quantity
        from moved m
        join public.tickets t on t.id = m.ticket_id
        join public.table_sessions s on s.id = t.session_id
        cross join lateral (
          select coalesce(s.waiter_id, t.created_by_user_id) as user_id
          union
          select t.created_by_user_id
           where t.created_by_user_id is not null
             and s.waiter_id is not null
             and t.created_by_user_id <> s.waiter_id
             and exists (
               select 1 from public.memberships mm
                where mm.tenant_id = s.tenant_id and mm.user_id = t.created_by_user_id and mm.role = 'waiter'
             )
        ) u
       where m.kind is not null
         and s.status = 'open'
       group by s.id, m.station_id, m.kind, u.user_id, m.menu_item_id
    ),
    grouped as (
      select l.session_id, l.station_id, l.kind, l.user_id,
             jsonb_agg(jsonb_build_object('n', mi.name, 'q', l.quantity) order by l.quantity desc, mi.name) as items,
             sum(l.quantity)::integer as units
        from lines l
        join public.menu_items mi on mi.id = l.menu_item_id
       where l.user_id is not null
       group by l.session_id, l.station_id, l.kind, l.user_id
    )
    insert into public.pos_notices (
      tenant_id, branch_id, session_id, user_id, kind, station_id, station_name, station_kind,
      station_icon, table_label, alias, items, units
    )
    select s.tenant_id, s.branch_id, s.id, g.user_id, g.kind, g.station_id, ks.name, ks.kind,
           ks.icon, p.label, s.alias, g.items, g.units
      from grouped g
      join public.table_sessions s on s.id = g.session_id
      join public.tenants tn on tn.id = s.tenant_id and tn.feature_flags ->> 'pos' = 'true'
      left join public.kitchen_stations ks on ks.id = g.station_id
      left join public.physical_tables p on p.id = s.physical_table_id
    returning id, branch_id, session_id, user_id, kind, station_id, station_name, station_kind,
              station_icon, table_label, alias, items, units, created_at
  loop
    v_ids := v_ids || v_notice.id;
    v_users := v_users || v_notice.user_id;
    perform realtime.send(
      jsonb_build_object(
        'id', v_notice.id, 'user_id', v_notice.user_id, 'session_id', v_notice.session_id,
        'kind', v_notice.kind, 'station_id', v_notice.station_id, 'station_name', v_notice.station_name,
        'station_kind', v_notice.station_kind, 'station_icon', v_notice.station_icon,
        'table_label', v_notice.table_label, 'alias', v_notice.alias,
        'items', v_notice.items, 'units', v_notice.units, 'created_at', v_notice.created_at
      ),
      'notice',
      'pos:' || v_notice.branch_id::text,
      true
    );
  end loop;

  if cardinality(v_ids) > 0 and exists (
    select 1 from public.push_subscriptions ps where ps.user_id = any (v_users)
  ) then
    perform net.http_post(
      url := (select decrypted_secret from vault.decrypted_secrets where name = 'app_url')
             || '/api/cron/pos-push',
      body := jsonb_build_object('ids', to_jsonb(v_ids)),
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')
      ),
      timeout_milliseconds := 10000
    );
  end if;
  return null;
exception when others then
  return null;
end;
$function$;
