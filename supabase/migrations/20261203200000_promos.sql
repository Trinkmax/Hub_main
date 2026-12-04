-- ═════════════════════════════════════════════════════════════════════════════
-- Promos (pedido de Nacho, 03/12/2026)
-- ═════════════════════════════════════════════════════════════════════════════
-- «Un nuevo producto para la carta, lomito más fernet libre, 27.000 pesos en efectivo y QR […] una sección para los
-- socios de crear promos, para que se pueda jugar con promos, precios y medios de pago. Y crearlas, cosas como el dos
-- por uno».
--
-- Hasta hoy el 2x1 se ponía a mano en cada mesa, y que valiera «en efectivo» dependía de que alguien se acordara.
--
-- Cómo queda:
--   · `promos`: las arma el dueño (permiso nuevo `promos`). Hay dos familias:
--       - CON PRECIO PROPIO (`combo`): varias partes a un precio («Lomito a elección + fernet libre, $ 27.000»). La carga
--         el mozo desde la comanda; cada parte es un renglón de verdad, con su producto, y va a su estación. Una parte
--         puede ser «libre»: cada vuelta se carga sin cargo, a nombre de esa promo.
--       - REBAJAS (`nxm`, `percent`, `price`): 2x1, 3x2, «la segunda al 50 %», un porcentaje o un precio especial, sobre
--         productos, grupos o toda la carta. Se aplican SOLAS a lo que se pide mientras la promo está corriendo.
--   · Cada promo dice cuándo corre (días y horas, del día de servicio: la madrugada es de la noche anterior), en qué
--     sucursales y CON QUÉ MEDIOS DE PAGO vale.
--   · Lo que baja una promo es un descuento a unos renglones (`pos_discounts`), igual que el 2x1 a mano, con la promo de
--     la que salió (`promo_id`), su regla (`promo_rule`, una foto) y sus medios (`methods`). Una promo con precio propio
--     y medios guarda sus renglones al precio «con otro medio» y la diferencia como ese descuento.
--   · Quien paga con un medio que no es de la promo paga su parte a precio normal: el cobro (`pos_charge`) lleva cuánto
--     de la promo se perdió (`pos_payments.promo_lost`). Si el cobro se anula, la promo vuelve sola. Lo que no es de la
--     promo se puede pagar con cualquier medio, y cada uno en la mesa paga según el suyo, sin importar el orden.
--
-- Las funciones de siempre se cambian por parches sobre su texto: si el texto no es el esperado, la migración frena sin
-- tocar nada. No borra nada ni reescribe filas de nadie.

create function pg_temp.promo_patch(p_fn regprocedure, p_old text, p_new text)
returns void
language plpgsql
as $$
declare
  v_def text := pg_get_functiondef(p_fn);
  v_hits integer := (length(v_def) - length(replace(v_def, p_old, ''))) / length(p_old);
begin
  if v_hits <> 1 then
    raise exception 'promo_patch: el fragmento aparece % veces en % (tenía que ser una): %', v_hits, p_fn, p_old;
  end if;
  execute replace(v_def, p_old, p_new);
end;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. El permiso (espejo en lib/tenant/permissions.ts). De fábrica, solo los dueños.
-- ─────────────────────────────────────────────────────────────────────────────

select pg_temp.promo_patch('private.all_permissions()'::regprocedure,
  $a$'menu', 'menu_availability', 'tasks'$a$, $b$'menu', 'menu_availability', 'promos', 'tasks'$b$);

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. La tabla
-- ─────────────────────────────────────────────────────────────────────────────

create table public.promos (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 2 and 60),
  description text check (char_length(description) <= 200),
  kind text not null check (kind in ('combo', 'nxm', 'percent', 'price')),
  -- `combo`: lo que sale la promo. `price`: lo que sale cada producto.
  price_cents bigint check (price_cents between 100 and 100000000000),
  -- `combo`: lo que sale con un medio que no es de la promo. Vacío: la suma de la carta (nunca menos que la promo).
  other_price_cents bigint check (other_price_cents between 100 and 100000000000),
  -- `nxm`: cada cuántas unidades (2 en un 2x1, 3 en un 3x2)…
  take smallint check (take between 2 and 12),
  -- …y cuánto se descuenta una de cada grupo (10000 = gratis). `percent`: el porcentaje.
  bp integer check (bp between 1 and 10000),
  -- `nxm`, si piden distintas: se paga la más cara (lo de siempre: la barata va gratis), la más barata, o la promo vale
  -- solo con iguales («dos Bacon sí; una Bacon y una Clásica, no»).
  pays text not null default 'highest' check (pays in ('highest', 'lowest', 'same')),
  -- `combo`: [{ "label", "qty", "scope", "free", "free_max" }]
  parts jsonb not null default '[]'::jsonb check (jsonb_typeof(parts) = 'array'),
  -- Las demás: a qué va. { "all", "categories": [uuid], "items": [uuid], "except": [uuid] }
  scope jsonb not null default '{}'::jsonb check (jsonb_typeof(scope) = 'object'),
  -- `percent` y `price`: solo con otra cosa en la mesa, y cuántas («una Coca a $ 7.000 por cada 2 hamburguesas»):
  -- { "scope", "per" }. Vacío = sin condición.
  needs jsonb check (needs is null or jsonb_typeof(needs) = 'object'),
  -- Con qué medios vale. Vacío = con cualquiera.
  methods text[] check (
    methods is null
    or (cardinality(methods) between 1 and 5
        and methods <@ array['cash', 'transfer', 'qr', 'debit', 'credit', 'other'])
  ),
  -- Cuándo corre: la misma forma que el horario de un rubro de la carta. Vacío = siempre.
  schedule jsonb check (schedule is null or jsonb_typeof(schedule) = 'object'),
  starts_on date,
  ends_on date,
  -- En qué sucursales. Vacío = en todas.
  branch_ids uuid[] check (branch_ids is null or cardinality(branch_ids) >= 1),
  -- Quién la carga (solo `combo`): todos los que atienden, o solo quien tiene la caja.
  loaded_by text not null default 'floor' check (loaded_by in ('floor', 'cash')),
  -- La ve el cliente en la carta del QR.
  in_menu boolean not null default false,
  active boolean not null default true,
  -- El orden de la lista: si dos rebajas van al mismo producto, gana la de más arriba.
  position integer not null default 0,
  archived_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint promos_dates_chk check (starts_on is null or ends_on is null or ends_on >= starts_on),
  constraint promos_other_price_chk check (
    other_price_cents is null or (kind = 'combo' and methods is not null and other_price_cents >= price_cents)
  ),
  constraint promos_needs_chk check (needs is null or kind in ('percent', 'price')),
  constraint promos_shape_chk check (
    case kind
      when 'combo' then price_cents is not null and take is null and bp is null
                        and jsonb_array_length(parts) between 1 and 6
      when 'nxm' then take is not null and bp is not null and price_cents is null and parts = '[]'::jsonb
      when 'percent' then bp is not null and take is null and price_cents is null and parts = '[]'::jsonb
      else price_cents is not null and take is null and bp is null and parts = '[]'::jsonb
    end
  )
);
create index promos_tenant_idx on public.promos (tenant_id, position) where archived_at is null;
create trigger promos_updated_at before update on public.promos
  for each row execute function public.set_updated_at();
-- La carta abierta en un celular se pone al día sola también cuando cambia una promo.
create trigger promos_rev_ins after insert on public.promos
  referencing new table as new_rows for each statement execute function private.menu_rev_tg_tenant_rows();
create trigger promos_rev_upd after update on public.promos
  referencing old table as old_rows new table as new_rows for each statement execute function private.menu_rev_tg_tenant_rows();
create trigger promos_rev_del after delete on public.promos
  referencing old table as old_rows for each statement execute function private.menu_rev_tg_tenant_rows();
comment on table public.promos is
  'Las promos del bar: con precio propio (combo) o rebajas que se aplican solas. Se escriben por save_promo y compañía.';

alter table public.promos enable row level security;
create policy promos_read on public.promos for select to authenticated
  using (tenant_id in (select public.my_tenants_with('floor', 'cash', 'menu', 'menu_availability', 'promos')));
create policy promos_no_accountant on public.promos as restrictive for all to authenticated
  using (tenant_id not in (select public.acc_accountant_tenant_ids()))
  with check (tenant_id not in (select public.acc_accountant_tenant_ids()));
revoke all on public.promos from anon, authenticated;
grant select on public.promos to authenticated;
grant select, insert, update, delete on public.promos to service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. De qué promo salió cada cosa
-- ─────────────────────────────────────────────────────────────────────────────

alter table public.ticket_items
  -- El renglón es parte de una promo con precio propio…
  add column promo_id uuid references public.promos(id) on delete set null,
  -- …de esta vez que se la cargó (todas sus partes y sus vueltas comparten este id)…
  add column promo_use uuid,
  -- …y de esta parte (0 = la primera).
  add column promo_part smallint,
  -- Es una vuelta de lo «libre»: sin cargo.
  add column promo_refill boolean not null default false,
  -- Lo que sale en la carta (sin aclaraciones), cuando el renglón no se cobró a ese precio.
  add column list_price_cents bigint check (list_price_cents >= 0),
  -- Las rebajas que corrían cuando se lo pidió (cuál le toca se decide con todo lo de la mesa a la vista).
  add column promo_ids uuid[];
alter table public.ticket_items
  add constraint ticket_items_promo_chk check (
    (promo_use is null and promo_part is null and not promo_refill)
    or (promo_use is not null and promo_part is not null and promo_ids is null)
  );
create index ticket_items_promo_idx on public.ticket_items (promo_id) where promo_id is not null;

alter table public.pos_discounts
  add column promo_id uuid references public.promos(id) on delete set null,
  -- La regla con la que se puso: { "kind", "take", "bp", "price_cents", "lines", "off_cents" }
  add column promo_rule jsonb,
  -- Con qué medios vale. Vacío = con cualquiera.
  add column methods text[];
alter table public.pos_discounts
  add constraint pos_discounts_promo_chk check (promo_rule is null or item_ids is not null),
  add constraint pos_discounts_methods_chk check (methods is null or promo_rule is not null);
create index pos_discounts_promo_idx on public.pos_discounts (promo_id) where promo_id is not null;

alter table public.pos_payments
  -- Lo que este cobro perdió de las promos por pagarse con otro medio: [{ "d": descuento, "c": centavos }]
  add column promo_lost jsonb not null default '[]'::jsonb check (jsonb_typeof(promo_lost) = 'array');

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. Cuándo corre, a qué va, cuánto baja
-- ─────────────────────────────────────────────────────────────────────────────

-- «HH:MM» → minutos desde las 5 de la mañana, cuando empieza el día de servicio.
create function private.promo_minute(p_time text)
returns integer
language sql
immutable
set search_path to ''
as $$
  select case when p_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
    then (split_part(p_time, ':', 1)::integer * 60 + split_part(p_time, ':', 2)::integer + 1140) % 1440 end
$$;

-- ¿Corre en ese momento? Los días son de servicio: «el martes» llega hasta las 5 de la mañana del miércoles.
create function private.promo_open_at(
  p_schedule jsonb, p_starts date, p_ends date, p_at timestamptz, p_timezone text
)
returns boolean
language plpgsql
stable
set search_path to ''
as $$
declare
  v_local timestamp := (p_at at time zone coalesce(p_timezone, 'America/Argentina/Cordoba')) - interval '5 hours';
  v_dow integer := extract(dow from v_local)::integer;
  v_min integer := extract(hour from v_local)::integer * 60 + extract(minute from v_local)::integer;
  v_window jsonb;
  v_days jsonb;
  v_from integer;
  v_to integer;
  v_today boolean;
  v_before boolean;
begin
  if (p_starts is not null and v_local::date < p_starts) or (p_ends is not null and v_local::date > p_ends) then
    return false;
  end if;
  if jsonb_typeof(p_schedule -> 'windows') is distinct from 'array' or jsonb_array_length(p_schedule -> 'windows') = 0 then
    return true;
  end if;
  for v_window in select * from jsonb_array_elements(p_schedule -> 'windows') loop
    v_days := case when jsonb_typeof(v_window -> 'days') = 'array' then v_window -> 'days' else '[]'::jsonb end;
    v_today := jsonb_array_length(v_days) = 0 or v_days @> to_jsonb(v_dow);
    v_before := jsonb_array_length(v_days) = 0 or v_days @> to_jsonb((v_dow + 6) % 7);
    v_from := coalesce(private.promo_minute(v_window ->> 'from'), 0);
    v_to := coalesce(nullif(private.promo_minute(v_window ->> 'to'), 0), 1440);
    if v_to > v_from then
      if v_today and v_min >= v_from and v_min < v_to then return true; end if;
    elsif (v_today and v_min >= v_from) or (v_before and v_min < v_to) then
      return true;
    end if;
  end loop;
  return false;
end;
$$;

