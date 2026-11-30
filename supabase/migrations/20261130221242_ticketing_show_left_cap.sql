-- Número X configurable en «Avisar cuántos quedan» por función (30/11/2026).
--
-- Cuando se configura que diga «¡Quedan X lugares!», se guarda `online_show_left_cap = ocupados + X`.
-- A medida que entran ventas nuevas (`ocupados` sube), `online_show_left_cap - ocupados` va restando
-- solo, y si llega al piso mínimo (2 lugares) mientras todavía queda cupo real en el salón, se
-- mantiene en ese mínimo y sigue vendiendo hasta llenar el cupo real.

alter table public.scheduled_events
  add column if not exists online_show_left_cap integer
    constraint scheduled_events_online_show_left_cap_check
      check (online_show_left_cap is null or online_show_left_cap >= 1);

comment on column public.scheduled_events.online_show_left_cap is
  'Techo virtual (ocupados_al_configurar + X) para calcular cuántos lugares muestra «Avisar» en la cartelera e ir restando a medida que se vende, sin frenar la venta real antes del cupo del salón.';
