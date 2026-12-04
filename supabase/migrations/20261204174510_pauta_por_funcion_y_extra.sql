-- ═════════════════════════════════════════════════════════════════════════════
-- La pauta de cada función y el extra de quien reserva
-- (reunión con Nacho Badra, 02/12/2026)
-- ═════════════════════════════════════════════════════════════════════════════
-- Lo que se habló del extra por función llena de Cine y degustación ($ 200 por persona gestionada):
--   · «Si la película se llena sola, sin publicidad, no hay extra.»
--   · «Si la película se llena en un 65 % sola, tampoco hay extra.»
--   · «¿Cuándo hay extra? Cuando gastamos en pauta y cuando ella llena más que lo que se compró directo.»
--   · Para saber si hubo pauta: «un botoncito que yo ponga acá, pautado o no pautado […] cada fecha».
--
-- Cómo queda:
--   · `scheduled_events.advertised`: la marca de la fecha. La pone quien carga la pauta (permiso `event_results`), nunca
--     quien cobra el extra. Cargar el gasto en «Cómo nos fue» la pone sola.
--   · `commission_bonus_rules` suma las condiciones para lo que se vende online, y desde qué fecha valen. Sin fecha no
--     cambia nada: aplicar esta migración no le mueve un peso a nadie.
--   · Si corresponde o no lo decide UNA función (`private.event_extra`): la usan la liquidación y las pantallas, así el
--     número y la explicación no se pueden contradecir.
--   · El extra es de la función entera: cuando cambia la respuesta (se marcó la pauta, entró una compra, se canceló una
--     reserva), cambia para todas las reservas impagas de esa noche, no solo para la que se tocó. Lo empareja la base,
--     entre por donde entre el cambio. Lo ya pagado no se toca nunca.
--   · El orden de los candados es siempre el mismo: la reserva, después la función o las funciones (`event_extra:<id>`, todas
--     juntas y en orden), después los renglones de comisión. Así dos personas marcando «Llegó» a la vez no se traban.

-- Si en ese momento alguien está comprando o cargando una reserva, espera medio segundo y cede esta: se vuelve a correr. La base
-- tarda un segundo en resolver una traba, así que nunca le corta la operación a nadie.
set local lock_timeout = '500ms';
-- (Adentro de un `do` para que también entre donde cada sentencia va sola.)
do $$
begin
  lock table public.salon_reservations in share row exclusive mode;
  lock table public.scheduled_events, public.scheduled_event_marketing, public.commission_bonus_rules,
    public.ticketing_settings
    in access exclusive mode;
end;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. La marca de la fecha
-- ─────────────────────────────────────────────────────────────────────────────

alter table public.scheduled_events
  add column advertised boolean;

comment on column public.scheduled_events.advertised is
  '¿Se hizo pauta para esta fecha? null = nadie lo dijo. Decide el extra por función llena de lo que se vende online. La cambia quien carga la pauta (permiso event_results) o el gasto cargado en «Cómo nos fue» (scheduled_event_marketing).';

-- Lo que ya se sabe por el gasto cargado en «Cómo nos fue». Va antes que los disparadores: no recalcula nada.
update public.scheduled_events se
   set advertised = (m.ad_spend_usd_cents > 0)
  from public.scheduled_event_marketing m
 where m.scheduled_event_id = se.id
   and m.tenant_id = se.tenant_id;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. Las condiciones del extra para lo que se vende online
-- ─────────────────────────────────────────────────────────────────────────────

alter table public.commission_bonus_rules
  add column online_requires_ads boolean not null default false,
  add column online_max_direct_pct smallint
    constraint commission_bonus_rules_direct_pct check (online_max_direct_pct between 1 and 100),
  add column online_from date;

comment on column public.commission_bonus_rules.online_requires_ads is
  'En lo que se vende online: el extra es solo para las fechas con pauta (scheduled_events.advertised).';
comment on column public.commission_bonus_rules.online_max_direct_pct is
  'En lo que se vende online: si este porcentaje de la gente (o más) compró sola por la web, no hay extra. null = no se mira.';
comment on column public.commission_bonus_rules.online_from is
  'Desde qué fecha de función valen las condiciones de lo que se vende online. null = no valen (el extra es solo por llenarse).';

-- A nombre de quién quedan las compras de la web se puede cambiar en Entradas. Lo que la gente ya compró sola sigue a nombre del
-- de antes: sin acordarse de él, esas compras pasaban a ser «gestionadas» y el extra de todo el mes cambiaba sin que nadie hiciera nada.
alter table public.ticketing_settings
  add column past_online_manager_ids uuid[] not null default '{}';

