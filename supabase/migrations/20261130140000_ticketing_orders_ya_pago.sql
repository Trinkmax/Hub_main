-- «Ya pagó» y «No pagó» en Ventas online (30/11/2026).
--
-- Pedido de Nacho Badra (video del 27/11/2026): en Ventas online se le juntan compras «Sin pagar»
-- con «Confirmar transferencia» de gente que después pagó en otra compra (Mercado Pago le rechazó,
-- reintentó y pasó) o de otra forma: «en vez de poner confirmar transferencia no quiero que me
-- salga más esto, entonces puedo poner "ya pagó" de otra forma y me borra esto». Sumamos «No
-- pagó», para las que nunca llegaron, así «Por confirmar» queda como una lista de cosas por hacer.
--
-- La marca la pone alguien del bar (dueño o anfitriona) desde el panel: la acción valida el rol y
-- escribe con service_role, igual que «Confirmar transferencia» (authenticated solo lee esta
-- tabla). No toca el estado de la compra ni los lugares: dice que no queda nada por confirmar. Si
-- Mercado Pago después aprueba esa compra, manda el pago y la marca no se mira. Aditiva: arranca
-- vacía en todas las compras, así que hasta que alguien toque el botón todo sigue igual.

alter table public.ticket_orders
  add column if not exists dismissed_reason text,
  add column if not exists dismissed_at timestamptz,
  add column if not exists dismissed_by uuid references auth.users(id) on delete set null;

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.ticket_orders'::regclass
       and conname = 'ticket_orders_dismissed_reason_check'
  ) then
    alter table public.ticket_orders
      add constraint ticket_orders_dismissed_reason_check
      check (dismissed_reason in ('paid_elsewhere', 'not_paid'));
  end if;
  -- El motivo y el cuándo van juntos: o hay marca entera, o no hay.
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.ticket_orders'::regclass
       and conname = 'ticket_orders_dismissed_complete'
  ) then
    alter table public.ticket_orders
      add constraint ticket_orders_dismissed_complete
      check ((dismissed_reason is null) = (dismissed_at is null));
  end if;
end
$$;

comment on column public.ticket_orders.dismissed_reason is
  'Alguien del bar la sacó de «Por confirmar» en Ventas online: paid_elsewhere = «Ya pagó» (pagó de otra forma o en otra compra), not_paid = «No pagó». Solo vale mientras la compra no esté paga.';
comment on column public.ticket_orders.dismissed_at is
  'Cuándo se marcó «Ya pagó» o «No pagó».';
comment on column public.ticket_orders.dismissed_by is
  'Quién marcó «Ya pagó» o «No pagó» (también queda en audit_log).';

-- Las compras de una misma persona: el buscador de Ventas online y «Pagó en otra compra».
create index if not exists ticket_orders_tenant_phone_idx
  on public.ticket_orders (tenant_id, guest_phone);

-- Desde el 30/11/2026 una fecha frenada se ve como agotada en la cartelera (sin migración: lo
-- traduce lib/ticketing/availability.ts). Solo se pone al día la descripción de la columna.
comment on column public.scheduled_events.online_sales_paused is
  'La venta online de esta fecha está frenada (Ventas online › Funciones y cupos): la cartelera la muestra como «Agotado» y ticketing_create_order no la vende. Las reservas cargadas a mano no cambian.';
