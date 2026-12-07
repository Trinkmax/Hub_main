-- Gastos fijos que se pagan en partes (HUB, audio de los socios del 07/12/2026): «nuestros sueldos los cargamos como
-- gasto fijo y ahí les hice un pago de 112.500. Necesito que figure como un adelanto, únicamente esos conceptos».
--
-- Hasta hoy, cualquier pago de un gasto fijo daba por cargado su vencimiento: un pago de $ 112.500 contra un sueldo de
-- $ 2.200.000 dejaba el mes «pagado» y la planilla preguntaba «Calculabas $ 2.200.000. ¿Era eso?».
--
-- Ahora cada gasto fijo puede pagarse en partes (`allows_advances`, apagado de fábrica):
-- - Cada comprobante de un gasto fijo dice qué vencimiento cubre (`acc_documents.recurring_due`).
-- - Mientras lo cargado para el vencimiento pendiente no llegue al monto, el comprobante es un ADELANTO: el vencimiento
--   sigue pendiente y no se mueve. El que completa el monto lo da por cargado, como siempre.
-- - Al prenderlo, si el último vencimiento quedó cargado con menos que el monto (el caso de los socios), ese pago pasa a
--   ser un adelanto y el vencimiento vuelve a quedar pendiente por lo que falta.
-- - Los adelantos siguen al vencimiento pendiente: si se cambia el día o se saltea el mes, van con él.
-- - `acc_report_recurring_status` devuelve lo adelantado (`advance_*`) y, del vencimiento cargado, la suma de lo que lo
--   cubrió; la plata que viene, el Resumen y el cierre del mes descuentan lo adelantado.
--
-- Los gastos fijos que no lo prenden siguen exactamente igual. Una sola cosa cambia para todos: corregir un comprobante
-- de un vencimiento que ya pasó (no el último) ya no corre el próximo vencimiento.

set local lock_timeout = '5s';

alter table public.acc_recurring_expenses
  add column allows_advances boolean not null default false;
comment on column public.acc_recurring_expenses.allows_advances is
  'Se paga en partes: lo que se paga de menos queda como adelanto del vencimiento, que sigue pendiente hasta completar el monto.';

alter table public.acc_documents
  add column recurring_due date;
comment on column public.acc_documents.recurring_due is
  'El vencimiento del gasto fijo que cubre (o adelanta) este comprobante. Vacío en los de antes del 07/12/2026.';

create function pg_temp.adelantos_patch(p_fn regprocedure, p_old text, p_new text)
returns void
language plpgsql
as $$
declare
  v_def text := pg_get_functiondef(p_fn);
  v_hits integer := (length(v_def) - length(replace(v_def, p_old, ''))) / length(p_old);
begin
  if v_hits <> 1 then
    raise exception 'adelantos_patch: el fragmento aparece % veces en % (tenía que ser una)', v_hits, p_fn;
  end if;
  execute replace(v_def, p_old, p_new);
end;
$$;

-- ─── Un comprobante ya cargado solo cambia qué vencimiento cubre ─────────────────────────────────────────────────────

select pg_temp.adelantos_patch(
  'private.acc_tg_documents_bu()'::regprocedure,
  $old$  if (to_jsonb(new) - v_keep) <> (to_jsonb(old) - v_keep)$old$,
  $new$  -- Un gasto fijo que pasa a pagarse en partes o que corre su vencimiento (private.acc_recurring_parts): solo qué
  -- vencimiento cubre el comprobante, bajo la marca de la transacción y del mismo bar. No toca montos ni el libro.
  if current_setting('acc.recurring_due', true) = old.tenant_id::text
     and (to_jsonb(new) - 'recurring_due' - 'updated_at') = (to_jsonb(old) - 'recurring_due' - 'updated_at') then
    return new;
  end if;
  if (to_jsonb(new) - v_keep) <> (to_jsonb(old) - v_keep)$new$
);

-- ─── Cargar un comprobante de un gasto fijo ──────────────────────────────────────────────────────────────────────────

