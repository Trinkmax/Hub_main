-- «Avisar cuántos quedan» por función (30/11/2026).
--
-- Pedido de Nacho Badra (audio del 30/11): «capaz que me quedan 11 personas para Chihiro […] para
-- que la gente se apure». La cartelera avisa «Últimos N» sola recién con 10 lugares o menos (el
-- 20 % del cupo, con techo de 10). Con este interruptor, prendido en una función, la cartelera dice
-- cuántos quedan desde antes: «Quedan 11», con el número REAL, que baja solo con cada venta. Un
-- número escrito a mano (decir 2 cuando quedan 11) no se hizo: es publicidad engañosa.
--
-- Se prende y se apaga desde Ventas online › Funciones y cupos (dueño y anfitriona, con la policy
-- `sev_staff_write` y el GRANT de UPDATE de la tabla que ya existen). Aditiva: arranca en false
-- para todas, así que hasta que alguien lo prenda la cartelera sigue igual.

alter table public.scheduled_events
  add column if not exists online_show_left boolean not null default false;

comment on column public.scheduled_events.online_show_left is
  'Ventas online › Funciones y cupos › «Avisar»: la cartelera dice cuántos lugares quedan (el número real: «Quedan 11») aunque no sean los últimos 10. Apagado, lo avisa sola con 10 o menos.';
