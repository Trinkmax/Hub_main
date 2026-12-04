-- Rubros «solo para cobrar»: lo que se cobra en el salón y no es un producto de la carta (pedido de Nacho, 04/12/2026;
-- docs/features/promos.md). Nace por los eventos de HUB, que se cobran por persona: «E-Pizza libre» × 15. No salen en la
-- carta del QR y no van a cocina: se anotan ya entregados. El precio en efectivo es una promo, como cualquier otra.
set local lock_timeout = '4s';

create function pg_temp.cobro_patch(p_fn regprocedure, p_old text, p_new text)
returns void
language plpgsql
as $$
declare
  v_def text := pg_get_functiondef(p_fn);
  v_hits integer := (length(v_def) - length(replace(v_def, p_old, ''))) / length(p_old);
begin
  if v_hits <> 1 then
    raise exception 'cobro_patch: el fragmento aparece % veces en %: %', v_hits, p_fn, p_old;
  end if;
  execute replace(v_def, p_old, p_new);
end;
$$;

alter table public.menu_categories
  add column pos_only boolean not null default false;
comment on column public.menu_categories.pos_only is
  'Solo para cobrar en el salón (eventos por persona): no sale en la carta del QR ni va a cocina. Vale también para lo de adentro.';

-- ¿Es algo que se cobra y no se prepara? Por su rubro o por el que lo contiene.
create function private.pos_is_charge(p_item_id uuid)
returns boolean
language sql
stable security definer
set search_path = ''
as $$
  with recursive up as (
    select c.parent_id, c.pos_only, 0 as depth
      from public.menu_items i
      join public.menu_categories c on c.id = i.category_id
     where i.id = p_item_id
    union all
    select c.parent_id, c.pos_only, up.depth + 1
      from up
      join public.menu_categories c on c.id = up.parent_id
     where not up.pos_only and up.depth < 12
  )
  select coalesce(bool_or(up.pos_only), false) from up;
$$;
revoke all on function private.pos_is_charge(uuid) from public, anon, authenticated;

-- Nace entregado: no hay nada que preparar ni que llevar.
create function private.pos_tg_charge_served()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if private.pos_is_charge(new.menu_item_id) then
    new.station_id := null;
    new.prep_status := 'served';
    new.served_at := now();
  end if;
  return new;
end;
$$;
revoke all on function private.pos_tg_charge_served() from public, anon, authenticated;
create trigger ticket_items_charge_served
  before insert on public.ticket_items
  for each row execute function private.pos_tg_charge_served();

-- Una tanda que es toda de esto queda cerrada. Si va con una cerveza, manda la cerveza.
select pg_temp.cobro_patch('public.pos_send_order(uuid,jsonb,boolean,integer,text)'::regprocedure,
  $a$  perform private.pos_refresh_promos(p_session_id);

  select * into v_ticket from public.tickets where id = v_ticket.id;$a$,
  $b$  perform private.pos_refresh_promos(p_session_id);
  if not exists (select 1 from public.ticket_items ti where ti.ticket_id = v_ticket.id and ti.prep_status <> 'served') then
    perform private.pos_sync_ticket(v_ticket.id);
  end if;

  select * into v_ticket from public.tickets where id = v_ticket.id;$b$);

-- Ni en la pantalla ni en el papel de la cocina, aunque vaya con algo que sí se prepara.
select pg_temp.cobro_patch('public.pos_kitchen_board(uuid)'::regprocedure,
  $a$            where ti.ticket_id = t.id and ti.cancelled_at is null
              and not private.pos_item_waiting(ti.id)$a$,
  $b$            where ti.ticket_id = t.id and ti.cancelled_at is null
              and not private.pos_item_waiting(ti.id)
              and not private.pos_is_charge(ti.menu_item_id)$b$);
