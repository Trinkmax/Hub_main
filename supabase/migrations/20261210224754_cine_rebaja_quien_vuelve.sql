-- El precio del cine para quien ya vino, solo en la cuenta (HUB, 10/12/2026). Audio de un socio: «cuando tengan que cobrar,
-- ¿ellos tienen que bajarle manualmente los 10 mil pesos, o ya el sistema va a registrar que, porque es la mesa de 35, ya le
-- corresponde?».
--
-- Desde `20261210185910_cine_precio_en_la_reserva` la reserva de cine guarda si es de quien ya vino
-- (`salon_reservations.guest_price_cents`), pero la cuenta no lo usaba: el cajero bajaba $ 10.000 por persona a mano.
--
-- Cómo queda: una rebaja que se aplica sola (2x1, porcentaje o precio especial) puede ser «solo a quien ya vino»
-- (`promos.returning_only`). Se anota en lo pedido como cualquier otra (`pos_running_promos` no cambia), pero
-- `pos_refresh_promos` la pone solo si la reserva de la mesa tiene el precio de quien vuelve; si no, la saca. La cuenta, el
-- cobro con otro medio, el papel y los informes son los de cualquier rebaja.
--
-- Si la reserva cambia después de cargar el cine (la marcan «ya vino» con la mesa abierta, o le sacan la marca), o la cuenta
-- pasa a otra reserva, la mesa abierta se pone al día sola y las pantallas se enteran. Salvo que la mesa ya tenga un cobro: lo
-- que se perdió por pagar con otro medio se calcula en cada cobro, así que una rebaja que entra después de un débito lo dejaría
-- pagando el precio en efectivo, y una que sale después de un cobro en efectivo podría dejar la mesa pagada de más. Con cobros,
-- la rebaja de quien vuelve queda como estaba (revisión independiente, 10/12/2026).

set local lock_timeout = '4s';

create function pg_temp.vuelve_patch(p_fn regprocedure, p_from text, p_to text)
returns void
language plpgsql
as $$
declare
  v_def text := pg_get_functiondef(p_fn);
begin
  if (length(v_def) - length(replace(v_def, p_from, ''))) <> length(p_from) then
    raise exception 'vuelve_patch: % no está una sola vez en %', p_from, p_fn;
  end if;
  execute replace(v_def, p_from, p_to);
end;
$$;

alter table public.promos add column returning_only boolean not null default false;

alter table public.promos
  add constraint promos_returning_only_auto check (not returning_only or (kind <> 'combo' and not manual));

comment on column public.promos.returning_only is
  'Una rebaja que se aplica sola (nxm, percent, price) solo en la mesa de una reserva con el precio de quien ya vino a una función (salon_reservations.guest_price_cents). En un combo o una rebaja manual, siempre false.';

-- La promo como la leen la comanda, la cuenta y la auditoría.
select pg_temp.vuelve_patch(
  'private.promo_json(public.promos)',
  $from$'position', p_promo.position, 'manual', p_promo.manual)$from$,
  $to$'position', p_promo.position, 'manual', p_promo.manual,
    'returning_only', p_promo.returning_only)$to$
);

