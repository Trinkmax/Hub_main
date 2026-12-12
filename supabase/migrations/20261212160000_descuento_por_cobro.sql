-- El descuento fijo de la mesa se lleva en cada cobro, como la seña (HUB, Cerro, noche del 11/12/2026, mesa 40):
--   «estamos cobrando por producto y le descuenta la seña % a cada uno de ellos. Necesitamos que haya un botón que podamos
--   elegir en dónde aplicar la seña y dónde no».
--
-- No era la seña: era un descuento «Promo» de $ 36.000 a toda la mesa, que se repartía entre todo lo consumido (dos pizzas de
-- $ 15.000 pedían $ 28.729). En la pantalla, lo elegido pasa a valer lo que vale y quien cobra dice si ese cobro se lleva el
-- descuento. Para que las promos atadas a un medio sigan dando justo, la base tiene que saber cuánto se llevó cada uno: si no,
-- tres tragos de $ 30.000 con QR pedían $ 38.000 (revisión del 12/12/2026).
--
-- Es lo mismo que se hizo con la seña (`sena_por_cobro`): `pos_payments.discount_cents` dice qué parte del descuento usó cada
-- cobro y las promos se miden sin él. Lo que falta cobrar no cambia: el descuento sigue bajando la cuenta entera (la caja, En
-- vivo y Administración no cambian). El último cobro se lleva el que nadie usó. Un porcentaje a toda la mesa sigue igual.
--
-- Y un cobro por producto pierde solo la promo de lo que se marcó, también cuando cierra la mesa: si la seña y el descuento que
-- quedan cubren a los demás, tres mojitos de $ 27.000 con QR pedían $ 44.000, con la promo de las hamburguesas que nadie marcó.

set local lock_timeout = '4s';

-- Con una mesa a medio cobrar, no: sus cobros de antes no dicen cuánto descuento usaron y «Todo» lo daría dos veces.
do $$
begin
  if exists (
    select 1
      from public.table_sessions s
     where s.status = 'open'
       and exists (select 1 from public.pos_discounts d
                    where d.session_id = s.id and d.status = 'active' and d.item_ids is null and d.kind = 'amount')
       and exists (select 1 from public.pos_payments p where p.session_id = s.id and p.status = 'ok')
  ) then
    raise exception 'Hay una mesa con descuento fijo a medio cobrar: aplicar cuando cierre.';
  end if;
end $$;

create function pg_temp.descuento_por_cobro_patch(p_fn regprocedure, p_from text, p_to text)
returns void
language plpgsql
as $$
declare
  v_def text := pg_get_functiondef(p_fn);
begin
  if (length(v_def) - length(replace(v_def, p_from, ''))) <> length(p_from) then
    raise exception 'descuento_por_cobro_patch: % no está una sola vez en %', p_from, p_fn;
  end if;
  execute replace(v_def, p_from, p_to);
end;
$$;

alter table public.pos_payments
  add column discount_cents bigint not null default 0,
  add constraint pos_payments_discount_cents_check check (discount_cents between 0 and 100000000000);

comment on column public.pos_payments.discount_cents is
  'La parte del descuento de monto fijo de la mesa que se llevó este cobro. No es plata de este cobro: lo que falta ya lo tiene restado.';

-- El descuento de monto fijo a toda la mesa que de verdad baja la cuenta (el porcentaje no entra: baja parejo lo de cada uno).
create function private.pos_table_fixed_cents(p_session_id uuid)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select greatest(x.base - ((x.base * x.pct + 500000) / 1000000) * 100 - b.due_cents - b.deposit_cents, 0)::bigint
    from private.pos_bill(p_session_id) b
   cross join lateral (
     select greatest(b.subtotal_cents - private.pos_item_discounts_cents(p_session_id), 0) as base,
            (select least(coalesce(sum(d.value), 0), 10000)::bigint
               from public.pos_discounts d
              where d.session_id = p_session_id and d.status = 'active' and d.item_ids is null and d.kind = 'percent') as pct
   ) x
