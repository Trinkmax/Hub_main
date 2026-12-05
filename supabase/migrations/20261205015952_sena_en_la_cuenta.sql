-- La seña que se descuenta de la cuenta aunque la mesa no tenga reserva (Nacho, audios del 04/12/2026, 22:26 y 22:28):
-- «hay muchas mesas que vinieron al 2x1 y señaron 4.000 pesos y no me figuran en las reservas; necesito descontarles la
-- seña directamente de la cuenta y que me dé bien en la caja».
--
-- Es plata que ya entró, no un descuento: suma en la seña de la cuenta (`private.pos_bill`), así que el papel, el resumen del
-- turno, En vivo y Administración la cuentan como seña sin cambiar nada más. Se suma a la de la reserva, si la hay.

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

alter table public.table_sessions
  add column manual_deposit_cents bigint not null default 0,
  add column manual_deposit_method text,
  add constraint table_sessions_manual_deposit_check check (
    manual_deposit_cents >= 0
    and (manual_deposit_method is null
         or manual_deposit_method in ('cash', 'transfer', 'qr', 'debit', 'credit', 'other'))
  );

comment on column public.table_sessions.manual_deposit_cents is
  'Seña cargada a mano en la cuenta (una reserva que no se anotó). Se suma a la de la reserva. La escribe pos_set_deposit.';

select pg_temp.sena_patch('private.pos_bill(uuid)'::regprocedure,
  'deposit_cents := least(coalesce(v_deposit, 0), v_net);',
  'deposit_cents := least(coalesce(v_deposit, 0) + v_session.manual_deposit_cents, v_net);');

select pg_temp.sena_patch('public.pos_bill(uuid)'::regprocedure,
  $a$'is_practice', v_session.is_practice, 'opened_at', v_session.opened_at,$a$,
  $b$'is_practice', v_session.is_practice, 'opened_at', v_session.opened_at,
      'manual_deposit_cents', v_session.manual_deposit_cents, 'manual_deposit_method', v_session.manual_deposit_method,$b$);

-- Juntar dos mesas junta sus señas.
select pg_temp.sena_patch('public.pos_merge_tables(uuid, uuid)'::regprocedure,
  $a$         alias = coalesce(alias, v_from.alias),$a$,
  $b$         alias = coalesce(alias, v_from.alias),
         manual_deposit_cents = manual_deposit_cents + v_from.manual_deposit_cents,
         manual_deposit_method = coalesce(manual_deposit_method, v_from.manual_deposit_method),$b$);
select pg_temp.sena_patch('public.pos_merge_tables(uuid, uuid)'::regprocedure,
  $a$     set status = 'merged', merged_into = p_into, total_cents = 0$a$,
  $b$     set status = 'merged', merged_into = p_into, total_cents = 0, manual_deposit_cents = 0, manual_deposit_method = null$b$);

-- Poner, cambiar o sacar (con 0) la seña de una cuenta. La pone quien puede aprobar un descuento: baja lo que se cobra.
create function public.pos_set_deposit(p_session_id uuid, p_cents bigint, p_method text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_session public.table_sessions%rowtype;
  v_role public.tenant_role;
  v_bill record;
begin
  select * into v_session from public.table_sessions s where s.id = p_session_id for update;
  if not found then
    raise exception 'session_not_found' using errcode = 'P0002';
  end if;
  v_role := private.pos_require_role(v_session.tenant_id, 'owner', 'cashier', 'waiter', 'host');
  if not private.pos_is_approver(v_session.tenant_id, v_role) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if v_session.status <> 'open' then
    raise exception 'session_not_open' using errcode = '55000';
  end if;
  if p_cents is null or p_cents < 0 or p_cents > 100000000000
     or (p_method is not null and p_method not in ('cash', 'transfer', 'qr', 'debit', 'credit', 'other')) then
    raise exception 'deposit_invalid' using errcode = '22023';
  end if;

  -- Cuánto falta sin contar la que ya estaba cargada: la nueva no puede pasarse de eso.
  update public.table_sessions set manual_deposit_cents = 0, manual_deposit_method = null where id = p_session_id;
  select * into v_bill from private.pos_bill(p_session_id);
  if p_cents > v_bill.remaining_cents then
    raise exception 'deposit_exceeds_remaining' using errcode = '22023';
  end if;
  if p_cents > 0 then
    update public.table_sessions
       set manual_deposit_cents = p_cents, manual_deposit_method = p_method
     where id = p_session_id;
  end if;

  perform private.pos_poke(v_session.branch_id, 'floor', p_session_id);
  return jsonb_build_object('previous_cents', v_session.manual_deposit_cents) || private.pos_session_result(p_session_id);
end;
$$;
revoke all on function public.pos_set_deposit(uuid, bigint, text) from public, anon;
grant execute on function public.pos_set_deposit(uuid, bigint, text) to authenticated, service_role;
