-- =============================================================================
-- Facturación del salón con ARCA (28/11/2026)
--
-- Pedido de Nacho: «conectemos el punto de venta de ARCA con el sistema para que se pueda facturar de
-- manera automática» y que la factura salga por la comandera de la barra junto con la cuenta.
--
-- Cómo anda:
--   · Cada sucursal tiene su punto de venta de ARCA (`pos_invoicing`). Lo configura un socio.
--   · Un cobro «con factura» deja su factura en la fila (`pos_invoices`, estado `pending`) dentro de la misma
--     transacción del cobro (disparador en `pos_payments`), y la base le avisa al servidor
--     (`/api/cron/pos-invoices`, como los avisos push). El cobro nunca espera a ARCA.
--   · El servidor (service_role) pide el CAE con la saga de siempre (`acc_arca_voucher_reserve` → `update`):
--     acá se le abre a esas funciones un camino para el servidor, atado a una factura del salón.
--   · Si el cobro se anula, deja de ser «con factura» o cambia su monto, la base arma la nota de crédito (y la
--     factura nueva) sola: `private.pos_invoice_reconcile`.
--   · La factura impresa la arma el servidor (`print_doc`) y la saca el programa «HUB Impresoras» por la
--     comandera de la barra; avisa cuando salió (`pos_invoice_mark_printed`).
--
-- Los comprobantes del salón quedan en `acc_arca_vouchers` con `origin = 'pos'`: no van uno por uno a los
-- libros (entran con el cierre del día) y por eso Administración no los muestra como «para cargar».
-- =============================================================================

-- ─── 1. Quién llama a las funciones de ARCA ────────────────────────────────────

-- El servidor (la facturación del salón) llama con la clave de servicio; todo lo demás, una persona.
create or replace function private.acc_arca_is_service()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select auth.jwt()) ->> 'role', '') = 'service_role'
$$;