comment on column public.ticketing_settings.past_online_manager_ids is
  'Los gestores a cuyo nombre quedaban antes las compras de la web (online_manager_id es el de ahora). La pone la base.';

create function private.tg_remember_online_manager()
returns trigger
language plpgsql
set search_path to ''
as $$
begin
  if old.online_manager_id is not null and not (old.online_manager_id = any (old.past_online_manager_ids)) then
    new.past_online_manager_ids := old.past_online_manager_ids || old.online_manager_id;
  end if;
  return new;
end;
$$;

create trigger ticketing_settings_remembers_manager
  before update of online_manager_id on public.ticketing_settings
  for each row
  when (old.online_manager_id is distinct from new.online_manager_id)
  execute function private.tg_remember_online_manager();

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. ¿Corresponde el extra? Una sola respuesta
-- ─────────────────────────────────────────────────────────────────────────────
-- «Con reglas» (`ruled`): la fecha es de un formato que tiene página de venta y es desde `online_from`. Ahí:
--   · llena = para la cartelera está agotada: quedan menos lugares que el mínimo por compra (de a 2, con 1 libre ya no
--     se vende más). Cuenta lo vendido aunque después no haya venido (la seña no se devuelve), así la respuesta no
--     depende de en qué orden se pasa lista.
--   · compró sola = reservas que entraron por la web y quedaron a nombre del gestor de la venta online (el de ahora o uno de
--     antes). Si alguien del equipo la tomó como suya, es gestionada.
-- El resto de las fechas sigue como siempre: lo que está en pie llega al cupo.

create function private.event_extra(p_event_id uuid)
returns table (
  event_id uuid,
  tenant_id uuid,
  online boolean,
  ruled boolean,
  capacity integer,
  min_party integer,
  sold integer,
  direct integer,
  is_full boolean,
  advertised boolean,
  requires_ads boolean,
  max_direct_pct integer,
  bonus_per_guest_cents bigint,
  applies boolean,
  reason text,
  online_manager_ids uuid[]
)
language sql
stable
security definer
set search_path to ''
as $$
  with e as (
    select se.id,
           se.tenant_id,
           se.capacity,
           se.advertised,
           x.id is not null as online,
           greatest(coalesce(x.min_party_size, 1), 1)::integer as min_party,
           (b.id is not null and b.active and se.full_bonus_active) as rule_on,
           coalesce(b.bonus_per_guest_cents, 0)::bigint as bonus,
           coalesce(b.online_requires_ads, false) as requires_ads,
           b.online_max_direct_pct::integer as max_direct_pct,
           (x.id is not null
             and b.online_from is not null
             and se.event_date >= b.online_from
             and (b.online_requires_ads or b.online_max_direct_pct is not null)) as ruled,
           array_remove(coalesce(s.past_online_manager_ids, '{}') || s.online_manager_id, null) as online_manager_ids
      from public.scheduled_events se
      left join public.event_experiences x
        on x.template_id = se.template_id and x.tenant_id = se.tenant_id
      left join public.commission_bonus_rules b
        on b.tenant_id = se.tenant_id and b.scope = 'scheduled_event_full'
      left join public.ticketing_settings s
        on s.tenant_id = se.tenant_id
     where se.id = p_event_id
  ),
  people as (
    select coalesce(sum(r.estimated_guests) filter (
             where r.status <> 'cancelled' and (e.ruled or r.status <> 'no_show')), 0)::integer as sold,
           coalesce(sum(r.estimated_guests) filter (
             where r.status <> 'cancelled' and r.origin = 'web'
               and r.primary_manager_id = any (e.online_manager_ids)), 0)::integer as direct
      from e
      left join public.salon_reservations r on r.scheduled_event_id = e.id
  ),
  checks as (
    select e.*, p.sold, p.direct,
           case when e.ruled then p.sold > e.capacity - e.min_party
                else p.sold >= e.capacity end as is_full,
           (not e.ruled or not e.requires_ads or coalesce(e.advertised, false)) as ads_ok,
           -- Sin nadie anotado no hay porcentaje que mirar.
           (not e.ruled or e.max_direct_pct is null or p.sold = 0
             or p.direct * 100 < e.max_direct_pct * p.sold) as direct_ok
      from e cross join people p
  )
  select c.id, c.tenant_id, c.online, c.ruled, c.capacity, c.min_party, c.sold, c.direct, c.is_full,
         c.advertised, c.requires_ads, c.max_direct_pct, c.bonus,
         c.rule_on and c.ads_ok and c.direct_ok and c.is_full,
         case when not c.rule_on then 'off'
              when not c.ads_ok then 'no_ads'
              when not c.direct_ok then 'direct'
              when not c.is_full then 'not_full'
              else 'ok' end,
         c.online_manager_ids
    from checks c