-- Los productos a los que va: grupos enteros (con sus subgrupos), productos sueltos, o toda la carta; menos los que se
-- sacaron a mano.
create function private.promo_scope_items(p_tenant_id uuid, p_scope jsonb)
returns uuid[]
language sql
stable
security definer
set search_path to ''
as $$
  with recursive asked as (
    select coalesce(p_scope ->> 'all', 'false') = 'true' as everything,
           case when jsonb_typeof(p_scope -> 'categories') = 'array' then p_scope -> 'categories' else '[]'::jsonb end as categories,
           case when jsonb_typeof(p_scope -> 'items') = 'array' then p_scope -> 'items' else '[]'::jsonb end as items,
           case when jsonb_typeof(p_scope -> 'except') = 'array' then p_scope -> 'except' else '[]'::jsonb end as except_items
  ), cats as (
    select c.id
      from public.menu_categories c, asked a
     where c.tenant_id = p_tenant_id and a.categories ? c.id::text
    union
    select c.id
      from public.menu_categories c
      join cats on c.parent_id = cats.id
     where c.tenant_id = p_tenant_id
  )
  select coalesce(array_agg(i.id), '{}'::uuid[])
    from public.menu_items i, asked a
   where i.tenant_id = p_tenant_id
     and (a.everything or i.category_id in (select id from cats) or a.items ? i.id::text)
     and not (a.except_items ? i.id::text)
$$;

-- La foto de la regla de una rebaja, para el descuento.
create function private.promo_rule(p_promo public.promos)
returns jsonb
language sql
stable
security definer
set search_path to ''
as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'kind', p_promo.kind, 'take', p_promo.take, 'bp', p_promo.bp, 'price_cents', p_promo.price_cents,
    'pays', case when p_promo.kind = 'nxm' then p_promo.pays end,
    'needs', case when p_promo.needs is not null then jsonb_build_object(
      'per', greatest(coalesce((p_promo.needs ->> 'per')::integer, 1), 1),
      'items', to_jsonb(private.promo_scope_items(p_promo.tenant_id, p_promo.needs -> 'scope'))) end))
$$;

-- Las rebajas que corren ahora en una sucursal, con los productos a los que van.
create function private.pos_running_promos(p_tenant_id uuid, p_branch_id uuid)
returns jsonb
language sql
stable
security definer
set search_path to ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', p.id, 'items', to_jsonb(private.promo_scope_items(p.tenant_id, p.scope)))), '[]'::jsonb)
    from public.promos p
    join public.tenants t on t.id = p.tenant_id
   where p.tenant_id = p_tenant_id and p.kind <> 'combo' and p.active and p.archived_at is null
     and (p.branch_ids is null or p_branch_id = any (p.branch_ids))
     and private.promo_open_at(p.schedule, p.starts_on, p.ends_on, now(), t.timezone)
$$;

-- Lo que baja la regla de una promo sobre esos renglones de la mesa (sin los dados de baja).
create function private.pos_promo_rule_cents(p_session_id uuid, p_item_ids uuid[], p_rule jsonb)
returns bigint
language plpgsql
stable
security definer
set search_path to ''
as $$
declare
  v_scope bigint := private.pos_items_cents(p_session_id, p_item_ids);
  v_bp integer := (p_rule ->> 'bp')::integer;
  v_off bigint := 0;
  v_times bigint;
begin
  if v_scope <= 0 then
    return 0;
  end if;
  -- «Una por cada 2 hamburguesas»: cuántas unidades alcanzan la condición, con lo que hay en la mesa.
  if p_rule ? 'needs' then
    select coalesce(sum(ti.quantity), 0) / (p_rule -> 'needs' ->> 'per')::integer into v_times
      from public.ticket_items ti
      join public.tickets t on t.id = ti.ticket_id
     where t.session_id = p_session_id and t.status <> 'cancelled' and ti.cancelled_at is null and not ti.promo_refill
       and p_rule -> 'needs' -> 'items' ? ti.menu_item_id::text;
    -- De las que más se ahorra a las que menos.
    select coalesce(sum(u.off), 0) into v_off
      from (
        select x.off, row_number() over (order by x.off desc) as rn
          from (
            select case when p_rule ->> 'kind' = 'price'
                     then greatest(ti.unit_price_cents
                                   - (select coalesce(sum((m ->> 'delta_cents')::bigint), 0) from jsonb_array_elements(ti.modifiers) m)
                                   - (p_rule ->> 'price_cents')::bigint, 0)
                     else ((ti.unit_price_cents * v_bp + 500000) / 1000000) * 100 end as off
              from public.ticket_items ti
              join public.tickets t on t.id = ti.ticket_id
             cross join lateral generate_series(1, greatest(ti.quantity, 0)) as g(k)
             where ti.id = any (p_item_ids) and t.session_id = p_session_id
               and t.status <> 'cancelled' and ti.cancelled_at is null
          ) x
      ) u
     where u.rn <= v_times;
    return least(v_off, v_scope);
  end if;
  case p_rule ->> 'kind'
    when 'percent' then
      v_off := ((v_scope * v_bp + 500000) / 1000000) * 100;
    when 'nxm' then
      -- De la unidad más cara a la más barata, en grupos. Descuenta la última de cada uno (se paga la más cara) o, con
      -- «la más barata», la primera. Con «solo iguales», cada producto arma sus propios grupos.
      select coalesce(sum(case when v_bp = 10000 then u.unit else ((u.unit * v_bp + 500000) / 1000000) * 100 end), 0)
        into v_off
        from (
          select x.unit, row_number() over (partition by x.own order by x.unit desc, x.created_at, x.id, x.k) as rn,
                 count(*) over (partition by x.own) as total
            from (
              select ti.id, ti.created_at, ti.line_total_cents / greatest(ti.quantity, 1) as unit, g.k,
                     case when p_rule ->> 'pays' = 'same' then ti.menu_item_id end as own
                from public.ticket_items ti
                join public.tickets t on t.id = ti.ticket_id
               cross join lateral generate_series(1, greatest(ti.quantity, 0)) as g(k)
               where ti.id = any (p_item_ids) and t.session_id = p_session_id
                 and t.status <> 'cancelled' and ti.cancelled_at is null
            ) x
        ) u
       where case when p_rule ->> 'pays' = 'lowest'
                  then u.rn % (p_rule ->> 'take')::integer = 1 and u.rn + (p_rule ->> 'take')::integer - 1 <= u.total
                  else u.rn % (p_rule ->> 'take')::integer = 0 end;
    when 'price' then
      -- Las aclaraciones con precio se cobran igual.
      select coalesce(sum(greatest(
               ti.unit_price_cents
               - (select coalesce(sum((m ->> 'delta_cents')::bigint), 0) from jsonb_array_elements(ti.modifiers) m)
               - (p_rule ->> 'price_cents')::bigint, 0) * ti.quantity), 0)
        into v_off
        from public.ticket_items ti
        join public.tickets t on t.id = ti.ticket_id
       where ti.id = any (p_item_ids) and t.session_id = p_session_id
         and t.status <> 'cancelled' and ti.cancelled_at is null;
    when 'combo' then
      -- El precio de la promo es por la promo entera: si se dio de baja una parte, el resto queda a precio normal.
      if (select count(*)
            from public.ticket_items ti
            join public.tickets t on t.id = ti.ticket_id
           where ti.id = any (p_item_ids) and t.session_id = p_session_id
             and t.status <> 'cancelled' and ti.cancelled_at is null) = (p_rule ->> 'lines')::integer then
        v_off := (p_rule ->> 'off_cents')::bigint;
      end if;
    else
      v_off := 0;
  end case;
  return least(v_off, v_scope);
end;
$$;

-- Lo que baja un descuento de producto por su regla (la de siempre o la de una promo), sin mirar con qué se pagó.
create function private.pos_discount_rule_cents(p_discount public.pos_discounts)
returns bigint
language sql
stable
security definer
set search_path to ''
as $$
  select least(p_discount.value, case
    when p_discount.promo_rule is not null then
      private.pos_promo_rule_cents(p_discount.session_id, p_discount.item_ids, p_discount.promo_rule)
    else private.pos_item_rule_cents(p_discount.session_id, p_discount.item_ids, p_discount.item_bp)
  end)
$$;

-- Lo que se perdió de una promo porque alguien pagó su parte con otro medio.
create function private.pos_promo_lost_cents(p_session_id uuid, p_discount_id uuid)
returns bigint
language sql
stable
security definer
set search_path to ''
as $$
  select coalesce(sum((x ->> 'c')::bigint), 0)::bigint
    from public.pos_payments p
   cross join lateral jsonb_array_elements(p.promo_lost) x
   where p.session_id = p_session_id and p.status = 'ok' and x ->> 'd' = p_discount_id::text
$$;

-- Lo que baja de verdad un descuento de producto.
create function private.pos_item_discount_cents(p_discount public.pos_discounts)
returns bigint
language sql
stable
security definer
set search_path to ''
as $$
  select case
    when p_discount.methods is null then private.pos_discount_rule_cents(p_discount)
    else greatest(private.pos_discount_rule_cents(p_discount)
                  - private.pos_promo_lost_cents(p_discount.session_id, p_discount.id), 0)
  end
$$;

-- Las dos cuentas de siempre, con las promos adentro.
create or replace function private.pos_item_discounts_cents(p_session_id uuid)
returns bigint
language sql
stable
security definer
set search_path to ''
as $$
  select coalesce(sum(private.pos_item_discount_cents(d)), 0)::bigint
    from public.pos_discounts d
   where d.session_id = p_session_id and d.status = 'active' and d.item_ids is not null
$$;

create or replace function private.pos_discount_amount(p_discount public.pos_discounts, p_subtotal_cents bigint)
returns bigint
language sql
stable
security definer
set search_path to ''
as $$
  select case
    when p_discount.item_ids is not null then private.pos_item_discount_cents(p_discount)
    -- El de la mesa va sobre lo que queda después de los de producto.
    when p_discount.kind = 'percent' then
      ((greatest(p_subtotal_cents - private.pos_item_discounts_cents(p_discount.session_id), 0) * p_discount.value
        + 500000) / 1000000) * 100
    else p_discount.value
  end
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 5. Las rebajas se aplican solas
-- ─────────────────────────────────────────────────────────────────────────────

-- Pone al día los descuentos de las rebajas de una mesa con todo lo que tiene cargado. Se llama al mandar una tanda, al
-- dar algo de baja, al juntar mesas y al poner o quitar un descuento a mano. Cada producto queda en una sola: la primera
-- de la lista que le baja algo. No entran los que ya tienen un descuento puesto a mano ni las promos que alguien quitó.
create function private.pos_refresh_promos(p_session_id uuid)
returns void
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_session public.table_sessions%rowtype;
  v_row public.pos_discounts%rowtype;
  v_promo record;
  v_taken uuid[];
  v_lines uuid[];
  v_rule jsonb;
  v_cents bigint;
begin
  select * into v_session from public.table_sessions s where s.id = p_session_id;
  if not found or v_session.status <> 'open' then
    return;
  end if;
  if not exists (
       select 1
         from public.ticket_items ti
         join public.tickets t on t.id = ti.ticket_id
        where t.session_id = p_session_id and ti.promo_ids is not null
     ) then
    return;
  end if;

  select coalesce(array_agg(u.x), '{}'::uuid[]) into v_taken
    from public.pos_discounts d
   cross join lateral unnest(d.item_ids) as u(x)
   where d.session_id = p_session_id and d.status = 'active' and d.item_ids is not null and d.promo_rule is null;

  for v_promo in
    select p.id, p.name, p.methods, private.promo_rule(p) as rule,
           -- La quitó alguien. (Si al juntar dos mesas la otra la tenía puesta, vale.)
           exists (
             select 1 from public.pos_discounts d
              where d.session_id = p_session_id and d.promo_id = p.id and d.status = 'removed' and d.removed_by is not null
           ) and not exists (
             select 1 from public.pos_discounts d
              where d.session_id = p_session_id and d.promo_id = p.id and d.status = 'active'
           ) as refused
      from public.promos p
     where p.tenant_id = v_session.tenant_id and p.kind <> 'combo'
       and (
         p.id in (
           select u.x
             from public.ticket_items ti
             join public.tickets t on t.id = ti.ticket_id
            cross join lateral unnest(ti.promo_ids) as u(x)
            where t.session_id = p_session_id and t.status <> 'cancelled' and ti.cancelled_at is null
         )
         or p.id in (
           select d.promo_id from public.pos_discounts d
            where d.session_id = p_session_id and d.status = 'active' and d.promo_rule ->> 'kind' <> 'combo'
         )
       )
     order by p.position, p.created_at, p.id
  loop
    -- La suya, aunque hoy esté quitada: lo que se perdió por pagar con otro medio quedó anotado a nombre de esa fila.
    select * into v_row
      from public.pos_discounts d
     where d.session_id = p_session_id and d.promo_id = v_promo.id and d.promo_rule ->> 'kind' <> 'combo'
     order by (d.status = 'active') desc, d.created_at desc, d.id
     limit 1
       for update;
    -- La mesa sigue con la regla con la que la promo entró, aunque después la cambien.
    v_rule := coalesce(v_row.promo_rule, v_promo.rule);
    v_lines := null;
    v_cents := 0;
    if not v_promo.refused then
      select array_agg(ti.id order by ti.id) into v_lines
        from public.ticket_items ti
        join public.tickets t on t.id = ti.ticket_id
       where t.session_id = p_session_id and t.status <> 'cancelled' and ti.cancelled_at is null
         and v_promo.id = any (ti.promo_ids) and not (ti.id = any (v_taken))
         -- Un precio especial no le toca a lo que ya sale menos.
         and (v_rule ->> 'kind' <> 'price'
              or private.pos_promo_rule_cents(p_session_id, array[ti.id], v_rule - 'needs') > 0);
      if v_lines is not null and cardinality(v_lines) <= 400 then
        v_cents := private.pos_promo_rule_cents(p_session_id, v_lines, v_rule);
      end if;
    end if;

    if v_cents > 0 then
      v_taken := v_taken || v_lines;
      if v_row.id is null then
        insert into public.pos_discounts (
          tenant_id, branch_id, session_id, kind, value, reason, created_by, created_by_name, item_ids, item_bp,
          promo_id, promo_rule, methods
        ) values (
          v_session.tenant_id, v_session.branch_id, p_session_id, 'amount', v_cents, v_promo.name, null, 'Promo', v_lines,
          case when v_rule ->> 'kind' = 'percent' then (v_rule ->> 'bp')::integer end,
          v_promo.id, v_rule, v_promo.methods
        );
      elsif v_row.status <> 'active' or v_row.value <> v_cents or v_row.item_ids <> v_lines then
        update public.pos_discounts
           set value = v_cents, item_ids = v_lines, status = 'active', removed_at = null, removed_by = null, removed_by_name = null
         where id = v_row.id;
      end if;
    elsif v_row.status = 'active' then
      update public.pos_discounts
         set status = 'removed', removed_at = now(), removed_by = null, removed_by_name = 'Promo'
       where id = v_row.id;
    end if;
  end loop;