-- Un socio con acceso completo a Administración (como siempre) o el servidor, en un bar con Administración.
create or replace function private.acc_arca_assert_caller(p_tenant uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if private.acc_arca_is_service() then
    if p_tenant is null or not exists (select 1 from public.acc_settings s where s.tenant_id = p_tenant) then
      raise exception 'not_set_up' using errcode = 'P0001';
    end if;
    return;
  end if;
  perform public.acc_assert_writer(p_tenant);
end;
$$;

revoke all on function private.acc_arca_is_service() from public, anon, authenticated;
revoke all on function private.acc_arca_assert_caller(uuid) from public, anon, authenticated;

-- ─── 2. Los comprobantes del salón en acc_arca_vouchers ───────────────────────

alter table public.acc_arca_vouchers add column if not exists origin text not null default 'admin';
alter table public.acc_arca_vouchers add constraint aavo_origin_ck check (origin in ('admin', 'pos'));

-- ─── 3. La configuración de cada sucursal ─────────────────────────────────────

create table if not exists public.pos_invoicing (
  branch_id uuid primary key,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  -- Factura sola cada cobro «con factura» de esta sucursal.
  enabled boolean not null default false,
  environment text not null default 'produccion' check (environment in ('produccion', 'homologacion')),
  -- El punto de venta de ARCA de la sucursal («RECE para aplicativo y web services»).
  point_of_sale integer check (point_of_sale between 1 and 99998),
  -- La factura sale sola por la comandera de la barra al quedar autorizada.
  auto_print boolean not null default true,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint pos_invoicing_branch_fk foreign key (branch_id, tenant_id)
    references public.branches(id, tenant_id) on delete cascade,
  constraint pos_invoicing_enabled_ck check (not enabled or point_of_sale is not null)
);

-- Dos sucursales no comparten punto de venta (cada uno tiene su domicilio en ARCA).
create unique index if not exists pos_invoicing_point_uq
  on public.pos_invoicing (tenant_id, environment, point_of_sale) where point_of_sale is not null;
create index if not exists pos_invoicing_tenant_idx on public.pos_invoicing (tenant_id);

create trigger pos_invoicing_updated_at before update on public.pos_invoicing
  for each row execute function public.set_updated_at();

-- ─── 4. Las facturas del salón (la fila y lo que salió) ──────────────────────

create table if not exists public.pos_invoices (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  branch_id uuid not null references public.branches(id),
  payment_id uuid not null references public.pos_payments(id),
  session_id uuid not null references public.table_sessions(id),
  kind text not null check (kind in ('invoice', 'credit_note')),
  -- pending → emitting → authorized | failed | (checking: no se sabe si ARCA la autorizó; se verifica)
  -- cancelled: nunca salió a ARCA y ya no hace falta.
  status text not null default 'pending'
    check (status in ('pending', 'emitting', 'checking', 'authorized', 'failed', 'cancelled')),
  environment text not null check (environment in ('produccion', 'homologacion')),
  point_of_sale integer not null check (point_of_sale between 1 and 99998),
  -- 1 Factura A · 6 Factura B · 3 Nota de crédito A · 8 Nota de crédito B
  cbte_tipo smallint not null check (cbte_tipo in (1, 3, 6, 8)),
  amount_cents bigint not null check (amount_cents > 0),
  -- A quién: {doc_tipo, doc_nro, name, condicion, address}. Vacío = consumidor final sin identificar.
  receiver jsonb not null default '{}'::jsonb check (jsonb_typeof(receiver) = 'object'),
  -- Nota de crédito → la factura que anula. Factura → la nota que la anula.
  credits_id uuid references public.pos_invoices(id),
  credited_by_id uuid references public.pos_invoices(id),
  voucher_id uuid references public.acc_arca_vouchers(id),
  number bigint,
  cae text,
  cae_due date,
  issued_on date,
  authorized_at timestamptz,
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  claimed_at timestamptz,
  last_error_key text,
  last_error text,
  -- El tique (lo arma el servidor al quedar autorizada) y si salió por la comandera.
  print_wanted boolean not null default true,
  print_doc jsonb,
  print_requested_at timestamptz,
  printed_at timestamptz,
  printed_on text,
  created_by uuid references auth.users(id) on delete set null,
  created_by_name text not null default 'Sistema',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint pos_invoices_kind_ck check (
    (kind = 'invoice' and cbte_tipo in (1, 6) and credits_id is null)
    or (kind = 'credit_note' and cbte_tipo in (3, 8) and credits_id is not null)
  )
);

-- Un cobro tiene una sola factura viva; una factura, una sola nota que la anule.
create unique index if not exists pos_invoices_live_uq on public.pos_invoices (payment_id)
  where kind = 'invoice' and status <> 'cancelled' and credited_by_id is null;
create unique index if not exists pos_invoices_credit_uq on public.pos_invoices (credits_id)
  where kind = 'credit_note' and status <> 'cancelled';
create unique index if not exists pos_invoices_voucher_uq on public.pos_invoices (voucher_id)
  where voucher_id is not null;
create index if not exists pos_invoices_due_idx on public.pos_invoices (next_attempt_at)
  where status in ('pending', 'checking');
create index if not exists pos_invoices_emitting_idx on public.pos_invoices (claimed_at)
  where status = 'emitting';
create index if not exists pos_invoices_payment_idx on public.pos_invoices (payment_id);
create index if not exists pos_invoices_session_idx on public.pos_invoices (session_id);
create index if not exists pos_invoices_print_idx on public.pos_invoices (branch_id, authorized_at)
  where status = 'authorized';
create index if not exists pos_invoices_tenant_idx on public.pos_invoices (tenant_id, created_at);

create trigger pos_invoices_updated_at before update on public.pos_invoices
  for each row execute function public.set_updated_at();

-- A quién se le factura un cobro que todavía no existe: se guarda con la clave del cobro antes de cobrar
-- (`key` = la clave de idempotencia) o, para un cobro hecho, con `p:<id del cobro>`.
create table if not exists public.pos_invoice_receivers (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  key text not null check (char_length(key) between 1 and 120),
  receiver jsonb not null check (jsonb_typeof(receiver) = 'object'),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (tenant_id, key)
);
create index if not exists pos_invoice_receivers_created_idx on public.pos_invoice_receivers (created_at);

-- ─── 5. Seguridad de las tablas nuevas ────────────────────────────────────────

alter table public.pos_invoicing enable row level security;
alter table public.pos_invoices enable row level security;
alter table public.pos_invoice_receivers enable row level security;

-- La configuración y las facturas las ve el salón (quién cobra ve si su cobro se facturó). Se escriben solo
-- por las funciones de abajo.
create policy pos_invoicing_read on public.pos_invoicing for select to authenticated
  using (public.user_role_in_tenant(tenant_id) in ('owner', 'cashier', 'waiter', 'host'));
create policy pos_invoices_read on public.pos_invoices for select to authenticated
  using (public.user_role_in_tenant(tenant_id) in ('owner', 'cashier', 'waiter', 'host'));
create policy pos_invoicing_no_accountant on public.pos_invoicing as restrictive for all to authenticated
  using (tenant_id <> all (array(select public.acc_accountant_tenant_ids())))
  with check (tenant_id <> all (array(select public.acc_accountant_tenant_ids())));
create policy pos_invoices_no_accountant on public.pos_invoices as restrictive for all to authenticated
  using (tenant_id <> all (array(select public.acc_accountant_tenant_ids())))
  with check (tenant_id <> all (array(select public.acc_accountant_tenant_ids())));
-- `pos_invoice_receivers` no tiene políticas: solo la tocan las funciones.

revoke all on public.pos_invoicing, public.pos_invoices, public.pos_invoice_receivers from anon, authenticated;
grant select on public.pos_invoicing, public.pos_invoices to authenticated;
grant select, insert, update, delete on
  public.pos_invoicing, public.pos_invoices, public.pos_invoice_receivers
  to service_role;

-- ─── 6. Piezas internas ───────────────────────────────────────────────────────

-- El receptor como se guarda: solo lo conocido, con su forma. Vacío = consumidor final sin identificar.
create or replace function private.pos_invoice_receiver_clean(p_receiver jsonb)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_doc_tipo integer;
  v_doc_nro text;
  v_condicion integer;
  v_name text;
  v_address text;
begin
  if p_receiver is null or jsonb_typeof(p_receiver) <> 'object' or p_receiver = '{}'::jsonb then
    return '{}'::jsonb;
  end if;
  if exists (select 1 from jsonb_object_keys(p_receiver) k
              where k not in ('doc_tipo', 'doc_nro', 'condicion', 'name', 'address')) then
    raise exception 'invalid_receiver' using errcode = 'P0001', detail = 'keys';
  end if;
  v_doc_tipo := case when jsonb_typeof(p_receiver -> 'doc_tipo') = 'number'
                     then (p_receiver ->> 'doc_tipo')::numeric::integer end;
  v_doc_nro := regexp_replace(coalesce(p_receiver ->> 'doc_nro', ''), '\D', '', 'g');
  v_condicion := case when jsonb_typeof(p_receiver -> 'condicion') = 'number'
                      then (p_receiver ->> 'condicion')::numeric::integer end;
  v_name := nullif(left(btrim(coalesce(p_receiver ->> 'name', '')), 120), '');
  v_address := nullif(left(btrim(coalesce(p_receiver ->> 'address', '')), 200), '');
  if v_doc_tipo is null or v_doc_tipo not in (80, 86, 96, 99) then
    raise exception 'invalid_receiver' using errcode = 'P0001', detail = 'doc_tipo';
  end if;
  if v_condicion is null or v_condicion not in (1, 4, 5, 6, 7, 8, 9, 10, 13, 15, 16) then
    raise exception 'invalid_receiver' using errcode = 'P0001', detail = 'condicion';
  end if;
  if v_doc_tipo = 99 then
    if v_condicion <> 5 then
      raise exception 'invalid_receiver' using errcode = 'P0001', detail = 'condicion';
    end if;
    return '{}'::jsonb;
  end if;
  if v_doc_tipo in (80, 86) then
    if not coalesce(public.acc_cuit_is_valid(v_doc_nro), false) then
      raise exception 'invalid_receiver' using errcode = 'P0001', detail = 'doc_nro';
    end if;
  elsif v_doc_nro !~ '^[0-9]{6,9}$' then
    raise exception 'invalid_receiver' using errcode = 'P0001', detail = 'doc_nro';
  end if;
  return jsonb_strip_nulls(jsonb_build_object(
    'doc_tipo', v_doc_tipo, 'doc_nro', v_doc_nro, 'condicion', v_condicion,
    'name', v_name, 'address', v_address
  ));
end;
$$;

-- La letra según a quién: A a un responsable inscripto o monotributista con CUIT; B a todos los demás.
create or replace function private.pos_invoice_tipo(p_receiver jsonb, p_kind text)
returns smallint
language sql
immutable
set search_path = ''
as $$
  select (case
    when (p_receiver ->> 'doc_tipo') = '80' and (p_receiver ->> 'condicion') in ('1', '6', '13', '16')
      then case when p_kind = 'credit_note' then 3 else 1 end
    else case when p_kind = 'credit_note' then 8 else 6 end
  end)::smallint
$$;

-- Los dos receptores son el mismo (para no rehacer una factura por un cambio de mayúsculas).
create or replace function private.pos_invoice_same_receiver(p_a jsonb, p_b jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(p_a ->> 'doc_tipo', '99') = coalesce(p_b ->> 'doc_tipo', '99')
     and coalesce(p_a ->> 'doc_nro', '0') = coalesce(p_b ->> 'doc_nro', '0')
     and coalesce(p_a ->> 'condicion', '5') = coalesce(p_b ->> 'condicion', '5')
$$;

-- Avisarle al servidor que hay facturas para pedir (sin esperar la respuesta). Nunca corta nada.
create or replace function private.pos_invoice_kick(p_ids uuid[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_ids is null or cardinality(p_ids) = 0 then
    return;
  end if;
  perform net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'app_url')
           || '/api/cron/pos-invoices',
    body := jsonb_build_object('ids', to_jsonb(p_ids)),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')
    ),
    timeout_milliseconds := 10000
  );
exception when others then
  null;
end;
$$;

-- Una factura (o nota) nueva en la fila.
create or replace function private.pos_invoice_new(
  p_pay public.pos_payments,
  p_kind text,
  p_amount bigint,
  p_receiver jsonb,
  p_environment text,
  p_point_of_sale integer,
  p_print boolean,
  p_credits uuid
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  insert into public.pos_invoices (
    tenant_id, branch_id, payment_id, session_id, kind, environment, point_of_sale, cbte_tipo,
    amount_cents, receiver, credits_id, print_wanted, created_by, created_by_name
  ) values (
    p_pay.tenant_id, p_pay.branch_id, p_pay.id, p_pay.session_id, p_kind, p_environment, p_point_of_sale,
    private.pos_invoice_tipo(p_receiver, p_kind), p_amount, coalesce(p_receiver, '{}'::jsonb), p_credits,
    p_print, p_pay.created_by, coalesce(nullif(p_pay.created_by_name, ''), 'Sistema')
  )
  returning id into v_id;
  return v_id;
end;
$$;

/**
 * Que las facturas de un cobro digan lo mismo que el cobro. Devuelve las facturas y notas nuevas (para
 * avisarle al servidor). Lo llaman el disparador del cobro, el servidor después de cada factura y la barrida.
 *
 *   · Se quiere factura = cobro vigente, «con factura», no de práctica y con monto.
 *   · Sin factura viva y se quiere → una nueva (si la sucursal factura). Si quedaba una nota de crédito sin
 *     emitir para la anterior con el mismo monto y receptor (se destildó y se volvió a tildar), se cancela la
 *     nota y la anterior vuelve a valer.
 *   · Con factura viva que ya no se quiere, o con otro monto o receptor: si nunca salió a ARCA (pendiente o
 *     rechazada) se cancela; si tiene CAE, se le hace la nota de crédito. Y, si se quiere, va la nueva.
 *   · Con un comprobante viajando a ARCA (emitting/checking) no se toca nada: se vuelve a mirar al terminar.
 *
 * `p_receiver`: un receptor nuevo (cambiar a Factura A después de cobrar). Sin dato, el de la factura viva o
 * el que se guardó antes del cobro.
 */
create or replace function private.pos_invoice_reconcile(p_payment_id uuid, p_receiver jsonb default null)
returns uuid[]
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pay public.pos_payments;
  v_cfg public.pos_invoicing;
  v_live public.pos_invoices;
  v_nc public.pos_invoices;
  v_prev public.pos_invoices;
  v_amount bigint;
  v_want boolean;
  v_receiver jsonb;
  v_env text;
  v_pv integer;
  v_print boolean;
  v_new uuid;
  v_out uuid[] := '{}';
begin
  select * into v_pay from public.pos_payments p where p.id = p_payment_id for update;
  if not found then
    return v_out;
  end if;
  perform 1 from public.pos_invoices i where i.payment_id = v_pay.id for update;
  if exists (select 1 from public.pos_invoices i
              where i.payment_id = v_pay.id and i.status in ('emitting', 'checking')) then
    return v_out;
  end if;

  v_amount := v_pay.amount_cents + v_pay.surcharge_cents;
  v_want := v_pay.status = 'ok' and v_pay.invoice and not v_pay.is_practice and v_amount > 0;
  select * into v_cfg from public.pos_invoicing c
   where c.branch_id = v_pay.branch_id and c.enabled and c.point_of_sale is not null;
  select * into v_live from public.pos_invoices i
   where i.payment_id = v_pay.id and i.kind = 'invoice' and i.status <> 'cancelled' and i.credited_by_id is null;

  v_receiver := coalesce(
    case when p_receiver is not null then private.pos_invoice_receiver_clean(p_receiver) end,
    v_live.receiver,
    (select r.receiver from public.pos_invoice_receivers r
      where r.tenant_id = v_pay.tenant_id and r.key in (v_pay.idempotency_key, 'p:' || v_pay.id::text)
      order by r.created_at desc limit 1),
    (select i.receiver from public.pos_invoices i
      where i.payment_id = v_pay.id and i.kind = 'invoice' order by i.created_at desc limit 1),
    '{}'::jsonb
  );

  if v_live.id is not null then
    if v_want and v_live.amount_cents = v_amount and private.pos_invoice_same_receiver(v_live.receiver, v_receiver) then
      return v_out;
    end if;
    if v_live.status in ('pending', 'failed') then
      if v_want and v_live.status = 'pending' and v_live.amount_cents = v_amount then
        update public.pos_invoices i
           set receiver = v_receiver, cbte_tipo = private.pos_invoice_tipo(v_receiver, 'invoice')
         where i.id = v_live.id;
        v_out := v_out || v_live.id;
        return v_out;
      end if;
      update public.pos_invoices i set status = 'cancelled', last_error_key = 'superseded' where i.id = v_live.id;
    elsif v_live.status = 'authorized' then
      v_new := private.pos_invoice_new(v_pay, 'credit_note', v_live.amount_cents, v_live.receiver,
                                       v_live.environment, v_live.point_of_sale, false, v_live.id);
      update public.pos_invoices i set credited_by_id = v_new where i.id = v_live.id;
      v_out := v_out || v_new;
    else
      return v_out;
    end if;
    if not v_want then
      return v_out;
    end if;
    v_env := coalesce(v_cfg.environment, v_live.environment);
    v_pv := coalesce(v_cfg.point_of_sale, v_live.point_of_sale);
    v_print := coalesce(v_cfg.auto_print, v_live.print_wanted);
    v_new := private.pos_invoice_new(v_pay, 'invoice', v_amount, v_receiver, v_env, v_pv, v_print, null);
    v_out := v_out || v_new;
    return v_out;
  end if;

  if not v_want then
    return v_out;
  end if;

  select * into v_nc from public.pos_invoices i
   where i.payment_id = v_pay.id and i.kind = 'credit_note' and i.status in ('pending', 'failed')
   order by i.created_at desc limit 1;
  if v_nc.id is not null then
    select * into v_prev from public.pos_invoices i where i.id = v_nc.credits_id;
    if v_prev.status = 'authorized' and v_prev.amount_cents = v_amount
       and private.pos_invoice_same_receiver(v_prev.receiver, v_receiver) then
      update public.pos_invoices i set status = 'cancelled', last_error_key = 'not_needed' where i.id = v_nc.id;
      update public.pos_invoices i set credited_by_id = null where i.id = v_prev.id;
      return v_out;
    end if;
  end if;

  if v_cfg.branch_id is null then
    return v_out;
  end if;
  v_new := private.pos_invoice_new(v_pay, 'invoice', v_amount, v_receiver, v_cfg.environment,
                                   v_cfg.point_of_sale, v_cfg.auto_print, null);
  v_out := v_out || v_new;
  return v_out;
end;
$$;

-- El disparador del cobro: cada cobro nuevo o corregido se concilia con sus facturas. Nunca frena el cobro:
-- si algo falla, la barrida de cada minuto lo arregla.
create or replace function private.pos_payments_invoice_tg()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ids uuid[];
begin
  if tg_op = 'UPDATE'
     and new.status is not distinct from old.status
     and new.invoice is not distinct from old.invoice
     and new.amount_cents is not distinct from old.amount_cents
     and new.surcharge_cents is not distinct from old.surcharge_cents then
    return null;
  end if;
  if new.is_practice then
    return null;
  end if;
  if not exists (select 1 from public.pos_invoicing c where c.branch_id = new.branch_id and c.enabled)
     and not exists (select 1 from public.pos_invoices i where i.payment_id = new.id) then
    return null;
  end if;
  begin
    v_ids := private.pos_invoice_reconcile(new.id, null);
    if cardinality(v_ids) > 0 then
      perform private.pos_invoice_kick(v_ids);
      perform private.pos_poke(new.branch_id, 'invoice', new.session_id);
    end if;
  exception when others then
    raise warning 'pos_invoice_reconcile %: % (%)', new.id, sqlerrm, sqlstate;
  end;
  return null;
end;
$$;

create trigger pos_payments_invoice
  after insert or update of status, invoice, amount_cents, surcharge_cents on public.pos_payments
  for each row execute function private.pos_payments_invoice_tg();

revoke all on function private.pos_invoice_receiver_clean(jsonb) from public, anon, authenticated;
revoke all on function private.pos_invoice_tipo(jsonb, text) from public, anon, authenticated;
revoke all on function private.pos_invoice_same_receiver(jsonb, jsonb) from public, anon, authenticated;
revoke all on function private.pos_invoice_kick(uuid[]) from public, anon, authenticated;
revoke all on function private.pos_invoice_new(public.pos_payments, text, bigint, jsonb, text, integer, boolean, uuid)
  from public, anon, authenticated;
revoke all on function private.pos_invoice_reconcile(uuid, jsonb) from public, anon, authenticated;
revoke all on function private.pos_payments_invoice_tg() from public, anon, authenticated;

-- ─── 7. Las funciones de ARCA: el camino del servidor ─────────────────────────
-- Cinco solo cambian quién puede llamarlas (un socio, como siempre, o el servidor). Se parchean sobre su
-- definición: la única línea que cambia es la del permiso.

do $$
declare
  v_fn regprocedure;
  v_def text;
  v_old constant text := 'perform public.acc_assert_writer(p_tenant_id);';
  v_new constant text := 'perform private.acc_arca_assert_caller(p_tenant_id);';
begin
  foreach v_fn in array array[
    'public.acc_arca_get_credentials(uuid,text,text)'::regprocedure,
    'public.acc_arca_ticket_get(uuid,text,text,text,integer,boolean)'::regprocedure,
    'public.acc_arca_ticket_put(uuid,text,text,uuid,jsonb,text)'::regprocedure,
    'public.acc_arca_ticket_drop(uuid,text,text)'::regprocedure,
    'public.acc_arca_padron_cache_put(uuid,text,jsonb)'::regprocedure
  ]
  loop
    v_def := pg_get_functiondef(v_fn);
    if (char_length(v_def) - char_length(replace(v_def, v_old, ''))) / char_length(v_old) <> 1 then
      raise exception 'pos_facturacion: % no tiene una sola línea de permiso para cambiar', v_fn;
    end if;
    execute replace(v_def, v_old, v_new);
  end loop;
end $$;

-- La reserva del número: el servidor solo reserva para una factura del salón que está pidiendo, con su punto
-- de venta, su tipo y su monto; queda a nombre de quien cobró y vinculada a esa factura.
CREATE OR REPLACE FUNCTION public.acc_arca_voucher_reserve(p_tenant_id uuid, p_environment text, p_point_of_sale integer, p_cbte_tipo smallint, p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := (select auth.uid());
  v_service boolean := private.acc_arca_is_service();
  v_pos public.pos_invoices;
  v_pos_rel uuid;
  v_conn public.acc_arca_connections;
  v_live public.acc_arca_vouchers;
  v_rel public.acc_arca_vouchers;
  v_row public.acc_arca_vouchers;
  v_total bigint;
  v_issue date;
  v_rel_id uuid;
  v_bad text;
begin
  perform private.acc_arca_assert_caller(p_tenant_id);
  perform pg_advisory_xact_lock(private.acc_lock_key(p_tenant_id));
  perform private.acc_arca_check_env(p_environment);
  if p_cbte_tipo is null or p_cbte_tipo not in (1, 2, 3, 6, 7, 8) then
    raise exception 'invalid_payload' using errcode = 'P0001', detail = 'cbte_tipo';
  end if;
  if p_point_of_sale is null or p_point_of_sale not between 1 and 99998 then
    raise exception 'invalid_payload' using errcode = 'P0001', detail = 'point_of_sale';
  end if;
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'invalid_payload' using errcode = 'P0001', detail = 'payload';
  end if;
  select k into v_bad from jsonb_object_keys(p_payload) k
   where k not in ('form', 'total_cents', 'issue_date', 'related_voucher_id', 'pos_invoice_id')
   limit 1;
  if v_bad is not null or (not v_service and p_payload ? 'pos_invoice_id') then
    raise exception 'invalid_payload' using errcode = 'P0001', detail = coalesce(v_bad, 'pos_invoice_id');
  end if;
  if jsonb_typeof(p_payload -> 'form') is distinct from 'object' or pg_column_size(p_payload -> 'form') > 32768 then
    raise exception 'invalid_payload' using errcode = 'P0001', detail = 'form';
  end if;
  v_total := private.acc_to_bigint(p_payload -> 'total_cents');
  if v_total is null or v_total not between 0 and 1000000000000000 then
    raise exception 'invalid_payload' using errcode = 'P0001', detail = 'total_cents';
  end if;
  if coalesce(jsonb_typeof(p_payload -> 'issue_date'), 'null') <> 'null' then
    v_issue := private.acc_to_date(p_payload ->> 'issue_date');
    if v_issue is null then
      raise exception 'invalid_payload' using errcode = 'P0001', detail = 'issue_date';
    end if;
  end if;
  if coalesce(jsonb_typeof(p_payload -> 'related_voucher_id'), 'null') <> 'null' then
    v_rel_id := private.acc_to_uuid(p_payload ->> 'related_voucher_id');
    if v_rel_id is null then
      raise exception 'invalid_payload' using errcode = 'P0001', detail = 'related_voucher_id';
    end if;
  end if;

  if v_service then
    select * into v_pos from public.pos_invoices i
     where i.id = private.acc_to_uuid(p_payload ->> 'pos_invoice_id') and i.tenant_id = p_tenant_id
     for update;
    if v_pos.id is null or v_pos.status <> 'emitting' or v_pos.environment <> p_environment
       or v_pos.point_of_sale <> p_point_of_sale or v_pos.cbte_tipo <> p_cbte_tipo
       or v_pos.amount_cents <> v_total then
      raise exception 'invalid_payload' using errcode = 'P0001', detail = 'pos_invoice_id';
    end if;
    if v_pos.voucher_id is not null and exists (
      select 1 from public.acc_arca_vouchers v
       where v.id = v_pos.voucher_id and v.status in ('requesting', 'needs_reconcile', 'authorized', 'posted')
    ) then
      raise exception 'arca_voucher_in_flight' using errcode = 'P0001';
    end if;
    if v_pos.kind = 'credit_note' then
      select i.voucher_id into v_pos_rel from public.pos_invoices i
       where i.id = v_pos.credits_id and i.tenant_id = p_tenant_id and i.status = 'authorized';
      if v_pos_rel is null or v_rel_id is distinct from v_pos_rel then
        raise exception 'invalid_payload' using errcode = 'P0001', detail = 'related_voucher_id';
      end if;
    end if;
    v_uid := v_pos.created_by;
    if v_uid is null then
      raise exception 'invalid_payload' using errcode = 'P0001', detail = 'actor';
    end if;
  end if;

  select * into v_conn from public.acc_arca_connections c
   where c.tenant_id = p_tenant_id and c.environment = p_environment;
  if not found or v_conn.status <> 'connected' then
    raise exception 'arca_not_connected' using errcode = 'P0001';
  end if;
  if p_environment = 'produccion' then
    if not v_conn.emission_enabled then
      raise exception 'arca_emission_disabled' using errcode = 'P0001';
    end if;
    if not v_service and v_conn.point_of_sale is distinct from p_point_of_sale then
      raise exception 'arca_point_of_sale_mismatch' using errcode = 'P0001';
    end if;
  end if;

  if p_cbte_tipo in (2, 3, 7, 8) then
    select * into v_rel from public.acc_arca_vouchers v where v.id = v_rel_id and v.tenant_id = p_tenant_id;
    if v_rel_id is null or v_rel.id is null or v_rel.environment <> p_environment
       or v_rel.status not in ('authorized', 'posted') or (v_rel.cbte_tipo <= 3) <> (p_cbte_tipo <= 3) then
      raise exception 'invalid_payload' using errcode = 'P0001', detail = 'related_voucher_id';
    end if;
  elsif v_rel_id is not null then
    raise exception 'invalid_payload' using errcode = 'P0001', detail = 'related_voucher_id';
  end if;

  select * into v_live from public.acc_arca_vouchers v
   where v.tenant_id = p_tenant_id and v.environment = p_environment and v.point_of_sale = p_point_of_sale
     and v.cbte_tipo = p_cbte_tipo and v.status in ('reserved', 'requesting', 'needs_reconcile')
   for update;
  if found then
    if v_live.updated_at > now() - interval '3 minutes' then
      raise exception 'arca_voucher_in_flight' using errcode = 'P0001';
    end if;
    if v_live.status <> 'reserved' then
      return jsonb_build_object('needs_reconcile', v_live.id);
    end if;
    update public.acc_arca_vouchers v set status = 'abandoned', reason = 'stale_reservation'
     where v.id = v_live.id;
    perform private.acc_audit(p_tenant_id, v_uid, 'acc_arca.voucher_abandoned', 'acc_arca_voucher', v_live.id,
      jsonb_build_object('environment', p_environment, 'pv', p_point_of_sale, 'tipo', p_cbte_tipo,
                         'total_cents', v_live.total_cents));
  end if;

  begin
    insert into public.acc_arca_vouchers (tenant_id, connection_id, environment, point_of_sale, cbte_tipo, form,
                                          related_voucher_id, total_cents, issue_date, created_by, created_by_name,
                                          origin)
    values (p_tenant_id, v_conn.id, p_environment, p_point_of_sale, p_cbte_tipo, p_payload -> 'form', v_rel_id,
            v_total, v_issue, v_uid, private.acc_actor_name(p_tenant_id, v_uid),
            case when v_service then 'pos' else 'admin' end)
    returning * into v_row;
  exception when unique_violation then
    raise exception 'arca_voucher_in_flight' using errcode = 'P0001';
  end;

  if v_service then
    update public.pos_invoices i set voucher_id = v_row.id where i.id = v_pos.id;
  end if;

  perform private.acc_audit(p_tenant_id, v_uid, 'acc_arca.voucher_reserved', 'acc_arca_voucher', v_row.id,
    jsonb_build_object('environment', p_environment, 'pv', p_point_of_sale, 'tipo', p_cbte_tipo,
                       'total_cents', v_total, 'origin', v_row.origin));
  return jsonb_build_object('voucher_id', v_row.id, 'client_ref', v_row.client_ref);
end;
$function$;

-- El avance del comprobante: también el servidor. Si es del salón y queda autorizado, la factura del salón
-- queda autorizada en la misma transacción (aunque el servidor se corte después, no se pierde el CAE).
CREATE OR REPLACE FUNCTION public.acc_arca_voucher_update(p_tenant_id uuid, p_voucher_id uuid, p_to text, p_patch jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := (select auth.uid());
  v_patch jsonb := coalesce(p_patch, '{}'::jsonb);
  v_old public.acc_arca_vouchers;
  v_new public.acc_arca_vouchers;
  v_allowed text[];
  v_bad text;
  v_doc public.acc_documents;
  v_ref uuid;
begin
  perform private.acc_arca_assert_caller(p_tenant_id);
  perform pg_advisory_xact_lock(private.acc_lock_key(p_tenant_id));
  if jsonb_typeof(v_patch) <> 'object' then
    raise exception 'invalid_payload' using errcode = 'P0001', detail = 'patch';
  end if;
  select * into v_old from public.acc_arca_vouchers v
   where v.id = p_voucher_id and v.tenant_id = p_tenant_id
   for update;
  if not found then
    raise exception 'arca_voucher_transition' using errcode = 'P0001',
      detail = jsonb_build_object('reason', 'not_found')::text;
  end if;
  if not ((v_old.status = 'reserved' and p_to in ('requesting', 'abandoned'))
       or (v_old.status = 'requesting' and p_to in ('authorized', 'rejected', 'needs_reconcile'))
       or (v_old.status = 'needs_reconcile' and p_to in ('authorized', 'failed'))
       or (v_old.status = 'authorized' and p_to = 'posted')) then
    raise exception 'arca_voucher_transition' using errcode = 'P0001',
      detail = jsonb_build_object('from', v_old.status, 'to', p_to)::text;
  end if;
  v_allowed := case p_to
    when 'requesting' then array['number', 'request', 'request_sha256', 'issue_date']
    when 'authorized' then array['cae', 'cae_due', 'fch_proceso', 'observations', 'events']
    when 'rejected' then array['errors', 'observations', 'events', 'fch_proceso', 'reason']
    when 'needs_reconcile' then array['reason']
    when 'failed' then array['reason', 'errors']
    when 'abandoned' then array['reason']
    else array['document_id'] end;
  select k into v_bad from jsonb_object_keys(v_patch) k where not (k = any (v_allowed)) limit 1;
  if v_bad is not null then
    raise exception 'invalid_payload' using errcode = 'P0001', detail = v_bad;
  end if;

  v_new := v_old;
  v_new.status := p_to;
  if v_patch ? 'reason' then
    v_new.reason := nullif(left(btrim(coalesce(v_patch ->> 'reason', '')), 300), '');
  end if;
  if v_patch ? 'fch_proceso' then
    v_new.fch_proceso := private.acc_to_ts(v_patch ->> 'fch_proceso');
    if v_new.fch_proceso is null and jsonb_typeof(v_patch -> 'fch_proceso') <> 'null' then
      raise exception 'invalid_payload' using errcode = 'P0001', detail = 'fch_proceso';
    end if;
  end if;
  if v_patch ? 'observations' then
    if jsonb_typeof(v_patch -> 'observations') <> 'array' then
      raise exception 'invalid_payload' using errcode = 'P0001', detail = 'observations';
    end if;
    v_new.observations := v_patch -> 'observations';
  end if;
  if v_patch ? 'errors' then
    if jsonb_typeof(v_patch -> 'errors') <> 'array' then
      raise exception 'invalid_payload' using errcode = 'P0001', detail = 'errors';
    end if;
    v_new.errors := v_patch -> 'errors';
  end if;
  if v_patch ? 'events' then
    if jsonb_typeof(v_patch -> 'events') <> 'array' then
      raise exception 'invalid_payload' using errcode = 'P0001', detail = 'events';
    end if;
    v_new.events := v_patch -> 'events';
  end if;

  if p_to = 'requesting' then
    v_new.number := private.acc_to_bigint(v_patch -> 'number');
    v_new.request := v_patch -> 'request';
    v_new.request_sha256 := v_patch ->> 'request_sha256';
    if v_new.number is null or v_new.number not between 1 and 99999999 then
      raise exception 'invalid_payload' using errcode = 'P0001', detail = 'number';
    end if;
    if jsonb_typeof(v_new.request) is distinct from 'object' or pg_column_size(v_new.request) > 16384 then
      raise exception 'invalid_payload' using errcode = 'P0001', detail = 'request';
    end if;
    if coalesce(v_new.request_sha256, '') !~ '^[0-9a-f]{64}$' then
      raise exception 'invalid_payload' using errcode = 'P0001', detail = 'request_sha256';
    end if;
    if v_patch ? 'issue_date' then
      v_new.issue_date := private.acc_to_date(v_patch ->> 'issue_date');
      if v_new.issue_date is null then
        raise exception 'invalid_payload' using errcode = 'P0001', detail = 'issue_date';
      end if;
    end if;
  elsif p_to = 'authorized' then
    v_new.cae := v_patch ->> 'cae';
    v_new.cae_due := private.acc_to_date(v_patch ->> 'cae_due');
    v_new.result := 'A';
    if coalesce(v_new.cae, '') !~ '^[0-9]{14}$' then
      raise exception 'invalid_payload' using errcode = 'P0001', detail = 'cae';
    end if;
    if v_new.cae_due is null then
      raise exception 'invalid_payload' using errcode = 'P0001', detail = 'cae_due';
    end if;
  elsif p_to = 'rejected' then
    v_new.result := 'R';
  elsif p_to = 'posted' then
    v_new.document_id := private.acc_to_uuid(v_patch ->> 'document_id');
    if v_new.document_id is null then
      raise exception 'invalid_payload' using errcode = 'P0001', detail = 'document_id';
    end if;
    select d.* into v_doc from public.acc_documents d where d.id = v_new.document_id and d.tenant_id = p_tenant_id;
    select b.client_ref into v_ref from public.acc_bundles b where b.id = v_doc.bundle_id and b.tenant_id = p_tenant_id;
    if v_doc.id is null or v_old.environment <> 'produccion' or v_doc.status <> 'posted'
       or v_doc.kind not in ('sales_invoice', 'sales_debit_note', 'sales_credit_note')
       or (v_doc.kind = 'sales_credit_note') <> (v_old.cbte_tipo in (3, 8))
       or v_doc.voucher_type is distinct from (case v_old.cbte_tipo when 1 then 'factura_a' when 2 then 'nota_debito_a'
                                                 when 3 then 'nota_credito_a' when 6 then 'factura_b'
                                                 when 7 then 'nota_debito_b' else 'nota_credito_b' end)
       or v_doc.point_of_sale is distinct from v_old.point_of_sale or v_doc.number is distinct from v_old.number
       or v_ref is distinct from v_old.client_ref then
      raise exception 'arca_voucher_document_mismatch' using errcode = 'P0001';
    end if;
  end if;

  begin
    update public.acc_arca_vouchers v
       set status = v_new.status, number = v_new.number, request = v_new.request,
           request_sha256 = v_new.request_sha256, issue_date = v_new.issue_date, cae = v_new.cae,
           cae_due = v_new.cae_due, result = v_new.result, fch_proceso = v_new.fch_proceso,
           observations = v_new.observations, errors = v_new.errors, events = v_new.events,
           document_id = v_new.document_id, reason = v_new.reason
     where v.id = v_old.id
     returning * into v_new;
  exception when unique_violation then
    if p_to = 'posted' then
      raise exception 'arca_voucher_document_mismatch' using errcode = 'P0001';
    end if;
    raise exception 'arca_voucher_transition' using errcode = 'P0001',
      detail = jsonb_build_object('reason', 'number_taken')::text;
  end;

  if v_new.status = 'authorized' and v_new.origin = 'pos' then
    update public.pos_invoices i
       set status = 'authorized', number = v_new.number, cae = v_new.cae, cae_due = v_new.cae_due,
           issued_on = v_new.issue_date, authorized_at = now(), claimed_at = null,
           last_error_key = null, last_error = null
     where i.voucher_id = v_new.id and i.tenant_id = p_tenant_id and i.status <> 'authorized';
  end if;

  perform private.acc_audit(p_tenant_id, v_uid, 'acc_arca.voucher_' || p_to, 'acc_arca_voucher', v_new.id,
    jsonb_build_object('environment', v_new.environment, 'pv', v_new.point_of_sale, 'tipo', v_new.cbte_tipo,
                       'number', v_new.number, 'total_cents', v_new.total_cents, 'cae', v_new.cae,
                       'document_id', v_new.document_id));
  return to_jsonb(v_new);
end;
$function$;

-- ─── 8. El servidor: tomar, cerrar y barrer ──────────────────────────────────

-- Las facturas para pedir: las nuevas, las que vuelven a probar y las que quedaron colgadas (el servidor se
-- cortó a mitad de camino: se retoman y se verifican con ARCA antes de cualquier cosa).
create or replace function public.pos_invoice_claim(p_ids uuid[] default null, p_limit integer default 5)
returns setof public.pos_invoices
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.acc_arca_is_service() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return query
  with picked as (
    select i.id
      from public.pos_invoices i
     where ((i.status in ('pending', 'checking') and i.next_attempt_at <= now())
            or (i.status = 'emitting' and i.claimed_at < now() - interval '3 minutes'))
       and (p_ids is null or i.id = any (p_ids))
     order by i.next_attempt_at, i.created_at
     limit greatest(1, least(coalesce(p_limit, 5), 20))
     for update skip locked
  )
  update public.pos_invoices i
     set status = 'emitting', claimed_at = now(), attempts = i.attempts + 1
    from picked
   where i.id = picked.id
  returning i.*;
end;
$$;

/**
 * Cómo terminó el pedido de una factura. `p_status`:
 *   · `authorized` — {print_doc}: el tique para imprimir (el CAE ya lo dejó `acc_arca_voucher_update`).
 *   · `retry` — {delay_seconds, error_key, error}: ARCA no contestó o estaba ocupado; vuelve a la fila.
 *   · `checking` — {delay_seconds}: no se sabe si ARCA la autorizó; se verifica más tarde (nunca se reemite).
 *   · `failed` — {error_key, error}: ARCA la rechazó o falta algo de la configuración; espera a una persona.
 * Devuelve las facturas y notas nuevas que hagan falta (el cobro pudo cambiar mientras tanto).
 */
create or replace function public.pos_invoice_settle(p_id uuid, p_status text, p_patch jsonb default '{}'::jsonb)
returns uuid[]
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_inv public.pos_invoices;
  v_patch jsonb := coalesce(p_patch, '{}'::jsonb);
  v_delay integer;
  v_key text := nullif(left(coalesce(v_patch ->> 'error_key', ''), 60), '');
  v_text text := nullif(left(coalesce(v_patch ->> 'error', ''), 500), '');
  v_out uuid[] := '{}';
begin
  if not private.acc_arca_is_service() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select * into v_inv from public.pos_invoices i where i.id = p_id for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  v_delay := greatest(2, least(coalesce((v_patch ->> 'delay_seconds')::numeric::integer, 30), 3600));

  if p_status = 'authorized' then
    if v_inv.status <> 'authorized' then
      raise exception 'invalid_state' using errcode = 'P0001', detail = v_inv.status;
    end if;
    if jsonb_typeof(v_patch -> 'print_doc') = 'object' and pg_column_size(v_patch -> 'print_doc') <= 65536 then
      update public.pos_invoices i set print_doc = v_patch -> 'print_doc' where i.id = v_inv.id;
    end if;
  elsif v_inv.status <> 'emitting' then
    return v_out;
  elsif p_status = 'retry' then
    update public.pos_invoices i
       set status = 'pending', next_attempt_at = now() + make_interval(secs => v_delay), claimed_at = null,
           last_error_key = v_key, last_error = v_text
     where i.id = v_inv.id;
  elsif p_status = 'checking' then
    update public.pos_invoices i
       set status = 'checking', next_attempt_at = now() + make_interval(secs => v_delay), claimed_at = null,
           last_error_key = coalesce(v_key, 'arca_unknown_state'), last_error = v_text
     where i.id = v_inv.id;
  elsif p_status = 'failed' then
    update public.pos_invoices i
       set status = 'failed', claimed_at = null, last_error_key = coalesce(v_key, 'arca_internal'),
           last_error = v_text
     where i.id = v_inv.id;
  else
    raise exception 'invalid_payload' using errcode = 'P0001', detail = 'status';
  end if;

  perform private.pos_poke(v_inv.branch_id, 'invoice', v_inv.session_id);
  if p_status in ('authorized', 'failed') then
    v_out := private.pos_invoice_reconcile(v_inv.payment_id, null);
  end if;
  return v_out;
end;
$$;

-- La barrida: cobros que quedaron sin conciliar (el disparador falló o la sucursal recién prendió la
-- facturación). Devuelve lo que hay para pedir. La corren el cron de la base (abajo) y el servidor. (Los
-- receptores guardados que ya no sirven los borra el servidor: `lib/pos/invoice/worker.ts`.)
create or replace function private.pos_invoice_heal_core()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pay uuid;
  v_new uuid[] := '{}';
  v_due integer;
begin
  for v_pay in
    select p.id
      from public.pos_payments p
      join public.pos_invoicing c on c.branch_id = p.branch_id and c.enabled
     where p.created_at > now() - interval '36 hours' and not p.is_practice
       and p.status = 'ok' and p.invoice
       and not exists (select 1 from public.pos_invoices i where i.payment_id = p.id)
    union
    select p.id
      from public.pos_payments p
      join public.pos_invoices i on i.payment_id = p.id
     where p.updated_at > now() - interval '36 hours'
       and i.kind = 'invoice' and i.status = 'authorized' and i.credited_by_id is null
       and (p.status <> 'ok' or not p.invoice or i.amount_cents <> p.amount_cents + p.surcharge_cents)
  loop
    begin
      v_new := v_new || private.pos_invoice_reconcile(v_pay, null);
    exception when others then
      raise warning 'pos_invoice_heal %: %', v_pay, sqlerrm;
    end;
  end loop;
  select count(*) into v_due from public.pos_invoices i
   where (i.status in ('pending', 'checking') and i.next_attempt_at <= now())
      or (i.status = 'emitting' and i.claimed_at < now() - interval '3 minutes');
  return jsonb_build_object('created', to_jsonb(v_new), 'due', v_due);
end;
$$;

create or replace function public.pos_invoice_heal()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.acc_arca_is_service() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return private.pos_invoice_heal_core();
end;
$$;

-- Cada minuto, en la base: barre y, solo si hay facturas para pedir, despierta al servidor (sin facturas
-- pendientes no se llama a nadie).
create or replace function private.pos_invoice_tick()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_heal jsonb;
begin
  v_heal := private.pos_invoice_heal_core();
  if coalesce((v_heal ->> 'due')::integer, 0) + jsonb_array_length(coalesce(v_heal -> 'created', '[]'::jsonb)) > 0 then
    perform net.http_post(
      url := (select decrypted_secret from vault.decrypted_secrets where name = 'app_url')
             || '/api/cron/pos-invoices',
      body := '{}'::jsonb,
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')
      ),
      timeout_milliseconds := 10000
    );
  end if;
exception when others then
  raise warning 'pos_invoice_tick: %', sqlerrm;
end;
$$;

select cron.schedule('hub-pos-invoices', '* * * * *', 'select private.pos_invoice_tick()');

-- Todo lo que el servidor necesita para pedir una factura y armar su tique: quién la emite, la sucursal, la
-- mesa, el cobro, la cuenta (con sus productos y descuentos) y, si es una nota, la factura que anula.
create or replace function public.pos_invoice_context(p_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_inv public.pos_invoices;
  v_pay public.pos_payments;
  v_session public.table_sessions;
  v_bill record;
begin
  if not private.acc_arca_is_service() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select * into v_inv from public.pos_invoices i where i.id = p_id;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  select * into v_pay from public.pos_payments p where p.id = v_inv.payment_id;
  select * into v_session from public.table_sessions s where s.id = v_inv.session_id;
  select * into v_bill from private.pos_bill(v_session.id);
  return jsonb_build_object(
    'tenant', (select jsonb_build_object('name', t.name, 'slug', t.slug, 'timezone', t.timezone,
                                         'logo_url', t.logo_url)
                 from public.tenants t where t.id = v_inv.tenant_id),
    'branch', (select jsonb_build_object('name', b.name, 'address', b.address)
                 from public.branches b where b.id = v_inv.branch_id),
    'issuer', (select jsonb_build_object('legal_name', s.legal_name, 'cuit', s.cuit,
                                         'iva_condition', s.iva_condition, 'iibb_number', s.iibb_number,
                                         'activity_start_date', s.activity_start_date,
                                         'fiscal_address', s.fiscal_address)
                 from public.acc_settings s where s.tenant_id = v_inv.tenant_id),
    'connection', (select jsonb_build_object('status', c.status, 'represented_cuit', c.represented_cuit,
                                             'emission_enabled', c.emission_enabled)
                     from public.acc_arca_connections c
                    where c.tenant_id = v_inv.tenant_id and c.environment = v_inv.environment),
    'credited', (select jsonb_build_object('id', i.id, 'cbte_tipo', i.cbte_tipo, 'point_of_sale', i.point_of_sale,
                                           'number', i.number, 'issued_on', i.issued_on,
                                           'voucher_id', i.voucher_id, 'status', i.status)
                   from public.pos_invoices i where i.id = v_inv.credits_id),
    'payment', jsonb_build_object(
      'id', v_pay.id, 'method', v_pay.method, 'amount_cents', v_pay.amount_cents,
      'surcharge_cents', v_pay.surcharge_cents, 'tip_cents', v_pay.tip_cents,
      'item_ids', to_jsonb(v_pay.item_ids), 'payer_label', v_pay.payer_label, 'status', v_pay.status,
      'created_at', v_pay.created_at, 'created_by_name', v_pay.created_by_name
    ),
    'session', jsonb_build_object(
      'id', v_session.id, 'kind', v_session.kind, 'alias', v_session.alias,
      'party_size', v_session.party_size, 'is_practice', v_session.is_practice,
      'table_label', (select p.label from public.physical_tables p where p.id = v_session.physical_table_id),
      'waiter', case when v_session.waiter_id is null then null
                     else private.pos_actor_name(v_session.tenant_id, v_session.waiter_id) end
    ),
    'bill', to_jsonb(v_bill),
    'payments_ok', (select count(*) from public.pos_payments p
                     where p.session_id = v_session.id and p.status = 'ok'),
    'lines', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', ti.id, 'name', mi.name, 'quantity', ti.quantity, 'unit_price_cents', ti.unit_price_cents,
        'line_total_cents', ti.line_total_cents, 'modifiers', ti.modifiers
      ) order by t.submitted_at, ti.created_at, ti.id), '[]'::jsonb)
      from public.tickets t
      join public.ticket_items ti on ti.ticket_id = t.id
      join public.menu_items mi on mi.id = ti.menu_item_id
      where t.session_id = v_session.id and t.status <> 'cancelled' and ti.cancelled_at is null
    ),
    'discounts', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'reason', d.reason,
        'amount_cents', case
          when d.kind = 'percent' then ((v_bill.subtotal_cents * d.value + 500000) / 1000000) * 100
          else d.value
        end
      ) order by d.created_at), '[]'::jsonb)
      from public.pos_discounts d
      where d.session_id = v_session.id and d.status = 'active'
    )
  );
