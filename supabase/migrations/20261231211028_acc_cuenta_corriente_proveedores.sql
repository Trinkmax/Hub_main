-- ═════════════════════════════════════════════════════════════════════════════
-- La cuenta corriente de todos los proveedores a una fecha (pedido del bar, 30 y 31/12/2026)
-- ═════════════════════════════════════════════════════════════════════════════
-- «El sistema permite elegir una fecha y pedir un resumen de cuenta de cuánto le debemos a los proveedores en tal
-- fecha», «lo que necesito ahora es la apertura, es decir, cómo se llega a ese saldo» y «una posibilidad de exportar
-- todos los movimientos de los proveedores, en donde nos muestre todas sus compras y todos sus pagos».
--
-- Una sola lectura para la pantalla (Compras y pagos › Cuenta corriente), su Excel y Tex: por proveedor, el saldo
-- inicial, las compras, los pagos y las notas de crédito que llevan al saldo de esa fecha; la deuda de todos día por
-- día (la línea de tiempo) y, si se piden, los movimientos con su saldo corrido.
--
-- La regla es la del estado de cuenta de un proveedor (`acc_report_party_statement`, 07/12/2026): mirando una sucursal,
-- una compra cuenta entera en la suya, y un pago cuenta donde está la deuda que canceló. Los dos informes tienen que
-- dar siempre lo mismo: lo prueba `tests/rls/acc-supplier-accounts.test.ts`.
--
-- Es de lectura y del acceso completo (`acc_assert_reader`). No cambia ninguna tabla ni función de las que ya están.

set local lock_timeout = '5s';

create function public.acc_report_supplier_accounts(
  p_tenant_id uuid,
  p_to date,
  p_from date default null,
  p_branch_id uuid default null,
  p_party_id uuid default null,
  p_movements boolean default false
)
returns jsonb
language plpgsql
stable
set search_path to ''
as $function$
declare
  -- La línea de tiempo llega hasta hoy aunque se mire una fecha de antes.
  v_last date := greatest(p_to, (now() at time zone 'America/Argentina/Cordoba')::date);
  v_out jsonb;
