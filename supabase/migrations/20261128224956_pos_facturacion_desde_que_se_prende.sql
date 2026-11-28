-- Facturación del salón: se factura solo lo cobrado DESDE que se prende cada sucursal.
--
-- La prueba de punta a punta del 28/11 mostró que, al prender una sucursal, la barrida de cada minuto también
-- facturaba los cobros «con factura» de las 36 horas anteriores (el botón viene marcado por defecto). Esos
-- cobros ya se facturaron por otro lado (o no se quisieron facturar): hacerlos ahora los duplicaría en ARCA.
--
-- · `pos_invoicing.enabled_at`: cuándo se prendió por última vez (apagar y volver a prender la mueve).
-- · `pos_invoice_reconcile` no crea una factura nueva para un cobro anterior a esa hora (las correcciones de
--   un cobro que ya tiene factura —nota de crédito y la nueva— siguen igual).
-- · `pos_invoice_heal_core` ni lo mira.

alter table public.pos_invoicing add column if not exists enabled_at timestamptz;
update public.pos_invoicing set enabled_at = updated_at where enabled and enabled_at is null;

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
  v_was boolean;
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
  v_was := v_cfg.enabled;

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
           auto_print = v_cfg.auto_print, updated_by = v_uid,
           enabled_at = case when v_cfg.enabled and not v_was then now() else c.enabled_at end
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
  if v_cfg.enabled_at is not null and v_pay.created_at < v_cfg.enabled_at then
    return v_out;
  end if;
  v_new := private.pos_invoice_new(v_pay, 'invoice', v_amount, v_receiver, v_cfg.environment,
                                   v_cfg.point_of_sale, v_cfg.auto_print, null);
  v_out := v_out || v_new;
  return v_out;
end;
$$;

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
       and p.created_at >= coalesce(c.enabled_at, '-infinity'::timestamptz)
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