select pg_temp.adelantos_patch(
  'private.acc_write_document(uuid, uuid, text, uuid, jsonb)'::regprocedure,
  $old$  v_tname text;
begin$old$,
  $new$  v_tname text;
  v_rx public.acc_recurring_expenses;
  v_rx_due date;
  v_rx_same boolean := false;
begin$new$
);

select pg_temp.adelantos_patch(
  'private.acc_write_document(uuid, uuid, text, uuid, jsonb)'::regprocedure,
  $old$  -- Comprobante, con la foto fiscal del partícipe (80 CUIT · 86 CUIL · 96 DNI · 99 sin identificar).$old$,
  $new$  -- Gasto fijo: qué vencimiento cubre (o adelanta) el comprobante: el pendiente. Una corrección cubre el mismo que el
  -- corregido (si era de ese gasto fijo); uno de antes del 07/12/2026 sin ese dato, el cargado si era el último.
  if p_c ->> 'recurring_expense_id' is not null then
    select * into v_rx from public.acc_recurring_expenses x
     where x.id = (p_c ->> 'recurring_expense_id')::uuid and x.tenant_id = p_tenant
       for update;
    if v_replaces is not null then
      select x.recurring_due, coalesce(x.recurring_expense_id = v_rx.id, false) into v_rx_due, v_rx_same
        from public.acc_documents x where x.id = v_replaces and x.tenant_id = p_tenant;
      if v_rx_same and v_rx_due is null and v_rx.last_document_id = v_replaces then
        v_rx_due := v_rx.loaded_due;
      end if;
    end if;
    if not coalesce(v_rx_same, false) then
      v_rx_same := false;
      v_rx_due := v_rx.next_due_date;
    end if;
  end if;

  -- Comprobante, con la foto fiscal del partícipe (80 CUIT · 86 CUIL · 96 DNI · 99 sin identificar).$new$
);

select pg_temp.adelantos_patch(
  'private.acc_write_document(uuid, uuid, text, uuid, jsonb)'::regprocedure,
  $old$      branch_id)
  values (v_id, p_tenant,$old$,
  $new$      branch_id, recurring_due)
  values (v_id, p_tenant,$new$
);

select pg_temp.adelantos_patch(
  'private.acc_write_document(uuid, uuid, text, uuid, jsonb)'::regprocedure,
  $old$      p_actor, p_actor_name, v_branch);$old$,
  $new$      p_actor, p_actor_name, v_branch, v_rx_due);$new$
);

select pg_temp.adelantos_patch(
  'private.acc_write_document(uuid, uuid, text, uuid, jsonb)'::regprocedure,
  $old$  -- Gasto fijo: último comprobante y próximo vencimiento (una corrección no lo vuelve a avanzar).
  if p_c ->> 'recurring_expense_id' is not null then
    update public.acc_recurring_expenses x
       set last_document_id = v_id,
           next_due_date = case when v_replaces is not null and x.last_document_id = v_replaces then x.next_due_date
                                else private.acc_next_due(x.next_due_date, x.frequency, x.due_day) end,
           updated_by = p_actor
     where x.id = (p_c ->> 'recurring_expense_id')::uuid and x.tenant_id = p_tenant;
  end if;$old$,
  $new$  -- Gasto fijo: último comprobante y próximo vencimiento (una corrección no lo vuelve a avanzar). Uno que se paga en
  -- partes (allows_advances): mientras lo cargado para el vencimiento no llegue al monto, el comprobante es un adelanto
  -- y el vencimiento sigue pendiente; el que lo completa lo da por cargado.
  if v_rx.id is not null then
    if v_rx_same and v_rx.last_document_id = v_replaces then
      update public.acc_recurring_expenses x
         set last_document_id = v_id, updated_by = p_actor
       where x.id = v_rx.id and x.tenant_id = p_tenant;
    elsif v_rx_due is distinct from v_rx.next_due_date then
      -- Corrige un comprobante de un vencimiento que ya pasó: no mueve nada.
      null;
    elsif v_rx.allows_advances and v_rx.amount_cents is not null
          and (select coalesce(sum(d.total_cents), 0) from public.acc_documents d
                where d.tenant_id = p_tenant and d.recurring_expense_id = v_rx.id
                  and d.recurring_due = v_rx_due and d.status = 'posted') < v_rx.amount_cents then
      -- Un adelanto: el vencimiento sigue pendiente por lo que falta.
      null;
    else
      update public.acc_recurring_expenses x
         set last_document_id = v_id,
             next_due_date = private.acc_next_due(x.next_due_date, x.frequency, x.due_day),
             updated_by = p_actor
       where x.id = v_rx.id and x.tenant_id = p_tenant;
    end if;
  end if;$new$
);