$$;

comment on function private.event_extra(uuid) is
  '¿Corresponde el extra por función llena de esta fecha, y por qué? La usan la liquidación de comisiones y las pantallas (event_extras). reason: off | no_ads | direct | not_full | ok.';

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. La liquidación
-- ─────────────────────────────────────────────────────────────────────────────
-- El cuerpo de siempre, con un solo cambio: si hay extra se lo pregunta a `event_extra`. Pasa a llamarse `…_one`; el
-- nombre de antes (`…_core`, el que llama el envoltorio público) además empareja al resto de la función.

alter function private.recalc_reservation_commission_core(uuid)
  rename to recalc_reservation_commission_one;

create or replace function private.recalc_reservation_commission_one(p_reservation_id uuid)
returns void
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_res public.salon_reservations;
  v_guests int;
  v_tier_guests int;
  v_rate bigint;
  v_bonus_per_guest bigint := 0;
  v_base bigint;
  v_bonus_total bigint;
  v_payable bigint;
  v_primary_eligible boolean := false;
  v_assistant_eligible boolean := false;
  v_primary_paid boolean := false;
  v_assistant_paid boolean := false;
begin
  select * into v_res from public.salon_reservations where id = p_reservation_id;
  if v_res.id is null then raise exception 'reservation_not_found' using errcode = 'P0001'; end if;

  v_guests := coalesce(v_res.actual_guests, v_res.estimated_guests);
  v_tier_guests := v_res.estimated_guests;

  delete from public.commission_ledger
   where reservation_id = p_reservation_id and paid_at is null;

  if v_res.status in ('cancelled', 'no_show') then return; end if;

  select rate_per_guest_cents into v_rate
    from public.commission_rate_tiers
   where tenant_id = v_res.tenant_id
     and meal_type = v_res.meal_type
     and active
     and v_tier_guests >= min_guests
     and (max_guests is null or v_tier_guests <= max_guests)
   order by min_guests desc
   limit 1;
  if v_rate is null then v_rate := 0; end if;

  if v_res.scheduled_event_id is not null then
    select case when x.applies then x.bonus_per_guest_cents else 0 end into v_bonus_per_guest
      from private.event_extra(v_res.scheduled_event_id) x;
    v_bonus_per_guest := coalesce(v_bonus_per_guest, 0);
  end if;

  v_base := v_rate::bigint * v_guests::bigint;
  v_bonus_total := v_bonus_per_guest::bigint * v_guests::bigint;
  v_payable := v_base + v_bonus_total;

  select coalesce(commission_eligible, false) into v_primary_eligible
    from public.reservation_managers where id = v_res.primary_manager_id;
  if v_res.assistant_manager_id is not null then
    select coalesce(commission_eligible, false) into v_assistant_eligible
      from public.reservation_managers where id = v_res.assistant_manager_id;
  end if;

  select exists (
    select 1 from public.commission_ledger
     where reservation_id = p_reservation_id
       and manager_id = v_res.primary_manager_id
       and paid_at is not null
  ) into v_primary_paid;

  if v_res.assistant_manager_id is not null then
    select exists (
      select 1 from public.commission_ledger
       where reservation_id = p_reservation_id
         and manager_id = v_res.assistant_manager_id
         and paid_at is not null
    ) into v_assistant_paid;
  end if;

  if v_primary_paid then v_primary_eligible := false; end if;
  if v_assistant_paid then v_assistant_eligible := false; end if;

  if v_primary_eligible and v_assistant_eligible then
    insert into public.commission_ledger (
      tenant_id, reservation_id, manager_id, meal_type, guests_billed,
      base_rate_per_guest_cents, base_total_cents,
      bonus_per_guest_cents, bonus_total_cents,
      split_factor_numerator, split_factor_denominator,
      payable_cents
    ) values (
      v_res.tenant_id, v_res.id, v_res.primary_manager_id, v_res.meal_type, v_guests,
      v_rate, v_base, v_bonus_per_guest, v_bonus_total,
      1, 2, (v_payable + 1) / 2
    ), (
      v_res.tenant_id, v_res.id, v_res.assistant_manager_id, v_res.meal_type, v_guests,
      v_rate, v_base, v_bonus_per_guest, v_bonus_total,
      1, 2, v_payable / 2
    );
  elsif v_primary_eligible then
    insert into public.commission_ledger (
      tenant_id, reservation_id, manager_id, meal_type, guests_billed,
      base_rate_per_guest_cents, base_total_cents,
      bonus_per_guest_cents, bonus_total_cents,
      split_factor_numerator, split_factor_denominator,
      payable_cents
    ) values (
      v_res.tenant_id, v_res.id, v_res.primary_manager_id, v_res.meal_type, v_guests,
      v_rate, v_base, v_bonus_per_guest, v_bonus_total,
      1, case when v_assistant_paid then 2 else 1 end,
      case when v_assistant_paid then (v_payable + 1) / 2 else v_payable end
    );
  elsif v_assistant_eligible then
    insert into public.commission_ledger (
      tenant_id, reservation_id, manager_id, meal_type, guests_billed,
      base_rate_per_guest_cents, base_total_cents,
      bonus_per_guest_cents, bonus_total_cents,
      split_factor_numerator, split_factor_denominator,
      payable_cents
    ) values (
      v_res.tenant_id, v_res.id, v_res.assistant_manager_id, v_res.meal_type, v_guests,
      v_rate, v_base, v_bonus_per_guest, v_bonus_total,
      1, case when v_primary_paid then 2 else 1 end,
      case when v_primary_paid then v_payable / 2 else v_payable end
    );
  end if;
