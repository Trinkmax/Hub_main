-- Nombre en cocina (pedido de Nacho, 28/11/2026, en pleno servicio: «en cocina llegan comandas que dicen
-- CLASICAS nomás y no se especifica qué es, si papas clásicas, milanesa clásica… cosas como esta no deben
-- pasar»).
--
-- En la carta un producto se lee dentro de su rubro («Clasicas» bajo «Papas, rabas, nuggets y nachos»), pero
-- en la comanda de cocina (la pantalla y el papel) va suelto. `kitchen_name` es cómo se llama en la cocina:
-- si está cargado, la cola de cocina lo usa en lugar del nombre de la carta. La carta, el salón y la cuenta
-- siguen con el nombre de siempre.

alter table public.menu_items add column kitchen_name text;
alter table public.menu_items add constraint menu_items_kitchen_name_len
  check (kitchen_name is null or char_length(btrim(kitchen_name)) between 1 and 80);
comment on column public.menu_items.kitchen_name is
  'Cómo se llama el producto en la comanda de cocina (pantalla y papel). Vacío = el nombre de la carta.';

-- La cola de cocina usa el nombre en cocina. Se cambia solo esa expresión sobre la definición vigente, para no
-- pisar nada de lo demás; si el texto no está exactamente una vez, la migración falla en vez de adivinar.
do $$
declare
  v_def text := pg_get_functiondef('public.pos_kitchen_queue(uuid)'::regprocedure);
  v_from constant text := $t$'name', mi.name,$t$;
  v_to constant text := $t$'name', coalesce(nullif(btrim(mi.kitchen_name), ''), mi.name),$t$;
begin
  if (char_length(v_def) - char_length(replace(v_def, v_from, ''))) / char_length(v_from) <> 1 then
    raise exception 'pos_kitchen_queue: no encontré una sola vez el nombre del renglón';
  end if;
  execute replace(v_def, v_from, v_to);
end;
$$;