-- ─── Los adelantos siguen al vencimiento pendiente ───────────────────────────────────────────────────────────────────

-- Después de editar o saltear un gasto fijo:
-- 1. Si se movió el vencimiento pendiente, sus adelantos van con él (los de un mes cerrado quedan donde estaban).
-- 2. Al prender «se paga en partes»: si el último vencimiento quedó cargado con menos que el monto y no pasó nada
--    después, ese pago pasa a ser un adelanto y el vencimiento vuelve a quedar pendiente.
-- 3. Si los adelantos del vencimiento pendiente ya llegan al monto (bajó el monto, se movieron), queda cargado.
create function private.acc_recurring_parts(
  p_tenant uuid,
  p_id uuid,
  p_old_next date,
  p_old_allows boolean,
  p_actor uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.acc_recurring_expenses;
  v_ids uuid[];
  v_sum bigint;
  v_doc uuid;
  v_moved integer := 0;
begin
  select * into r from public.acc_recurring_expenses x where x.id = p_id and x.tenant_id = p_tenant for update;
  if not found then
    return;
  end if;

  if p_old_next is not null and p_old_next <> r.next_due_date then
    perform set_config('acc.recurring_due', p_tenant::text, true);
    update public.acc_documents d set recurring_due = r.next_due_date
     where d.tenant_id = p_tenant and d.recurring_expense_id = r.id and d.recurring_due = p_old_next
       and d.status = 'posted' and d.id is distinct from r.last_document_id
       and exists (select 1 from public.acc_periods pp where pp.id = d.period_id and pp.status = 'open');
    get diagnostics v_moved = row_count;
    perform set_config('acc.recurring_due', '', true);
    if v_moved > 0 then
      perform private.acc_audit(p_tenant, p_actor, 'acc_recurring.advances_moved', 'acc_recurring', r.id,
        jsonb_build_object('from', p_old_next, 'to', r.next_due_date, 'documents', v_moved));
    end if;
  end if;

  if r.allows_advances and not coalesce(p_old_allows, false) and r.active and r.amount_cents is not null
     and r.last_document_id is not null and r.loaded_due is not null
     and r.next_due_date = private.acc_next_due(r.loaded_due, r.frequency, r.due_day)
     and not exists (select 1 from public.acc_documents d
                      where d.tenant_id = p_tenant and d.recurring_expense_id = r.id
                        and d.recurring_due = r.next_due_date and d.status = 'posted') then
    select array_agg(d.id), sum(d.total_cents) into v_ids, v_sum
      from public.acc_documents d
     where d.tenant_id = p_tenant and d.recurring_expense_id = r.id and d.status = 'posted'
       and (d.id = r.last_document_id or d.recurring_due = r.loaded_due);
    if r.last_document_id = any(v_ids) and v_sum < r.amount_cents
       and not exists (select 1 from public.acc_documents d join public.acc_periods pp on pp.id = d.period_id
                        where d.id = any(v_ids) and pp.status <> 'open') then
      perform set_config('acc.recurring_due', p_tenant::text, true);
      update public.acc_documents d set recurring_due = r.loaded_due
       where d.tenant_id = p_tenant and d.id = any(v_ids) and d.recurring_due is distinct from r.loaded_due;
      perform set_config('acc.recurring_due', '', true);
      perform private.acc_audit(p_tenant, p_actor, 'acc_recurring.advance_converted', 'acc_recurring', r.id,
        jsonb_build_object('due_date', r.loaded_due, 'documents', to_jsonb(v_ids), 'paid_cents', v_sum,
                           'amount_cents', r.amount_cents));
      -- Sin último comprobante el vencimiento cargado queda vacío (private.acc_recurring_loaded_due).
      update public.acc_recurring_expenses x
         set next_due_date = r.loaded_due, last_document_id = null, updated_by = p_actor
       where x.id = r.id and x.tenant_id = p_tenant
      returning * into r;
    end if;
  end if;

  if r.active and r.amount_cents is not null then
    select sum(d.total_cents), (array_agg(d.id order by d.accounting_date desc, d.seq desc))[1] into v_sum, v_doc
      from public.acc_documents d
     where d.tenant_id = p_tenant and d.recurring_expense_id = r.id and d.recurring_due = r.next_due_date
       and d.status = 'posted' and d.id is distinct from r.last_document_id;
    if v_doc is not null and v_sum >= r.amount_cents then
      update public.acc_recurring_expenses x
         set last_document_id = v_doc,
             next_due_date = private.acc_next_due(x.next_due_date, x.frequency, x.due_day),
             updated_by = p_actor
       where x.id = r.id and x.tenant_id = p_tenant;
    end if;
  end if;
end;
$$;

revoke all on function private.acc_recurring_parts(uuid, uuid, date, boolean, uuid) from public, anon, authenticated;

-- ─── Guardar un gasto fijo: «se paga en partes» ──────────────────────────────────────────────────────────────────────

select pg_temp.adelantos_patch(
  'public.acc_save_recurring_expense(uuid, jsonb, timestamp with time zone)'::regprocedure,
  $old$'ends_on', 'breakdown', 'installments_total', 'branch_id') then$old$,
  $new$'ends_on', 'breakdown', 'installments_total', 'branch_id', 'allows_advances') then$new$
);