end;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 6. Con qué se paga
-- ─────────────────────────────────────────────────────────────────────────────

-- Al peso, la mitad hacia arriba: `p_num / p_den` centavos. Con enteros exactos (la pantalla hace la misma cuenta).
create function private.pos_peso(p_num numeric, p_den numeric)
returns bigint
language sql
immutable
set search_path to ''
as $$
  select case when p_den <= 0 or p_num <= 0 then 0 else (div(p_num + p_den * 50, p_den * 100) * 100)::bigint end
$$;

-- Lo que se pierde de las promos si se paga con `p_method` una parte de `p_cover_cents` de lo que falta (contada al precio
-- de la promo). `extra_cents` es lo que se cobra de más por eso; `lost`, de qué descuentos sale.
--
-- Lo que no es de una promo se puede pagar con cualquier medio, así que primero se usa eso. Recién cuando no alcanza, la
-- parte que sobra se cobra a precio normal. Con `p_item_ids` (división por producto) se miran esos productos: quien paga
-- su hamburguesa con débito pierde la promo de su hamburguesa, no la de otro.
--
-- El medio más usado de la mesa no importa: cuentan los cobros vigentes de cada uno. Para cada conjunto de medios S, lo
-- cobrado con ellos no puede pasar de lo que falta menos lo reservado a promos que no aceptan ninguno de S. Si hay más de
-- una promo, todas ponen en proporción.
--
-- `p_even`: es una parte de una división en partes iguales. Cada parte lleva la misma porción de todo: «13.250 en efectivo o
-- 21.000 con débito cada uno» vale para todos, en cualquier orden.
create function private.pos_promo_loss(
  p_session_id uuid, p_method text, p_cover_cents bigint, p_item_ids uuid[] default null, p_even boolean default false,
  out extra_cents bigint, out lost jsonb
)
language plpgsql
stable
security definer
set search_path to ''
as $$
declare
  v_methods constant text[] := array['cash', 'transfer', 'qr', 'debit', 'credit', 'other'];
  v_bit integer;
  v_bill record;
  v_base bigint;
  v_pct bigint;
  v_paid bigint[] := array[0, 0, 0, 0, 0, 0];
  v_ids uuid[] := '{}';
  v_masks integer[] := '{}';
  v_now bigint[] := '{}';   -- lo que baja hoy
  v_hold bigint[] := '{}';  -- lo que falta cobrar reservado a sus medios
  v_give bigint[] := '{}';  -- cuánto de eso se paga con este
  v_row record;
  v_gross bigint;
  v_rule bigint;
  v_was bigint;
  v_whole bigint;
  v_picked numeric;
  v_net bigint[] := '{}';   -- lo que sale lo de la promo, con la promo
  v_base0 bigint;           -- el consumo con todas las promos puestas, sin nada perdido
  v_due0 bigint;            -- y lo que salía la cuenta así
  v_fixed boolean[];
  v_set integer;
  v_need bigint;
  v_left bigint;
  v_want bigint;
  v_free bigint;
  v_room bigint;
  v_rest bigint;
  v_more bigint;
  v_share bigint[] := '{}';
  v_lost bigint;
  v_sum bigint := 0;
  i integer;
  j integer;
  n integer;
begin
  extra_cents := 0;
  lost := '[]'::jsonb;
  v_bit := 1 << (array_position(v_methods, p_method) - 1);
  if v_bit is null or p_cover_cents is null or p_cover_cents <= 0 then
    return;
  end if;
  -- Sin una promo que no acepte este medio no hay nada que mirar.
  if not exists (
    select 1 from public.pos_discounts d
     where d.session_id = p_session_id and d.status = 'active' and d.methods is not null and not (p_method = any (d.methods))
  ) then
    return;
  end if;

  select * into v_bill from private.pos_bill(p_session_id);
  v_base := greatest(v_bill.subtotal_cents - private.pos_item_discounts_cents(p_session_id), 0);
  select least(coalesce(sum(d.value), 0), 10000) into v_pct
    from public.pos_discounts d
   where d.session_id = p_session_id and d.status = 'active' and d.item_ids is null and d.kind = 'percent';
  if v_base <= 0 or v_bill.due_cents <= 0 then
    return;
  end if;
  -- Lo que falta de cada promo se mide contra la cuenta con todas las promos puestas, sin nada perdido. Con la de ahora, una seña
  -- (que es fija) se repartía distinto apenas alguien pagaba con otro medio, y al siguiente se le cobraba de más.
  select v_base - coalesce(sum(least(private.pos_promo_lost_cents(p_session_id, d.id), private.pos_discount_rule_cents(d))), 0)
    into v_base0
    from public.pos_discounts d
   where d.session_id = p_session_id and d.status = 'active' and d.methods is not null;
  v_due0 := v_bill.due_cents - (v_base - v_base0)
            + ((v_base * v_pct + 500000) / 1000000) * 100 - ((v_base0 * v_pct + 500000) / 1000000) * 100;
  if v_base0 <= 0 or v_due0 <= 0 then
    return;
  end if;
  for v_row in
    select array_position(v_methods, p.method) as at, sum(p.amount_cents)::bigint as cents
      from public.pos_payments p
     where p.session_id = p_session_id and p.status = 'ok'
     group by 1
  loop
    v_paid[v_row.at] := v_row.cents;
  end loop;

  for v_row in
    select d as discount, cardinality(d.methods) as size
      from public.pos_discounts d
     where d.session_id = p_session_id and d.status = 'active' and d.methods is not null
     order by cardinality(d.methods), d.created_at, d.id
  loop
    v_rule := private.pos_discount_rule_cents(v_row.discount);
    v_was := private.pos_promo_lost_cents(p_session_id, (v_row.discount).id);
    if v_rule <= 0 or v_was >= v_rule then
      continue;
    end if;
    v_gross := private.pos_items_cents(p_session_id, (v_row.discount).item_ids);
    n := coalesce(cardinality(v_ids), 0) + 1;
    v_ids[n] := (v_row.discount).id;
    v_masks[n] := (
      select bit_or(1 << (array_position(v_methods, m) - 1)) from unnest((v_row.discount).methods) as m);
    v_now[n] := v_rule - v_was;
    v_net[n] := v_gross - v_rule;
    v_hold[n] := private.pos_peso(
      (v_gross - v_rule)::numeric * (v_rule - v_was) * v_due0, v_rule::numeric * v_base0);
    v_give[n] := 0;
    -- División por producto: lo de esta promo que está en lo elegido.
    if p_item_ids is not null and cardinality(p_item_ids) > 0 and v_masks[n] & v_bit = 0 and v_gross > 0 then
      v_whole := private.pos_peso((v_gross - v_rule)::numeric * v_due0, v_base0);
      select coalesce(sum(ti.line_total_cents::numeric / ti.quantity), 0) into v_picked
        from unnest(p_item_ids) as u(x)
        join public.ticket_items ti on ti.id = u.x
       where u.x = any ((v_row.discount).item_ids) and ti.cancelled_at is null;
      v_give[n] := least(v_hold[n], p_cover_cents, private.pos_peso(v_whole * v_picked, v_gross));
    end if;
  end loop;
  n := coalesce(cardinality(v_ids), 0);

  -- Partes iguales: cada parte lleva la misma porción de todo, así que pierde la misma porción de cada promo. Sale lo mismo
  -- sin importar quién paga primero ni con qué pagan los demás.
  if p_even and coalesce(cardinality(p_item_ids), 0) = 0 then
    for i in 1..n loop
      if v_masks[i] & v_bit = 0 then
        v_give[i] := least(v_hold[i], private.pos_peso(v_net[i]::numeric * p_cover_cents, v_base0));
        -- El redondeo de cada parte no deja una promo de un peso colgada en la cuenta.
        if v_hold[i] - v_give[i] < 1000 then
          v_give[i] := v_hold[i];
        end if;
      end if;
    end loop;
  end if;

  -- Lo que hace falta sacarles para que el cobro entre. En cada vuelta se mira qué conjunto de medios aprieta más (cuánto
  -- falta contra lo que tienen sus promos), esas ponen en proporción a lo que les queda y salen de la cuenta. Así se pierde lo
  -- menos posible y parejo: con un lomito y un 2x1 en promo, pagar la mitad con débito cuesta la mitad de las dos.
  v_fixed := array_fill(false, array[n]);
  loop
    v_set := null;
    v_need := 0;
    v_left := 1;
    for v_try in 1..63 loop
      if v_try & v_bit = 0 then
        continue;
      end if;
      v_room := v_bill.due_cents;
      for j in 1..6 loop
        if v_try & (1 << (j - 1)) <> 0 then
          v_room := v_room - v_paid[j];
        end if;
      end loop;
      v_free := 0;
      for j in 1..n loop
        if v_try & v_masks[j] = 0 then
          v_room := v_room - v_hold[j] + v_give[j];
          if not v_fixed[j] then
            v_free := v_free + v_hold[j] - v_give[j];
          end if;
        end if;
      end loop;
      v_want := least(p_cover_cents - v_room, v_free);
      if v_want > 0 and (v_want::numeric * v_left > v_need::numeric * v_free
                         or (v_want::numeric * v_left = v_need::numeric * v_free and v_free > v_left)) then
        v_set := v_try;
        v_need := v_want;
        v_left := v_free;
      end if;
    end loop;
    exit when v_set is null;
    -- Hacia abajo, y los centavos que sobran, a las primeras: la suma es exacta.
    v_rest := v_need;
    for j in 1..n loop
      v_share[j] := 0;
      if v_set & v_masks[j] = 0 and not v_fixed[j] then
        v_share[j] := div((v_hold[j] - v_give[j])::numeric * v_need, v_left::numeric)::bigint;
        v_rest := v_rest - v_share[j];
      end if;
    end loop;
    for j in 1..n loop
      if v_set & v_masks[j] = 0 and not v_fixed[j] then
        v_more := least(v_rest, v_hold[j] - v_give[j] - v_share[j]);
        v_give[j] := v_give[j] + v_share[j] + v_more;
        v_rest := v_rest - v_more;
        v_fixed[j] := true;
      end if;
    end loop;
  end loop;

  for i in 1..n loop
    if v_give[i] > 0 then
      v_lost := case
        when v_give[i] >= v_hold[i] then v_now[i]
        else least(private.pos_peso(v_now[i]::numeric * v_give[i], v_hold[i]), v_now[i])
      end;
      if v_lost > 0 then
        lost := lost || jsonb_build_object('d', v_ids[i], 'c', v_lost);
        v_sum := v_sum + v_lost;
      end if;
    end if;
  end loop;
  -- El descuento de la mesa va sobre lo que queda: si se pierde promo, crece con ella.
  extra_cents := v_sum - (((v_base + v_sum) * v_pct + 500000) / 1000000) * 100 + ((v_base * v_pct + 500000) / 1000000) * 100;
end;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 7. Cargar: lo de siempre, una promo con precio propio y las vueltas de lo «libre»
-- ─────────────────────────────────────────────────────────────────────────────

