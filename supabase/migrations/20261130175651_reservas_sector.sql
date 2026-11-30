-- ============================================================
-- Reservas · el sector del plano (30/11/2026)
-- ============================================================
-- Pedido de Nacho: «que en la sección de reservas que cargan las reservistas aparezca para seleccionar los
-- sectores del Cerro; en Alta Córdoba podés seleccionar abajo o arriba, acá en el Cerro no se puede. Esto
-- debe estar todo conectado: los sectores del Cerro son los que están cargados».
--
-- Qué trae:
--   1. `salon_reservations.area_id`: el sector del plano donde se sienta la reserva (Terraza, Patio, Cava…).
--      Los sectores son los del plano de la sucursal (`floor_plan_areas`): no hay una lista aparte que se
--      desactualice. Una sola relación con `floor_plan_areas`, compuesta con la sucursal: la base garantiza
--      que el sector sea de la sucursal de la reserva. Borrar un sector del plano deja sus reservas sin
--      sector («Sin ubicar»): se vacía la columna del sector, nunca la de la sucursal.
--   2. `floor_plan_areas.reservable`: si el sector se ofrece al reservar. Nacen todos que sí; se cambia desde
--      los ajustes del sector, en el plano.
--   3. El mapa del salón (`pos_floor_snapshot`) SUMA el sector de cada reserva del día: al abrir una mesa, la
--      app ofrece primero las reservas de ese sector. Se le suma una clave al JSON (una app que no la conoce
--      sigue andando igual).
--
-- Las plantas de Alta Córdoba (`zone`) no cambian. Todo aditivo: dos columnas nuevas sin reescribir filas
-- (una sin default, la otra con un default constante), una clave única sobre una tabla chica, una FK que
-- valida en el acto (todas las filas vienen sin sector) y un parche de un renglón a una lectura. No agrega
-- una segunda relación entre dos tablas que ya se embeben (salon_reservations ↔ floor_plan_areas no tenían
-- ninguna) ni una tabla puente.

set local lock_timeout = '5s';

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. El sector de la reserva
-- ─────────────────────────────────────────────────────────────────────────────
-- La FK compuesta necesita una clave única con la sucursal (el id solo ya es único: esto no cambia nada).
alter table public.floor_plan_areas
  add constraint floor_plan_areas_id_branch_key unique (id, branch_id);

alter table public.salon_reservations add column area_id uuid;

-- Con el sector vacío no se chequea nada (MATCH SIMPLE): las reservas de Alta Córdoba y las que no lo eligieron.
alter table public.salon_reservations
  add constraint salon_reservations_area_fkey
  foreign key (area_id, branch_id) references public.floor_plan_areas (id, branch_id)
  on delete set null (area_id);

-- Para borrar un sector sin recorrer todas las reservas, y para filtrar por sector.
create index salon_reservations_area_idx
  on public.salon_reservations (area_id)
  where area_id is not null;

comment on column public.salon_reservations.area_id is
  'El sector del plano donde se sienta la reserva (floor_plan_areas de su sucursal): Terraza, Patio, Cava… Lo usan las sucursales sin plantas (el Cerro); Alta Córdoba sigue con zone (Planta Alta / Planta Baja). Vacío = sin ubicar. Si se borra el sector, queda vacío.';

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. ¿Se reserva en este sector?
-- ─────────────────────────────────────────────────────────────────────────────
alter table public.floor_plan_areas add column reservable boolean not null default true;

comment on column public.floor_plan_areas.reservable is
  'Si el sector se ofrece al cargar una reserva (en una sucursal sin plantas). Se cambia en los ajustes del sector, en el plano. Apagarlo no les saca el sector a las reservas que ya lo tienen.';

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. El mapa del salón: el sector de cada reserva del día
-- ─────────────────────────────────────────────────────────────────────────────
-- Reemplaza un fragmento de una función, que tiene que aparecer exactamente una vez (el mismo método de
-- `pos_estaciones_mozos_avisos`): si la función cambió y el fragmento no está, la migración no se aplica.
create function pg_temp.reservas_sector_patch(p_fn regprocedure, p_old text, p_new text)
returns void
language plpgsql
as $$
declare
  v_def text := pg_get_functiondef(p_fn);
  v_hits integer := (length(v_def) - length(replace(v_def, p_old, ''))) / length(p_old);
begin
  if v_hits <> 1 then
    raise exception 'reservas_sector_patch: el fragmento aparece % veces en % (tenía que ser una)', v_hits, p_fn;
  end if;
  execute replace(v_def, p_old, p_new);
end;
$$;

select pg_temp.reservas_sector_patch(
  'public.pos_floor_snapshot(uuid)'::regprocedure,
  $old$'table_label', r.table_label, 'deposit_cents', r.deposit_cents, 'kind', r.kind,$old$,
  $new$'table_label', r.table_label, 'area_id', r.area_id, 'deposit_cents', r.deposit_cents, 'kind', r.kind,$new$
);
