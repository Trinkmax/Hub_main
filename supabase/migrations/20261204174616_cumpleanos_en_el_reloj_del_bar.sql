-- ═════════════════════════════════════════════════════════════════════════════
-- Automatizaciones de cumpleaños: en el reloj del bar
-- (reunión con Nacho Badra, 02/12/2026)
-- ═════════════════════════════════════════════════════════════════════════════
-- Lo que se habló: «toda la gente que se registra, que se le mande un mensaje un mes antes de su cumple».
--
-- La automatización ya sabía disparar días antes (`offset_days`), pero contaba los días con la hora de Londres: a las 21
-- de Córdoba ya era «mañana», y el saludo salía un día antes y de noche. Ahora el día es el del bar. (A qué hora sale lo
-- decide la app: `lib/flows/triggers.ts`.)
--
-- De paso: quien nació un 29 de febrero lo recibe el 28 en los años que no tienen 29.

create or replace function public.customers_for_birthday_flow(p_flow_id uuid)
returns table (customer_id uuid)
language sql
security definer
set search_path to 'public'
as $function$
  with target as (
    select f.tenant_id,
           ((now() at time zone coalesce(t.timezone, 'America/Argentina/Cordoba'))::date
             - coalesce((f.trigger_config->>'offset_days')::int, 0)) as d
      from public.flows f
      join public.tenants t on t.id = f.tenant_id
     where f.id = p_flow_id
  )
  select c.id
    from public.customers c
    join target t on t.tenant_id = c.tenant_id
   where c.deleted_at is null
     and c.opt_in_marketing = true
     and c.birthdate is not null
     and (
       to_char(c.birthdate, 'MM-DD') = to_char(t.d, 'MM-DD')
       or (
         to_char(c.birthdate, 'MM-DD') = '02-29'
         and to_char(t.d, 'MM-DD') = '02-28'
         -- Sin 29 este año: el día siguiente al 28 ya es marzo.
         and extract(month from t.d + 1) = 3
       )
     )
     and not public.flow_already_enrolled(p_flow_id, c.id);
$function$;
