-- El precio por persona de una reserva de cine cargada a mano (audios de un socio, 10/12/2026).
--
-- A quien ya vino a una función se le ofrece $ 10.000 menos en la próxima película, en efectivo. Al cargar la
-- reserva a mano (la anfitriona, el encargado o el mozo), quien la carga elige el precio: el de siempre ($ 45.000)
-- o el de quien vuelve ($ 35.000). Así, en la puerta y en la mesa ya se sabe cuánto se cobra.
--
-- Todo aditivo: dos columnas, una política de lectura y una línea más en lo que la mesa del punto de venta lee
-- de la reserva. Reversa: sacar las dos columnas y la política `event_experiences_reservations_select`, y volver a
-- aplicar `pos_session_detail` sin `guest_price_cents`.

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. El descuento para quien vuelve, por película (Entradas › Precios)
-- ─────────────────────────────────────────────────────────────────────────────
alter table public.event_experiences
  add column return_discount_cents bigint,
  add constraint event_experiences_return_discount_below_price
    check (return_discount_cents is null or (return_discount_cents > 0 and return_discount_cents < price_cents));

comment on column public.event_experiences.return_discount_cents is
  'Cuánto menos por persona paga quien ya vino a una función (en efectivo). Lo elige quien carga la reserva a mano; la venta online no lo ofrece. Null = no hay.';

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. El precio pactado de la reserva
-- ─────────────────────────────────────────────────────────────────────────────
alter table public.salon_reservations
  add column guest_price_cents bigint
    constraint salon_reservations_guest_price_cents_check
      check (guest_price_cents is null or (guest_price_cents >= 0 and guest_price_cents <= 100000000));

comment on column public.salon_reservations.guest_price_cents is
  'Precio por persona pactado al cargar la reserva, cuando no es el de siempre (el cine con el descuento de quien vuelve). Null = el precio de siempre.';

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. Quien carga reservas lee las películas (para ofrecer los dos precios)
-- ─────────────────────────────────────────────────────────────────────────────
-- Hasta acá solo el dueño leía `event_experiences` (`event_experiences_owner_all`). Solo lectura: escribir sigue
-- siendo del dueño. Nada de esta tabla es reservado: lo publicado ya lo ve cualquiera en la cartelera.
create policy event_experiences_reservations_select on public.event_experiences
  for select
  to authenticated
  using (tenant_id in (select public.my_tenants_with(variadic array['reservations'])));

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. La mesa del punto de venta muestra el precio pactado
-- ─────────────────────────────────────────────────────────────────────────────
-- Reemplaza un fragmento de la función, que tiene que aparecer exactamente una vez (el método de
-- `reservas_sector`, sin ayudante en pg_temp: CI aplica todas las migraciones en una misma sesión).
do $patch$
declare
  v_fn regprocedure := 'public.pos_session_detail(uuid)'::regprocedure;
  v_def text := pg_get_functiondef(v_fn);
  v_old text := $old$'cake_count', r.cake_count, 'champagne_count', r.champagne_count,$old$;
  v_new text := $new$'cake_count', r.cake_count, 'champagne_count', r.champagne_count, 'guest_price_cents', r.guest_price_cents,$new$;
  v_hits integer := (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old);
begin
  if v_hits <> 1 then
    raise exception 'cine_precio_en_la_reserva: el fragmento aparece % veces en % (tenía que ser una)', v_hits, v_fn;
  end if;
  execute replace(v_def, v_old, v_new);
end;
$patch$;