$$;
revoke all on function private.pos_table_fixed_cents(uuid) from public, anon, authenticated;

-- Lo que valen unos productos (cada renglón repetido una vez por unidad) con todas las promos puestas: su precio con sus propios
-- descuentos y el porcentaje de la mesa (`p_net` de `p_base`). Todo en enteros, para dar lo mismo que la app (`itemsWorth`, en
-- lib/promos/methods.ts): una unidad se mide en millonésimos de centavo.
create function private.pos_items_worth_cents(p_session_id uuid, p_item_ids uuid[], p_base bigint, p_net bigint)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  with cuts as (
    select d.item_ids, private.pos_items_cents(p_session_id, d.item_ids) as scope,
           private.pos_item_discount_cents(d)
             + case when d.methods is null then 0
                    else least(private.pos_promo_lost_cents(p_session_id, d.id), private.pos_discount_rule_cents(d)) end as cents
      from public.pos_discounts d
     where d.session_id = p_session_id and d.status = 'active' and d.item_ids is not null
  ), units as (
    select ti.id,
           div(greatest(
             ti.line_total_cents::numeric * 1000000 - coalesce((
               select sum(div(c.cents::numeric * ti.line_total_cents * 1000000, c.scope))
                 from cuts c
                where c.scope > 0 and ti.id = any (c.item_ids)), 0),
             0), ti.quantity) as worth
      from public.ticket_items ti
     where ti.id = any (p_item_ids) and ti.cancelled_at is null
  )
  select private.pos_peso(coalesce(sum(u.worth), 0) * p_net, p_base::numeric * 1000000)
    from unnest(p_item_ids) as w(id)
    join units u on u.id = w.id
$$;
revoke all on function private.pos_items_worth_cents(uuid, uuid[], bigint, bigint) from public, anon, authenticated;

-- El cobro, en la cuenta: cuánto del descuento se llevó.
select pg_temp.descuento_por_cobro_patch('private.pos_payment_json(uuid)'::regprocedure,
  $a$    'deposit_cents', p.deposit_cents, 'deposit_new_cents', p.deposit_new_cents,$a$,
  $b$    'deposit_cents', p.deposit_cents, 'deposit_new_cents', p.deposit_new_cents,
    -- Y la parte del descuento fijo de la mesa que se llevó (12/12/2026).
    'discount_cents', p.discount_cents,$b$);

-- Las promos atadas a un medio (espejo de `quoteMethod` en lib/promos/methods.ts): se miden sin el descuento fijo, y cada cobro
-- cubre su plata, su seña y su descuento, con su medio. Quien llama pasa lo que cubre el cobro (en el último, todo lo que queda).
select pg_temp.descuento_por_cobro_patch('private.pos_promo_loss(uuid, text, bigint, uuid[], boolean)'::regprocedure,
  $a$  v_sum bigint := 0;$a$,
  $b$  v_sum bigint := 0;
  v_table bigint := 0;      -- el descuento fijo de la mesa
  v_used bigint := 0;       -- y lo que ya se llevaron los cobros
  v_worth bigint;           -- por producto: lo que valen los marcados$b$);
select pg_temp.descuento_por_cobro_patch('private.pos_promo_loss(uuid, text, bigint, uuid[], boolean)'::regprocedure,
  $a$  v_due0 := v_due0 + v_bill.deposit_cents;$a$,
  $b$  v_due0 := v_due0 + v_bill.deposit_cents;
  -- Ni el descuento fijo de la mesa (12/12/2026): es otro vale, se lo lleva el cobro que se elija.
  v_table := greatest(
    v_base - ((v_base * v_pct + 500000) / 1000000) * 100 - v_bill.due_cents - v_bill.deposit_cents, 0);
  v_due0 := v_due0 + v_table;$b$);
