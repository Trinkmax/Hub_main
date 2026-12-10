-- Una rebaja (2x1, porcentaje, precio especial) que NO se aplica sola: la carga quien atiende desde Promociones (HUB,
-- 09/12/2026). Audio de un socio: «es distinta la dinámica para cargar una promoción de 2x1: al que tiene reserva se lo sienta
-- en la mesa y automáticamente ya le aplica el descuento, y al que entra de la calle porque vio el cartel hay que comandarlo
-- manualmente, entonces la información que le mostramos a cocina es distinta. Lo que tenemos que hacer es que no le aplique el
-- descuento automáticamente, que se lo comandemos desde el salón: le comandamos dos hamburguesas desde Promociones, le va a
-- figurar dos hamburguesas y se le va a aplicar el descuento».
--
-- El martes 08/12 el 2x1 de hamburguesas se puso solo en 12 mesas del Cerro y el encargado sacó 7 a mano.
--
-- Cómo queda: `promos.manual`. Una rebaja manual no corre sobre lo pedido suelto (`pos_running_promos` no la anota en los
-- renglones); se carga como un combo (`pos_send_order` con `{ promo_id, quantity, picks }`), con una sola parte: lo que abarca,
-- de a tantas como pide la regla (dos en un 2x1). Cada cosa va a su precio de carta con la promo en el renglón (`promo_id` y
-- `promo_use`, como un combo; `ticket_items_promo_chk` no deja anotarle además `promo_ids`), y la rebaja la pone
-- `pos_refresh_promos` con su regla, solo sobre lo que entró por la promo y mientras no le den de baja una parte. La cuenta,
-- el cobro con otro medio, el papel y los informes son los de cualquier rebaja.

set local lock_timeout = '4s';

create function pg_temp.carga_patch(p_fn regprocedure, p_from text, p_to text)
returns void
language plpgsql
as $$
declare
  v_def text := pg_get_functiondef(p_fn);
begin
  if (length(v_def) - length(replace(v_def, p_from, ''))) <> length(p_from) then
    raise exception 'carga_patch: % no está una sola vez en %', p_from, p_fn;
  end if;
  execute replace(v_def, p_from, p_to);
end;
$$;

alter table public.promos add column manual boolean not null default false;

comment on column public.promos.manual is
  'Una rebaja (nxm, percent, price) que no se aplica sola: la carga quien atiende desde Promociones y vale solo para lo que entró por ahí. En un combo, siempre false.';

-- La promo como la leen la comanda, la cuenta y la auditoría.
select pg_temp.carga_patch(
  'private.promo_json(public.promos)',
  $from$'active', p_promo.active, 'position', p_promo.position)$from$,
  $to$'active', p_promo.active, 'position', p_promo.position, 'manual', p_promo.manual)$to$
);

-- Lo que se anota en cada renglón pedido suelto: las rebajas que corren y se aplican solas.
select pg_temp.carga_patch(
  'private.pos_running_promos(uuid, uuid)',
  $from$where p.tenant_id = p_tenant_id and p.kind <> 'combo' and p.active$from$,
  $to$where p.tenant_id = p_tenant_id and p.kind <> 'combo' and not p.manual and p.active$to$
);

-- Cargar una promo desde Promociones: un combo, o una rebaja manual.
select pg_temp.carga_patch(
  'private.pos_order_promo(public.table_sessions, uuid, date, jsonb)',
  $from$  v_part jsonb;
$from$,
  $to$  v_part jsonb;
  v_parts jsonb;
$to$
);
select pg_temp.carga_patch(
  'private.pos_order_promo(public.table_sessions, uuid, date, jsonb)',
  $from$where p.id = (p_entry ->> 'promo_id')::uuid and p.tenant_id = p_session.tenant_id and p.kind = 'combo';$from$,
  $to$where p.id = (p_entry ->> 'promo_id')::uuid and p.tenant_id = p_session.tenant_id
     and (p.kind = 'combo' or p.manual);$to$
);
select pg_temp.carga_patch(
  'private.pos_order_promo(public.table_sessions, uuid, date, jsonb)',
  $from$  for v_index in 0..jsonb_array_length(v_promo.parts) - 1 loop
    v_part := v_promo.parts -> v_index;$from$,
  $to$  -- Una rebaja manual tiene una sola parte: lo que abarca, de a tantas como pide la regla (dos en un 2x1, una en un precio
  -- especial o un porcentaje).
  v_parts := case
    when v_promo.kind = 'combo' then v_promo.parts
    else jsonb_build_array(jsonb_build_object(
      'label', v_promo.name, 'scope', v_promo.scope,
      'qty', case when v_promo.kind = 'nxm' then greatest(coalesce(v_promo.take, 2), 1) else 1 end))
  end;
  for v_index in 0..jsonb_array_length(v_parts) - 1 loop
    v_part := v_parts -> v_index;$to$
);
select pg_temp.carga_patch(
  'private.pos_order_promo(public.table_sessions, uuid, date, jsonb)',
  $from$  v_regular := case
    when v_promo.methods is null then v_promo.price_cents$from$,
  $to$  -- Una rebaja manual: cada cosa a su precio de carta, con la promo en el renglón. La rebaja la pone
  -- private.pos_refresh_promos con su regla, y solo sobre lo que entró por acá.
  if v_promo.kind <> 'combo' then
    for i in 0..n - 1 loop
      v_item := v_picks -> i;
      v_share := (v_item ->> 'list_cents')::bigint + (v_item ->> 'delta_cents')::bigint;
      insert into public.ticket_items (
        ticket_id, menu_item_id, quantity, unit_price_cents, line_total_cents, notes, station_id, modifiers,
        promo_id, promo_use, promo_part, list_price_cents, created_at
      ) values (
        p_ticket_id, (v_item ->> 'id')::uuid, v_qty, v_share, v_share * v_qty, v_item ->> 'notes',
        (v_item ->> 'station_id')::uuid, v_item -> 'modifiers',
        v_promo.id, v_use, 0, (v_item ->> 'list_cents')::bigint, clock_timestamp()
      );
    end loop;
    return n;
  end if;

  v_regular := case
    when v_promo.methods is null then v_promo.price_cents$to$
);

