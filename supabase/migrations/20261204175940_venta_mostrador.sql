-- Vender en el mostrador, sin mesa (pedido de Nacho, 28/11 y 04/12/2026; docs/features/pos.md).
--
-- La noche de la inauguración del Cerro se hicieron 111 ventas de barra usando dos mesas del Lateral: 110 las hizo la
-- caja, 88 eran de un solo renglón, 105 se pagaron de una vez y 120 de 136 productos nadie los marcó como entregados.
-- De ahí sale cómo es esto:
--
-- 1. Una venta de mostrador es una cuenta SIN mesa (`table_sessions.kind = 'quick'`, que ya existía) con su NÚMERO del
--    día. El número arranca en la centena que sigue a la última mesa de la sucursal (en el Cerro, con mesas hasta la
--    124, en 201): nunca se confunde con una mesa, ni en la cocina ni de palabra, y se teclea igual en el pase.
-- 2. Nace entera, con su pedido (`pos_counter_order`): no queda una cuenta vacía por abrirla sin querer. Mientras nadie
--    pagó y nada salió a cocina, volver a mandarla la REHACE.
-- 3. Primero se cobra y después se prepara: el pedido espera guardado y sale a cocina solo, al cerrarse la cuenta
--    (`private.pos_close_session`). «Cobrar después» lo manda en el momento.
-- 4. Lo cobrado sigue a la vista hasta que se entrega, y nadie tiene que marcar nada: lo que quedó se da por entregado
--    solo (`private.pos_counter_sweep`).
-- 5. No es una mesa: no cuenta en las mesas, las personas ni el promedio por persona. Va aparte, con su nombre.

-- Con el salón abierto: si algo tiene tomada la tabla, se corta y se reintenta, en lugar de dejar a todos esperando.
set local lock_timeout = '4s';

create function pg_temp.mostrador_patch(p_fn regprocedure, p_old text, p_new text, p_times integer default 1)
returns void
language plpgsql
as $$
declare
  v_def text := pg_get_functiondef(p_fn);
  v_hits integer := (length(v_def) - length(replace(v_def, p_old, ''))) / length(p_old);
begin
  if v_hits <> p_times then
    raise exception 'mostrador_patch: el fragmento aparece % veces en % (tenían que ser %): %', v_hits, p_fn, p_times, p_old;
  end if;
  execute replace(v_def, p_old, p_new);
end;
$$;

-- ─── 1. El número ───────────────────────────────────────────────────────────
alter table public.table_sessions
  add column counter_number integer;
alter table public.table_sessions
  add constraint table_sessions_counter_chk
  check (counter_number is null or counter_number between 1 and 99999);
create unique index table_sessions_counter_number_uidx
  on public.table_sessions (branch_id, service_day, counter_number)
  where counter_number is not null;
comment on column public.table_sessions.counter_number is
  'El número de una venta de mostrador, por sucursal y día de servicio. Arranca en la centena que sigue a la última mesa. Si se sientan en una mesa lo conserva: ya se lo dijeron a alguien y no se da de nuevo.';

-- El que sigue, sin repetir uno que todavía esté a la vista: cuentan también las que quedaron abiertas de otro día y las que
-- se cobraron recién, antes de las 5. Lo llama `pos_counter_order` con el candado de la sucursal y el día tomado.
create function private.pos_next_counter_number(p_branch_id uuid, p_day date)
returns integer
language sql
stable security definer
set search_path = ''
as $$
  select greatest(
    coalesce((
      select max(s.counter_number)
        from public.table_sessions s
       where s.branch_id = p_branch_id and s.counter_number is not null
         and (s.service_day = p_day
              or (s.service_day = p_day - 1 and s.paid_at > now() - interval '3 hours'))
    ), 0),
    coalesce((
      select max(s.counter_number)
        from public.table_sessions s
       where s.branch_id = p_branch_id and s.status = 'open' and s.counter_number is not null
    ), 0),
    coalesce((
      select (max(p.label::integer) / 100 + 1) * 100
        from public.physical_tables p
       where p.branch_id = p_branch_id and p.active and p.label ~ '^[0-9]{1,3}$'
    ), 0)
  ) + 1;
$$;
revoke all on function private.pos_next_counter_number(uuid, date) from public, anon, authenticated;

-- Cómo se nombra una cuenta que no tiene mesa: «Mostrador 205 · Martín». Vacío si tiene mesa (manda su número).
create function private.pos_session_place(p_session public.table_sessions)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_session.physical_table_id is not null then null
    when p_session.kind = 'quick' then
      'Mostrador' || coalesce(' ' || p_session.counter_number::text, '') || coalesce(' · ' || nullif(btrim(p_session.alias), ''), '')
    else nullif(btrim(p_session.alias), '')
  end;