-- Un producto del pedido, con lo que sale y lo que lleva. Las mismas reglas de siempre (que esté en la carta de esa
-- sucursal, que no esté agotado, que sus aclaraciones existan).
create function private.pos_order_item(p_session public.table_sessions, p_day date, p_item jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path to ''
as $$
declare
  v_menu public.menu_items%rowtype;
  v_override public.menu_item_branches%rowtype;
  v_option_ids uuid[];
  v_mods jsonb;
  v_delta bigint;
  v_found integer;
begin
  select * into v_menu
    from public.menu_items
   where id = (p_item ->> 'menu_item_id')::uuid
     and tenant_id = p_session.tenant_id
     and active;
  if not found then
    raise exception 'item_not_available' using errcode = '55000', detail = coalesce(p_item ->> 'menu_item_id', '');
  end if;

  select * into v_override
    from public.menu_item_branches
   where branch_id = p_session.branch_id and menu_item_id = v_menu.id;
  if found and not v_override.available then
    raise exception 'item_not_available' using errcode = '55000', detail = v_menu.name;
  end if;
  if exists (
    select 1 from public.menu_stockouts so
     where so.branch_id = p_session.branch_id and so.menu_item_id = v_menu.id
       and so.service_day = p_day and so.cleared_at is null
  ) then
    raise exception 'item_sold_out' using errcode = '55000', detail = v_menu.name;
  end if;

  v_option_ids := coalesce(
    (select array_agg(distinct x::uuid)
       from jsonb_array_elements_text(
         case when jsonb_typeof(p_item -> 'option_ids') = 'array' then p_item -> 'option_ids' else '[]'::jsonb end
       ) x),
    '{}'::uuid[]
  );
  if cardinality(v_option_ids) > 12 then
    raise exception 'too_many_options' using errcode = '22023';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'label', o.label, 'group', g.name, 'delta_cents', o.price_delta_cents)
                            order by g.position, o.position, o.label), '[]'::jsonb),
         coalesce(sum(o.price_delta_cents), 0),
         count(*)
    into v_mods, v_delta, v_found
    from public.menu_modifier_options o
    join public.menu_modifier_groups g on g.id = o.group_id
   where o.id = any (v_option_ids) and o.tenant_id = p_session.tenant_id and o.active and g.active;
  if v_found <> cardinality(v_option_ids) then
    raise exception 'option_not_available' using errcode = '55000', detail = v_menu.name;
  end if;

  return jsonb_build_object(
    'id', v_menu.id, 'name', v_menu.name,
    'list_cents', coalesce(v_override.price_cents, v_menu.price_cents),
    'delta_cents', v_delta, 'modifiers', v_mods,
    'notes', nullif(left(btrim(coalesce(p_item ->> 'notes', '')), 200), ''),
    'station_id', private.pos_item_station(v_menu.id)
  );
end;
$$;

-- Una promo con precio propio: un renglón por parte, con su producto y su estación. El precio se reparte entre las partes
-- según lo que vale cada una en la carta (así las ventas por producto dicen la verdad), redondeado al peso, y lo que sobra
-- va a la más cara: la suma es exacta. Con medios de pago, los renglones van al precio «con otro medio» y la diferencia es
-- un descuento que vale con los de la promo.
create function private.pos_order_promo(p_session public.table_sessions, p_ticket_id uuid, p_day date, p_entry jsonb)
returns integer
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_promo public.promos%rowtype;
  v_timezone text;
  v_qty integer := (p_entry ->> 'quantity')::integer;
  v_use uuid := gen_random_uuid();
  v_picks jsonb := '[]'::jsonb;
  v_pick jsonb;
  v_part jsonb;
  v_scope uuid[];
  v_item jsonb;
  v_index integer;
  v_count integer;
  v_list bigint := 0;
  v_regular bigint;
  v_share bigint;
  v_given bigint := 0;
  v_heavy integer := 0;
  v_shares bigint[] := '{}';
  v_ids uuid[] := '{}';
  v_id uuid;
  n integer;
  i integer;
begin
  if v_qty is null or v_qty < 1 or v_qty > 20 then
    raise exception 'invalid_quantity' using errcode = '22023';
  end if;
  select * into v_promo
    from public.promos p
   where p.id = (p_entry ->> 'promo_id')::uuid and p.tenant_id = p_session.tenant_id and p.kind = 'combo';
  if not found then
    raise exception 'promo_not_available' using errcode = '55000';
  end if;
  select t.timezone into v_timezone from public.tenants t where t.id = p_session.tenant_id;
  -- Media hora de gracia: lo que pidieron antes de que termine vale aunque la tanda salga después (o se haya quedado sin
  -- señal en el medio).
  if not v_promo.active or v_promo.archived_at is not null
     or not (v_promo.branch_ids is null or p_session.branch_id = any (v_promo.branch_ids))
     or not (private.promo_open_at(v_promo.schedule, v_promo.starts_on, v_promo.ends_on, now(), v_timezone)
             or private.promo_open_at(v_promo.schedule, v_promo.starts_on, v_promo.ends_on, now() - interval '30 minutes',
                                      v_timezone)) then
    raise exception 'promo_not_available' using errcode = '55000', detail = v_promo.name;
  end if;
  if v_promo.loaded_by = 'cash' and not public.user_can(p_session.tenant_id, 'cash') then
    raise exception 'promo_needs_cash' using errcode = '42501', detail = v_promo.name;
  end if;
  if jsonb_typeof(p_entry -> 'picks') is distinct from 'array' or jsonb_array_length(p_entry -> 'picks') > 36 then
    raise exception 'promo_incomplete' using errcode = '22023', detail = v_promo.name;
  end if;

  -- Cada parte con lo que lleva, ni más ni menos, y de lo que la promo deja elegir.
  for v_index in 0..jsonb_array_length(v_promo.parts) - 1 loop
    v_part := v_promo.parts -> v_index;
    v_scope := private.promo_scope_items(p_session.tenant_id, v_part -> 'scope');
    v_count := 0;
    for v_pick in
      select x from jsonb_array_elements(p_entry -> 'picks') x where (x ->> 'part')::integer = v_index
    loop
      if not ((v_pick ->> 'menu_item_id')::uuid = any (v_scope)) then
        raise exception 'promo_incomplete' using errcode = '22023', detail = v_promo.name;
      end if;
      v_item := private.pos_order_item(p_session, p_day, v_pick);
      v_picks := v_picks || (v_item || jsonb_build_object('part', v_index));
      v_list := v_list + (v_item ->> 'list_cents')::bigint;
      v_count := v_count + 1;
    end loop;
    if v_count <> coalesce((v_part ->> 'qty')::integer, 1) then
      raise exception 'promo_incomplete' using errcode = '22023', detail = v_promo.name;
    end if;
  end loop;
  n := jsonb_array_length(v_picks);
  if n = 0 or n <> jsonb_array_length(p_entry -> 'picks') then
    raise exception 'promo_incomplete' using errcode = '22023', detail = v_promo.name;
  end if;

  v_regular := case
    when v_promo.methods is null then v_promo.price_cents
    else greatest(v_promo.price_cents, coalesce(v_promo.other_price_cents, v_list))
  end;
  for i in 0..n - 1 loop
    v_share := case
      when v_list > 0 then
        (div((v_picks -> i ->> 'list_cents')::numeric * v_regular, v_list::numeric * 100) * 100)::bigint
      else (div(v_regular::numeric, n::numeric * 100) * 100)::bigint
    end;
    v_shares[i] := v_share;
    v_given := v_given + v_share;
    if (v_picks -> i ->> 'list_cents')::bigint > (v_picks -> v_heavy ->> 'list_cents')::bigint then
      v_heavy := i;
    end if;
  end loop;
  v_shares[v_heavy] := v_shares[v_heavy] + v_regular - v_given;

  for i in 0..n - 1 loop
    v_item := v_picks -> i;
    v_share := v_shares[i] + (v_item ->> 'delta_cents')::bigint;
    insert into public.ticket_items (
      ticket_id, menu_item_id, quantity, unit_price_cents, line_total_cents, notes, station_id, modifiers,
      promo_id, promo_use, promo_part, list_price_cents, created_at
    ) values (
      p_ticket_id, (v_item ->> 'id')::uuid, v_qty, v_share, v_share * v_qty, v_item ->> 'notes',
      (v_item ->> 'station_id')::uuid, v_item -> 'modifiers',
      v_promo.id, v_use, (v_item ->> 'part')::smallint, (v_item ->> 'list_cents')::bigint, clock_timestamp()
    ) returning id into v_id;
    v_ids := v_ids || v_id;
  end loop;

  if v_regular > v_promo.price_cents then
    insert into public.pos_discounts (
      tenant_id, branch_id, session_id, kind, value, reason, created_by, created_by_name, item_ids,
      promo_id, promo_rule, methods
    ) values (
      p_session.tenant_id, p_session.branch_id, p_session.id, 'amount', (v_regular - v_promo.price_cents) * v_qty,
      v_promo.name, null, 'Promo', v_ids, v_promo.id,
      jsonb_build_object('kind', 'combo', 'lines', n, 'off_cents', (v_regular - v_promo.price_cents) * v_qty),
      v_promo.methods
    );
  end if;
  return n;
end;
$$;

-- Otra vuelta de lo «libre» de una promo que ya está en la mesa: sale a su estación y no se cobra. Vale aunque la promo
-- ya no esté corriendo o la hayan apagado: la mesa la pidió cuando valía.
create function private.pos_order_refill(p_session public.table_sessions, p_ticket_id uuid, p_day date, p_entry jsonb)
returns integer
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_use uuid := (p_entry ->> 'promo_use')::uuid;
  v_qty integer := (p_entry ->> 'quantity')::integer;
  v_promo public.promos%rowtype;
  v_item jsonb;
  v_part integer;
  v_units integer;
  v_taken integer;
  v_max integer;
begin
  if v_qty is null or v_qty < 1 or v_qty > 20 then
    raise exception 'invalid_quantity' using errcode = '22023';
  end if;
  select p.* into v_promo
    from public.ticket_items ti
    join public.tickets t on t.id = ti.ticket_id
    join public.promos p on p.id = ti.promo_id
   where t.session_id = p_session.id and t.status <> 'cancelled' and ti.promo_use = v_use
     and ti.cancelled_at is null and not ti.promo_refill
   limit 1;
  -- Con una parte dada de baja ya no es la promo: no hay más nada libre.
  if not found or exists (
       select 1
         from public.ticket_items ti
         join public.tickets t on t.id = ti.ticket_id
        where t.session_id = p_session.id and ti.promo_use = v_use and not ti.promo_refill
          and (ti.cancelled_at is not null or t.status = 'cancelled')
     ) then
    raise exception 'promo_not_available' using errcode = '55000';
  end if;
  v_item := private.pos_order_item(p_session, p_day, p_entry);
  select (x.ordinality - 1)::integer, (x.value ->> 'free_max')::integer into v_part, v_max
    from jsonb_array_elements(v_promo.parts) with ordinality x
   where coalesce(x.value ->> 'free', 'false') = 'true'
     and (v_item ->> 'id')::uuid = any (private.promo_scope_items(p_session.tenant_id, x.value -> 'scope'))
   order by x.ordinality
   limit 1;
  if v_part is null then
    raise exception 'promo_not_available' using errcode = '55000', detail = v_promo.name;
  end if;
  if v_max is not null then
    select coalesce(max(ti.quantity) filter (where not ti.promo_refill), 0),
           coalesce(sum(ti.quantity) filter (where ti.promo_part = v_part), 0)
      into v_units, v_taken
      from public.ticket_items ti
      join public.tickets t on t.id = ti.ticket_id
     where t.session_id = p_session.id and t.status <> 'cancelled' and ti.promo_use = v_use and ti.cancelled_at is null;
    if v_taken + v_qty > v_max * v_units then
      raise exception 'promo_refill_limit' using errcode = '55000', detail = (v_max * v_units)::text;
    end if;
  end if;

  insert into public.ticket_items (
    ticket_id, menu_item_id, quantity, unit_price_cents, line_total_cents, notes, station_id, modifiers,
    promo_id, promo_use, promo_part, promo_refill, list_price_cents, created_at
  ) values (
    p_ticket_id, (v_item ->> 'id')::uuid, v_qty, (v_item ->> 'delta_cents')::bigint,
    (v_item ->> 'delta_cents')::bigint * v_qty, v_item ->> 'notes', (v_item ->> 'station_id')::uuid,
    v_item -> 'modifiers', v_promo.id, v_use, v_part::smallint, true, (v_item ->> 'list_cents')::bigint, clock_timestamp()
  );
  return 1;
end;
$$;

-- Mandar una tanda. Igual que siempre, y además un renglón del pedido puede ser una promo (`promo_id` + `picks`) o una
-- vuelta de lo libre (`promo_use`). Al final se ponen al día las rebajas de la mesa.
do $guard$
declare
  v_def text := pg_get_functiondef('public.pos_send_order(uuid,jsonb,boolean,integer,text)'::regprocedure);