end;
$$;

revoke all on function public.pos_invoice_context(uuid) from public, anon, authenticated;
grant execute on function public.pos_invoice_context(uuid) to service_role;
revoke all on function public.pos_invoice_claim(uuid[], integer) from public, anon, authenticated;
revoke all on function public.pos_invoice_settle(uuid, text, jsonb) from public, anon, authenticated;
revoke all on function public.pos_invoice_heal() from public, anon, authenticated;
revoke all on function private.pos_invoice_heal_core() from public, anon, authenticated;
revoke all on function private.pos_invoice_tick() from public, anon, authenticated;
grant execute on function public.pos_invoice_claim(uuid[], integer) to service_role;
grant execute on function public.pos_invoice_settle(uuid, text, jsonb) to service_role;
grant execute on function public.pos_invoice_heal() to service_role;

-- ─── 9. El salón: ver, elegir a quién, reimprimir, reintentar ────────────────

-- Lo que la cuenta muestra de las facturas de una mesa, y si su sucursal factura.
create or replace function public.pos_session_invoices(p_session_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_session public.table_sessions;
  v_cfg public.pos_invoicing;
  v_conn public.acc_arca_connections;
  v_ready boolean := false;
begin
  select * into v_session from public.table_sessions s where s.id = p_session_id;
  if not found then
    raise exception 'session_not_found' using errcode = 'P0002';
  end if;
  perform private.pos_require_role(v_session.tenant_id, 'owner', 'cashier', 'waiter', 'host');
  select * into v_cfg from public.pos_invoicing c where c.branch_id = v_session.branch_id;
  if v_cfg.enabled then
    select * into v_conn from public.acc_arca_connections c
     where c.tenant_id = v_session.tenant_id and c.environment = v_cfg.environment;
    v_ready := coalesce(v_conn.status = 'connected'
                        and (v_cfg.environment = 'homologacion' or v_conn.emission_enabled), false);
  end if;
  return jsonb_build_object(
    'invoicing', jsonb_build_object(
      'enabled', coalesce(v_cfg.enabled, false),
      'ready', v_ready,
      'environment', v_cfg.environment,
      'point_of_sale', v_cfg.point_of_sale,
      'auto_print', coalesce(v_cfg.auto_print, true)
    ),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', i.id, 'payment_id', i.payment_id, 'kind', i.kind, 'status', i.status,
        'environment', i.environment, 'point_of_sale', i.point_of_sale, 'cbte_tipo', i.cbte_tipo,
        'number', i.number, 'cae', i.cae, 'cae_due', i.cae_due, 'amount_cents', i.amount_cents,
        'receiver', i.receiver, 'credits_id', i.credits_id, 'credited_by_id', i.credited_by_id,
        'attempts', i.attempts, 'next_attempt_at', i.next_attempt_at,
        'last_error_key', i.last_error_key, 'last_error', i.last_error,
        'printable', i.print_doc is not null, 'print_wanted', i.print_wanted,
        'print_requested_at', i.print_requested_at, 'printed_at', i.printed_at, 'printed_on', i.printed_on,
        'authorized_at', i.authorized_at, 'created_at', i.created_at
      ) order by i.created_at, i.id)
      from public.pos_invoices i
     where i.session_id = v_session.id and i.status <> 'cancelled'
    ), '[]'::jsonb)
  );