begin
  perform public.acc_assert_reader(p_tenant_id);
  if p_to is null then
    raise exception 'invalid_report_param' using errcode = 'P0001', detail = '{"param":"p_to"}';
  end if;
  if p_from > p_to then
    raise exception 'range_invalid' using errcode = 'P0001';
  end if;
  if p_party_id is not null and not exists (
       select 1 from public.acc_parties p
        where p.id = p_party_id and p.tenant_id = p_tenant_id and p.kind = 'supplier') then
    raise exception 'party_not_found' using errcode = 'P0001';
  end if;

  with
  pt as materialized (
    select p.id, p.name, p.trade_name, p.tax_id, p.active
      from public.acc_parties p
     where p.tenant_id = p_tenant_id and p.kind = 'supplier'
       and (p_party_id is null or p.id = p_party_id)),
  bl as materialized (
    -- Todos los renglones de las cuentas de los proveedores. 'credit' es lo que aumenta la deuda.
    select l.id, l.party_id, l.side, l.amount_cents, l.entry_date, l.due_date, l.line_no, l.document_id,
           e.order_key, e.posting_seq,
           d.seq, d.kind, d.voucher_type, d.point_of_sale, d.number, d.branch_id, d.notes
      from pt
      join public.acc_journal_lines l on l.party_id = pt.id and l.tenant_id = p_tenant_id
      join public.acc_journal_entries e on e.id = l.entry_id and e.tenant_id = p_tenant_id
      join public.acc_accounts a on a.id = l.account_id and a.tenant_id = p_tenant_id
      join public.acc_documents d on d.id = l.document_id and d.tenant_id = p_tenant_id
     where e.status = 'posted' and not e.is_mirror
       and a.system_key is distinct from 'vat_credit_pending'),
  al as materialized (
    -- Qué pagó cada pago (o nota de crédito), desde cuándo cuenta y hasta cuándo.
    select x.debit_line_id as settle_line, x.credit_line_id as debt_line, x.amount_cents,
           x.applied_on, x.voided_on, greatest(x.applied_on, s.entry_date) as since,
           s.branch_id as settle_branch, t.branch_id as debt_branch
      from public.acc_allocations x
      join bl s on s.id = x.debit_line_id
      join bl t on t.id = x.credit_line_id
     where x.tenant_id = p_tenant_id),
  lv as (
    select al.* from al
     where al.applied_on <= p_to and (al.voided_on is null or al.voided_on > p_to)),
  ap as (
    select y.line_id, sum(y.amount_cents)::bigint as applied
      from (select lv.settle_line as line_id, lv.amount_cents from lv
            union all
            select lv.debt_line, lv.amount_cents from lv) y
     group by y.line_id),
  mv as (
    -- Mirando una sucursal: de cada pago, cuánto fue a deudas de esa sucursal y cuánto a deudas de otras.
    select lv.settle_line,
           coalesce(sum(lv.amount_cents) filter (where lv.debt_branch is not distinct from p_branch_id), 0)::bigint
             as to_here,
           coalesce(sum(lv.amount_cents) filter (where lv.debt_branch is distinct from p_branch_id), 0)::bigint
             as to_other,
           array_agg(distinct lv.debt_branch) filter (where lv.debt_branch is distinct from p_branch_id)
             as other_branches
      from lv
     where p_branch_id is not null
     group by lv.settle_line),
  ef as (
    select bl.*, mv.other_branches,
           (case
              when p_branch_id is null then bl.amount_cents
              when bl.side = 'credit' then case when bl.branch_id = p_branch_id then bl.amount_cents else 0 end
              when bl.branch_id = p_branch_id then bl.amount_cents - coalesce(mv.to_other, 0)
              else coalesce(mv.to_here, 0)
            end)::bigint as eff,
           case
             when p_branch_id is null or bl.side = 'credit' then null
             when bl.branch_id = p_branch_id then case when coalesce(mv.to_other, 0) > 0 then 'part' end
             else 'other_branch'
           end as share
      from bl
      left join mv on mv.settle_line = bl.id
     where bl.entry_date <= p_to),
  ln as materialized (
    -- Un pago de esta sucursal que fue entero a otra sigue a la vista, sin importe.
    select ef.*, case when ef.side = 'credit' then ef.eff else -ef.eff end as delta,
           (p_from is null or ef.entry_date >= p_from) as in_range
      from ef
     where p_branch_id is null or ef.eff > 0 or ef.share = 'part'),
  rw as (
    select ln.party_id,
           coalesce(sum(ln.delta) filter (where not ln.in_range), 0)::bigint as start_cents,
           coalesce(sum(ln.delta) filter (where ln.in_range and ln.kind = 'opening'), 0)::bigint as opening_cents,
           min(ln.entry_date) filter (where ln.in_range and ln.kind = 'opening') as opening_on,
           coalesce(sum(ln.delta) filter (where ln.in_range and ln.kind in ('purchase', 'purchase_debit_note')), 0)::bigint
             as purchases_cents,
           coalesce(-sum(ln.delta) filter (where ln.in_range and ln.kind = 'payment'), 0)::bigint as payments_cents,
           coalesce(-sum(ln.delta) filter (where ln.in_range and ln.kind = 'purchase_credit_note'), 0)::bigint
             as credit_notes_cents,
           coalesce(sum(ln.delta) filter (where ln.in_range and ln.kind not in
             ('opening', 'purchase', 'purchase_debit_note', 'payment', 'purchase_credit_note')), 0)::bigint
             as other_cents,
           sum(ln.delta)::bigint as balance_cents,
           count(*) filter (where ln.in_range) as movements,
           max(ln.entry_date) as last_on
      from ln
     group by ln.party_id),
  cs as materialized (
    -- Las compras que se pagaron en el momento: no dejan deuda, así que no pasan por la cuenta. Van aparte.
    select d.id, d.party_id, d.seq, d.accounting_date, d.total_cents, d.branch_id, d.kind, d.voucher_type,
           d.point_of_sale, d.number, d.notes
      from pt
      join public.acc_documents d on d.party_id = pt.id and d.tenant_id = p_tenant_id
     where d.kind = 'expense' and d.status = 'posted'
       and d.accounting_date <= p_to and (p_from is null or d.accounting_date >= p_from)
       and (p_branch_id is null or d.branch_id = p_branch_id)),
  ct as (
    select cs.party_id, count(*) as spot_count, sum(cs.total_cents)::bigint as spot_cents
      from cs group by cs.party_id),
  dt as (
    -- En qué se gastó (la categoría de cada renglón) y con qué se pagó.
    select dl.document_id,
           jsonb_agg(distinct ac.name) filter (where dl.role in ('gross', 'net') and ac.name is not null) as cats,
           jsonb_agg(distinct tr.name) filter (where tr.name is not null) as boxes
      from public.acc_document_lines dl
      left join public.acc_accounts ac on ac.id = dl.account_id and ac.tenant_id = p_tenant_id
      left join public.acc_treasury_accounts tr on tr.id = dl.treasury_account_id and tr.tenant_id = p_tenant_id
     where p_movements and dl.tenant_id = p_tenant_id
       and dl.document_id in (select ln.document_id from ln where ln.in_range union all select cs.id from cs)
     group by dl.document_id),
  ru as (
    -- El saldo corrido cuenta desde el principio, también cuando se mira desde una fecha.
    select ln.*,
           (sum(ln.delta) over (partition by ln.party_id
                                order by ln.entry_date, ln.order_key, ln.posting_seq, ln.line_no
                                rows between unbounded preceding and current row))::bigint as running_cents
      from ln
     where p_movements),
  mo as (
    select ru.party_id,
           jsonb_agg(jsonb_build_object(
             'line_id', ru.id,
             'document_id', ru.document_id,
             'seq', ru.seq,
             'kind', ru.kind,
             'date', ru.entry_date,
             'label', public.acc_doc_label(ru.kind, ru.voucher_type, ru.point_of_sale, ru.number),
             'voucher', coalesce(ru.voucher_type, 'sin_comprobante') <> 'sin_comprobante',
             'due_date', case when ru.side = 'credit' then ru.due_date end,
             'delta_cents', ru.delta,
             'running_cents', ru.running_cents,
             -- Lo que falta pagar de una compra a esa fecha; en un pago, lo que quedó sin usar.
             'open_cents', case when ru.share = 'other_branch' then 0
                                else greatest(ru.amount_cents - coalesce(ap.applied, 0), 0) end,
             'branch_id', ru.branch_id,
             'share', ru.share,
             'full_cents', case when ru.share is not null then ru.amount_cents end,
             'other_branch_ids', case when ru.share = 'part' then to_jsonb(ru.other_branches) end,
             'categories', dt.cats,
             'boxes', dt.boxes,
             'notes', nullif(btrim(ru.notes), ''))
             order by ru.entry_date, ru.order_key, ru.posting_seq, ru.line_no) as list
      from ru
      left join ap on ap.line_id = ru.id
      left join dt on dt.document_id = ru.document_id
     where ru.in_range
     group by ru.party_id),
  sp as (
    select cs.party_id,
           jsonb_agg(jsonb_build_object(
             'document_id', cs.id,
             'seq', cs.seq,
             'date', cs.accounting_date,
             'label', public.acc_doc_label(cs.kind, cs.voucher_type, cs.point_of_sale, cs.number),
             'voucher', coalesce(cs.voucher_type, 'sin_comprobante') <> 'sin_comprobante',
             'total_cents', cs.total_cents,
             'branch_id', cs.branch_id,
             'categories', dt.cats,
             'boxes', dt.boxes,
             'notes', nullif(btrim(cs.notes), ''))
             order by cs.accounting_date, cs.seq) as list
      from cs
      left join dt on dt.document_id = cs.id
     where p_movements
     group by cs.party_id),
  dm as (
    -- Lo que movió la deuda cada día. Mirando una sucursal, un pago que cruza se corre el día en que se aplicó
    -- (y vuelve el día en que se desaplicó): así cada día da lo mismo que pedir esa fecha.
    select bl.entry_date as day, case when bl.side = 'credit' then bl.amount_cents else -bl.amount_cents end as delta
      from bl
     where p_branch_id is null or bl.branch_id = p_branch_id
    union all
    select cr.day, case when (cr.settle_branch = p_branch_id) is true then cr.amount_cents else -cr.amount_cents end
      from (select al.since as day, al.settle_branch, al.debt_branch, al.amount_cents
              from al
             where al.voided_on is null or al.voided_on > al.since
            union all
            select al.voided_on, al.settle_branch, al.debt_branch, -al.amount_cents
              from al
             where al.voided_on > al.since) cr
     where p_branch_id is not null and cr.settle_branch is distinct from cr.debt_branch
       and (cr.settle_branch = p_branch_id or cr.debt_branch = p_branch_id)),
  dd as (
    select dm.day, sum(dm.delta)::bigint as delta
      from dm
     where not p_movements and dm.day <= v_last
     group by dm.day
    having sum(dm.delta) <> 0),
  ds as (
    select dd.day, (sum(dd.delta) over (order by dd.day))::bigint as cents from dd)
  select jsonb_build_object(
           'to', p_to,
           'from', p_from,
           -- El primer movimiento de lo que se mira: donde empieza la cuenta.
           'first_on', (select min(bl.entry_date) from bl
                         where p_branch_id is null or bl.branch_id = p_branch_id
                            or exists (select 1 from al where al.settle_line = bl.id and al.debt_branch = p_branch_id)),
           'days', (select coalesce(jsonb_agg(jsonb_build_array(ds.day, ds.cents) order by ds.day), '[]'::jsonb)
                      from ds),
           'suppliers', (
             select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
                      'id', pt.id,
                      'name', pt.name,
                      'trade_name', pt.trade_name,
                      'tax_id', pt.tax_id,
                      'active', pt.active,
                      'start_cents', coalesce(rw.start_cents, 0),
                      'opening_cents', coalesce(rw.opening_cents, 0),
                      'opening_on', rw.opening_on,
                      'purchases_cents', coalesce(rw.purchases_cents, 0),
                      'payments_cents', coalesce(rw.payments_cents, 0),
                      'credit_notes_cents', coalesce(rw.credit_notes_cents, 0),
                      'other_cents', coalesce(rw.other_cents, 0),
                      'balance_cents', coalesce(rw.balance_cents, 0),
                      'movement_count', coalesce(rw.movements, 0),
                      'last_on', rw.last_on,
                      'spot_count', coalesce(ct.spot_count, 0),
                      'spot_cents', coalesce(ct.spot_cents, 0),
                      'movements', mo.list,
                      'spot', sp.list))
                      order by pt.name, pt.id), '[]'::jsonb)
               from pt
               left join rw on rw.party_id = pt.id
               left join ct on ct.party_id = pt.id
               left join mo on mo.party_id = pt.id
               left join sp on sp.party_id = pt.id
              where rw.party_id is not null or ct.party_id is not null))
    into v_out;
  return v_out;
end;
$function$;

comment on function public.acc_report_supplier_accounts(uuid, date, date, uuid, uuid, boolean) is
  'La cuenta corriente de los proveedores a una fecha: por cada uno, saldo inicial, compras, pagos y notas de crédito '
  'hasta su saldo; la deuda de todos día por día (days) y, con p_movements, los movimientos con saldo corrido y lo '
  'pagado en el momento. Con p_from, lo de antes queda en start_cents. Misma regla por sucursal que '
  'acc_report_party_statement. INVOKER, acceso completo.';

revoke all on function public.acc_report_supplier_accounts(uuid, date, date, uuid, uuid, boolean) from public, anon;
grant execute on function public.acc_report_supplier_accounts(uuid, date, date, uuid, uuid, boolean)
  to authenticated, service_role;