begin
  if position('v_unit := coalesce(v_override.price_cents, v_menu.price_cents) + v_delta;' in v_def) = 0
     or position('raise exception ''item_sold_out''' in v_def) = 0
     or position('private.pos_item_station(v_menu.id), v_mods, clock_timestamp()' in v_def) = 0 then
    raise exception 'pos_send_order cambió: revisar la migración';
  end if;
end
$guard$;
create or replace function public.pos_send_order(
  p_session_id uuid, p_items jsonb, p_fire boolean default true, p_course integer default 1,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_session public.table_sessions%rowtype;
  v_ticket public.tickets%rowtype;
  v_entry jsonb;
  v_item jsonb;
  v_qty integer;
  v_unit bigint;
  v_day date;
  v_running jsonb;
  v_promos uuid[];
  v_fire boolean := coalesce(p_fire, true);
  v_key text := nullif(btrim(coalesce(p_idempotency_key, '')), '');
  v_lines integer := 0;
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'empty_order' using errcode = '22023';
  end if;
  if jsonb_array_length(p_items) > 80 then
    raise exception 'order_too_long' using errcode = '22023';
  end if;

  select * into v_session from public.table_sessions where id = p_session_id for update;
  if not found then
    raise exception 'session_not_found' using errcode = 'P0002';
  end if;
  perform private.pos_require_role(v_session.tenant_id, 'owner', 'cashier', 'waiter', 'host');

  if v_key is not null then
    select * into v_ticket from public.tickets where session_id = p_session_id and idempotency_key = v_key;
    if found then
      return jsonb_build_object('ticket_id', v_ticket.id, 'total_cents', v_ticket.total_cents,
                                'fired', v_ticket.fired_at is not null, 'duplicate', true);
    end if;
  end if;
  if v_session.status <> 'open' then
    raise exception 'session_not_open' using errcode = '55000';
  end if;

  v_day := private.pos_service_day(v_session.tenant_id);
  v_running := private.pos_running_promos(v_session.tenant_id, v_session.branch_id);

  insert into public.tickets (
    tenant_id, session_id, status, created_by_user_id, submitted_at, accepted_at, accepted_by_user_id,
    idempotency_key, course, held, fired_at, is_practice
  ) values (
    v_session.tenant_id, p_session_id, 'accepted', (select auth.uid()), now(), now(), (select auth.uid()),
    v_key, least(greatest(coalesce(p_course, 1), 1), 9), not v_fire,
    case when v_fire then now() end, v_session.is_practice
  ) returning * into v_ticket;

  for v_entry in select * from jsonb_array_elements(p_items) loop
    if v_entry ? 'promo_id' then
      v_lines := v_lines + private.pos_order_promo(v_session, v_ticket.id, v_day, v_entry);
    elsif v_entry ? 'promo_use' then
      v_lines := v_lines + private.pos_order_refill(v_session, v_ticket.id, v_day, v_entry);
    else
      v_item := private.pos_order_item(v_session, v_day, v_entry);
      v_qty := (v_entry ->> 'quantity')::integer;
      if v_qty is null or v_qty < 1 or v_qty > 99 then
        raise exception 'invalid_quantity' using errcode = '22023';
      end if;
      v_unit := (v_item ->> 'list_cents')::bigint + (v_item ->> 'delta_cents')::bigint;
      -- Las rebajas que corren ahora y van a este producto.
      select array_agg((r ->> 'id')::uuid) into v_promos
        from jsonb_array_elements(v_running) r
       where r -> 'items' ? (v_item ->> 'id');
      insert into public.ticket_items (
        ticket_id, menu_item_id, quantity, unit_price_cents, line_total_cents, notes, station_id, modifiers, promo_ids,
        created_at
      ) values (
        v_ticket.id, (v_item ->> 'id')::uuid, v_qty, v_unit, v_unit * v_qty, v_item ->> 'notes',
        (v_item ->> 'station_id')::uuid, v_item -> 'modifiers', v_promos, clock_timestamp()
      );
      v_lines := v_lines + 1;
    end if;
    if v_lines > 200 then
      raise exception 'order_too_long' using errcode = '22023';
    end if;
  end loop;

  perform private.pos_refresh_promos(p_session_id);

  select * into v_ticket from public.tickets where id = v_ticket.id;
  perform private.pos_poke(v_session.branch_id, case when v_fire then 'kitchen' else 'floor' end, p_session_id);
  return jsonb_build_object('ticket_id', v_ticket.id, 'total_cents', v_ticket.total_cents,
                            'fired', v_fire, 'duplicate', false);
end;
$$;

-- Si se da de baja una parte, deja de ser la promo: lo que queda vale lo de la carta, también las vueltas de lo «libre» (si no,
-- sacar el primer fernet dejaba los demás gratis). Va antes de la baja, así lo que se da de baja también queda a su precio.
create function private.pos_break_promo(p_item_id uuid)
returns void
language sql
security definer
set search_path to ''
as $$
  update public.ticket_items ti
     set unit_price_cents = x.unit, line_total_cents = x.unit * ti.quantity
    from public.ticket_items gone
    join public.tickets gt on gt.id = gone.ticket_id
    join public.tickets t on t.session_id = gt.session_id
    join public.ticket_items mate on mate.ticket_id = t.id and mate.promo_use = gone.promo_use
   cross join lateral (
     select mate.list_price_cents
            + (select coalesce(sum((m ->> 'delta_cents')::bigint), 0) from jsonb_array_elements(mate.modifiers) m) as unit
   ) x
   where gone.id = p_item_id and gone.promo_use is not null and not gone.promo_refill and gone.cancelled_at is null
     and ti.id = mate.id and ti.cancelled_at is null and ti.list_price_cents is not null
     and ti.unit_price_cents is distinct from x.unit
$$;

select pg_temp.promo_patch('private.pos_cancel_item_core(uuid,text,uuid)'::regprocedure,
  $a$  perform 1 from public.tickets t where t.id = v_ticket_id for update;

  update public.ticket_items$a$,
  $b$  perform 1 from public.tickets t where t.id = v_ticket_id for update;
  perform private.pos_break_promo(p_item_id);

  update public.ticket_items$b$);

-- Al dar algo de baja, las rebajas se acomodan (de un 2x1 puede quedar una sola).
select pg_temp.promo_patch('private.pos_cancel_item_core(uuid,text,uuid)'::regprocedure,
  $a$    perform private.pos_sync_ticket(v_ticket_id);
  end if;
end;$a$,
  $b$    perform private.pos_sync_ticket(v_ticket_id);
  end if;
  perform private.pos_refresh_promos((select t.session_id from public.tickets t where t.id = v_ticket_id));
end;$b$);

-- Al juntar dos mesas: una misma rebaja queda una sola vez (lo que se hubiera perdido de la otra pasa a la que queda), y
-- con todo junto puede haber un par nuevo.
select pg_temp.promo_patch('public.pos_merge_tables(uuid,uuid)'::regprocedure,
  $a$  update public.pos_approvals set session_id = p_into where session_id = p_from;$a$,
  $b$  update public.pos_approvals set session_id = p_into where session_id = p_from;
  perform private.pos_merge_promos(p_into);
  perform private.pos_refresh_promos(p_into);$b$);

create function private.pos_merge_promos(p_session_id uuid)
returns void
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_twin record;
begin
  for v_twin in
    select d.id as gone,
           first_value(d.id) over (partition by d.promo_id order by d.created_at, d.id) as kept
      from public.pos_discounts d
     where d.session_id = p_session_id and d.status = 'active' and d.promo_id is not null
       and d.promo_rule ->> 'kind' <> 'combo'
  loop
    if v_twin.gone = v_twin.kept then
      continue;
    end if;
    update public.pos_payments p
       set promo_lost = (
         select jsonb_agg(case when x ->> 'd' = v_twin.gone::text then x || jsonb_build_object('d', v_twin.kept) else x end)
           from jsonb_array_elements(p.promo_lost) x)
     where p.session_id = p_session_id and p.promo_lost @> jsonb_build_array(jsonb_build_object('d', v_twin.gone));
    update public.pos_discounts
       set status = 'removed', removed_at = now(), removed_by = null, removed_by_name = 'Promo'
     where id = v_twin.gone;
  end loop;
end;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 8. Descuentos a mano, con promos en la mesa
-- ─────────────────────────────────────────────────────────────────────────────

-- Los que se ponen a mano no tocan los de las promos: se acomodan solos después (`pos_refresh_promos`).
select pg_temp.promo_patch('private.pos_trim_item_discounts(uuid,uuid[],uuid,text)'::regprocedure,
  $a$where d.session_id = p_session_id and d.status = 'active' and d.item_ids && p_item_ids$a$,
  $b$where d.session_id = p_session_id and d.status = 'active' and d.item_ids && p_item_ids and d.promo_rule is null$b$);

-- Una promo con precio propio ya tiene su precio: no lleva otro descuento de producto encima.
select pg_temp.promo_patch('public.pos_add_item_discount(uuid,uuid[],text,integer,text)'::regprocedure,
  $a$  v_bp := case when p_rule = 'percent' then p_bp end;$a$,
  $b$  if exists (select 1 from public.ticket_items ti where ti.id = any (v_ids) and ti.promo_use is not null) then
    raise exception 'promo_has_price' using errcode = '22023';
  end if;

  v_bp := case when p_rule = 'percent' then p_bp end;$b$);
select pg_temp.promo_patch('public.pos_add_item_discount(uuid,uuid[],text,integer,text)'::regprocedure,
  $a$    ) returning id into v_discount_id;
    select * into v_bill from private.pos_bill(p_session_id);$a$,
  $b$    ) returning id into v_discount_id;
    perform private.pos_refresh_promos(p_session_id);
    select * into v_bill from private.pos_bill(p_session_id);$b$);
select pg_temp.promo_patch('public.pos_decide_approval(uuid,boolean,text)'::regprocedure,
  $a$        v_items, case when v_items is not null then (v_approval.payload ->> 'item_bp')::integer end
      );$a$,
  $b$        v_items, case when v_items is not null then (v_approval.payload ->> 'item_bp')::integer end
      );
      perform private.pos_refresh_promos(v_approval.session_id);$b$);

-- Quitar un descuento: si era una rebaja, lo suyo puede pasar a la que sigue en la lista; si era uno a mano, esos
-- productos vuelven a la promo que les toque.
select pg_temp.promo_patch('public.pos_remove_discount(uuid)'::regprocedure,
  $a$   where id = p_discount_id;

  perform private.pos_poke$a$,
  $b$   where id = p_discount_id;
  perform private.pos_refresh_promos(v_discount.session_id);
  if v_discount.promo_rule is not null and (select b.overpaid_cents from private.pos_bill(v_discount.session_id) b) > 0 then
    raise exception 'discount_exceeds_remaining' using errcode = '22023';
  end if;

  perform private.pos_poke$b$);