end;
$$;

-- A quién se le factura. Antes de cobrar (`p_key` = la clave del cobro) se guarda; con el cobro hecho
-- (`p_payment_id`), si ya tiene factura se rehace (con nota de crédito si ya tenía CAE).
create or replace function public.pos_invoice_set_receiver(
  p_branch_id uuid,
  p_receiver jsonb,
  p_key text default null,
  p_payment_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_branch public.branches;
  v_pay public.pos_payments;
  v_receiver jsonb;
  v_ids uuid[] := '{}';
begin
  select * into v_branch from public.branches b where b.id = p_branch_id;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  perform private.pos_require_role(v_branch.tenant_id, 'owner', 'cashier', 'waiter', 'host');
  v_receiver := private.pos_invoice_receiver_clean(p_receiver);
  if (p_key is null) = (p_payment_id is null) then
    raise exception 'invalid_payload' using errcode = 'P0001', detail = 'key';
  end if;

  if p_key is not null then
    if char_length(p_key) not between 8 and 100 then
      raise exception 'invalid_payload' using errcode = 'P0001', detail = 'key';
    end if;
    insert into public.pos_invoice_receivers (tenant_id, key, receiver, created_by)
    values (v_branch.tenant_id, p_key, v_receiver, (select auth.uid()))
    on conflict (tenant_id, key) do update
      set receiver = excluded.receiver, created_by = excluded.created_by, created_at = now();
    return jsonb_build_object('stored', true);
  end if;

  select * into v_pay from public.pos_payments p
   where p.id = p_payment_id and p.tenant_id = v_branch.tenant_id and p.branch_id = v_branch.id;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  if v_pay.status <> 'ok' then
    raise exception 'payment_voided' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.pos_invoices i
              where i.payment_id = v_pay.id and i.status in ('emitting', 'checking')) then
    raise exception 'invoice_in_flight' using errcode = 'P0001';
  end if;
  insert into public.pos_invoice_receivers (tenant_id, key, receiver, created_by)
  values (v_pay.tenant_id, 'p:' || v_pay.id::text, v_receiver, (select auth.uid()))
  on conflict (tenant_id, key) do update
    set receiver = excluded.receiver, created_by = excluded.created_by, created_at = now();
  if v_pay.invoice then
    v_ids := private.pos_invoice_reconcile(v_pay.id, v_receiver);
    if cardinality(v_ids) > 0 then
      perform private.pos_invoice_kick(v_ids);
    end if;
  end if;
  perform private.pos_poke(v_pay.branch_id, 'invoice', v_pay.session_id);
  perform private.acc_audit(v_pay.tenant_id, (select auth.uid()), 'pos.invoice_receiver_changed',
    'pos_payment', v_pay.id,
    jsonb_build_object('doc_tipo', v_receiver -> 'doc_tipo', 'condicion', v_receiver -> 'condicion',
                       'created', to_jsonb(v_ids)));
  return jsonb_build_object('stored', true, 'created', to_jsonb(v_ids));