-- La rebaja de una mesa: además de lo pedido suelto con la promo anotada (`promo_ids`), lo que entró por una rebaja manual
-- (`promo_id`, desde Promociones), mientras no le hayan dado de baja una parte: como un combo partido, lo que quedó vale lo de
-- la carta y no se empareja con otra.
select pg_temp.carga_patch(
  'private.pos_refresh_promos(uuid)',
  $from$where t.session_id = p_session_id and ti.promo_ids is not null$from$,
  $to$where t.session_id = p_session_id
          and (ti.promo_ids is not null or (ti.promo_use is not null and ti.promo_id is not null))$to$
);
select pg_temp.carga_patch(
  'private.pos_refresh_promos(uuid)',
  $from$         or p.id in (
           select d.promo_id from public.pos_discounts d
$from$,
  $to$         or p.id in (
           select ti.promo_id
             from public.ticket_items ti
             join public.tickets t on t.id = ti.ticket_id
            where t.session_id = p_session_id and t.status <> 'cancelled' and ti.cancelled_at is null
              and ti.promo_use is not null and ti.promo_id is not null and not ti.promo_refill
         )
         or p.id in (
           select d.promo_id from public.pos_discounts d
$to$
);
select pg_temp.carga_patch(
  'private.pos_refresh_promos(uuid)',
  $from$         and v_promo.id = any (ti.promo_ids) and not (ti.id = any (v_taken))
$from$,
  $to$         and (v_promo.id = any (ti.promo_ids)
              or (ti.promo_id = v_promo.id and ti.promo_use is not null and not ti.promo_refill
                  and not exists (
                    select 1
                      from public.ticket_items gone
                      join public.tickets gt on gt.id = gone.ticket_id
                     where gt.session_id = p_session_id and gone.promo_use = ti.promo_use
                       and gone.cancelled_at is not null and not gone.promo_refill)))
         and not (ti.id = any (v_taken))
$to$
);

-- Guardar: `manual` solo en una rebaja. Si el pedido no la trae (una pantalla abierta con la versión anterior), no se toca.
select pg_temp.carga_patch(
  'public.save_promo(uuid, uuid, jsonb)',
  $from$      starts_on, ends_on, branch_ids, loaded_by, in_menu, active, position, created_by, updated_by
    ) values ($from$,
  $to$      starts_on, ends_on, branch_ids, loaded_by, in_menu, active, position, created_by, updated_by, manual
    ) values ($to$
);
select pg_temp.carga_patch(
  'public.save_promo(uuid, uuid, jsonb)',
  $from$      (select coalesce(min(p.position), 0) - 1 from public.promos p where p.tenant_id = p_tenant_id), v_uid, v_uid
    ) returning * into v_promo;$from$,
  $to$      (select coalesce(min(p.position), 0) - 1 from public.promos p where p.tenant_id = p_tenant_id), v_uid, v_uid,
      v_kind <> 'combo' and coalesce((p_payload ->> 'manual')::boolean, false)
    ) returning * into v_promo;$to$
);
select pg_temp.carga_patch(
  'public.save_promo(uuid, uuid, jsonb)',
  $from$           updated_by = v_uid
     where p.id = p_promo_id$from$,
  $to$           manual = v_kind <> 'combo' and coalesce((p_payload ->> 'manual')::boolean, p.manual),
           updated_by = v_uid
     where p.id = p_promo_id$to$
);

-- Los números de la lista: lo que entró por una rebaja manual se cuenta como rebaja (lo vendido y lo que bajó), no como combo.
select pg_temp.carga_patch(
  'public.promos_stats(uuid, date, date, uuid)',
  $from$        join public.ticket_items ti on ti.ticket_id = t.id and ti.promo_use is not null
       group by 1, 2, 3$from$,
  $to$        join public.ticket_items ti on ti.ticket_id = t.id and ti.promo_use is not null
       where not exists (select 1 from public.promos pr where pr.id = ti.promo_id and pr.kind <> 'combo')
       group by 1, 2, 3$to$
);