end;
$function$;

-- Toma las funciones, siempre en el mismo orden. Quien toca varias las toma todas antes de escribir el primer renglón: dos cambios
-- que se cruzan se esperan en vez de trabarse.
create function private.lock_event_extras(p_event_ids uuid[])
returns void
language plpgsql
set search_path to ''
as $$
declare
  v_event uuid;
begin
  for v_event in select distinct x.id from unnest(p_event_ids) as x(id) where x.id is not null order by x.id
  loop
    perform pg_advisory_xact_lock(hashtextextended('event_extra:' || v_event::text, 0));
  end loop;
end;
$$;

-- Empareja el extra de toda la función: los renglones impagos quedan con la respuesta de hoy. Es un update (no borrar y
-- volver a insertar) a propósito: insertar pide un candado sobre la reserva, y la de al lado la puede tener tomada quien
-- está marcando «Llegó» en ese mismo momento.
create function private.sync_event_extra(p_event_id uuid)
returns integer
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_bonus bigint;
  v_rows integer;
begin
  perform private.lock_event_extras(array[p_event_id]);

  select case when x.applies then x.bonus_per_guest_cents else 0 end into v_bonus
    from private.event_extra(p_event_id) x;
  if v_bonus is null then return 0; end if;

  update public.commission_ledger l
     set bonus_per_guest_cents = v_bonus,
         bonus_total_cents = v_bonus * l.guests_billed,
         payable_cents = case
           when l.split_factor_denominator = 1 then l.base_total_cents + v_bonus * l.guests_billed
           -- A medias, el peso impar es de quien la tomó (como al liquidar).
           when l.manager_id = r.primary_manager_id then (l.base_total_cents + v_bonus * l.guests_billed + 1) / 2
           else (l.base_total_cents + v_bonus * l.guests_billed) / 2
         end,
         calculated_at = now()
    from public.salon_reservations r
   where r.id = l.reservation_id
     and r.scheduled_event_id = p_event_id
     and l.paid_at is null
     and l.bonus_per_guest_cents is distinct from v_bonus;
  get diagnostics v_rows = row_count;
  return v_rows;
end;
$$;

comment on function private.sync_event_extra(uuid) is
  'Deja el extra por función llena igual en todas las comisiones impagas de una fecha. Las pagadas no se tocan.';

-- Lo mismo con todas las funciones de lo que se vende online desde una fecha (o solo las de un formato).
create function private.sync_extras_since(p_tenant_id uuid, p_from date, p_template_id uuid default null)
returns void
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_events uuid[];
  v_event uuid;
begin
  if p_from is null then return; end if;
  select coalesce(array_agg(distinct se.id), '{}') into v_events
    from public.scheduled_events se
    join public.event_experiences x on x.template_id = se.template_id and x.tenant_id = se.tenant_id
    join public.salon_reservations r on r.scheduled_event_id = se.id
    join public.commission_ledger l on l.reservation_id = r.id and l.paid_at is null
   where se.tenant_id = p_tenant_id
     and se.event_date >= p_from
     and (p_template_id is null or se.template_id = p_template_id);
  perform private.lock_event_extras(v_events);
  foreach v_event in array v_events
  loop
    perform private.sync_event_extra(v_event);
  end loop;
end;
$$;

create function private.recalc_reservation_commission_core(p_reservation_id uuid)
returns void
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_event uuid;
  v_ruled boolean := false;
