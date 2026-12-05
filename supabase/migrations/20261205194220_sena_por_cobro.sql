-- La seña se descuenta en cada cobro (HUB, Cerro, noche del 04/12/2026 y mensajes del 05/12):
--   «necesito un ítem sí o sí que para cobrar se pueda poner Seña y que nosotros escribamos manual cuánto señaron»;
--   «toda esa gente que vino a cobrar por separado, le tenemos que descontar de seña 2.000 pesos»;
--   «hay que permitir aplicar una seña a un pago en particular […] que muestre el monto total de seña y que se vaya
--   descontando a medida que se va aplicando».
--
-- Hasta hoy la seña bajaba la cuenta entera y, al cobrar por producto, se repartía entre todos los productos: los números
-- no daban (en la mesa 57 del Cerro, 4 hamburguesas de $ 17.500 pedían $ 57.701) y las mesas largas se cerraron con «Otro».
--
-- Ahora cada cobro dice cuánto de la seña usa (`pos_payments.deposit_cents`). Lo que falta cobrar no cambia: la seña sigue
-- bajando la cuenta (`private.pos_bill` no se toca, ni la caja, ni En vivo, ni Administración); solo queda anotado a quién se
-- le descontó. El último cobro se lleva la seña que quedaba. Una seña que no estaba cargada se carga en el mismo cobro y se
-- suma a la de la mesa (la carga quien puede aprobar un descuento, igual que «Seña de la mesa»).

set local lock_timeout = '4s';

create function pg_temp.sena_patch(p_fn regprocedure, p_from text, p_to text)
returns void
language plpgsql
as $$
declare
  v_def text := pg_get_functiondef(p_fn);
begin
  if (length(v_def) - length(replace(v_def, p_from, ''))) <> length(p_from) then
    raise exception 'sena_patch: % no está una sola vez en %', p_from, p_fn;
  end if;
  execute replace(v_def, p_from, p_to);
end;
$$;

alter table public.pos_payments
  add column deposit_cents bigint not null default 0,
  add column deposit_new_cents bigint not null default 0,
  add constraint pos_payments_deposit_cents_check check (deposit_cents between 0 and 100000000000),
  add constraint pos_payments_deposit_new_cents_check check (deposit_new_cents between 0 and 100000000000);

comment on column public.pos_payments.deposit_cents is
  'La parte de la seña de la mesa que se descontó en este cobro. No es plata de este cobro (amount_cents): ya había entrado.';
comment on column public.pos_payments.deposit_new_cents is
  'Una seña que no figuraba y se cargó con este cobro (se sumó a table_sessions.manual_deposit_cents). Si el cobro se anula, se va.';

-- El cobro, en la cuenta: cuánto de la seña usó.
select pg_temp.sena_patch('private.pos_payment_json(uuid)'::regprocedure,
  $a$    'promo_lost', p.promo_lost,$a$,
  $b$    'promo_lost', p.promo_lost,
    -- Lo que la seña cubrió de este cobro y la seña que se cargó con él (05/12/2026).
    'deposit_cents', p.deposit_cents, 'deposit_new_cents', p.deposit_new_cents,$b$);

-- La seña de la mesa no puede quedar por debajo de lo que ya se descontó en cobros.
select pg_temp.sena_patch('public.pos_set_deposit(uuid, bigint, text)'::regprocedure,
  $a$  perform private.pos_poke(v_session.branch_id, 'floor', p_session_id);$a$,
  $b$  -- Al bajarla, no puede quedar menos seña que la que ya se descontó en cobros (05/12/2026).
  if p_cents < v_session.manual_deposit_cents
     and (select b.deposit_cents from private.pos_bill(p_session_id) b)
         < (select coalesce(sum(p.deposit_cents), 0) from public.pos_payments p
             where p.session_id = p_session_id and p.status = 'ok') then
    raise exception 'deposit_below_used' using errcode = '22023';
  end if;

  perform private.pos_poke(v_session.branch_id, 'floor', p_session_id);$b$);