select pg_temp.adelantos_patch(
  'public.acc_save_recurring_expense(uuid, jsonb, timestamp with time zone)'::regprocedure,
  $old$    v_row.notes := v_txt;
  end if;$old$,
  $new$    v_row.notes := v_txt;
  end if;
  -- Se paga en partes: lo que se paga de menos queda como adelanto (private.acc_recurring_parts).
  if p_expense ? 'allows_advances' then
    v_bool := private.acc_to_bool(p_expense -> 'allows_advances');
    if v_bool is null then
      raise exception 'invalid_payload' using errcode = 'P0001', detail = 'allows_advances';
    end if;
    v_row.allows_advances := v_bool;
  end if;$new$
);

select pg_temp.adelantos_patch(
  'public.acc_save_recurring_expense(uuid, jsonb, timestamp with time zone)'::regprocedure,
  $old$                                               installments_total, created_by, updated_by, branch_id)$old$,
  $new$                                               installments_total, created_by, updated_by, branch_id,
                                               allows_advances)$new$
);

select pg_temp.adelantos_patch(
  'public.acc_save_recurring_expense(uuid, jsonb, timestamp with time zone)'::regprocedure,
  $old$            v_row.installments_total, v_uid, v_uid, v_row.branch_id)$old$,
  $new$            v_row.installments_total, v_uid, v_uid, v_row.branch_id, coalesce(v_row.allows_advances, false))$new$
);

select pg_temp.adelantos_patch(
  'public.acc_save_recurring_expense(uuid, jsonb, timestamp with time zone)'::regprocedure,
  $old$           branch_id = v_row.branch_id, updated_by = v_uid$old$,
  $new$           branch_id = v_row.branch_id, allows_advances = v_row.allows_advances, updated_by = v_uid$new$
);