begin
  -- La reserva se toma primero y de a uno: el renglón nuevo la va a pedir, y quien la esté tocando puede estar esperando a la
  -- función. De paso, dos personas liquidando la misma reserva a la vez ya no chocan (una recibía un error de clave repetida).
  select sr.scheduled_event_id into v_event
    from public.salon_reservations sr
   where sr.id = p_reservation_id
     for no key update;

  if v_event is not null then
    select x.ruled into v_ruled from private.event_extra(v_event) x;
  end if;

  if coalesce(v_ruled, false) then
    -- De a una por función: dos «Llegó» a la vez no se pisan al emparejar. Va antes de tocar ningún renglón.
    perform private.lock_event_extras(array[v_event]);
  end if;

  perform private.recalc_reservation_commission_one(p_reservation_id);

  if coalesce(v_ruled, false) then
    perform private.sync_event_extra(v_event);
  end if;
end;
$$;

-- «Con este Llegó se llenó»: el cuerpo de siempre rehace los renglones de todas las reservas de la noche. Con las condiciones
-- nuevas alcanza con emparejar, y además es lo único seguro: rehacer el de otra reserva pide un candado que puede tener
-- tomado quien la está marcando en ese momento.
create or replace function public.recalc_event_commissions(p_scheduled_event_id uuid)
returns void
language plpgsql
security definer
set search_path to ''
as $$
declare
  r record;
  v_tenant uuid;
begin
  select x.tenant_id into v_tenant from private.event_extra(p_scheduled_event_id) x where x.ruled;
  if v_tenant is not null then
    if coalesce((select auth.role()), '') <> 'service_role' and not public.user_can(v_tenant, 'reservations') then
      raise exception 'forbidden' using errcode = '42501';
    end if;
    perform private.sync_event_extra(p_scheduled_event_id);
    return;
  end if;

  for r in
    select id from public.salon_reservations
     where scheduled_event_id = p_scheduled_event_id
       and status not in ('cancelled', 'no_show')
  loop
    perform public.recalc_reservation_commission(r.id);
  end loop;
end;
$$;

-- Cuánta gente hay anotada y quién la anotó cambia por muchos lados: una compra en la web, una reserva cancelada, alguien que
-- toma como suya una venta online, una mesa que se muda de noche. Todos pasan por acá.
-- Un problema al emparejar no puede frenar una compra ni una reserva: se avisa en el log y se empareja con el próximo cambio.
create function private.tg_reservations_extra()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_events uuid[];
  v_event uuid;
begin
  if tg_op = 'INSERT' then
    select array_agg(distinct n.scheduled_event_id) into v_events from changed_new n;
  elsif tg_op = 'DELETE' then
    select array_agg(distinct o.scheduled_event_id) into v_events from changed_old o;
  else
    select array_agg(distinct e.id) into v_events
      from changed_new n
      join changed_old o on o.id = n.id
      cross join lateral (values (o.scheduled_event_id), (n.scheduled_event_id)) as e(id)
     where (n.status, n.estimated_guests, n.scheduled_event_id, n.primary_manager_id, n.origin)
           is distinct from (o.status, o.estimated_guests, o.scheduled_event_id, o.primary_manager_id, o.origin);
  end if;

  select coalesce(array_agg(x.id order by x.id), '{}') into v_events
    from unnest(v_events) as x(id)
   where x.id is not null
     and exists (select 1 from private.event_extra(x.id) e where e.ruled);

  -- Una reserva que se muda toca dos noches: se toman las dos antes de escribir.
  begin
    perform private.lock_event_extras(v_events);
  exception when others then
    raise warning 'event_extra: no se pudieron tomar las funciones (%)', sqlstate;
  end;
  foreach v_event in array v_events
  loop
    begin
      perform private.sync_event_extra(v_event);
    exception when others then
      raise warning 'event_extra: no se pudo emparejar % (%)', v_event, sqlstate;
    end;
  end loop;
  return null;
end;
$$;

create trigger salon_reservations_extra_insert
  after insert on public.salon_reservations
  referencing new table as changed_new
  for each statement execute function private.tg_reservations_extra();

create trigger salon_reservations_extra_update
  after update on public.salon_reservations
  referencing old table as changed_old new table as changed_new
  for each statement execute function private.tg_reservations_extra();

create trigger salon_reservations_extra_delete
  after delete on public.salon_reservations
  referencing old table as changed_old
  for each statement execute function private.tg_reservations_extra();

