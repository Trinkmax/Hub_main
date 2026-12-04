-- ═════════════════════════════════════════════════════════════════════════════
-- Las páginas venden, y Meta se entera de cada compra
-- (reunión con Nacho Badra, 02/12/2026)
-- ═════════════════════════════════════════════════════════════════════════════
-- Lo que se habló:
--   · «¿Se puede hacer que en cada una de estas páginas salga el botón de comprar y que compre directo? […] reservar por
--     WhatsApp o pagalo directamente, las dos opciones», y «después tiene que reconocer que compró».
--   · «Instalarle el píxel de Meta a las páginas […] un evento de conversión: que entre, ponga comprar y efectivamente
--     compre, y yo poder ver cuánto me cuesta la compra.»
--
-- Cómo queda:
--   · Una página se enlaza con lo que vende (`landing_pages.experience_id`) y puede mostrar sola una barra con «Comprar» y
--     «Reservar por WhatsApp» (`buy_bar`). Sin enlazar, la página se sirve como siempre.
--   · Cada compra guarda desde qué página vino (`ticket_orders.landing_page_id`).
--   · El píxel es del bar (`ticketing_settings.meta_pixel_id`). La compra se le avisa a Meta dos veces, desde el navegador
--     y desde el servidor (API de conversiones), con el mismo id: Meta cuenta una. Desde el servidor es lo que hace que no
--     se pierda quien paga y cierra Mercado Pago sin volver, ni quien paga por transferencia.
--   · A Meta va lo mismo que ya ve el píxel (navegador, IP y sus dos cookies). Ni el nombre ni el teléfono de nadie.
--
-- Solo agrega columnas. No cambia ninguna fila.

-- Si en ese momento alguien está comprando, espera medio segundo y cede esta: se vuelve a correr. La base tarda un segundo en
-- resolver una traba, así que nunca le corta la operación a nadie.
set local lock_timeout = '500ms';

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. Qué vende cada página
-- ─────────────────────────────────────────────────────────────────────────────

alter table public.landing_pages
  add column experience_id uuid,
  add column buy_bar text not null default 'off'
    constraint landing_pages_buy_bar_check check (buy_bar in ('off', 'buy', 'buy_whatsapp')),
  add column meta_pixel boolean not null default true,
  add constraint landing_pages_experience_same_tenant
    foreign key (experience_id, tenant_id)
    references public.event_experiences (id, tenant_id)
    on delete set null (experience_id);

create index landing_pages_experience_idx
  on public.landing_pages (experience_id)
  where experience_id is not null;

comment on column public.landing_pages.experience_id is
  'Lo que se compra desde esta página (event_experiences). Con esto la página tiene su link de compra, y sus ventas se cuentan.';
comment on column public.landing_pages.buy_bar is
  'La barra que se le agrega sola abajo: off = ninguna · buy = «Comprar» · buy_whatsapp = «Comprar» y «Reservar por WhatsApp».';
comment on column public.landing_pages.meta_pixel is
  'Esta página se mide con el píxel de Meta del bar (si lo cargó). Se apaga en las internas: manuales, fichas, propuestas.';

-- Las columnas nuevas son parte de editar la página: «Editada hace…» las cuenta (el contador de visitas sigue afuera).
create or replace trigger landing_pages_updated_at
  before update on public.landing_pages
  for each row
  when (
    old.html is distinct from new.html
    or old.title is distinct from new.title
    or old.slug is distinct from new.slug
    or old.published is distinct from new.published
    or old.indexable is distinct from new.indexable
    or old.experience_id is distinct from new.experience_id
    or old.buy_bar is distinct from new.buy_bar
    or old.meta_pixel is distinct from new.meta_pixel
  )
  execute function public.set_updated_at();

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. De dónde vino cada compra, y lo que hace falta para avisarle a Meta
-- ─────────────────────────────────────────────────────────────────────────────

alter table public.ticket_orders
  add column landing_page_id uuid,
  add column source_url text constraint ticket_orders_source_url_check check (char_length(source_url) <= 600),
  add column client_user_agent text
    constraint ticket_orders_user_agent_check check (char_length(client_user_agent) <= 400),
  add column meta_fbp text constraint ticket_orders_fbp_check check (char_length(meta_fbp) <= 200),
  add column meta_fbc text constraint ticket_orders_fbc_check check (char_length(meta_fbc) <= 600),
  add column meta_purchase_at timestamptz,
  add constraint ticket_orders_landing_same_tenant
    foreign key (landing_page_id, tenant_id)
    references public.landing_pages (id, tenant_id)
    on delete set null (landing_page_id);

create index ticket_orders_landing_idx
  on public.ticket_orders (tenant_id, landing_page_id)
  where landing_page_id is not null;

comment on column public.ticket_orders.landing_page_id is
  'Desde qué página de marketing llegó a comprar (?desde= del link). null = por la cartelera o por un link suelto.';
comment on column public.ticket_orders.meta_fbp is 'Cookie _fbp del píxel al comprar. Solo con píxel cargado.';
comment on column public.ticket_orders.meta_fbc is
  'Cookie _fbc del píxel (el clic del anuncio) al comprar. Solo con píxel cargado.';
comment on column public.ticket_orders.meta_purchase_at is
  'Cuándo aceptó Meta la compra por la API de conversiones. null = no se mandó (sin token) o todavía no salió.';

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. El píxel del bar
-- ─────────────────────────────────────────────────────────────────────────────
-- El token de la API de conversiones va cifrado, igual que el de Mercado Pago: lo escribe y lo lee solo el servidor. El
-- dueño ve el resto (qué píxel es, si el token está puesto y si anda).

alter table public.ticketing_settings
  add column meta_pixel_id text
    constraint ticketing_settings_pixel_check check (meta_pixel_id ~ '^[0-9]{10,20}$'),
  add column meta_capi_token_enc text,
  add column meta_capi_connected_at timestamptz,
  add column meta_capi_ok_at timestamptz,
  add column meta_capi_error text
    constraint ticketing_settings_capi_error_check check (char_length(meta_capi_error) <= 300),
  add constraint ticketing_settings_capi_complete
    check ((meta_capi_token_enc is null) = (meta_capi_connected_at is null)),
  add constraint ticketing_settings_capi_needs_pixel
    check (meta_capi_token_enc is null or meta_pixel_id is not null);

comment on column public.ticketing_settings.meta_pixel_id is
  'Píxel (conjunto de datos) de Meta del bar: se carga en la cartelera, en la compra y en las páginas de marketing. Es público.';
comment on column public.ticketing_settings.meta_capi_token_enc is
  'Token de la API de conversiones, cifrado. Solo el servidor.';
comment on column public.ticketing_settings.meta_capi_ok_at is 'La última vez que Meta aceptó un aviso del servidor.';
comment on column public.ticketing_settings.meta_capi_error is
  'Por qué Meta rechazó el último aviso (para el dueño). Se borra cuando vuelve a aceptar.';

grant select (meta_pixel_id, meta_capi_connected_at, meta_capi_ok_at, meta_capi_error)
  on public.ticketing_settings to authenticated;