end;
$$;

-- Volver a pedir una factura que ARCA rechazó (después de arreglar lo que faltaba).
create or replace function public.pos_invoice_retry(p_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_inv public.pos_invoices;
begin
  select * into v_inv from public.pos_invoices i where i.id = p_id for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  perform private.pos_require_role(v_inv.tenant_id, 'owner', 'cashier', 'waiter', 'host');
  if v_inv.status not in ('failed', 'pending', 'checking') then
    raise exception 'invalid_state' using errcode = 'P0001', detail = v_inv.status;
  end if;
  update public.pos_invoices i
     set status = case when i.status = 'checking' then 'checking' else 'pending' end,
         next_attempt_at = now(), attempts = case when i.status = 'failed' then 0 else i.attempts end
   where i.id = v_inv.id;
  perform private.pos_invoice_kick(array[v_inv.id]);
  perform private.pos_poke(v_inv.branch_id, 'invoice', v_inv.session_id);
end;
$$;

-- Reimprimir: la factura vuelve a la fila de la comandera. Devuelve el tique (para mandarlo ya).
create or replace function public.pos_invoice_request_print(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_inv public.pos_invoices;
begin
  select * into v_inv from public.pos_invoices i where i.id = p_id for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  perform private.pos_require_role(v_inv.tenant_id, 'owner', 'cashier', 'waiter', 'host');
  if v_inv.status <> 'authorized' or v_inv.print_doc is null then
    raise exception 'not_printable' using errcode = 'P0001';
  end if;
  update public.pos_invoices i set print_requested_at = now() where i.id = v_inv.id
  returning * into v_inv;
  perform private.pos_poke(v_inv.branch_id, 'invoice', v_inv.session_id);
  return jsonb_build_object(
    'id', v_inv.id, 'branch_id', v_inv.branch_id, 'doc', v_inv.print_doc,
    'key', v_inv.id::text || ':' || floor(extract(epoch from v_inv.print_requested_at))::bigint::text
  );
end;
$$;

-- ─── 10. La comandera: qué imprimir y avisar que salió ──────────────────────

create or replace function public.pos_invoice_print_queue(p_branch_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_branch public.branches;
begin
  select * into v_branch from public.branches b where b.id = p_branch_id;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  perform private.pos_require_role(v_branch.tenant_id, 'owner', 'cashier', 'waiter', 'kitchen');
  return jsonb_build_object(
    'now', now(),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', i.id,
        'key', i.id::text || ':' || coalesce(floor(extract(epoch from i.print_requested_at))::bigint::text, '0'),
        'doc', i.print_doc
      ) order by coalesce(i.print_requested_at, i.authorized_at))
      from public.pos_invoices i
     where i.branch_id = v_branch.id and i.status = 'authorized' and i.print_doc is not null
       and ((i.print_wanted and i.printed_at is null and i.authorized_at > now() - interval '3 hours')
            or (i.print_requested_at > coalesce(i.printed_at, '-infinity'::timestamptz)
                and i.print_requested_at > now() - interval '30 minutes'))
    ), '[]'::jsonb)
  );
