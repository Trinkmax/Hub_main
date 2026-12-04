-- ═════════════════════════════════════════════════════════════════════════════
-- La cartelera: el orden lo pone el bar, y un evento se puede vender sin estar en ella
-- (reunión con Nacho Badra, 02/12/2026)
-- ═════════════════════════════════════════════════════════════════════════════
-- Lo que se habló:
--   · «Necesito poder mover las pelis […] que yo lo vaya moviendo a mi criterio, cuál sale más arriba y cuál no», con el
--     mismo gesto de arrastrar que la Carta.
--   · Que en las páginas de marketing (Noche Coreana, Tapeo y Malbec…) haya un botón de comprar «igual que acá». Esos
--     eventos se venden con la misma venta online, pero no son cine: no van en la cartelera.
--
-- Solo agrega: una columna, una función y la condición de un disparador. No cambia ninguna fila.

-- Si en ese momento alguien está comprando o cargando una reserva, espera medio segundo y cede esta: se vuelve a correr. La base
-- tarda un segundo en resolver una traba, así que nunca le corta la operación a nadie.
set local lock_timeout = '500ms';

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. Se vende, pero no está en la cartelera
-- ─────────────────────────────────────────────────────────────────────────────

alter table public.event_experiences
  add column listed boolean not null default true;

comment on column public.event_experiences.listed is
  'Aparece en la cartelera (/entradas/<bar>). En false se vende igual, pero solo con su link: los eventos que tienen su propia página de marketing.';

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. Ordenar arrastrando
-- ─────────────────────────────────────────────────────────────────────────────
-- Con la sesión de quien ordena: la política `event_experiences_owner_all` decide quién puede (el dueño). Una sola
-- sentencia, así dos personas ordenando a la vez no dejan la cartelera mezclada.

create function public.ticketing_reorder_experiences(p_tenant_id uuid, p_ordered_ids uuid[])
returns integer
language sql
security invoker
set search_path to ''
as $$
  with places as (
    select x.id, x.place::integer as place
      from unnest(p_ordered_ids) with ordinality as x(id, place)
  ), moved as (
    update public.event_experiences e
       set sort_order = p.place
      from places p
     where e.id = p.id
       and e.tenant_id = p_tenant_id
       and e.sort_order is distinct from p.place
    returning 1
  )
  select count(*)::integer from moved
$$;

comment on function public.ticketing_reorder_experiences(uuid, uuid[]) is
  'Guarda el orden de la cartelera: la primera de la lista sale arriba de todo. Corre con la sesión de quien ordena (RLS del dueño).';

revoke all on function public.ticketing_reorder_experiences(uuid, uuid[]) from public, anon;
grant execute on function public.ticketing_reorder_experiences(uuid, uuid[]) to authenticated;

-- Mover una película no es editarla: «la última que se tocó» es de donde una nueva copia precios y condiciones.
create or replace trigger event_experiences_updated_at
  before update on public.event_experiences
  for each row
  when (new.sort_order is not distinct from old.sort_order)
  execute function public.set_updated_at();