-- ─────────────────────────────────────────────────────────────────────────────
-- 5. Quién puede decir que hubo pauta, y qué pasa al decirlo
-- ─────────────────────────────────────────────────────────────────────────────
-- `scheduled_events` la escribe también quien lleva las reservas (el cupo, la venta). La marca de pauta decide cuánto
-- cobra esa misma persona, así que pide el permiso de quien carga la pauta («Cómo nos fue»).

create function private.tg_event_advertised_guard()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
begin
  if tg_op = 'UPDATE' and new.private_group and not old.private_group then
    -- Un grupo privado no lleva pauta (la misma regla que en «Cómo nos fue»).
    new.advertised := null;
    return new;
  end if;
  if tg_op = 'UPDATE' and new.advertised is not distinct from old.advertised then
    return new;
  end if;
  if tg_op = 'INSERT' and new.advertised is null then
    return new;
  end if;

  if (select auth.uid()) is not null and not public.user_can(new.tenant_id, 'event_results') then
    raise exception 'advertised_forbidden' using errcode = '42501';
  end if;
  if new.private_group and new.advertised is not null then
    raise exception 'event_is_private_group' using errcode = 'P0001';
  end if;
  -- Con plata cargada en «Cómo nos fue» no puede decir que no hubo: primero se corrige allá.
  if coalesce(new.advertised, false) = false and tg_op = 'UPDATE' and exists (
       select 1 from public.scheduled_event_marketing m
        where m.scheduled_event_id = new.id and m.tenant_id = new.tenant_id and m.ad_spend_usd_cents > 0) then
    raise exception 'event_has_ad_spend' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

create trigger scheduled_events_advertised_guard
  before insert or update of advertised, private_group on public.scheduled_events
  for each row execute function private.tg_event_advertised_guard();

-- Desde qué fecha valen las condiciones en este bar. null = no valen.
create function private.online_rules_from(p_tenant_id uuid)
returns date
language sql
stable
security definer
set search_path to ''
as $$
  select b.online_from
    from public.commission_bonus_rules b
   where b.tenant_id = p_tenant_id
     and b.scope = 'scheduled_event_full'
     and (b.online_requires_ads or b.online_max_direct_pct is not null)
$$;

create function private.tg_event_extra_changed()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
begin
  -- Solo las que tienen las condiciones nuevas, o las tenían antes de este cambio (le corrigieron la película o la fecha): las demás
  -- se liquidan como siempre, al tocar cada reserva.
  if greatest(old.event_date, new.event_date) >= private.online_rules_from(new.tenant_id)
     and exists (select 1 from public.event_experiences x
                  where x.tenant_id = new.tenant_id and x.template_id in (old.template_id, new.template_id)) then
    perform private.sync_event_extra(new.id);
  end if;
  return null;
end;
$$;

-- Sin lista de columnas a propósito: con «grupo privado» la pauta la borra el disparador de arriba, y con la lista este no se
-- enteraba.
create trigger scheduled_events_extra_changed
  after update on public.scheduled_events
  for each row
  when (old.advertised is distinct from new.advertised
        or old.capacity is distinct from new.capacity
        or old.full_bonus_active is distinct from new.full_bonus_active
        or old.event_date is distinct from new.event_date
        or old.template_id is distinct from new.template_id)
  execute function private.tg_event_extra_changed();

-- El botoncito «Pauta». Con su propia función porque quien carga la pauta puede no llevar las reservas, que es lo que pide
-- la política de `scheduled_events` para escribir. Solo cambia la marca, y dice si cambió algo.
create function public.set_event_advertised(p_tenant_id uuid, p_event_id uuid, p_advertised boolean)
returns boolean
language plpgsql
security definer
set search_path to ''
as $$
begin
  if not public.user_can(p_tenant_id, 'event_results') then
    raise exception 'advertised_forbidden' using errcode = '42501';
  end if;
  if not exists (select 1 from public.scheduled_events se where se.id = p_event_id and se.tenant_id = p_tenant_id) then
    raise exception 'event_not_found' using errcode = 'P0001';
  end if;
  update public.scheduled_events se
     set advertised = p_advertised
   where se.id = p_event_id
     and se.tenant_id = p_tenant_id
     and se.advertised is distinct from p_advertised;
  return found;
end;
$$;

comment on function public.set_event_advertised(uuid, uuid, boolean) is
  'Marca si una fecha tuvo pauta (permiso event_results). Recalcula solo el extra de las comisiones impagas de esa función.';

revoke all on function public.set_event_advertised(uuid, uuid, boolean) from public, anon;
grant execute on function public.set_event_advertised(uuid, uuid, boolean) to authenticated;