-- Las promos atadas a un medio (`private.pos_promo_loss`, espejo de `quoteMethod` en lib/promos/methods.ts). La seña ya no se
-- reparte entre los productos: todo se mide sin ella, y cada cobro cubre su plata más su seña, con su medio. Quien llama pasa
-- lo que cubre el cobro (la plata más la seña que se eligió).
select pg_temp.sena_patch('private.pos_promo_loss(uuid, text, bigint, uuid[], boolean)'::regprocedure,
  $a$  if v_base0 <= 0 or v_due0 <= 0 then$a$,
  $b$  -- Sin la seña (05/12/2026): se le descuenta a quien señó, en su cobro.
  v_due0 := v_due0 + v_bill.deposit_cents;
  if v_base0 <= 0 or v_due0 <= 0 then$b$);
select pg_temp.sena_patch('private.pos_promo_loss(uuid, text, bigint, uuid[], boolean)'::regprocedure,
  $a$    select array_position(v_methods, p.method) as at, sum(p.amount_cents)::bigint as cents$a$,
  $b$    select array_position(v_methods, p.method) as at, sum(p.amount_cents + p.deposit_cents)::bigint as cents$b$);
select pg_temp.sena_patch('private.pos_promo_loss(uuid, text, bigint, uuid[], boolean)'::regprocedure,
  $a$      v_room := v_bill.due_cents;$a$,
  $b$      v_room := v_bill.due_cents + v_bill.deposit_cents;$b$);

-- El cobro, con la seña. Cambian los parámetros: se reemplaza entero.
drop function public.pos_charge(uuid, text, bigint, bigint, text, bigint, bigint, boolean, text, uuid[], text, uuid, boolean);