-- Deshacer lo anterior: vuelve la promo que alguien quitó de la mesa.
create function public.pos_restore_promo(p_discount_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_discount public.pos_discounts%rowtype;
  v_session public.table_sessions%rowtype;
  v_role public.tenant_role;
  v_bill record;
begin
  select * into v_discount from public.pos_discounts d where d.id = p_discount_id;
  if not found or v_discount.promo_rule is null then
    raise exception 'discount_not_found' using errcode = 'P0002';
  end if;
  v_role := private.pos_require_role(v_discount.tenant_id, 'owner', 'cashier', 'waiter', 'host');
  select * into v_session from public.table_sessions s where s.id = v_discount.session_id for update;
  if v_session.status <> 'open' then
    raise exception 'session_not_open' using errcode = '55000';
  end if;
  if not private.pos_is_approver(v_discount.tenant_id, v_role) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if v_discount.promo_rule ->> 'kind' = 'combo' then
    update public.pos_discounts
       set status = 'active', removed_at = null, removed_by = null, removed_by_name = null
     where id = p_discount_id and status = 'removed';
  else
    -- Deja de contar como quitada por alguien: la vuelve a poner quien las pone al día.
    update public.pos_discounts
       set removed_by = null, removed_by_name = 'Promo'
     where session_id = v_discount.session_id and promo_id = v_discount.promo_id and status = 'removed';
    perform private.pos_refresh_promos(v_discount.session_id);
  end if;
  select * into v_bill from private.pos_bill(v_discount.session_id);
  if v_bill.overpaid_cents > 0 then
    raise exception 'discount_exceeds_remaining' using errcode = '22023';
  end if;
  perform private.pos_poke(v_session.branch_id, 'floor', v_discount.session_id);
  return jsonb_build_object('restored', true) || private.pos_session_result(v_discount.session_id);
end;
$$;

-- Dar de baja una promo con precio propio, entera: todas sus partes y todas sus vueltas. Con las mismas reglas que un renglón
-- (si algo ya se empezó o se sirvió, o la mesa ya está pagando, la aprueba el encargado).
create function public.pos_void_promo(p_session_id uuid, p_promo_use uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_tenant uuid;
  v_session public.table_sessions%rowtype;
  v_role public.tenant_role;
  v_settings public.pos_settings%rowtype;
  v_uid uuid := (select auth.uid());
  v_reason text := nullif(left(btrim(coalesce(p_reason, '')), 200), '');
  v_ids uuid[];
  v_name text;
  v_units integer;
  v_cents bigint;
  v_started boolean;
  v_free boolean;
  v_payload jsonb;
  v_approval_id uuid;
  v_id uuid;
begin
  select s.tenant_id into v_tenant from public.table_sessions s where s.id = p_session_id;
  if v_tenant is null then
    raise exception 'session_not_found' using errcode = 'P0002';
  end if;
  v_role := private.pos_require_role(v_tenant, 'owner', 'cashier', 'waiter', 'host');
  select * into v_session from public.table_sessions s where s.id = p_session_id for update;
  if v_session.status <> 'open' then
    raise exception 'session_not_open' using errcode = '55000';
  end if;
  select array_agg(ti.id order by ti.created_at, ti.id),
         coalesce(max(ti.quantity) filter (where not ti.promo_refill), 1),
         coalesce(sum(ti.line_total_cents), 0),
         bool_or(ti.prep_status <> 'queued'),
         max(p.name)
    into v_ids, v_units, v_cents, v_started, v_name
    from public.ticket_items ti
    join public.tickets t on t.id = ti.ticket_id
    left join public.promos p on p.id = ti.promo_id
   where t.session_id = p_session_id and t.status <> 'cancelled' and ti.promo_use = p_promo_use and ti.cancelled_at is null;
  if v_ids is null then
    raise exception 'item_not_found' using errcode = 'P0002';
  end if;
  if exists (select 1 from unnest(v_ids) as u(x) where private.pos_paid_units(p_session_id, u.x) > 0) then
    raise exception 'item_already_paid' using errcode = '55000';
  end if;
  v_free := not v_started and v_session.bill_requested_at is null
            and not exists (select 1 from public.pos_payments p where p.session_id = p_session_id and p.status = 'ok');
  if v_reason is null and not v_free then
    raise exception 'reason_required' using errcode = '22023';
  end if;
  v_settings := private.pos_settings_for(v_tenant);

  if v_free or v_role = 'owner' or v_role::text = any (v_settings.approver_roles) or not v_settings.void_needs_approval then
    -- Las tandas se toman en el mismo orden que la cocina.
    perform 1 from public.tickets t
      where t.id in (select ti.ticket_id from public.ticket_items ti where ti.id = any (v_ids)) order by t.id for update;
    foreach v_id in array v_ids loop
      perform private.pos_cancel_item_core(v_id, v_reason, v_uid);
    end loop;
    perform private.pos_poke(v_session.branch_id, 'kitchen', p_session_id);
    return jsonb_build_object('applied', true, 'approval_id', null, 'duplicate', false);
  end if;

  v_payload := jsonb_build_object('item_id', v_ids[1], 'item_ids', to_jsonb(v_ids), 'promo_use', p_promo_use, 'reason', v_reason,
                                  'name', coalesce(v_name, 'Promo'), 'quantity', v_units, 'amount_cents', v_cents);
  select a.id into v_approval_id
    from public.pos_approvals a
   where a.session_id = p_session_id and a.kind = 'void_item' and a.status = 'pending'
     and a.payload -> 'item_ids' @> to_jsonb(v_ids[1]::text)
   limit 1;
  if v_approval_id is not null then
    return jsonb_build_object('applied', false, 'approval_id', v_approval_id, 'duplicate', true);
  end if;
  insert into public.pos_approvals (tenant_id, branch_id, kind, session_id, payload, summary, requested_by, requested_by_name)
  values (
    v_tenant, v_session.branch_id, 'void_item', p_session_id, v_payload,
    left('Baja: ' || v_units::text || ' × ' || coalesce(v_name, 'Promo') || ' · ' || v_reason, 200), v_uid,
    private.pos_actor_name(v_tenant, v_uid)
  ) returning id into v_approval_id;
  perform private.pos_poke(v_session.branch_id, 'approvals', p_session_id);
  return jsonb_build_object('applied', false, 'approval_id', v_approval_id, 'duplicate', false);
end;
$$;

-- El OK a una baja de promo da de baja todos sus renglones, también las vueltas que pidieron mientras esperaba.
select pg_temp.promo_patch('public.pos_decide_approval(uuid,boolean,text)'::regprocedure,
  $a$      perform private.pos_cancel_item_core(v_item_id, v_approval.payload ->> 'reason', v_approval.requested_by);$a$,
  $b$      perform private.pos_cancel_item_core(v_item_id, v_approval.payload ->> 'reason', v_approval.requested_by);
      if v_approval.payload ? 'promo_use' then
        perform 1 from public.tickets t
          where t.session_id = v_approval.session_id
            and exists (select 1 from public.ticket_items ti
                         where ti.ticket_id = t.id and ti.promo_use = (v_approval.payload ->> 'promo_use')::uuid)
          order by t.id for update;
        for v_item_id in
          select ti.id
            from public.ticket_items ti
            join public.tickets t on t.id = ti.ticket_id
           where t.session_id = v_approval.session_id and ti.promo_use = (v_approval.payload ->> 'promo_use')::uuid
             and ti.cancelled_at is null and private.pos_paid_units(v_approval.session_id, ti.id) = 0
        loop
          perform private.pos_cancel_item_core(v_item_id, v_approval.payload ->> 'reason', v_approval.requested_by);
        end loop;
      end if;$b$);

-- ─────────────────────────────────────────────────────────────────────────────
-- 9. Cobrar
-- ─────────────────────────────────────────────────────────────────────────────

-- Corregir el medio de un cobro no puede saltearse una promo que vale solo con algunos: con la mesa abierta se anula y se cobra
-- de nuevo, que hace la cuenta. Con la mesa ya cerrada se corrige igual que siempre: es anotar cómo pagaron de verdad.
select pg_temp.promo_patch('public.pos_edit_payment(uuid,text,boolean,text,boolean)'::regprocedure,
  $a$  v_invoice := coalesce(p_invoice, v_payment.invoice);$a$,
  $b$  if v_method <> v_payment.method and exists (
       select 1
         from public.pos_discounts d
         join public.table_sessions s on s.id = d.session_id
        where d.session_id = v_payment.session_id and d.status = 'active' and d.methods is not null and s.status = 'open'
          and (v_method = any (d.methods)) <> (v_payment.method = any (d.methods))
     ) then
    raise exception 'payment_method_promo' using errcode = '55000';
  end if;
  v_invoice := coalesce(p_invoice, v_payment.invoice);$b$);

-- El cobro de siempre, con las promos. `p_amount_cents` es lo que se cobra; `p_promo_lost_cents`, cuánto de eso es por pagar
-- con un medio que no es de la promo (lo que la pantalla mostró). La base hace la cuenta de nuevo: si no da lo mismo, no
-- cobra y la pantalla se pone al día.
do $patch$
declare
  v_def text := pg_get_functiondef('public.pos_pay(uuid,text,bigint,text,bigint,bigint,boolean,text,uuid[],text,uuid)'::regprocedure);
  v_new text := v_def;
  v_old text;
begin
  v_old := v_new;
  v_new := replace(v_new,
    'CREATE OR REPLACE FUNCTION public.pos_pay(p_session_id uuid, p_method text, p_amount_cents bigint, p_idempotency_key text DEFAULT NULL::text, p_tendered_cents bigint DEFAULT NULL::bigint, p_tip_cents bigint DEFAULT 0, p_invoice boolean DEFAULT NULL::boolean, p_payer_label text DEFAULT NULL::text, p_item_ids uuid[] DEFAULT NULL::uuid[], p_reference text DEFAULT NULL::text, p_shift_id uuid DEFAULT NULL::uuid)',
    'CREATE OR REPLACE FUNCTION private.pos_pay_core(p_session_id uuid, p_method text, p_amount_cents bigint, p_idempotency_key text, p_tendered_cents bigint, p_tip_cents bigint, p_invoice boolean, p_payer_label text, p_item_ids uuid[], p_reference text, p_shift_id uuid, p_promo_lost_cents bigint, p_even boolean)');
  if v_new = v_old then raise exception 'pos_pay: no está la firma esperada'; end if;

  v_old := v_new;
  v_new := replace(v_new, $a$  v_closed boolean := false;
begin$a$, $b$  v_closed boolean := false;
  -- Lo que este cobro baja de lo que falta, contado al precio de las promos.
  v_extra bigint := coalesce(p_promo_lost_cents, 0);
  v_cover bigint := p_amount_cents - coalesce(p_promo_lost_cents, 0);
  v_loss record;
begin$b$);
  if v_new = v_old then raise exception 'pos_pay: no está el declare esperado'; end if;

  v_old := v_new;
  v_new := replace(v_new, $a$  if v_tip < 0 or v_tip > 100000000000 then$a$, $b$  if v_extra < 0 or v_cover < 1 then
    raise exception 'amount_invalid' using errcode = '22023';
  end if;
  if v_tip < 0 or v_tip > 100000000000 then$b$);
  if v_new = v_old then raise exception 'pos_pay: no está la validación del monto'; end if;

  v_old := v_new;
  v_new := replace(v_new, $a$  if p_amount_cents > v_bill.remaining_cents then$a$, $b$  if v_cover > v_bill.remaining_cents then$b$);
  if v_new = v_old then raise exception 'pos_pay: no está el tope'; end if;

  -- Después de validar los productos de la división, antes de anotar el cobro.
  v_old := v_new;
  v_new := replace(v_new, $a$  insert into public.pos_payments ($a$, $b$  select * into v_loss from private.pos_promo_loss(p_session_id, p_method, v_cover, v_items, coalesce(p_even, false));
  if v_loss.extra_cents <> v_extra then
    raise exception 'promo_method' using errcode = '22023', detail = v_loss.extra_cents::text;
  end if;

  insert into public.pos_payments ($b$);
  if v_new = v_old then raise exception 'pos_pay: no está el alta del cobro'; end if;

  v_old := v_new;
  v_new := replace(v_new, $a$    idempotency_key, created_by, created_by_name
  ) values ($a$, $b$    idempotency_key, created_by, created_by_name, promo_lost
  ) values ($b$);
  if v_new = v_old then raise exception 'pos_pay: no están las columnas del cobro'; end if;

  v_old := v_new;
  v_new := replace(v_new, $a$    v_key, v_uid, private.pos_actor_name(v_tenant, v_uid)
  ) returning * into v_payment;$a$, $b$    v_key, v_uid, private.pos_actor_name(v_tenant, v_uid), v_loss.lost
  ) returning * into v_payment;$b$);
  if v_new = v_old then raise exception 'pos_pay: no están los valores del cobro'; end if;

  v_old := v_new;
  v_new := replace(v_new, $a$  if p_amount_cents = v_bill.remaining_cents then$a$, $b$  if v_cover = v_bill.remaining_cents then$b$);
  if v_new = v_old then raise exception 'pos_pay: no está el cierre'; end if;

  execute v_new;
end
$patch$;
revoke all on function private.pos_pay_core(uuid, text, bigint, text, bigint, bigint, boolean, text, uuid[], text, uuid, bigint, boolean)
  from public, anon, authenticated;

-- La de siempre, para una app que quedó abierta con la versión anterior: con una promo que no va con ese medio, avisa.
create or replace function public.pos_pay(
  p_session_id uuid, p_method text, p_amount_cents bigint, p_idempotency_key text default null,
  p_tendered_cents bigint default null, p_tip_cents bigint default 0, p_invoice boolean default null,
  p_payer_label text default null, p_item_ids uuid[] default null, p_reference text default null,
  p_shift_id uuid default null
)
returns jsonb
language sql
security definer
set search_path to ''
as $$
  select private.pos_pay_core(p_session_id, p_method, p_amount_cents, p_idempotency_key, p_tendered_cents, p_tip_cents,
                              p_invoice, p_payer_label, p_item_ids, p_reference, p_shift_id, 0, false)
$$;

create function public.pos_charge(
  p_session_id uuid, p_method text, p_amount_cents bigint, p_promo_lost_cents bigint default 0,
  p_idempotency_key text default null, p_tendered_cents bigint default null, p_tip_cents bigint default 0,
  p_invoice boolean default null, p_payer_label text default null, p_item_ids uuid[] default null,
  p_reference text default null, p_shift_id uuid default null, p_even boolean default false
)
returns jsonb
language sql
security definer
set search_path to ''
as $$
  select private.pos_pay_core(p_session_id, p_method, p_amount_cents, p_idempotency_key, p_tendered_cents, p_tip_cents,
                              p_invoice, p_payer_label, p_item_ids, p_reference, p_shift_id, p_promo_lost_cents, p_even)
$$;

select pg_temp.promo_patch('private.pos_payment_json(uuid)'::regprocedure,
  $a$    'created_by_name', p.created_by_name,
    'edits', ($a$,
  $b$    'created_by_name', p.created_by_name,
    -- Lo que perdió de las promos por pagar con otro medio.
    'promo_lost', p.promo_lost,
    'edits', ($b$);

-- ─────────────────────────────────────────────────────────────────────────────
-- 10. Lo que leen las pantallas
-- ─────────────────────────────────────────────────────────────────────────────

create function private.promo_json(p_promo public.promos)
returns jsonb
language sql
immutable
set search_path to ''
as $$
  select jsonb_build_object(
    'id', p_promo.id, 'name', p_promo.name, 'description', p_promo.description, 'kind', p_promo.kind,
    'price_cents', p_promo.price_cents, 'other_price_cents', p_promo.other_price_cents, 'take', p_promo.take,
    'bp', p_promo.bp, 'pays', p_promo.pays, 'parts', p_promo.parts, 'scope', p_promo.scope, 'needs', p_promo.needs,
    'methods', to_jsonb(p_promo.methods),
    'schedule', p_promo.schedule, 'starts_on', p_promo.starts_on, 'ends_on', p_promo.ends_on,
    'branch_ids', to_jsonb(p_promo.branch_ids), 'loaded_by', p_promo.loaded_by, 'in_menu', p_promo.in_menu,
    'active', p_promo.active, 'position', p_promo.position)
$$;

-- La comanda: las promos prendidas de la sucursal (cuál corre ahora lo mira la pantalla, con su reloj).
select pg_temp.promo_patch('public.pos_menu(uuid)'::regprocedure,
  $a$    'popular_now', ($a$,
  $b$    'promos', (
      select coalesce(jsonb_agg(private.promo_json(p) order by p.position, p.created_at, p.id), '[]'::jsonb)
      from public.promos p
      where p.tenant_id = v_branch.tenant_id and p.active and p.archived_at is null
        and (p.branch_ids is null or v_branch.id = any (p.branch_ids))
        and (p.ends_on is null or p.ends_on >= v_day)
    ),
    'popular_now', ($b$);

-- La mesa: qué renglón es de qué promo, las promos que tiene (aunque ya no corran) y cómo viene la cuenta con ellas.
select pg_temp.promo_patch('public.pos_session_detail(uuid)'::regprocedure,
  $a$            'cancelled_at', ti.cancelled_at, 'cancellation_reason', ti.cancellation_reason
          ) order by$a$,
  $b$            'cancelled_at', ti.cancelled_at, 'cancellation_reason', ti.cancellation_reason,
            'promo_id', ti.promo_id, 'promo_use', ti.promo_use, 'promo_part', ti.promo_part,
            'promo_refill', ti.promo_refill
          ) order by$b$);
select pg_temp.promo_patch('public.pos_session_detail(uuid)'::regprocedure,
  $a$    'tickets', ($a$,
  $b$    'promos', (
      select coalesce(jsonb_agg(private.promo_json(p) order by p.position, p.created_at, p.id), '[]'::jsonb)
      from public.promos p
      where p.tenant_id = v_session.tenant_id and (
        p.id in (
          select ti.promo_id from public.ticket_items ti join public.tickets t on t.id = ti.ticket_id
           where t.session_id = v_session.id and ti.promo_id is not null
        )
        or p.id in (
          select d.promo_id from public.pos_discounts d
           where d.session_id = v_session.id and d.status = 'active' and d.promo_id is not null
        )
      )
    ),
    'promo_discounts', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', d.id, 'promo_id', d.promo_id, 'name', d.reason, 'kind', d.promo_rule ->> 'kind',
        'methods', to_jsonb(d.methods), 'item_ids', to_jsonb(d.item_ids),
        'amount_cents', private.pos_item_discount_cents(d)
      ) order by d.created_at, d.id), '[]'::jsonb)
      from public.pos_discounts d
      where d.session_id = v_session.id and d.status = 'active' and d.promo_rule is not null
    ),
    'bill', (select to_jsonb(b) from private.pos_bill(v_session.id) b),
    'tickets', ($b$);

-- La cuenta.
select pg_temp.promo_patch('public.pos_bill(uuid)'::regprocedure,
  $a$        'category_id', mi.category_id, 'category', mc.name
      ) order by t.submitted_at$a$,
  $b$        'category_id', mi.category_id, 'category', mc.name,
        'promo_id', ti.promo_id, 'promo_use', ti.promo_use, 'promo_part', ti.promo_part,
        'promo_refill', ti.promo_refill, 'promo_name', pm.name,
        -- Le dieron de baja una parte: lo que queda ya no es la promo, son productos sueltos a su precio.
        'promo_broken', ti.promo_use is not null and exists (
          select 1 from public.ticket_items x
           where x.ticket_id = ti.ticket_id and x.promo_use = ti.promo_use and not x.promo_refill
             and x.cancelled_at is not null)
      ) order by t.submitted_at$b$);