-- Cargar el gasto en «Cómo nos fue» dice que hubo pauta; «No tuvo pauta», que no. Nadie tiene que decirlo dos veces. Pero lo
-- que una persona marcó con el botón no se pisa de costado:
--   · Guardar otra cosa de la noche (el costo, una nota) no toca la marca, aunque el formulario mande todo junto.
--   · Cargar la cuenta de la noche con gasto 0 vale como «no» solo si nadie había dicho nada: quien carga el costo puede no saber
--     cuánto se puso en Meta.
--   · Borrar la fila (o deshacer «No tuvo pauta») deja la marca como estaba antes de ella, salvo que la hayan cambiado después.

alter table public.scheduled_event_marketing
  add column advertised_before boolean;

comment on column public.scheduled_event_marketing.advertised_before is
  'Lo que decía scheduled_events.advertised antes de cargar esta fila, para volver a eso si se borra. La pone la base.';

create function private.tg_marketing_remembers_advertised()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
begin
  select se.advertised into new.advertised_before
    from public.scheduled_events se
   where se.id = new.scheduled_event_id and se.tenant_id = new.tenant_id;
  return new;
end;
$$;

create trigger scheduled_event_marketing_remembers_advertised
  before insert on public.scheduled_event_marketing
  for each row execute function private.tg_marketing_remembers_advertised();

create function private.tg_marketing_sets_advertised()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_event uuid;
  v_tenant uuid;
  v_now boolean;
  v_next boolean;
begin
  if tg_op = 'DELETE' then
    v_event := old.scheduled_event_id;
    v_tenant := old.tenant_id;
  else
    v_event := new.scheduled_event_id;
    v_tenant := new.tenant_id;
  end if;
  select se.advertised into v_now
    from public.scheduled_events se
   where se.id = v_event and se.tenant_id = v_tenant and not se.private_group;
  if not found then return null; end if;

  if tg_op = 'DELETE' then
    v_next := case when v_now is not distinct from (old.ad_spend_usd_cents > 0) then old.advertised_before else v_now end;
  elsif new.ad_spend_usd_cents > 0 then
    v_next := true;
  elsif tg_op = 'UPDATE' then
    v_next := false;
  elsif num_nonnulls(new.revenue_ars_cents, new.revenue_per_guest_ars_cents, new.cost_per_guest_ars_cents,
                     new.drink_revenue_per_guest_ars_cents, new.drink_cost_per_guest_ars_cents, new.notes) = 0 then
    -- La fila vacía es «No tuvo pauta», dicho así.
    v_next := false;
  else
    v_next := coalesce(v_now, false);
  end if;

  if v_next is distinct from v_now then
    update public.scheduled_events se
       set advertised = v_next
     where se.id = v_event and se.tenant_id = v_tenant;
  end if;
  return null;
end;
$$;

create trigger scheduled_event_marketing_sets_advertised
  after insert or delete on public.scheduled_event_marketing
  for each row execute function private.tg_marketing_sets_advertised();

create trigger scheduled_event_marketing_changes_advertised
  after update on public.scheduled_event_marketing
  for each row
  when (old.ad_spend_usd_cents is distinct from new.ad_spend_usd_cents)
  execute function private.tg_marketing_sets_advertised();

-- Cambiar la regla (el monto, las condiciones, desde cuándo valen, o apagarla) vuelve a mirar las funciones que tocan. El monto
-- también: si no, la primera reserva que alguien editara después cambiaba el de su noche entera y el de las otras no.
create function private.tg_bonus_rule_conditions_changed()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
begin
  perform private.sync_extras_since(
    new.tenant_id,
    least(coalesce(old.online_from, new.online_from), coalesce(new.online_from, old.online_from))
  );
  return null;
end;
$$;

create trigger commission_bonus_rules_conditions_changed
  after update on public.commission_bonus_rules
  for each row
  when (old.online_requires_ads is distinct from new.online_requires_ads
        or old.online_max_direct_pct is distinct from new.online_max_direct_pct
        or old.online_from is distinct from new.online_from
        or old.bonus_per_guest_cents is distinct from new.bonus_per_guest_cents
        or old.active is distinct from new.active)
  execute function private.tg_bonus_rule_conditions_changed();

-- Lo que se vende online, de a cuántos, y a nombre de quién quedan las compras también son parte de la cuenta: empezar a vender con
-- su link un evento que ya tenía reservas, o cambiar el mínimo por compra, vuelve a mirar sus funciones.
create function private.tg_experience_changes_extra()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
begin
  perform private.sync_extras_since(new.tenant_id, private.online_rules_from(new.tenant_id), new.template_id);
  return null;
end;
$$;

create trigger event_experiences_extra_insert
  after insert on public.event_experiences
  for each row execute function private.tg_experience_changes_extra();