select pg_temp.adelantos_patch(
  'public.acc_save_recurring_expense(uuid, jsonb, timestamp with time zone)'::regprocedure,
  $old$  perform private.acc_audit(p_tenant_id, v_uid, 'acc_recurring.saved', 'acc_recurring', v_row.id,$old$,
  $new$  -- Los adelantos siguen al vencimiento pendiente; prenderlo convierte el pago de menos del último en un adelanto.
  if not v_created then
    perform private.acc_recurring_parts(p_tenant_id, v_row.id, v_old.next_due_date, v_old.allows_advances, v_uid);
    select * into v_row from public.acc_recurring_expenses x where x.id = v_row.id and x.tenant_id = p_tenant_id;
  end if;
  perform private.acc_audit(p_tenant_id, v_uid, 'acc_recurring.saved', 'acc_recurring', v_row.id,$new$
);

-- «Este mes no se paga»: lo adelantado pasa al vencimiento siguiente.
select pg_temp.adelantos_patch(
  'public.acc_skip_recurring_due(uuid, uuid, date)'::regprocedure,
  $old$   returning * into v_row;
  perform private.acc_audit($old$,
  $new$   returning * into v_row;
  perform private.acc_recurring_parts(p_tenant_id, v_row.id, v_prev, v_row.allows_advances, v_uid);
  select * into v_row from public.acc_recurring_expenses x where x.id = v_row.id and x.tenant_id = p_tenant_id;
  perform private.acc_audit($new$
);

-- ─── Lo que se lee: lo adelantado y lo que cubrió el vencimiento cargado ─────────────────────────────────────────────

-- Columnas nuevas al final (las lecturas de antes las ignoran): hay que borrarla y crearla de nuevo.
drop function public.acc_report_recurring_status(uuid, uuid);

create function public.acc_report_recurring_status(p_tenant_id uuid, p_branch_id uuid default null::uuid)
returns table(
  recurring_expense_id uuid,
  document_id uuid,
  document_kind text,
  accounting_date date,
  due_date date,
  total_cents bigint,
  paid_cents bigint,
  open_cents bigint,
  prior_open_cents bigint,
  advance_cents bigint,
  advance_count integer,
  advance_document_id uuid,
  advance_date date
)
language plpgsql
stable security definer
set search_path to ''
as $function$
#variable_conflict use_column
begin
  perform public.acc_assert_reader(p_tenant_id);
  return query
  with rx as (
    select x.id, x.last_document_id, x.next_due_date, x.loaded_due
      from public.acc_recurring_expenses x
     where x.tenant_id = p_tenant_id and x.archived_at is null
       and (p_branch_id is null or x.branch_id = p_branch_id)
  ), dd as (
    -- Los comprobantes vigentes de cada gasto fijo, con su partida, lo que le falta y qué son: el que cargó el último
    -- vencimiento y los adelantos que lo precedieron (`loaded`), los adelantos del vencimiento pendiente (`advance`) o
    -- de antes (`prior`).
    select d.id, d.recurring_expense_id as rx_id, d.kind, d.accounting_date, d.due_date, d.total_cents, d.seq,
           c.amt, c.open,
           case when c.amt is null then d.total_cents else c.amt - coalesce(c.open, 0) end as paid,
           case when d.recurring_due is not null and d.recurring_due = rx.next_due_date
                     and d.id is distinct from rx.last_document_id then 'advance'
                when d.id = rx.last_document_id
                  or (d.recurring_due is not null and d.recurring_due = rx.loaded_due) then 'loaded'
                else 'prior' end as grp
      from public.acc_documents d
      join rx on rx.id = d.recurring_expense_id
      left join lateral (
        select sum(jl.amount_cents)::bigint as amt,
               sum(greatest(public.acc_open_amount(jl.id), 0))::bigint as open
          from public.acc_journal_lines jl
          join public.acc_document_lines dl
            on dl.id = jl.document_line_id and dl.tenant_id = p_tenant_id and dl.role = 'control'
         where jl.document_id = d.id and jl.tenant_id = p_tenant_id) c
        on d.kind in ('purchase', 'purchase_debit_note')
     where d.tenant_id = p_tenant_id and d.status = 'posted'
  )
  select rx.id,
         ld.id,
         ld.kind::text,
         ld.accounting_date,
         ld.due_date,
         (case when ld.id is null then null
               else (select sum(g.total_cents) from dd g where g.rx_id = rx.id and g.grp = 'loaded') end)::bigint,
         (case when ld.id is null then null
               else (select sum(g.paid) from dd g where g.rx_id = rx.id and g.grp = 'loaded') end)::bigint,
         (case when ld.id is null then null
               else (select sum(coalesce(g.open, 0)) from dd g where g.rx_id = rx.id and g.grp = 'loaded') end)::bigint,
         coalesce((select sum(o.open) from dd o
                    where o.rx_id = rx.id and (o.grp = 'prior' or (o.grp = 'loaded' and ld.id is null))), 0)::bigint,
         coalesce((select sum(a.paid) from dd a where a.rx_id = rx.id and a.grp = 'advance'), 0)::bigint,
         (select count(*) from dd a where a.rx_id = rx.id and a.grp = 'advance')::integer,
         (select a.id from dd a where a.rx_id = rx.id and a.grp = 'advance'
           order by a.accounting_date desc, a.seq desc limit 1),
         (select max(a.accounting_date) from dd a where a.rx_id = rx.id and a.grp = 'advance')
    from rx
    left join dd ld on ld.id = rx.last_document_id and ld.rx_id = rx.id
   order by rx.id;
end;
$function$;

revoke all on function public.acc_report_recurring_status(uuid, uuid) from public, anon;
grant execute on function public.acc_report_recurring_status(uuid, uuid) to authenticated, service_role;

-- La plata que viene: del vencimiento pendiente sale solo lo que falta.
select pg_temp.adelantos_patch(
  'public.acc_report_cash_projection(uuid, date, integer, uuid)'::regprocedure,
  $old$           -1 as dir, r.amount_cents as open_cents$old$,
  $new$           -1 as dir,
           greatest(r.amount_cents
                    - case when n.k = 0 then coalesce((select sum(d.total_cents) from public.acc_documents d
                                                         where d.tenant_id = p_tenant_id and d.recurring_expense_id = r.id
                                                           and d.recurring_due = r.next_due_date and d.status = 'posted'
                                                           and d.id is distinct from r.last_document_id), 0)
                           else 0 end, 0) as open_cents$new$
);

-- El Resumen: «Gastos fijos por cargar» dice lo que falta.
select pg_temp.adelantos_patch(
  'public.acc_report_summary(uuid, date, uuid)'::regprocedure,
  $old$    from (select rx.id, rx.name, rx.amount_cents, rx.next_due_date, rx.party_id$old$,
  $new$    from (select rx.id, rx.name,
                 rx.amount_cents - coalesce((select sum(d.total_cents) from public.acc_documents d
                                              where d.tenant_id = p_tenant_id and d.recurring_expense_id = rx.id
                                                and d.recurring_due = rx.next_due_date and d.status = 'posted'
                                                and d.id is distinct from rx.last_document_id), 0) as amount_cents,
                 rx.next_due_date, rx.party_id$new$
);

-- El cierre del mes: lo que falta de cada gasto fijo sin cargar.
select pg_temp.adelantos_patch(
  'public.acc_report_close_checklist(uuid, date)'::regprocedure,
  $old$'due_date', r.next_due_date, 'amount_cents', r.amount_cents,$old$,
  $new$'due_date', r.next_due_date,
                                                              'amount_cents', r.amount_cents
                                                                - coalesce((select sum(d.total_cents)
                                                                              from public.acc_documents d
                                                                             where d.tenant_id = p_tenant_id
                                                                               and d.recurring_expense_id = r.id
                                                                               and d.recurring_due = r.next_due_date
                                                                               and d.status = 'posted'
                                                                               and d.id is distinct from r.last_document_id), 0),$new$
);