select pg_temp.promo_patch('public.pos_bill(uuid)'::regprocedure,
  $a$      left join public.menu_categories mc on mc.id = mi.category_id$a$,
  $b$      left join public.menu_categories mc on mc.id = mi.category_id
      left join public.promos pm on pm.id = ti.promo_id$b$);
select pg_temp.promo_patch('public.pos_bill(uuid)'::regprocedure,
  $a$        'by_name', d.created_by_name, 'approved_by_name', d.approved_by_name, 'at', d.created_at,
        'mine'$a$,
  $b$        'by_name', d.created_by_name, 'approved_by_name', d.approved_by_name, 'at', d.created_at,
        'promo_id', d.promo_id, 'promo_rule', d.promo_rule, 'methods', to_jsonb(d.methods),
        -- Lo que baja por su regla y lo que se perdió porque alguien pagó con otro medio.
        'rule_cents', case when d.promo_rule is not null then private.pos_discount_rule_cents(d) end,
        'lost_cents', case when d.methods is not null then private.pos_promo_lost_cents(d.session_id, d.id) end,
        'mine'$b$);

-- La factura: los renglones de una promo se juntan con su nombre.
select pg_temp.promo_patch('public.pos_invoice_context(uuid)'::regprocedure,
  $a$        'line_total_cents', ti.line_total_cents, 'modifiers', ti.modifiers
      ) order by t.submitted_at$a$,
  $b$        'line_total_cents', ti.line_total_cents, 'modifiers', ti.modifiers,
        'promo_use', ti.promo_use, 'promo_name', pm.name, 'promo_refill', ti.promo_refill,
        'promo_broken', ti.promo_use is not null and exists (
          select 1 from public.ticket_items x
           where x.ticket_id = ti.ticket_id and x.promo_use = ti.promo_use and not x.promo_refill
             and x.cancelled_at is not null)
      ) order by t.submitted_at$b$);
select pg_temp.promo_patch('public.pos_invoice_context(uuid)'::regprocedure,
  $a$      join public.menu_items mi on mi.id = ti.menu_item_id
      where t.session_id = v_session.id and t.status <> 'cancelled' and ti.cancelled_at is null$a$,
  $b$      join public.menu_items mi on mi.id = ti.menu_item_id
      left join public.promos pm on pm.id = ti.promo_id
      where t.session_id = v_session.id and t.status <> 'cancelled' and ti.cancelled_at is null$b$);

-- El resumen del turno: qué descuentos son de una promo (se cuentan juntos) y cuáles puso alguien.
select pg_temp.promo_patch('private.pos_shift_summary(uuid)'::regprocedure,
  $a$        'reason', d.reason, 'by_name', d.created_by_name, 'approved_by_name', d.approved_by_name, 'at', d.created_at
      ) order by d.created_at), '[]'::jsonb)$a$,
  $b$        'reason', d.reason, 'by_name', d.created_by_name, 'approved_by_name', d.approved_by_name, 'at', d.created_at,
        'promo_id', d.promo_id
      ) order by d.created_at), '[]'::jsonb)$b$);

-- ─────────────────────────────────────────────────────────────────────────────
-- 11. Armarlas
-- ─────────────────────────────────────────────────────────────────────────────

-- Lo que se guarda de un alcance: solo productos y grupos de este bar, sin repetir.
create function private.clean_promo_scope(p_tenant_id uuid, p_scope jsonb)
returns jsonb
language sql
stable
security definer
set search_path to ''
as $$
  select case when coalesce(p_scope ->> 'all', 'false') = 'true'
    then jsonb_build_object('all', true, 'categories', '[]'::jsonb, 'items', '[]'::jsonb, 'except', x.except_items)
    else jsonb_build_object('all', false, 'categories', x.categories, 'items', x.items, 'except', x.except_items) end
  from (
    select
      (select coalesce(jsonb_agg(c.id order by c.id), '[]'::jsonb) from public.menu_categories c
        where c.tenant_id = p_tenant_id and jsonb_typeof(p_scope -> 'categories') = 'array'
          and p_scope -> 'categories' ? c.id::text) as categories,
      (select coalesce(jsonb_agg(i.id order by i.id), '[]'::jsonb) from public.menu_items i
        where i.tenant_id = p_tenant_id and jsonb_typeof(p_scope -> 'items') = 'array'
          and p_scope -> 'items' ? i.id::text) as items,
      (select coalesce(jsonb_agg(i.id order by i.id), '[]'::jsonb) from public.menu_items i
        where i.tenant_id = p_tenant_id and jsonb_typeof(p_scope -> 'except') = 'array'
          and p_scope -> 'except' ? i.id::text) as except_items
  ) x
$$;

-- Avisa a las comandas abiertas de todas las sucursales que la carta (y sus promos) cambió.
create function private.promos_poke(p_tenant_id uuid)
returns void
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_branch uuid;
begin
  for v_branch in select b.id from public.branches b where b.tenant_id = p_tenant_id and b.active loop
    perform private.pos_poke(v_branch, 'menu', null);
  end loop;
end;
$$;