create trigger event_experiences_extra_update
  after update on public.event_experiences
  for each row
  when (old.min_party_size is distinct from new.min_party_size
        or old.template_id is distinct from new.template_id)
  execute function private.tg_experience_changes_extra();

create function private.tg_online_manager_changes_extra()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
begin
  perform private.sync_extras_since(new.tenant_id, private.online_rules_from(new.tenant_id));
  return null;
end;
$$;

create trigger ticketing_settings_extra_changed
  after update on public.ticketing_settings
  for each row
  when (old.online_manager_id is distinct from new.online_manager_id)
  execute function private.tg_online_manager_changes_extra();

-- Pagar comisiones es lo de siempre, pero toma las funciones antes que los renglones, como todo lo demás: si en ese momento alguien
-- marca la pauta, uno espera al otro en vez de que a uno de los dos le falle.
create or replace function public.mark_commission_paid(p_ledger_ids uuid[], p_paid_at timestamptz default now())
returns integer
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_updated int := 0;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  perform private.lock_event_extras(array(
    select distinct r.scheduled_event_id
      from public.commission_ledger l
      join public.salon_reservations r on r.id = l.reservation_id
     where l.id = any(p_ledger_ids) and l.paid_at is null and r.scheduled_event_id is not null
       and public.user_role_in_tenant(l.tenant_id) = 'owner'
  ));
  with eligible as (
    update public.commission_ledger cl
       set paid_at = p_paid_at
     where cl.id = any(p_ledger_ids) and cl.paid_at is null
       and public.user_role_in_tenant(cl.tenant_id) = 'owner'
    returning 1
  )
  select count(*)::int into v_updated from eligible;
  return v_updated;
end;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 6. Para las pantallas
-- ─────────────────────────────────────────────────────────────────────────────
-- La misma respuesta que usa la liquidación, de varias funciones a la vez. La ven quien carga reservas (el formulario le dice
-- cuánto cobraría), quien vende online, quien mira sus propias comisiones, quien ve las de todos y quien carga la pauta. No
-- dice nada de las reservas, solo cuánta gente.

create function public.event_extras(p_tenant_id uuid, p_event_ids uuid[])
returns table (
  scheduled_event_id uuid,
  ruled boolean,
  capacity integer,
  min_party integer,
  sold integer,
  direct integer,
  is_full boolean,
  advertised boolean,
  requires_ads boolean,
  max_direct_pct integer,
  bonus_per_guest_cents bigint,
  applies boolean,
  reason text,
  online_manager_ids uuid[]
)
language plpgsql
stable
security definer
set search_path to ''
as $$
begin
  if coalesce((select auth.role()), '') <> 'service_role'
     and not (public.user_can(p_tenant_id, 'reservations')
              or public.user_can(p_tenant_id, 'online_sales')
              or public.user_can(p_tenant_id, 'own_numbers')
              or public.user_can(p_tenant_id, 'stats')
              or public.user_can(p_tenant_id, 'event_results')) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return query
    select x.event_id, x.ruled, x.capacity, x.min_party, x.sold, x.direct, x.is_full, x.advertised,
           x.requires_ads, x.max_direct_pct, x.bonus_per_guest_cents, x.applies, x.reason, x.online_manager_ids
      from public.scheduled_events se
      cross join lateral private.event_extra(se.id) x
     where se.tenant_id = p_tenant_id
       and se.id = any (p_event_ids);
end;
$$;

comment on function public.event_extras(uuid, uuid[]) is
  'El extra por función llena de varias fechas, con el porqué (private.event_extra). Ventas online, Mis números y Comisiones.';

revoke all on function public.event_extras(uuid, uuid[]) from public, anon;
grant execute on function public.event_extras(uuid, uuid[]) to authenticated, service_role;

-- Lo interno lo llaman solo las funciones de acá arriba.
revoke all on function
  private.event_extra(uuid),
  private.lock_event_extras(uuid[]),
  private.sync_event_extra(uuid),
  private.sync_extras_since(uuid, date, uuid),
  private.online_rules_from(uuid),
  private.recalc_reservation_commission_core(uuid),
  private.tg_remember_online_manager(),
  private.tg_reservations_extra(),
  private.tg_event_advertised_guard(),
  private.tg_event_extra_changed(),
  private.tg_marketing_remembers_advertised(),
  private.tg_marketing_sets_advertised(),
  private.tg_bonus_rule_conditions_changed(),
  private.tg_experience_changes_extra(),
  private.tg_online_manager_changes_extra()
  from public, anon, authenticated;
grant execute on function private.recalc_reservation_commission_core(uuid) to service_role;