select pg_temp.descuento_por_cobro_patch('private.pos_promo_loss(uuid, text, bigint, uuid[], boolean)'::regprocedure,
  $a$  for v_row in
    select array_position(v_methods, p.method) as at, sum(p.amount_cents + p.deposit_cents)::bigint as cents$a$,
  $b$  select coalesce(sum(p.discount_cents), 0) into v_used
    from public.pos_payments p
   where p.session_id = p_session_id and p.status = 'ok';
  for v_row in
    select array_position(v_methods, p.method) as at, sum(p.amount_cents + p.deposit_cents)::bigint as cents,
           sum(p.discount_cents) as cut$b$);
select pg_temp.descuento_por_cobro_patch('private.pos_promo_loss(uuid, text, bigint, uuid[], boolean)'::regprocedure,
  $a$    v_paid[v_row.at] := v_row.cents;$a$,
  $b$    -- Si al descuento lo achicaron o lo sacaron después de usado, de lo usado cuenta lo que queda de él.
    v_paid[v_row.at] := v_row.cents
      + case when v_used > v_table then div(v_row.cut * v_table, v_used) else v_row.cut end;$b$);
select pg_temp.descuento_por_cobro_patch('private.pos_promo_loss(uuid, text, bigint, uuid[], boolean)'::regprocedure,
  $a$      v_room := v_bill.due_cents + v_bill.deposit_cents;$a$,
  $b$      v_room := v_bill.due_cents + v_bill.deposit_cents + v_table;$b$);
select pg_temp.descuento_por_cobro_patch('private.pos_promo_loss(uuid, text, bigint, uuid[], boolean)'::regprocedure,
  $a$  if v_base0 <= 0 or v_due0 <= 0 then
    return;
  end if;$a$,
  $b$  if v_base0 <= 0 or v_due0 <= 0 then
    return;
  end if;
  -- Por producto, un cobro no cubre más que lo que valen sus productos (12/12/2026). Cuando cierra la mesa sin haber marcado
  -- todo, lo que sobra de la seña y del descuento cubre lo que nadie marcó: eso no se paga con este medio. (Unos pesos de más
  -- son el redondeo: ahí no se toca nada.)
  if coalesce(cardinality(p_item_ids), 0) > 0 then
    v_worth := private.pos_items_worth_cents(p_session_id, p_item_ids, v_base0, v_due0);
    if p_cover_cents - v_worth > 1000 then
      p_cover_cents := v_worth;
    end if;
    if p_cover_cents <= 0 then
      return;
    end if;
  end if;$b$);

-- El cobro, con el descuento. Cambian los parámetros: nace al lado de la de antes y la reemplaza.
select pg_temp.descuento_por_cobro_patch(
  'private.pos_pay_core(uuid, text, bigint, text, bigint, bigint, boolean, text, uuid[], text, uuid, bigint, boolean, bigint, bigint, text)'::regprocedure,
  $a$p_deposit_method text)$a$,
  $b$p_deposit_method text, p_discount_cents bigint)$b$);
revoke all on function private.pos_pay_core(uuid, text, bigint, text, bigint, bigint, boolean, text, uuid[], text, uuid,
                                            bigint, boolean, bigint, bigint, text, bigint) from public, anon, authenticated;
select pg_temp.descuento_por_cobro_patch(
  'private.pos_pay_core(uuid, text, bigint, text, bigint, bigint, boolean, text, uuid[], text, uuid, bigint, boolean, bigint, bigint, text, bigint)'::regprocedure,
  x.a, x.b)
