-- ═════════════════════════════════════════════════════════════════════════════
-- El menú de cada comensal en las reservas de Navidad y Año Nuevo (pedido de Nacho, 14/12/2026)
-- ═════════════════════════════════════════════════════════════════════════════
-- «Para Navidad y Año Nuevo vamos a tener menús que incluyen entrada y plato principal. Postre y mesa dulce son iguales
-- para todos. Cuando se toma la reserva, que pida el menú que va a consumir cada comensal: uno puede elegir la entrada
-- de un menú y el principal de otro.» Y un socio, por audio: «elegís el menú de Navidad, ponés 5 y tenés que elegir 5
-- entradas, 5 platos principales… así queda todo ahí y podés sacar el total».
--
-- Cómo queda (docs/reservas.md › «El menú de cada comensal»; la lógica en `lib/salon/event-menu.ts`):
--   · `scheduled_event_templates.menu`: el menú a elegir del FORMATO («Cena de Navidad» vale para sus fechas de las dos
--     sucursales). Los pasos que se eligen (Entrada, Principal), cada uno con sus platos, y lo que va para todos
--     (Postre, Mesa dulce). Null = el formato no tiene menú a elegir (todos los de hoy).
--   · `salon_reservations.menu_choices`: cuántos de cada plato por paso para esa reserva («3 Vitel toné, 2 Pincho de
--     tofu; 2 Arrollado, 1 Bife, 2 Zucchini»), con el nombre del paso y del plato de cuando se guardó. Null = sin elegir.
--     Lo valida la Server Action contra el menú del evento: acá solo se acota la forma y el tamaño.
--   · `pos_session_detail` devuelve `menu_choices` con la reserva, para que la mesa del punto de venta diga qué come.
--
-- Todo aditivo: dos columnas que nacen vacías (sin reescribir la tabla) y un fragmento más en una función. Sin políticas
-- ni GRANTs nuevos: las de las dos tablas ya cubren las columnas (las escribe quien edita formatos y quien carga
-- reservas). Reversa: sacar las dos columnas y volver a aplicar `pos_session_detail` sin `'menu_choices'`.

-- Con el salón abierto: si algo tiene tomada la tabla, se corta y se reintenta, en lugar de dejar a todos esperando.
set local lock_timeout = '4s';

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. El menú del formato
-- ─────────────────────────────────────────────────────────────────────────────
alter table public.scheduled_event_templates
  add column menu jsonb
    constraint scheduled_event_templates_menu_check
      check (menu is null or (jsonb_typeof(menu) = 'object' and pg_column_size(menu) <= 32768));

comment on column public.scheduled_event_templates.menu is
  'Menú a elegir del formato (Navidad, Año Nuevo): {courses: [{id, name, options: [{id, name, detail}]}], included: [{id, name, detail}]}. Cada comensal elige un plato de cada paso; lo de included va para todos. Null = no tiene. Ver lib/salon/event-menu.ts.';

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. Lo que eligió cada reserva
-- ─────────────────────────────────────────────────────────────────────────────
alter table public.salon_reservations
  add column menu_choices jsonb
    constraint salon_reservations_menu_choices_check
      check (
        menu_choices is null
        or (
          jsonb_typeof(menu_choices) = 'array'
          and jsonb_array_length(menu_choices) between 1 and 32
          and pg_column_size(menu_choices) <= 8192
        )
      );

comment on column public.salon_reservations.menu_choices is
  'Qué come la mesa, paso por paso: [{course_id, option_id, qty, course, dish}] (los nombres, de cuando se guardó). Null = sin elegir. Lo valida la Server Action contra el menú del formato del evento.';

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. La mesa del punto de venta lee qué come cada uno
-- ─────────────────────────────────────────────────────────────────────────────
-- Reemplaza un fragmento de la función, que tiene que aparecer exactamente una vez (el método de
-- `cine_precio_en_la_reserva`, sin ayudante en pg_temp: CI aplica todas las migraciones en una misma sesión).
do $patch$
declare
  v_fn regprocedure := 'public.pos_session_detail(uuid)'::regprocedure;
  v_def text := pg_get_functiondef(v_fn);
  v_old text := $old$'guest_price_cents', r.guest_price_cents,$old$;
  v_new text := $new$'guest_price_cents', r.guest_price_cents, 'menu_choices', r.menu_choices,$new$;
  v_hits integer := (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old);
begin
  if v_hits <> 1 then
    raise exception 'reservas_menu_a_elegir: el fragmento aparece % veces en % (tenía que ser una)', v_hits, v_fn;
  end if;
  execute replace(v_def, v_old, v_new);
end;
$patch$;