create function private.pos_pay_core(
  p_session_id uuid, p_method text, p_amount_cents bigint, p_idempotency_key text, p_tendered_cents bigint,
  p_tip_cents bigint, p_invoice boolean, p_payer_label text, p_item_ids uuid[], p_reference text, p_shift_id uuid,
  p_promo_lost_cents bigint, p_even boolean, p_deposit_cents bigint, p_deposit_new_cents bigint, p_deposit_method text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tenant uuid;
  v_role public.tenant_role;
  v_session public.table_sessions%rowtype;
  v_payment public.pos_payments%rowtype;
  v_settings public.pos_settings%rowtype;
  v_bill record;
  v_uid uuid := (select auth.uid());
  v_key text := nullif(btrim(coalesce(p_idempotency_key, '')), '');
  v_tip bigint := coalesce(p_tip_cents, 0);
  v_items uuid[] := coalesce(p_item_ids, '{}'::uuid[]);
  v_shift_id uuid;
  v_day date;
  v_surcharge bigint := 0;
  v_tendered bigint;
  v_change bigint := 0;
  v_closed boolean := false;
  -- Lo que este cobro baja de lo que falta, contado al precio de las promos.
  v_extra bigint := coalesce(p_promo_lost_cents, 0);
  v_cover bigint := p_amount_cents - coalesce(p_promo_lost_cents, 0);
  v_loss record;
  -- La seña que se descuenta en este cobro (05/12/2026), y una que no figuraba y se carga con él (entera, con su medio: se
  -- suma a la de la mesa; lo que no entra en lo de esta persona queda para los demás).
  v_dep bigint := coalesce(p_deposit_cents, 0);
  v_new bigint := coalesce(p_deposit_new_cents, 0);
  v_dep_method text := nullif(btrim(coalesce(p_deposit_method, '')), '');
  v_dep_before bigint := 0;
  v_dep_used bigint;
  v_dep_left bigint;
  v_closes boolean;
begin
  if p_method is null or p_method not in ('cash', 'transfer', 'qr', 'debit', 'credit', 'other') then
    raise exception 'method_invalid' using errcode = '22023';
  end if;
  if p_amount_cents is null or p_amount_cents < 1 or p_amount_cents > 100000000000 then
    raise exception 'amount_invalid' using errcode = '22023';
  end if;
  if v_extra < 0 or v_cover < 1 then
    raise exception 'amount_invalid' using errcode = '22023';
  end if;
  if v_tip < 0 or v_tip > 100000000000 then
    raise exception 'tip_invalid' using errcode = '22023';
  end if;
  if v_key is not null and char_length(v_key) not between 8 and 80 then
    raise exception 'idempotency_key_invalid' using errcode = '22023';
  end if;
  if v_dep < 0 or v_dep > 100000000000 or v_new < 0 or v_new > 100000000000
     or (v_new > 0) <> (v_dep_method is not null)
     or (v_dep_method is not null and v_dep_method not in ('cash', 'transfer', 'qr', 'debit', 'credit', 'other')) then
    raise exception 'deposit_invalid' using errcode = '22023';
  end if;

  select s.tenant_id into v_tenant from public.table_sessions s where s.id = p_session_id;
  if v_tenant is null then
    raise exception 'session_not_found' using errcode = 'P0002';
  end if;
  v_role := private.pos_require_role(v_tenant, 'owner', 'cashier', 'waiter', 'host');
  select * into v_session from public.table_sessions s where s.id = p_session_id for update;

  if v_key is not null then
    select * into v_payment
      from public.pos_payments p
     where p.session_id = p_session_id and p.idempotency_key = v_key;
    if found then
      return jsonb_build_object('payment', private.pos_payment_json(v_payment.id), 'duplicate', true)
             || private.pos_session_result(p_session_id);
    end if;
  end if;

  if v_session.status <> 'open' then
    raise exception 'session_not_open' using errcode = '55000';
  end if;

  -- Una seña que no estaba cargada (señó por transferencia y no figura en ninguna reserva): se suma a la de la mesa y se
  -- descuenta en este cobro. Baja lo que se cobra: la carga quien puede aprobar un descuento, como «Seña de la mesa».
  if v_new > 0 then
    if not private.pos_is_approver(v_tenant, v_role) then
      raise exception 'forbidden' using errcode = '42501';
    end if;
    select b.deposit_cents into v_dep_before from private.pos_bill(p_session_id) b;
    update public.table_sessions
       set manual_deposit_cents = manual_deposit_cents + v_new,
           -- Con dos medios distintos no se nombra ninguno («otro» no se muestra).
           manual_deposit_method = case
             when manual_deposit_cents = 0 or manual_deposit_method is null or manual_deposit_method = v_dep_method
               then v_dep_method
             else 'other'
           end
     where id = p_session_id;
  end if;

  select * into v_bill from private.pos_bill(p_session_id);
  if v_new > 0 and v_bill.deposit_cents < v_dep_before + v_new then
    raise exception 'deposit_exceeds_remaining' using errcode = '22023';
  end if;
  -- La seña que queda: la de la mesa menos lo que ya se descontó en otros cobros.
  select coalesce(sum(p.deposit_cents), 0) into v_dep_used
    from public.pos_payments p
   where p.session_id = p_session_id and p.status = 'ok';
  v_dep_left := greatest(v_bill.deposit_cents - v_dep_used, 0);
  if v_dep > v_dep_left then
    raise exception 'deposit_exceeds_left' using errcode = '22023', detail = v_dep_left::text;
  end if;

  if v_bill.remaining_cents <= 0 then
    raise exception 'nothing_to_pay' using errcode = '55000';
  end if;
  if v_cover > v_bill.remaining_cents then
    raise exception 'amount_exceeds_remaining' using errcode = '22023', detail = v_bill.remaining_cents::text;
  end if;
  -- El último cobro se lleva la seña que quedaba: la mesa cierra con toda la seña usada. Para las promos atadas a un medio cuenta
  -- toda (revisión del 05/12/2026): con un monto o llevándose todo por producto, sale lo mismo que «todo junto».
  v_closes := v_cover = v_bill.remaining_cents;
  if v_closes then
    v_dep := v_dep_left;
  end if;

  v_shift_id := private.pos_shift_for_payment(v_tenant, v_session.branch_id, v_session.is_practice, p_shift_id);
  if v_shift_id is not null then
    select sh.service_day into v_day from public.pos_shifts sh where sh.id = v_shift_id;
  end if;
  v_day := coalesce(v_day, private.pos_service_day(v_tenant));
  v_settings := private.pos_settings_for(v_tenant);

  if p_method = 'credit' then
    -- Redondeado al peso: nadie cobra centavos.
    v_surcharge := ((p_amount_cents * v_settings.credit_surcharge_bp + 500000) / 1000000) * 100;
  end if;
  if p_method = 'cash' and p_tendered_cents is not null then
    if p_tendered_cents < p_amount_cents + v_tip then
      raise exception 'tendered_too_low' using errcode = '22023';
    end if;
    v_tendered := p_tendered_cents;
    v_change := p_tendered_cents - p_amount_cents - v_tip;
  end if;

  -- División por producto: cada renglón tiene que ser de esta mesa y estar vivo, y no se puede cubrir
  -- más unidades de las que tiene (dos celulares cobrando la misma cerveza).
  if cardinality(v_items) > 0 then
    if cardinality(v_items) > 400 then
      raise exception 'items_invalid' using errcode = '22023';
    end if;
    if exists (
      select 1
        from (select x.id from unnest(v_items) as x(id) group by x.id) want
       where not exists (
         select 1
           from public.ticket_items ti
           join public.tickets t on t.id = ti.ticket_id
          where ti.id = want.id and t.session_id = p_session_id
            and t.status <> 'cancelled' and ti.cancelled_at is null
       )
    ) then
      raise exception 'items_invalid' using errcode = '22023';
    end if;
    if exists (
      select 1
        from (select x.id, count(*) as units from unnest(v_items) as x(id) group by x.id) want
        join public.ticket_items ti on ti.id = want.id
       where want.units + private.pos_paid_units(p_session_id, want.id) > ti.quantity
    ) then
      raise exception 'items_already_paid' using errcode = '55000';
    end if;
  end if;

  select * into v_loss
    from private.pos_promo_loss(p_session_id, p_method, v_cover + v_dep, v_items, coalesce(p_even, false));
  if v_loss.extra_cents <> v_extra then
    raise exception 'promo_method' using errcode = '22023', detail = v_loss.extra_cents::text;
  end if;

  insert into public.pos_payments (
    tenant_id, branch_id, session_id, shift_id, service_day, method, amount_cents, surcharge_cents,
    tip_cents, tendered_cents, change_cents, invoice, payer_label, item_ids, reference, is_practice,
    idempotency_key, created_by, created_by_name, promo_lost, deposit_cents, deposit_new_cents
  ) values (
    v_tenant, v_session.branch_id, p_session_id, v_shift_id, v_day, p_method, p_amount_cents, v_surcharge,
    v_tip, v_tendered, v_change,
    coalesce(
      p_invoice,
      -- Si el ajuste del bar para ese medio no es un sí/no, no frena el cobro: vale la regla de fábrica.
      case when jsonb_typeof(v_settings.invoice_by_method -> p_method) = 'boolean'
           then (v_settings.invoice_by_method ->> p_method)::boolean end,
      p_method not in ('cash', 'other')
    ),
    nullif(left(btrim(coalesce(p_payer_label, '')), 60), ''), v_items,
    nullif(left(btrim(coalesce(p_reference, '')), 80), ''), v_session.is_practice,
    v_key, v_uid, private.pos_actor_name(v_tenant, v_uid), v_loss.lost, v_dep, v_new
  ) returning * into v_payment;

  if v_closes then
    perform private.pos_close_session(p_session_id, v_shift_id);
    v_closed := true;
  end if;

  perform private.pos_poke(v_session.branch_id, 'cash', p_session_id);
  if v_closed then
    perform private.pos_poke(v_session.branch_id, 'floor', p_session_id);
  end if;
  return jsonb_build_object('payment', private.pos_payment_json(v_payment.id), 'duplicate', false)
         || private.pos_session_result(p_session_id);
end;
$$;
revoke all on function private.pos_pay_core(uuid, text, bigint, text, bigint, bigint, boolean, text, uuid[], text, uuid,
                                            bigint, boolean, bigint, bigint, text) from public, anon, authenticated;

drop function private.pos_pay_core(uuid, text, bigint, text, bigint, bigint, boolean, text, uuid[], text, uuid, bigint, boolean);

create function public.pos_charge(
  p_session_id uuid, p_method text, p_amount_cents bigint, p_promo_lost_cents bigint default 0,
  p_idempotency_key text default null, p_tendered_cents bigint default null, p_tip_cents bigint default 0,
  p_invoice boolean default null, p_payer_label text default null, p_item_ids uuid[] default null,
  p_reference text default null, p_shift_id uuid default null, p_even boolean default false,
  p_deposit_cents bigint default 0, p_deposit_new_cents bigint default 0, p_deposit_method text default null
)
returns jsonb
language sql
security definer
set search_path = ''
as $$
  select private.pos_pay_core(p_session_id, p_method, p_amount_cents, p_idempotency_key, p_tendered_cents, p_tip_cents,
                              p_invoice, p_payer_label, p_item_ids, p_reference, p_shift_id, p_promo_lost_cents, p_even,
                              p_deposit_cents, p_deposit_new_cents, p_deposit_method)
$$;
revoke all on function public.pos_charge(uuid, text, bigint, bigint, text, bigint, bigint, boolean, text, uuid[], text, uuid,
                                         boolean, bigint, bigint, text) from public, anon;
grant execute on function public.pos_charge(uuid, text, bigint, bigint, text, bigint, bigint, boolean, text, uuid[], text,
                                            uuid, boolean, bigint, bigint, text) to authenticated, service_role;

-- La de antes de las promos: sin seña por cobro (la de la mesa la sigue bajando, como siempre).
create or replace function public.pos_pay(
  p_session_id uuid, p_method text, p_amount_cents bigint, p_idempotency_key text default null,
  p_tendered_cents bigint default null, p_tip_cents bigint default 0, p_invoice boolean default null,
  p_payer_label text default null, p_item_ids uuid[] default null, p_reference text default null,
  p_shift_id uuid default null
)
returns jsonb
language sql
security definer
set search_path = ''
as $$
  select private.pos_pay_core(p_session_id, p_method, p_amount_cents, p_idempotency_key, p_tendered_cents, p_tip_cents,
                              p_invoice, p_payer_label, p_item_ids, p_reference, p_shift_id, 0, false, 0, 0, null)
$$;

-- Anular un cobro que cargó una seña que no figuraba: la seña se va con él (si se vuelve a cobrar, se vuelve a cargar). Así no
-- queda cargada dos veces.
select pg_temp.sena_patch('public.pos_void_payment(uuid, text)'::regprocedure,
  $a$  perform private.pos_poke(v_payment.branch_id, 'cash', v_payment.session_id);$a$,
  $b$  if v_payment.deposit_new_cents > 0 then
    update public.table_sessions
       set manual_deposit_cents = greatest(manual_deposit_cents - v_payment.deposit_new_cents, 0),
           manual_deposit_method = case
             when manual_deposit_cents - v_payment.deposit_new_cents > 0 then manual_deposit_method
           end
     where id = v_payment.session_id;
    perform private.pos_poke(v_payment.branch_id, 'floor', v_payment.session_id);
  end if;

  perform private.pos_poke(v_payment.branch_id, 'cash', v_payment.session_id);$b$);