from (values
  (1, $a$  v_closes boolean;
begin$a$,
   $b$  v_closes boolean;
  -- La parte del descuento fijo de la mesa que se lleva este cobro (12/12/2026). No es plata: lo que falta ya lo tiene restado.
  v_disc bigint := coalesce(p_discount_cents, 0);
  v_disc_left bigint;
begin$b$),
  (2, $a$  select s.tenant_id into v_tenant from public.table_sessions s where s.id = p_session_id;$a$,
   $b$  if v_disc < 0 or v_disc > 100000000000 then
    raise exception 'discount_invalid' using errcode = '22023';
  end if;

  select s.tenant_id into v_tenant from public.table_sessions s where s.id = p_session_id;$b$),
  (3, $a$  if v_remaining <= 0 then
    raise exception 'nothing_to_pay' using errcode = '55000';$a$,
   $b$  -- El descuento que queda: el de la mesa menos el que ya se llevaron otros cobros.
  select greatest(private.pos_table_fixed_cents(p_session_id) - coalesce(sum(p.discount_cents), 0), 0) into v_disc_left
    from public.pos_payments p
   where p.session_id = p_session_id and p.status = 'ok';
  if v_disc > v_disc_left then
    raise exception 'discount_exceeds_left' using errcode = '22023', detail = v_disc_left::text;
  end if;

  if v_remaining <= 0 then
    raise exception 'nothing_to_pay' using errcode = '55000';$b$),
  (4, $a$  if v_closes then
    v_dep := v_dep_left;
  end if;$a$,
   $b$  if v_closes then
    v_dep := v_dep_left;
    v_disc := v_disc_left;
  end if;$b$),
  (5, $a$    from private.pos_promo_loss(p_session_id, p_method, v_cover + v_dep, v_items, coalesce(p_even, false));$a$,
   $b$    from private.pos_promo_loss(p_session_id, p_method, v_cover + v_dep + v_disc, v_items, coalesce(p_even, false));$b$),
  (6, $a$    idempotency_key, created_by, created_by_name, promo_lost, deposit_cents, deposit_new_cents$a$,
   $b$    idempotency_key, created_by, created_by_name, promo_lost, deposit_cents, deposit_new_cents, discount_cents$b$),
  (7, $a$    v_key, v_uid, private.pos_actor_name(v_tenant, v_uid), v_loss.lost, v_dep, v_new$a$,
   $b$    v_key, v_uid, private.pos_actor_name(v_tenant, v_uid), v_loss.lost, v_dep, v_new, v_disc$b$)
) as x(n, a, b);

drop function public.pos_charge(uuid, text, bigint, bigint, text, bigint, bigint, boolean, text, uuid[], text, uuid, boolean,
                                bigint, bigint, text);
create function public.pos_charge(
  p_session_id uuid, p_method text, p_amount_cents bigint, p_promo_lost_cents bigint default 0,
  p_idempotency_key text default null, p_tendered_cents bigint default null, p_tip_cents bigint default 0,
  p_invoice boolean default null, p_payer_label text default null, p_item_ids uuid[] default null,
  p_reference text default null, p_shift_id uuid default null, p_even boolean default false,
  p_deposit_cents bigint default 0, p_deposit_new_cents bigint default 0, p_deposit_method text default null,
  p_discount_cents bigint default 0
)
returns jsonb
language sql
security definer
set search_path = ''
as $$
  select private.pos_pay_core(p_session_id, p_method, p_amount_cents, p_idempotency_key, p_tendered_cents, p_tip_cents,
                              p_invoice, p_payer_label, p_item_ids, p_reference, p_shift_id, p_promo_lost_cents, p_even,
                              p_deposit_cents, p_deposit_new_cents, p_deposit_method, p_discount_cents)
$$;
revoke all on function public.pos_charge(uuid, text, bigint, bigint, text, bigint, bigint, boolean, text, uuid[], text, uuid,
                                         boolean, bigint, bigint, text, bigint) from public, anon;
grant execute on function public.pos_charge(uuid, text, bigint, bigint, text, bigint, bigint, boolean, text, uuid[], text,
                                            uuid, boolean, bigint, bigint, text, bigint) to authenticated, service_role;

-- La de antes de las promos: sin seña ni descuento por cobro.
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
                              p_invoice, p_payer_label, p_item_ids, p_reference, p_shift_id, 0, false, 0, 0, null, 0)
$$;

drop function private.pos_pay_core(uuid, text, bigint, text, bigint, bigint, boolean, text, uuid[], text, uuid, bigint,
                                   boolean, bigint, bigint, text);