-- La rebaja de una mesa: la de «solo a quien ya vino» vale si la reserva de la mesa lo dice.
select pg_temp.vuelve_patch(
  'private.pos_refresh_promos(uuid)',
  $from$  v_cents bigint;
begin$from$,
  $to$  v_cents bigint;
  v_returning boolean;
  v_paid boolean;
begin$to$
);
select pg_temp.vuelve_patch(
  'private.pos_refresh_promos(uuid)',
  $from$
  select coalesce(array_agg(u.x), '{}'::uuid[]) into v_taken$from$,
  $to$
  -- La reserva de la mesa es de quien ya vino a una función: tiene el precio de quien vuelve.
  v_returning := exists (
    select 1 from public.salon_reservations r
     where r.id = v_session.reservation_id and r.tenant_id = v_session.tenant_id and r.guest_price_cents is not null
  );
  -- Con un cobro hecho, la de quien vuelve queda como estaba: entrar o salir después cambiaría lo que ya se pagó.
  v_paid := exists (select 1 from public.pos_payments pp where pp.session_id = p_session_id and pp.status = 'ok');

  select coalesce(array_agg(u.x), '{}'::uuid[]) into v_taken$to$
);
select pg_temp.vuelve_patch(
  'private.pos_refresh_promos(uuid)',
  $from$    select p.id, p.name, p.methods, private.promo_rule(p) as rule,$from$,
  $to$    select p.id, p.name, p.methods, private.promo_rule(p) as rule, p.returning_only,$to$
);
select pg_temp.vuelve_patch(
  'private.pos_refresh_promos(uuid)',
  $from$    if not v_promo.refused then$from$,
  $to$    if not v_promo.refused
       and (not v_promo.returning_only
            or (not v_paid and v_returning)
            or (v_paid and v_row.status is not distinct from 'active')) then$to$
);

-- Guardar: `returning_only` solo en una rebaja que se aplica sola. Si el pedido no lo trae (una pantalla abierta con la versión
-- anterior), no se toca.
select pg_temp.vuelve_patch(
  'public.save_promo(uuid, uuid, jsonb)',
  $from$created_by, updated_by, manual
    ) values ($from$,
  $to$created_by, updated_by, manual, returning_only
    ) values ($to$
);
select pg_temp.vuelve_patch(
  'public.save_promo(uuid, uuid, jsonb)',
  $from$      v_kind <> 'combo' and coalesce((p_payload ->> 'manual')::boolean, false)
    ) returning * into v_promo;$from$,
  $to$      v_kind <> 'combo' and coalesce((p_payload ->> 'manual')::boolean, false),
      v_kind <> 'combo' and not coalesce((p_payload ->> 'manual')::boolean, false)
        and coalesce((p_payload ->> 'returning_only')::boolean, false)
    ) returning * into v_promo;$to$
);
select pg_temp.vuelve_patch(
  'public.save_promo(uuid, uuid, jsonb)',
  $from$           manual = v_kind <> 'combo' and coalesce((p_payload ->> 'manual')::boolean, p.manual),
$from$,
  $to$           manual = v_kind <> 'combo' and coalesce((p_payload ->> 'manual')::boolean, p.manual),
           returning_only = v_kind <> 'combo' and not coalesce((p_payload ->> 'manual')::boolean, p.manual)
                            and coalesce((p_payload ->> 'returning_only')::boolean, p.returning_only),
$to$
);

-- La reserva cambió de precio (la marcaron «ya vino», o se lo sacaron) con la mesa abierta: la cuenta se pone al día.
create function private.salon_reservations_returning_promos()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_session record;
begin
  -- La mesa se toma como lo hace un pedido: si el mozo está mandando el cine justo ahora, se espera y se ve lo que mandó.
  for v_session in
    select s.id, s.branch_id
      from public.table_sessions s
     where s.reservation_id = new.id and s.tenant_id = new.tenant_id and s.status = 'open'
       for update
  loop
    perform private.pos_refresh_promos(v_session.id);
    perform private.pos_poke(v_session.branch_id, 'floor', v_session.id);
  end loop;
  return null;
end;
$$;

create trigger salon_reservations_returning_promos
  after update of guest_price_cents on public.salon_reservations
  for each row
  when (old.guest_price_cents is distinct from new.guest_price_cents)
  execute function private.salon_reservations_returning_promos();

-- La cuenta pasó a ser de otra reserva (o dejó de tener una): lo mismo.
create function private.table_sessions_returning_promos()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status = 'open' then
    perform private.pos_refresh_promos(new.id);
    perform private.pos_poke(new.branch_id, 'floor', new.id);
  end if;
  return null;
end;
$$;

create trigger table_sessions_returning_promos
  after update of reservation_id on public.table_sessions
  for each row
  when (old.reservation_id is distinct from new.reservation_id)
  execute function private.table_sessions_returning_promos();