$$;
revoke all on function private.pos_session_place(public.table_sessions) from public, anon, authenticated;

-- ─── 2. Armar (o rehacer) una venta ─────────────────────────────────────────
-- `p_session_id` lo elige quien vende: reintentar sin señal nunca abre dos. `p_fire`: sale a cocina ya («Cobrar
-- después»); si no, espera el cobro. Devuelve la cuenta, lista para cobrar.
create function public.pos_counter_order(
  p_branch_id uuid,
  p_session_id uuid,
  p_items jsonb,
  p_alias text default null,
  p_fire boolean default false,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_branch public.branches%rowtype;
  v_session public.table_sessions%rowtype;
  v_alias text := nullif(left(btrim(coalesce(p_alias, '')), 60), '');
  v_key text := nullif(btrim(coalesce(p_idempotency_key, '')), '');
  v_uid uuid := (select auth.uid());
  v_day date;
  v_duplicate boolean := false;
begin
  if p_session_id is null then
    raise exception 'session_not_found' using errcode = 'P0002';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'empty_order' using errcode = '22023';
  end if;
  select * into v_branch from public.branches b where b.id = p_branch_id;
  if not found then
    raise exception 'branch_not_found' using errcode = 'P0002';
  end if;
  perform private.pos_require_role(v_branch.tenant_id, 'owner', 'cashier', 'waiter', 'host');
  -- Una promo con algo libre («fernet libre») es de una mesa: en el mostrador no hay a quién servirle otra vuelta.
  if exists (
    select 1
      from jsonb_array_elements(p_items) e
      join public.promos p on p.id::text = e ->> 'promo_id' and p.tenant_id = v_branch.tenant_id
     cross join lateral jsonb_array_elements(p.parts) part
     where (part ->> 'free')::boolean
  ) then
    raise exception 'promo_needs_table' using errcode = '55000';
  end if;

  select * into v_session from public.table_sessions s where s.id = p_session_id for update;
  if not found then
    v_day := private.pos_service_day(v_branch.tenant_id);
    -- De a una por sucursal y día: el número no se repite. Con el candado tomado se vuelve a mirar (dos toques juntos).
    perform pg_advisory_xact_lock(hashtextextended('pos_counter:' || v_branch.id::text || ':' || v_day::text, 0));
    select * into v_session from public.table_sessions s where s.id = p_session_id for update;
    if not found then
      insert into public.table_sessions (
        id, tenant_id, branch_id, kind, opened_by, status, alias, service_day, is_practice, counter_number
      ) values (
        p_session_id, v_branch.tenant_id, v_branch.id, 'quick', v_uid, 'open', v_alias, v_day,
        v_branch.practice_until is not null and v_branch.practice_until > now(),
        private.pos_next_counter_number(v_branch.id, v_day)
      ) returning * into v_session;
      insert into public.table_session_events (session_id, type, created_by_user_id, payload)
      values (v_session.id, 'session_opened', v_uid,
              jsonb_build_object('source', 'pos', 'kind', 'quick', 'number', v_session.counter_number, 'alias', v_alias));
    end if;
  end if;
  if v_session.branch_id <> v_branch.id or v_session.kind <> 'quick' then
    raise exception 'session_not_found' using errcode = 'P0002';
  end if;

  -- Si alguien la está marchando en este momento, se espera a saber cómo quedó.
  perform 1 from public.tickets t where t.session_id = v_session.id and t.fired_at is null order by t.id for update;
  if v_key is not null and exists (
    select 1 from public.tickets t where t.session_id = v_session.id and t.idempotency_key = v_key
  ) then
    v_duplicate := true;
  else
    -- Se descartó (o la descartó el tiempo) y quien la estaba armando sigue con ella: que nazca otra.
    if v_session.status = 'abandoned' then
      raise exception 'counter_gone' using errcode = '55000';
    end if;
    if v_session.status <> 'open' then
      raise exception 'session_not_open' using errcode = '55000';
    end if;
    if exists (select 1 from public.pos_payments p where p.session_id = v_session.id and p.status = 'ok') then
      raise exception 'counter_has_payments' using errcode = '55000';
    end if;
    if exists (
      select 1 from public.tickets t where t.session_id = v_session.id and t.fired_at is not null and t.status <> 'cancelled'
    ) then
      raise exception 'counter_already_sent' using errcode = '55000';
    end if;
    perform private.pos_counter_clear(v_session.id, 'Cambió el pedido');
    if v_alias is distinct from v_session.alias then
      update public.table_sessions set alias = v_alias where id = v_session.id;
    end if;
    perform public.pos_send_order(v_session.id, p_items, coalesce(p_fire, false), 1, v_key);
  end if;

  return jsonb_build_object(
    'session_id', v_session.id,
    'number', v_session.counter_number,
    'duplicate', v_duplicate,
    'bill', public.pos_bill(v_session.id)
  );
end;
$$;

-- Lo cargado que nunca salió a cocina ni se cobró no es una baja: se borra, como se borra un renglón antes de enviarlo.
create function private.pos_counter_clear(p_session_id uuid, p_why text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Los descuentos a esos productos se van con ellos: el que puso alguien y el de una promo, que vuelve solo si lo que
  -- queda la arma (sin `removed_by`, no la quitó nadie). El de toda la cuenta queda.
  update public.pos_discounts d
     set status = 'removed', removed_at = now(), removed_by = null, removed_by_name = p_why
   where d.session_id = p_session_id and d.status = 'active' and d.item_ids is not null;
  update public.pos_approvals a
     set status = 'cancelled', decided_at = now(), decision_note = p_why
   where a.session_id = p_session_id and a.status = 'pending';
  -- Primero los renglones: así el total de la cuenta se acomoda solo.
  delete from public.ticket_items ti
   using public.tickets t
   where ti.ticket_id = t.id and t.session_id = p_session_id and t.fired_at is null;
  delete from public.tickets t where t.session_id = p_session_id and t.fired_at is null;
end;
$$;
revoke all on function private.pos_counter_clear(uuid, text) from public, anon, authenticated;
revoke all on function public.pos_counter_order(uuid, uuid, jsonb, text, boolean, text) from public, anon;
grant execute on function public.pos_counter_order(uuid, uuid, jsonb, text, boolean, text) to authenticated;

-- «No la llevan»: una venta que no salió a cocina ni se cobró.
create function public.pos_counter_discard(p_session_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_session public.table_sessions%rowtype;
begin
  select * into v_session from public.table_sessions s where s.id = p_session_id for update;
  if not found or v_session.kind <> 'quick' then
    raise exception 'session_not_found' using errcode = 'P0002';
  end if;
  perform private.pos_require_role(v_session.tenant_id, 'owner', 'cashier', 'waiter', 'host');
  if v_session.status = 'abandoned' then
    return jsonb_build_object('session_id', p_session_id, 'discarded', true, 'duplicate', true);
  end if;
  if v_session.status <> 'open' then
    raise exception 'session_not_open' using errcode = '55000';
  end if;
  perform 1 from public.tickets t where t.session_id = p_session_id and t.fired_at is null order by t.id for update;
  if exists (select 1 from public.pos_payments p where p.session_id = p_session_id and p.status = 'ok') then
    raise exception 'counter_has_payments' using errcode = '55000';
  end if;
  if exists (
    select 1
      from public.tickets t
      join public.ticket_items ti on ti.ticket_id = t.id
     where t.session_id = p_session_id and t.fired_at is not null and t.status <> 'cancelled' and ti.cancelled_at is null
  ) then
    raise exception 'counter_already_sent' using errcode = '55000';
  end if;
  perform private.pos_counter_clear(p_session_id, 'No la llevaron');
  update public.table_sessions set status = 'abandoned', abandoned_reason = 'counter_discarded' where id = p_session_id;
  insert into public.table_session_events (session_id, type, created_by_user_id, payload)
  values (p_session_id, 'session_abandoned', (select auth.uid()),
          jsonb_build_object('source', 'pos', 'reason', 'counter_discarded'));
  perform private.pos_poke(v_session.branch_id, 'floor', p_session_id);
  return jsonb_build_object('session_id', p_session_id, 'discarded', true, 'duplicate', false);
end;
$$;
revoke all on function public.pos_counter_discard(uuid) from public, anon;
grant execute on function public.pos_counter_discard(uuid) to authenticated;

-- ─── 3. Primero se cobra, después se prepara ────────────────────────────────
select pg_temp.mostrador_patch('private.pos_close_session(uuid,uuid)'::regprocedure,
  $a$  update public.table_sessions set status = 'paid', paid_at = now() where id = p_session_id;
$a$,
  $b$  update public.table_sessions set status = 'paid', paid_at = now() where id = p_session_id;

  -- Una venta de mostrador sale a cocina recién acá: lo que esperaba el cobro se manda solo.
  if v_session.kind = 'quick' then
    update public.tickets t
       set held = false, fired_at = now()
     where t.session_id = p_session_id and t.fired_at is null and t.status <> 'cancelled';
    if found then
      perform private.pos_poke(v_session.branch_id, 'kitchen', p_session_id);
    end if;
  end if;
$b$);

-- Una invitación pedida por un mozo y aprobada desde otro celular: quien aprueba la deja en cero, así que la cierra ahí
-- mismo y sale a preparar. En una mesa no hace falta, porque lo que se comió ya había salido.
select pg_temp.mostrador_patch('public.pos_decide_approval(uuid,boolean,text)'::regprocedure,
  $a$  perform private.pos_poke(v_approval.branch_id, 'approvals', v_approval.session_id);
  return jsonb_build_object('approval_id', v_approval.id, 'status', v_status$a$,
  $b$  if v_status = 'approved' and v_approval.kind = 'discount' and v_session.kind = 'quick' then
    select * into v_bill from private.pos_bill(v_approval.session_id);
    if v_bill.subtotal_cents > 0 and v_bill.remaining_cents = 0 and v_bill.overpaid_cents = 0 then
      perform public.pos_close_table(v_approval.session_id);
    end if;
  end if;

  perform private.pos_poke(v_approval.branch_id, 'approvals', v_approval.session_id);
  return jsonb_build_object('approval_id', v_approval.id, 'status', v_status$b$);

-- ─── 4. Lo que hay en el mostrador ──────────────────────────────────────────
-- Lo que pide algo de alguien: sin cobrar, o cobrado y todavía sin entregar. Una bebida ya cobrada no entra hasta que
-- la barra la marca lista (casi siempre se entrega en el momento y sería ruido), y lo que no prepara nadie, nunca. Lo
-- cobrado cuenta tres horas, aunque en el medio hayan dado las 5 y sea otro día. Una que tiene un cobro está siempre, aunque
-- le hayan dado de baja todo: es plata que alguien puso.
create function private.pos_counter_orders(p_branch_id uuid)
returns jsonb
language sql
stable security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', x.id, 'number', x.counter_number, 'alias', x.alias, 'status', x.status, 'is_practice', x.is_practice,
           'opened_at', x.opened_at, 'paid_at', x.paid_at,
           'by_name', case when coalesce(x.waiter_id, x.opened_by) is not null
                           then private.pos_actor_name(x.tenant_id, coalesce(x.waiter_id, x.opened_by)) end,
           'sent', x.sent, 'ready_since', x.ready_since, 'waiting_since', x.waiting_since,
           'items', coalesce(x.items, '[]'::jsonb),
           -- Lo que falta cobrar. De una cobrada no hay nada que calcular.
           'bill', case when x.status = 'open' then (
             select jsonb_build_object('due_cents', b.due_cents, 'paid_cents', b.paid_cents, 'remaining_cents', b.remaining_cents)
               from private.pos_bill(x.id) b
           ) end
         ) order by x.opened_at, x.id), '[]'::jsonb)
    from (
      select s.*, k.*
        from public.branches br
        join public.table_sessions s
          on s.branch_id = br.id and s.kind = 'quick'
         and (s.status = 'open'
              or (s.status = 'paid' and s.paid_at > now() - interval '3 hours'
                  and s.service_day >= private.pos_service_day(br.tenant_id) - 1))
       cross join lateral (
         select bool_or(t.fired_at is not null) as sent,
                min(ti.ready_at) filter (where ti.prep_status = 'ready') as ready_since,
                min(t.fired_at) filter (where ti.prep_status in ('queued', 'preparing')) as waiting_since,
                -- Cobrada, ¿queda algo para entregar? Lo listo, o la comida que todavía se hace.
                bool_or(ti.prep_status = 'ready'
                        or (ti.prep_status in ('queued', 'preparing') and ks.kind = 'food')) as pending,
                jsonb_agg(jsonb_build_object(
                  'id', ti.id, 'name', mi.name, 'quantity', ti.quantity, 'notes', ti.notes, 'modifiers', ti.modifiers,
                  'prep_status', ti.prep_status, 'sent', t.fired_at is not null, 'station', ks.name, 'kind', ks.kind
                ) order by ti.created_at, ti.id) as items
           from public.tickets t
           join public.ticket_items ti on ti.ticket_id = t.id and ti.cancelled_at is null
           join public.menu_items mi on mi.id = ti.menu_item_id
           left join public.kitchen_stations ks on ks.id = ti.station_id
          where t.session_id = s.id and t.status <> 'cancelled'
       ) k
       where br.id = p_branch_id and (s.status = 'open' or k.pending)
         and (k.items is not null
              or exists (select 1 from public.pos_payments p where p.session_id = s.id and p.status = 'ok'))
    ) x;
$$;
revoke all on function private.pos_counter_orders(uuid) from public, anon, authenticated;

-- La pantalla del mostrador: lo que hay, lo último que se cobró y lo que más sale por acá.
create function public.pos_counter_board(p_branch_id uuid)
returns jsonb
language plpgsql
stable security definer
set search_path = ''
as $$
declare
  v_branch public.branches%rowtype;
  v_day date;
begin
  select * into v_branch from public.branches b where b.id = p_branch_id;
  if not found then
    raise exception 'branch_not_found' using errcode = 'P0002';
  end if;
  perform private.pos_require_role(v_branch.tenant_id, 'owner', 'cashier', 'waiter', 'host');
  v_day := private.pos_service_day(v_branch.tenant_id);

  return jsonb_build_object(
    'now', now(),
    'service_day', v_day,
    'branch', jsonb_build_object('id', v_branch.id, 'name', v_branch.name, 'short_name', v_branch.short_name,
                                 'slug', v_branch.slug, 'color', v_branch.color),
    'is_practice', v_branch.practice_until is not null and v_branch.practice_until > now(),
    'orders', private.pos_counter_orders(v_branch.id),
    'recent', (
      select coalesce(jsonb_agg(r.row order by r.paid_at desc), '[]'::jsonb)
        from (
          select s.paid_at, jsonb_build_object(
            'id', s.id, 'number', s.counter_number, 'alias', s.alias, 'paid_at', s.paid_at, 'is_practice', s.is_practice,
            'paid_cents', (
              select coalesce(sum(p.amount_cents + p.surcharge_cents), 0)
                from public.pos_payments p where p.session_id = s.id and p.status = 'ok'
            ),
            'methods', (
              select coalesce(jsonb_agg(distinct p.method), '[]'::jsonb)
                from public.pos_payments p where p.session_id = s.id and p.status = 'ok'
            ),
            'items', (
              select coalesce(jsonb_agg(jsonb_build_object('name', mi.name, 'quantity', ti.quantity)
                                        order by ti.created_at, ti.id), '[]'::jsonb)
                from public.tickets t
                join public.ticket_items ti on ti.ticket_id = t.id and ti.cancelled_at is null
                join public.menu_items mi on mi.id = ti.menu_item_id
               where t.session_id = s.id and t.status <> 'cancelled'
            )
          ) as row
            from public.table_sessions s
           where s.branch_id = v_branch.id and s.kind = 'quick' and s.status = 'paid'
             and (s.service_day = v_day or (s.service_day = v_day - 1 and s.paid_at > now() - interval '3 hours'))
           order by s.paid_at desc
           limit 6
        ) r
    ),
    'popular', (
      select coalesce(jsonb_agg(x.menu_item_id order by x.qty desc, x.menu_item_id), '[]'::jsonb)
        from (
          select ti.menu_item_id, sum(ti.quantity) as qty
            from public.table_sessions s
            join public.tickets t on t.session_id = s.id and t.status <> 'cancelled'
            join public.ticket_items ti on ti.ticket_id = t.id and ti.cancelled_at is null
           where s.branch_id = v_branch.id and s.kind = 'quick' and s.status = 'paid' and not s.is_practice
             and s.paid_at > now() - interval '28 days'
           group by ti.menu_item_id
           order by sum(ti.quantity) desc, ti.menu_item_id
           limit 12
        ) x
    )
  );
end;
$$;
revoke all on function public.pos_counter_board(uuid) from public, anon;
grant execute on function public.pos_counter_board(uuid) to authenticated;

-- La carta dice de qué es cada estación: si lleva comida conviene pedir un nombre, para llamarlo cuando esté.
select pg_temp.mostrador_patch('public.pos_menu(uuid)'::regprocedure,
  $a$jsonb_build_object('id', s.id, 'name', s.name, 'color', s.color)$a$,
  $b$jsonb_build_object('id', s.id, 'name', s.name, 'color', s.color, 'kind', s.kind, 'icon', s.icon)$b$);

-- El mapa lo trae con lo demás: el botón «Mostrador» dice cuántas esperan algo.
select pg_temp.mostrador_patch('public.pos_floor_snapshot(uuid)'::regprocedure,
  $a$    'sessions', ($a$,
  $b$    'counter', private.pos_counter_orders(v_branch.id),
    'sessions', ($b$);

-- ─── 5. El número, en todo lo que muestra una cuenta ────────────────────────
select pg_temp.mostrador_patch('public.pos_session_detail(uuid)'::regprocedure,
  $a$'is_practice', v_session.is_practice, 'kind', v_session.kind, $a$,
  $b$'is_practice', v_session.is_practice, 'kind', v_session.kind, 'counter_number', v_session.counter_number, $b$);
select pg_temp.mostrador_patch('public.pos_bill(uuid)'::regprocedure,
  $a$'party_size', v_session.party_size, 'kind', v_session.kind,$a$,
  $b$'party_size', v_session.party_size, 'kind', v_session.kind, 'counter_number', v_session.counter_number,$b$);
select pg_temp.mostrador_patch('public.pos_kitchen_board(uuid)'::regprocedure,
  $a$        'kind', s.kind,
$a$,
  $b$        'kind', s.kind, 'counter_number', s.counter_number,
$b$);
-- Lo cobrado y sin terminar sigue en la cocina aunque den las 5: una mesa está abierta mientras se cocina, una venta de
-- mostrador ya está cobrada.
select pg_temp.mostrador_patch('public.pos_kitchen_board(uuid)'::regprocedure,
  $a$and (s.status = 'open' or s.service_day = v_day)$a$,
  $b$and (s.status = 'open' or s.service_day = v_day
             or (s.kind = 'quick' and s.service_day = v_day - 1 and s.paid_at > now() - interval '3 hours'))$b$);
select pg_temp.mostrador_patch('public.pos_invoice_context(uuid)'::regprocedure,
  $a$'id', v_session.id, 'kind', v_session.kind, 'alias', v_session.alias,$a$,
  $b$'id', v_session.id, 'kind', v_session.kind, 'counter_number', v_session.counter_number, 'alias', v_session.alias,$b$);

-- Donde una cuenta sin mesa se nombraba por su alias, ahora va «Mostrador 205 · Martín».
select pg_temp.mostrador_patch('public.pos_shift_snapshot(uuid,uuid,boolean)'::regprocedure,
  $a$'alias', s.alias$a$, $b$'alias', coalesce(private.pos_session_place(s), s.alias)$b$, 2);
select pg_temp.mostrador_patch('public.pos_approvals_inbox(uuid)'::regprocedure,
  $a$'alias', s.alias$a$, $b$'alias', coalesce(private.pos_session_place(s), s.alias)$b$, 2);
select pg_temp.mostrador_patch('private.pos_shift_summary(uuid)'::regprocedure,
  $a$'table_label', pt.label,$a$, $b$'table_label', pt.label, 'place', private.pos_session_place(s),$b$, 5);

-- El aviso de «listo»: a quien vendió, aunque la venta ya esté cobrada (en una mesa cobrada no queda nada por llevar).
select pg_temp.mostrador_patch('private.pos_tg_items_progress()'::regprocedure,
  $a$         and s.status = 'open'
$a$,
  $b$         and (s.status = 'open' or (s.kind = 'quick' and s.status = 'paid'))
$b$);
select pg_temp.mostrador_patch('private.pos_tg_items_progress()'::regprocedure,
  $a$           ks.icon, p.label, s.alias, g.items, g.units$a$,
  $b$           ks.icon, p.label, coalesce(private.pos_session_place(s), s.alias), g.items, g.units$b$);

-- El café que espera a la cocina también sale solo si la venta ya se cobró.
select pg_temp.mostrador_patch('private.pos_kitchen_overdue_drinks()'::regprocedure,
  $a$   where s.status = 'open'
$a$,
  $b$   where (s.status = 'open' or (s.kind = 'quick' and s.status = 'paid'))
$b$);

-- El papel: los programas de las comanderas ya instalados titulan por el nombre lo que no tiene mesa.
create function private.pos_paper_names(p_tickets jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select coalesce(jsonb_agg(
           case when t.ticket ->> 'kind' = 'quick' and t.ticket ->> 'table_label' is null
                then t.ticket || jsonb_build_object('alias',
                       'Mostrador' || coalesce(' ' || (t.ticket ->> 'counter_number'), '')
                       || coalesce(' · ' || nullif(btrim(t.ticket ->> 'alias'), ''), ''))
                else t.ticket end
           order by t.ord), '[]'::jsonb)
    from jsonb_array_elements(p_tickets) with ordinality t(ticket, ord);
$$;
revoke all on function private.pos_paper_names(jsonb) from public, anon, authenticated;
select pg_temp.mostrador_patch('private.pos_paper_tickets(jsonb)'::regprocedure,
  $a$      from jsonb_array_elements(p_tickets) with ordinality t(ticket, ord)$a$,
  $b$      from jsonb_array_elements(private.pos_paper_names(p_tickets)) with ordinality t(ticket, ord)$b$, 2);

-- ─── 6. No es una mesa ──────────────────────────────────────────────────────
-- El resumen del turno: las mesas, las personas y el promedio por persona son de las mesas; el mostrador va aparte.
select pg_temp.mostrador_patch('private.pos_shift_summary(uuid)'::regprocedure,
  $a$  v_deposits bigint;
begin$a$,
  $b$  v_deposits bigint;
  v_counter integer;
  v_counter_cents bigint;
begin$b$);
select pg_temp.mostrador_patch('private.pos_shift_summary(uuid)'::regprocedure,
  $a$  select count(*)::integer,
         coalesce(sum(coalesce(cb.party_size, 0)), 0)::integer,
         coalesce(sum(cb.subtotal_cents - cb.discount_cents), 0),
         coalesce(sum(cb.discount_cents), 0),
         coalesce(sum(cb.deposit_cents), 0)
    into v_tables, v_people, v_consumption, v_discounts, v_deposits
    from public.pos_closed_bills cb
   where cb.shift_id$a$,
  $b$  select count(*) filter (where cs.kind <> 'quick')::integer,
         coalesce(sum(coalesce(cb.party_size, 0)) filter (where cs.kind <> 'quick'), 0)::integer,
         coalesce(sum(cb.subtotal_cents - cb.discount_cents), 0),
         coalesce(sum(cb.discount_cents), 0),
         coalesce(sum(cb.deposit_cents), 0),
         count(*) filter (where cs.kind = 'quick')::integer,
         coalesce(sum(cb.subtotal_cents - cb.discount_cents) filter (where cs.kind = 'quick'), 0)
    into v_tables, v_people, v_consumption, v_discounts, v_deposits, v_counter, v_counter_cents
    from public.pos_closed_bills cb
    join public.table_sessions cs on cs.id = cb.session_id
   where cb.shift_id$b$);
select pg_temp.mostrador_patch('private.pos_shift_summary(uuid)'::regprocedure,
  $a$    'per_person_cents', case when v_people > 0 then ((v_consumption / v_people + 50) / 100) * 100 end,$a$,
  $b$    'per_person_cents', case when v_people > 0 then (((v_consumption - v_counter_cents) / v_people + 50) / 100) * 100 end,
    'counter', jsonb_build_object('count', v_counter, 'consumption_cents', v_counter_cents),$b$);
select pg_temp.mostrador_patch('private.pos_shift_summary(uuid)'::regprocedure,
  $a$      where s.branch_id = v_shift.branch_id and s.status = 'open' and s.is_practice = v_shift.is_practice
    )
  );$a$,
  $b$      where s.branch_id = v_shift.branch_id and s.status = 'open' and s.is_practice = v_shift.is_practice
        and s.kind <> 'quick'
    ),
    -- Del mostrador, lo que ya salió (o se cobró en parte) y falta cobrar. Lo que nunca salió no lo debe nadie.
    'open_counter', (
      select jsonb_build_object('count', count(*), 'pending_cents', coalesce(sum(b.remaining_cents), 0))
      from public.table_sessions s
      cross join lateral private.pos_bill(s.id) b
      where s.branch_id = v_shift.branch_id and s.status = 'open' and s.is_practice = v_shift.is_practice
        and s.kind = 'quick'
        and (b.paid_cents > 0
             or exists (select 1 from public.tickets t where t.session_id = s.id and t.fired_at is not null and t.status <> 'cancelled'))
    )
  );$b$);

-- Lo vendido día por día (Resumen › En vivo y el cierre de Administración).
select pg_temp.mostrador_patch('public.pos_sales_days(uuid,date,date,uuid)'::regprocedure,
  $a$        'consumption_cents', coalesce(bill.consumption, 0),$a$,
  $b$        'consumption_cents', coalesce(bill.consumption, 0),
        'counter', coalesce(bill.counter_n, 0),
        'counter_cents', coalesce(bill.counter_cents, 0),$b$);
select pg_temp.mostrador_patch('public.pos_sales_days(uuid,date,date,uuid)'::regprocedure,
  $a$        select count(*)::integer as n,
               coalesce(sum(coalesce(cb.party_size, 0)), 0)::integer as people,$a$,
  $b$        select count(*) filter (where cs.kind <> 'quick')::integer as n,
               coalesce(sum(coalesce(cb.party_size, 0)) filter (where cs.kind <> 'quick'), 0)::integer as people,
               count(*) filter (where cs.kind = 'quick')::integer as counter_n,
               coalesce(sum(cb.subtotal_cents - cb.discount_cents) filter (where cs.kind = 'quick'), 0)::bigint as counter_cents,$b$);
select pg_temp.mostrador_patch('public.pos_sales_days(uuid,date,date,uuid)'::regprocedure,
  $a$               coalesce(sum(cb.deposit_cents), 0)::bigint as deposits
          from public.pos_closed_bills cb
$a$,
  $b$               coalesce(sum(cb.deposit_cents), 0)::bigint as deposits
          from public.pos_closed_bills cb
          join public.table_sessions cs on cs.id = cb.session_id
$b$);

-- Si al final se sientan, la venta pasa a ser una mesa común.
select pg_temp.mostrador_patch('public.pos_move_table(uuid,uuid)'::regprocedure,
  $a$  update public.table_sessions set physical_table_id = p_table_id where id = p_session_id;$a$,
  $b$  update public.table_sessions set physical_table_id = p_table_id, kind = 'table' where id = p_session_id;$b$);

-- ─── 7. Nadie tiene que marcar nada ─────────────────────────────────────────
-- Lo cobrado que nadie marcó se da por entregado: lo listo a los 20 minutos, una bebida a los 30, la comida a los 90. Sin
-- esto quedaría toda la noche en las pantallas (en la inauguración no se marcó el 88 %). Y una venta armada que no salió
-- a cocina ni se cobró se descarta a las dos horas: no es plata que alguien deba.
create function private.pos_counter_sweep()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tickets uuid[];
  v_ticket uuid;
  v_branch uuid;
  v_branches uuid[] := '{}'::uuid[];
  v_session record;
  v_parts integer := 0;
  v_count integer := 0;
begin
  -- Primero la venta y la tanda, como todos los demás; lo que alguien está tocando queda para la próxima pasada.
  select array_agg(x.id) into v_tickets
    from (
      select t.id
        from public.tickets t
        join public.table_sessions s on s.id = t.session_id
       where s.kind = 'quick' and s.status = 'paid' and s.paid_at > now() - interval '2 days'
         and t.status not in ('cancelled', 'served') and t.fired_at is not null
       order by s.id, t.id
         for update of s, t skip locked
    ) x;
  with moved as (
    update public.ticket_items ti
       set prep_status = 'served', served_at = now()
      from public.tickets t
      join public.table_sessions s on s.id = t.session_id
     where t.id = ti.ticket_id and t.id = any (v_tickets)
       and s.kind = 'quick' and s.status = 'paid' and s.paid_at > now() - interval '2 days'
       and t.status <> 'cancelled' and t.fired_at is not null
       and ti.cancelled_at is null and ti.prep_status <> 'served'
       and (
         (ti.prep_status = 'ready' and ti.ready_at < now() - interval '20 minutes')
         or (ti.prep_status <> 'ready' and greatest(t.fired_at, coalesce(ti.called_at, t.fired_at)) < now() -
             case when exists (select 1 from public.kitchen_stations ks where ks.id = ti.station_id and ks.kind = 'drink')
                  then interval '30 minutes' else interval '90 minutes' end)
       )
    returning ti.ticket_id, s.branch_id
  )
  select array_agg(distinct m.ticket_id), coalesce(array_agg(distinct m.branch_id), '{}'::uuid[]), count(*)
    into v_tickets, v_branches, v_count
    from moved m;
  foreach v_ticket in array coalesce(v_tickets, '{}'::uuid[]) loop
    perform private.pos_sync_ticket(v_ticket);
  end loop;

  -- El café de un combo tiene su propio paso: se da por hecho con la misma espera que una bebida.
  update public.ticket_item_companions c
     set prep_status = 'ready', ready_at = now()
    from public.ticket_items ti
    join public.tickets t on t.id = ti.ticket_id
    join public.table_sessions s on s.id = t.session_id
   where ti.id = c.ticket_item_id
     and s.kind = 'quick' and s.status = 'paid' and s.paid_at > now() - interval '2 days'
     and c.prep_status <> 'ready' and c.called_at < now() - interval '30 minutes';
  get diagnostics v_parts = row_count;

  for v_session in
    select s.id, s.branch_id
      from public.table_sessions s
     where s.kind = 'quick' and s.status = 'open'
       -- Desde lo último que se hizo con ella, no desde que se abrió.
       and coalesce((select max(t.submitted_at) from public.tickets t where t.session_id = s.id), s.opened_at)
           < now() - interval '2 hours'
       and not exists (select 1 from public.pos_payments p where p.session_id = s.id and p.status = 'ok')
       and not exists (select 1 from public.tickets t where t.session_id = s.id and t.fired_at is not null and t.status <> 'cancelled')
       for update of s skip locked
  loop
    perform private.pos_counter_clear(v_session.id, 'Nadie la cobró');
    update public.table_sessions set status = 'abandoned', abandoned_reason = 'counter_expired' where id = v_session.id;
    insert into public.table_session_events (session_id, type, payload)
    values (v_session.id, 'session_abandoned', jsonb_build_object('source', 'pos', 'reason', 'counter_expired'));
    v_branches := v_branches || v_session.branch_id;
    v_count := v_count + 1;
  end loop;

  for v_branch in select distinct u.x from unnest(v_branches) as u(x) loop
    perform private.pos_poke(v_branch, 'kitchen', null);
  end loop;
  return v_count + v_parts;
end;
$$;
revoke all on function private.pos_counter_sweep() from public, anon, authenticated;

select cron.schedule('hub-pos-mostrador', '*/5 * * * *', 'select private.pos_counter_sweep()');