end;
$$;

create or replace function public.pos_invoice_mark_printed(p_id uuid, p_printer text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_inv public.pos_invoices;
begin
  select * into v_inv from public.pos_invoices i where i.id = p_id;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  perform private.pos_require_role(v_inv.tenant_id, 'owner', 'cashier', 'waiter', 'kitchen');
  update public.pos_invoices i
     set printed_at = now(), printed_on = nullif(left(btrim(coalesce(p_printer, '')), 60), '')
   where i.id = v_inv.id;
  perform private.pos_poke(v_inv.branch_id, 'invoice', v_inv.session_id);
end;
$$;

-- ─── 11. La configuración: la cambia un socio ────────────────────────────────

create or replace function public.pos_invoicing_save(p_branch_id uuid, p_patch jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_branch public.branches;
  v_cfg public.pos_invoicing;
  v_conn public.acc_arca_connections;
  v_patch jsonb := coalesce(p_patch, '{}'::jsonb);
  v_bad text;
  v_uid uuid := (select auth.uid());
begin
  select * into v_branch from public.branches b where b.id = p_branch_id;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  perform public.acc_assert_writer(v_branch.tenant_id);
  if jsonb_typeof(v_patch) <> 'object' then
    raise exception 'invalid_payload' using errcode = 'P0001', detail = 'patch';
  end if;
  select k into v_bad from jsonb_object_keys(v_patch) k
   where k not in ('enabled', 'environment', 'point_of_sale', 'auto_print') limit 1;
  if v_bad is not null then
    raise exception 'invalid_payload' using errcode = 'P0001', detail = v_bad;
  end if;

  insert into public.pos_invoicing (branch_id, tenant_id, updated_by)
  values (v_branch.id, v_branch.tenant_id, v_uid)
  on conflict (branch_id) do nothing;
  select * into v_cfg from public.pos_invoicing c where c.branch_id = v_branch.id for update;

  if v_patch ? 'environment' then
    if v_patch ->> 'environment' not in ('produccion', 'homologacion') then
      raise exception 'invalid_payload' using errcode = 'P0001', detail = 'environment';
    end if;
    v_cfg.environment := v_patch ->> 'environment';
  end if;
  if v_patch ? 'point_of_sale' then
    if jsonb_typeof(v_patch -> 'point_of_sale') = 'null' then
      v_cfg.point_of_sale := null;
    elsif jsonb_typeof(v_patch -> 'point_of_sale') <> 'number'
          or (v_patch ->> 'point_of_sale')::numeric not between 1 and 99998
          or (v_patch ->> 'point_of_sale')::numeric <> floor((v_patch ->> 'point_of_sale')::numeric) then
      raise exception 'invalid_payload' using errcode = 'P0001', detail = 'point_of_sale';
    else
      v_cfg.point_of_sale := (v_patch ->> 'point_of_sale')::integer;
    end if;
  end if;
  if v_patch ? 'auto_print' then
    if jsonb_typeof(v_patch -> 'auto_print') <> 'boolean' then
      raise exception 'invalid_payload' using errcode = 'P0001', detail = 'auto_print';
    end if;
    v_cfg.auto_print := (v_patch ->> 'auto_print')::boolean;
  end if;
  if v_patch ? 'enabled' then
    if jsonb_typeof(v_patch -> 'enabled') <> 'boolean' then
      raise exception 'invalid_payload' using errcode = 'P0001', detail = 'enabled';
    end if;
    v_cfg.enabled := (v_patch ->> 'enabled')::boolean;
  end if;

  if v_cfg.enabled then
    if v_cfg.point_of_sale is null then
      raise exception 'pos_invoicing_no_point' using errcode = 'P0001';
    end if;
    select * into v_conn from public.acc_arca_connections c
     where c.tenant_id = v_branch.tenant_id and c.environment = v_cfg.environment;
    if v_conn.id is null or v_conn.status <> 'connected' then
      raise exception 'arca_not_connected' using errcode = 'P0001';
    end if;
    if v_cfg.environment = 'produccion' and not v_conn.emission_enabled then
      raise exception 'arca_emission_disabled' using errcode = 'P0001';
    end if;
  end if;

  begin
    update public.pos_invoicing c
       set enabled = v_cfg.enabled, environment = v_cfg.environment, point_of_sale = v_cfg.point_of_sale,
           auto_print = v_cfg.auto_print, updated_by = v_uid
     where c.branch_id = v_branch.id
    returning * into v_cfg;
  exception when unique_violation then
    raise exception 'pos_invoicing_point_taken' using errcode = 'P0001';
  end;

  perform private.acc_audit(v_branch.tenant_id, v_uid, 'pos.invoicing_saved', 'branch', v_branch.id,
    jsonb_build_object('enabled', v_cfg.enabled, 'environment', v_cfg.environment,
                       'point_of_sale', v_cfg.point_of_sale, 'auto_print', v_cfg.auto_print));
  perform private.pos_poke(v_branch.id, 'invoice', null);
  return to_jsonb(v_cfg);
end;
$$;

revoke all on function public.pos_session_invoices(uuid) from public, anon;
revoke all on function public.pos_invoice_set_receiver(uuid, jsonb, text, uuid) from public, anon;
revoke all on function public.pos_invoice_retry(uuid) from public, anon;
revoke all on function public.pos_invoice_request_print(uuid) from public, anon;
revoke all on function public.pos_invoice_print_queue(uuid) from public, anon;
revoke all on function public.pos_invoice_mark_printed(uuid, text) from public, anon;
revoke all on function public.pos_invoicing_save(uuid, jsonb) from public, anon;
grant execute on function public.pos_session_invoices(uuid) to authenticated, service_role;
grant execute on function public.pos_invoice_set_receiver(uuid, jsonb, text, uuid) to authenticated, service_role;
grant execute on function public.pos_invoice_retry(uuid) to authenticated, service_role;
grant execute on function public.pos_invoice_request_print(uuid) to authenticated, service_role;
grant execute on function public.pos_invoice_print_queue(uuid) to authenticated, service_role;
grant execute on function public.pos_invoice_mark_printed(uuid, text) to authenticated, service_role;
grant execute on function public.pos_invoicing_save(uuid, jsonb) to authenticated, service_role;