create function public.save_promo(p_tenant_id uuid, p_promo_id uuid, p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_before public.promos%rowtype;
  v_promo public.promos%rowtype;
  v_kind text := p_payload ->> 'kind';
  v_parts jsonb := '[]'::jsonb;
  v_part jsonb;
  v_scope jsonb := '{}'::jsonb;
  v_needs jsonb;
  v_clean jsonb;
  v_methods text[];
  v_branches uuid[];
  v_schedule jsonb := case when jsonb_typeof(p_payload -> 'schedule') = 'object' then p_payload -> 'schedule' end;
begin
  if v_uid is null or not public.user_can(p_tenant_id, 'promos') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if v_kind is null or v_kind not in ('combo', 'nxm', 'percent', 'price') then
    raise exception 'promo_invalid' using errcode = '22023';
  end if;

  if v_kind = 'combo' then
    if jsonb_typeof(p_payload -> 'parts') is distinct from 'array'
       or jsonb_array_length(p_payload -> 'parts') not between 1 and 6 then
      raise exception 'promo_parts_invalid' using errcode = '22023';
    end if;
    for v_part in select * from jsonb_array_elements(p_payload -> 'parts') loop
      v_clean := private.clean_promo_scope(p_tenant_id, v_part -> 'scope');
      if char_length(btrim(coalesce(v_part ->> 'label', ''))) not between 1 and 40
         or coalesce((v_part ->> 'qty')::integer, 1) not between 1 and 6
         or ((v_part ->> 'free_max') is not null and (v_part ->> 'free_max')::integer not between 1 and 50)
         or cardinality(private.promo_scope_items(p_tenant_id, v_clean)) = 0 then
        raise exception 'promo_parts_invalid' using errcode = '22023', detail = left(coalesce(v_part ->> 'label', ''), 40);
      end if;
      v_parts := v_parts || jsonb_build_object(
        'label', btrim(v_part ->> 'label'), 'qty', coalesce((v_part ->> 'qty')::integer, 1), 'scope', v_clean,
        'free', coalesce(v_part ->> 'free', 'false') = 'true',
        'free_max', case when coalesce(v_part ->> 'free', 'false') = 'true' then (v_part ->> 'free_max')::integer end);
    end loop;
  else
    v_scope := private.clean_promo_scope(p_tenant_id, p_payload -> 'scope');
    if cardinality(private.promo_scope_items(p_tenant_id, v_scope)) = 0 then
      raise exception 'promo_scope_empty' using errcode = '22023';
    end if;
    if v_kind in ('percent', 'price') and jsonb_typeof(p_payload -> 'needs') = 'object' then
      v_clean := private.clean_promo_scope(p_tenant_id, p_payload -> 'needs' -> 'scope');
      if cardinality(private.promo_scope_items(p_tenant_id, v_clean)) = 0
         or coalesce((p_payload -> 'needs' ->> 'per')::integer, 1) not between 1 and 12 then
        raise exception 'promo_needs_invalid' using errcode = '22023';
      end if;
      v_needs := jsonb_build_object('scope', v_clean, 'per', coalesce((p_payload -> 'needs' ->> 'per')::integer, 1));
    end if;
    -- Regalar algo entero no es una promo con medio de pago: para eso está «No se cobra».
    if v_kind = 'percent' and (p_payload ->> 'bp')::integer > 9000 then
      raise exception 'promo_invalid' using errcode = '22023';
    end if;
  end if;

  if jsonb_typeof(p_payload -> 'methods') = 'array' then
    select array_agg(m order by array_position(array['cash', 'transfer', 'qr', 'debit', 'credit', 'other'], m)) into v_methods
      from (select distinct jsonb_array_elements_text(p_payload -> 'methods') as m) x;
    -- Todos los medios es lo mismo que cualquiera.
    if cardinality(v_methods) >= 6 then
      v_methods := null;
    end if;
  end if;
  if jsonb_typeof(p_payload -> 'branch_ids') = 'array' then
    select array_agg(b.id order by b.position, b.id) into v_branches
      from public.branches b
     where b.tenant_id = p_tenant_id and p_payload -> 'branch_ids' ? b.id::text;
    if v_branches is null then
      raise exception 'promo_branches_invalid' using errcode = '22023';
    end if;
  end if;

  if p_promo_id is null then
    if (select count(*) from public.promos p where p.tenant_id = p_tenant_id and p.archived_at is null) >= 60 then
      raise exception 'too_many_promos' using errcode = '22023';
    end if;
    insert into public.promos (
      tenant_id, name, description, kind, price_cents, other_price_cents, take, bp, pays, parts, scope, needs, methods, schedule,
      starts_on, ends_on, branch_ids, loaded_by, in_menu, active, position, created_by, updated_by
    ) values (
      p_tenant_id, btrim(p_payload ->> 'name'), nullif(btrim(coalesce(p_payload ->> 'description', '')), ''), v_kind,
      (p_payload ->> 'price_cents')::bigint,
      case when v_kind = 'combo' and v_methods is not null then (p_payload ->> 'other_price_cents')::bigint end,
      (p_payload ->> 'take')::smallint, (p_payload ->> 'bp')::integer,
      case when v_kind = 'nxm' then coalesce(p_payload ->> 'pays', 'highest') else 'highest' end,
      v_parts, v_scope, v_needs, v_methods, v_schedule,
      (p_payload ->> 'starts_on')::date, (p_payload ->> 'ends_on')::date, v_branches,
      case when v_kind = 'combo' and p_payload ->> 'loaded_by' = 'cash' then 'cash' else 'floor' end,
      coalesce((p_payload ->> 'in_menu')::boolean, false), coalesce((p_payload ->> 'active')::boolean, true),
      -- Arriba de todo: lo último que se armó es lo que se está por usar.
      (select coalesce(min(p.position), 0) - 1 from public.promos p where p.tenant_id = p_tenant_id), v_uid, v_uid
    ) returning * into v_promo;
  else
    select * into v_before
      from public.promos p
     where p.id = p_promo_id and p.tenant_id = p_tenant_id and p.archived_at is null
       for update;
    if not found then
      raise exception 'promo_not_found' using errcode = 'P0002';
    end if;
    -- Lo que cambió otra persona no se pisa; haberla prendido uno mismo no cuenta.
    if p_payload ? 'expected_updated_at' and v_before.updated_by is distinct from v_uid
       and (p_payload ->> 'expected_updated_at')::timestamptz is distinct from v_before.updated_at then
      raise exception 'stale_promo' using errcode = 'P0001';
    end if;
    -- Una promo no cambia de clase: las mesas que la tienen la siguen usando. Para otra clase se arma otra.
    if v_kind <> v_before.kind then
      raise exception 'promo_invalid' using errcode = '22023';
    end if;
    update public.promos p
       set name = btrim(p_payload ->> 'name'),
           description = nullif(btrim(coalesce(p_payload ->> 'description', '')), ''),
           kind = v_kind,
           price_cents = (p_payload ->> 'price_cents')::bigint,
           other_price_cents = case when v_kind = 'combo' and v_methods is not null
                                    then (p_payload ->> 'other_price_cents')::bigint end,
           take = (p_payload ->> 'take')::smallint, bp = (p_payload ->> 'bp')::integer,
           pays = case when v_kind = 'nxm' then coalesce(p_payload ->> 'pays', 'highest') else 'highest' end,
           parts = v_parts, scope = v_scope, needs = v_needs, methods = v_methods, schedule = v_schedule,
           starts_on = (p_payload ->> 'starts_on')::date, ends_on = (p_payload ->> 'ends_on')::date,
           branch_ids = v_branches,
           loaded_by = case when v_kind = 'combo' and p_payload ->> 'loaded_by' = 'cash' then 'cash' else 'floor' end,
           in_menu = coalesce((p_payload ->> 'in_menu')::boolean, false),
           active = coalesce((p_payload ->> 'active')::boolean, p.active),
           updated_by = v_uid
     where p.id = p_promo_id
    returning * into v_promo;
  end if;

  insert into public.audit_log (tenant_id, user_id, action, entity, entity_id, payload)
  values (p_tenant_id, v_uid, case when p_promo_id is null then 'promo.created' else 'promo.updated' end, 'promo', v_promo.id,
          jsonb_build_object('name', v_promo.name, 'after', private.promo_json(v_promo),
                             'before', case when p_promo_id is not null then private.promo_json(v_before) end));
  perform private.promos_poke(p_tenant_id);
  return to_jsonb(v_promo);
exception
  when check_violation or not_null_violation or invalid_text_representation or numeric_value_out_of_range
       or invalid_datetime_format or datetime_field_overflow then
    raise exception 'promo_invalid' using errcode = '22023';
end;
$$;

create function public.set_promo_active(p_tenant_id uuid, p_promo_id uuid, p_on boolean)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_promo public.promos%rowtype;
begin
  if v_uid is null or not public.user_can(p_tenant_id, 'promos') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  update public.promos p
     set active = coalesce(p_on, true), updated_by = v_uid
   where p.id = p_promo_id and p.tenant_id = p_tenant_id and p.archived_at is null
  returning * into v_promo;
  if not found then
    raise exception 'promo_not_found' using errcode = 'P0002';
  end if;
  insert into public.audit_log (tenant_id, user_id, action, entity, entity_id, payload)
  values (p_tenant_id, v_uid, case when v_promo.active then 'promo.on' else 'promo.off' end, 'promo', v_promo.id,
          jsonb_build_object('name', v_promo.name));
  perform private.promos_poke(p_tenant_id);
  return to_jsonb(v_promo);
end;
$$;

-- Borrar (y deshacer): la promo deja de verse, pero las mesas que la usaron la siguen teniendo.
create function public.archive_promo(p_tenant_id uuid, p_promo_id uuid, p_back boolean default false)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_promo public.promos%rowtype;
begin
  if v_uid is null or not public.user_can(p_tenant_id, 'promos') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  update public.promos p
     set archived_at = case when coalesce(p_back, false) then null else now() end, updated_by = v_uid
   where p.id = p_promo_id and p.tenant_id = p_tenant_id
  returning * into v_promo;
  if not found then
    raise exception 'promo_not_found' using errcode = 'P0002';
  end if;
  insert into public.audit_log (tenant_id, user_id, action, entity, entity_id, payload)
  values (p_tenant_id, v_uid, case when v_promo.archived_at is null then 'promo.restored' else 'promo.deleted' end, 'promo',
          v_promo.id, jsonb_build_object('name', v_promo.name));
  perform private.promos_poke(p_tenant_id);
  return to_jsonb(v_promo);
end;
$$;

create function public.order_promos(p_tenant_id uuid, p_ids uuid[])
returns void
language plpgsql
security definer
set search_path to ''
as $$
begin
  if (select auth.uid()) is null or not public.user_can(p_tenant_id, 'promos') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  update public.promos p
     set position = x.at
    from unnest(p_ids) with ordinality as x(id, at)
   where p.id = x.id and p.tenant_id = p_tenant_id and p.position is distinct from x.at;
  perform private.promos_poke(p_tenant_id);
end;
$$;

-- Cómo viene cada promo: en cuántas mesas, cuántas, cuánta plata y cuánto se dejó de cobrar. Sin las mesas de práctica.
create function public.promos_stats(p_tenant_id uuid, p_from date, p_to date, p_branch_id uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path to ''
as $$
begin
  if (select auth.uid()) is null or not public.user_can(p_tenant_id, 'promos') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 366 then
    raise exception 'range_invalid' using errcode = '22023';
  end if;
  return (
    with tables as (
      select s.id, s.status
        from public.table_sessions s
       where s.tenant_id = p_tenant_id and not s.is_practice and s.status in ('open', 'paid')
         and s.service_day between p_from and p_to
         and (p_branch_id is null or s.branch_id = p_branch_id)
    ), combos as (
      -- Cada vez que se cargó una promo con precio propio: cuántas, cuánto suman sus renglones y sus vueltas.
      -- (A la que le dieron de baja una parte ya no es la promo: quedó a precio de carta.)
      select ti.promo_id, s.id as session_id, ti.promo_use, max(ti.quantity) filter (where not ti.promo_refill) as units,
             sum(ti.line_total_cents) as cents,
             coalesce(sum(ti.quantity) filter (where ti.promo_refill and ti.cancelled_at is null), 0) as refills
        from tables s
        join public.tickets t on t.session_id = s.id
        join public.ticket_items ti on ti.ticket_id = t.id and ti.promo_use is not null
       group by 1, 2, 3
      having bool_and(ti.cancelled_at is null) filter (where not ti.promo_refill)
    ), offs as materialized (
      select d.promo_id, d.session_id, d.promo_rule ->> 'kind' as kind,
             private.pos_item_discount_cents(d) as off_cents,
             private.pos_discount_rule_cents(d) as rule_cents,
             private.pos_items_cents(d.session_id, d.item_ids) as gross_cents
        from tables s
        join public.pos_discounts d on d.session_id = s.id and d.status = 'active' and d.promo_rule is not null
    ), per as (
      select promo_id, session_id, units, cents, refills, 0::bigint as off_cents, 0::bigint as lost_cents from combos
      union all
      -- Lo que no es con precio propio suma también lo que se vendió; en los combos eso ya está arriba.
      select promo_id, session_id, 0, case when kind = 'combo' then 0 else gross_cents end, 0, off_cents,
             greatest(rule_cents - off_cents, 0)
        from offs where rule_cents > 0
    )
    select coalesce(jsonb_agg(jsonb_build_object(
      'promo_id', x.promo_id, 'tables', x.tables, 'units', x.units, 'refills', x.refills,
      'sold_cents', x.cents - x.off_cents, 'off_cents', x.off_cents, 'lost_cents', x.lost_cents
    )), '[]'::jsonb)
    from (
      select promo_id, count(distinct session_id) as tables, sum(units) as units, sum(refills) as refills,
             sum(cents) as cents, sum(off_cents) as off_cents, sum(lost_cents) as lost_cents
        from per
       where promo_id is not null
       group by promo_id
    ) x
  );
end;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 12. Quién puede llamar qué
-- ─────────────────────────────────────────────────────────────────────────────

revoke all on function
  private.promo_minute(text), private.promo_open_at(jsonb, date, date, timestamptz, text),
  private.promo_scope_items(uuid, jsonb), private.promo_rule(public.promos), private.pos_running_promos(uuid, uuid),
  private.pos_promo_rule_cents(uuid, uuid[], jsonb), private.pos_discount_rule_cents(public.pos_discounts),
  private.pos_promo_lost_cents(uuid, uuid), private.pos_item_discount_cents(public.pos_discounts),
  private.pos_refresh_promos(uuid), private.pos_break_promo(uuid), private.pos_peso(numeric, numeric), private.pos_promo_loss(uuid, text, bigint, uuid[], boolean),
  private.pos_order_item(public.table_sessions, date, jsonb),
  private.pos_order_promo(public.table_sessions, uuid, date, jsonb),
  private.pos_order_refill(public.table_sessions, uuid, date, jsonb), private.pos_merge_promos(uuid),
  private.promo_json(public.promos), private.clean_promo_scope(uuid, jsonb), private.promos_poke(uuid)
  from public, anon, authenticated;

revoke all on function
  public.pos_charge(uuid, text, bigint, bigint, text, bigint, bigint, boolean, text, uuid[], text, uuid, boolean),
  public.pos_restore_promo(uuid), public.pos_void_promo(uuid, uuid, text), public.save_promo(uuid, uuid, jsonb),
  public.set_promo_active(uuid, uuid, boolean), public.archive_promo(uuid, uuid, boolean),
  public.order_promos(uuid, uuid[]), public.promos_stats(uuid, date, date, uuid)
  from public, anon;
grant execute on function
  public.pos_charge(uuid, text, bigint, bigint, text, bigint, bigint, boolean, text, uuid[], text, uuid, boolean),
  public.pos_restore_promo(uuid), public.pos_void_promo(uuid, uuid, text), public.save_promo(uuid, uuid, jsonb),
  public.set_promo_active(uuid, uuid, boolean), public.archive_promo(uuid, uuid, boolean),
  public.order_promos(uuid, uuid[]), public.promos_stats(uuid, date, date, uuid)
  to authenticated, service_role;
