-- El estado de cuenta de un proveedor o cliente, mirando una sucursal, cuenta cada pago donde está lo que pagó
-- (HUB, 07/12/2026).
--
-- Tomás cargó en Alta Córdoba un pago a Waggon de $ 971.063 que, además del saldo inicial de Alta Córdoba, pagó
-- cinco facturas del Cerro ($ 609.778,16). Mirando Alta Córdoba, el saldo de arriba (las partidas abiertas: lo que
-- falta pagar de los comprobantes de la sucursal) decía $ 1.222.624,58 y la tabla (los renglones de los comprobantes
-- de la sucursal) restaba el pago entero: $ 612.846,42. Los dos números eran de la misma sucursal y no coincidían.
--
-- Ahora, con `p_branch_id`, lo que cancela (un pago, una nota de crédito, un cobro, un saldo a favor) se reparte
-- según la deuda que canceló: en su sucursal cuenta lo que fue a deudas de ahí más lo que quedó sin imputar, y en
-- cada otra sucursal aparece por lo que fue a deudas de esa. Las deudas (facturas, ventas, saldos iniciales) siguen
-- en su sucursal y enteras. Así el saldo final de cada sucursal es el de sus partidas abiertas y «Todas» no cambia.
-- Las imputaciones que cuentan son las vigentes al cierre del período, como las partidas abiertas de esta misma
-- función.
--
-- Tres columnas nuevas, al final: `full_amount_cents` (el monto entero del renglón cuando se muestra una parte),
-- `branch_share` ('part' = parte de un comprobante de esta sucursal, el resto fue a otra; 'other_branch' = un
-- comprobante de otra sucursal que pagó deudas de esta) y `other_branch_names` (con 'part', las otras sucursales;
-- con 'other_branch', la del comprobante; sin sucursal, nada). Sin sucursal, las tres vienen vacías y todo sale
-- igual que antes.
--
-- Cambian las columnas que devuelve: se borra y se vuelve a crear con los mismos permisos.

set local lock_timeout = '5s';

drop function public.acc_report_party_statement(uuid, uuid, uuid, date, date, jsonb, integer, uuid);

create function public.acc_report_party_statement(
  p_tenant_id uuid,
  p_party_id uuid,
  p_account_id uuid,
  p_from date,
  p_to date,
  p_after jsonb default null::jsonb,
  p_limit integer default 500,
  p_branch_id uuid default null::uuid
)
returns table(
  row_kind text,
  entry_id uuid,
  document_id uuid,
  document_seq bigint,
  entry_date date,
  document_label text,
  due_date date,
  increase_cents bigint,
  decrease_cents bigint,
  running_balance_cents bigint,
  line_id uuid,
  open_cents bigint,
  cursor jsonb,
  total_rows integer,
  document_kind text,
  account_id uuid,
  memo text,
  full_amount_cents bigint,
  branch_share text,
  other_branch_names text
)
language plpgsql
stable
set search_path to ''
as $function$
#variable_conflict use_column
declare
  v_kind text;
  v_debt public.acc_side;
  v_limit integer := least(greatest(coalesce(p_limit, 500), 1), 500);
  v_d date;
  v_k smallint;
  v_s bigint;
  v_n smallint;
begin
  perform public.acc_assert_buyer(p_tenant_id);
  if p_from is null or p_to is null then
    raise exception 'invalid_report_param' using errcode = 'P0001', detail = '{"param":"p_from"}';
  end if;
  if p_from > p_to then
    raise exception 'range_invalid' using errcode = 'P0001';
  end if;
  select pt.kind into v_kind from public.acc_parties pt where pt.id = p_party_id and pt.tenant_id = p_tenant_id;
  if v_kind is null then
    raise exception 'party_not_found' using errcode = 'P0001';
  end if;
  if p_account_id is not null
     and not exists (select 1 from public.acc_accounts a where a.id = p_account_id and a.tenant_id = p_tenant_id) then
    raise exception 'account_not_found' using errcode = 'P0001';
  end if;
  v_debt := case when v_kind in ('customer', 'card_processor', 'payment_wallet', 'delivery_platform')
                 then 'debit' else 'credit' end::public.acc_side;
  if p_after is not null then
    begin
      v_d := (p_after ->> 'd')::date;
      v_k := (p_after ->> 'k')::smallint;
      v_s := (p_after ->> 's')::bigint;
      v_n := (p_after ->> 'n')::smallint;
    exception when others then
      v_d := null;
    end;
    if v_d is null or v_k is null or v_s is null or v_n is null then
      raise exception 'invalid_report_param' using errcode = 'P0001', detail = '{"param":"p_after"}';
    end if;
  end if;

  return query
  with ar as (
    -- Las imputaciones vigentes al cierre del período. `debt_line` es el renglón de la deuda (del lado que la
    -- aumenta) y `settle_line` el que la cancela.
    select a.debit_line_id, a.credit_line_id, a.amount_cents,
           case when v_debt = 'credit' then a.debit_line_id else a.credit_line_id end as settle_line,
           case when v_debt = 'credit' then a.credit_line_id else a.debit_line_id end as debt_line
      from public.acc_allocations a
      join public.acc_journal_lines dl on dl.id = a.debit_line_id
      join public.acc_journal_entries de on de.id = dl.entry_id and de.status = 'posted'
      join public.acc_journal_lines cl on cl.id = a.credit_line_id
      join public.acc_journal_entries ce on ce.id = cl.entry_id and ce.status = 'posted'
     where a.tenant_id = p_tenant_id and a.party_id = p_party_id
       and a.applied_on <= p_to and (a.voided_on is null or a.voided_on > p_to)),
  al as (
    select x.line_id, sum(x.amount_cents)::bigint as applied
      from (select ar.debit_line_id as line_id, ar.amount_cents from ar
            union all
            select ar.credit_line_id, ar.amount_cents from ar) x
     group by x.line_id),
  mv as (
    -- Mirando una sucursal: de cada renglón que cancela, cuánto fue a deudas de esa sucursal y cuánto a deudas
    -- de otras (y de cuáles).
    select ar.settle_line,
           coalesce(sum(ar.amount_cents) filter (where db.branch_id is not distinct from p_branch_id), 0)::bigint
             as to_here,
           coalesce(sum(ar.amount_cents) filter (where db.branch_id is distinct from p_branch_id), 0)::bigint
             as to_other,
           string_agg(distinct bo.name, ', ' order by bo.name)
             filter (where db.branch_id is distinct from p_branch_id) as other_names
      from ar
      join public.acc_journal_lines jd on jd.id = ar.debt_line and jd.tenant_id = p_tenant_id
      join public.acc_documents db on db.id = jd.document_id and db.tenant_id = p_tenant_id
      left join public.branches bo on bo.id = db.branch_id and bo.tenant_id = p_tenant_id
     where p_branch_id is not null
     group by ar.settle_line),
  lx as (
    select l.id, l.entry_id, l.document_id, l.document_line_id, l.account_id, l.side, l.amount_cents,
           l.due_date, l.entry_date, l.line_no, l.memo, e.order_key, e.posting_seq,
           -- Lo que el renglón cuenta en lo que se mira: sin sucursal, entero; una deuda, entera en la suya;
           -- lo que cancela, en la suya menos lo que fue a otras, y en otra por lo que fue a deudas de esa.
           (case
              when p_branch_id is null then l.amount_cents
              when l.side = v_debt then case when ld.branch_id = p_branch_id then l.amount_cents else 0 end
              when ld.branch_id = p_branch_id then l.amount_cents - coalesce(mv.to_other, 0)
              else coalesce(mv.to_here, 0)
            end)::bigint as eff,
           case
             when p_branch_id is null or l.side = v_debt then null
             when ld.branch_id = p_branch_id then case when coalesce(mv.to_other, 0) > 0 then 'part' end
             else 'other_branch'
           end as share,
           case
             when p_branch_id is null or l.side = v_debt then null
             when ld.branch_id = p_branch_id then mv.other_names
             else lb.name
           end as share_names
      from public.acc_journal_lines l
      join public.acc_journal_entries e on e.id = l.entry_id and e.tenant_id = l.tenant_id
      join public.acc_accounts a on a.id = l.account_id and a.tenant_id = l.tenant_id
      left join public.acc_documents ld on ld.id = l.document_id and ld.tenant_id = p_tenant_id
      left join public.branches lb on lb.id = ld.branch_id and lb.tenant_id = p_tenant_id
      left join mv on mv.settle_line = l.id
     where l.tenant_id = p_tenant_id and l.party_id = p_party_id and l.entry_date <= p_to
       and e.status = 'posted' and not e.is_mirror
       and (case when p_account_id is null then a.system_key is distinct from 'vat_credit_pending'
                 else l.account_id = p_account_id end)),
  ef as (
    select lx.*, case when lx.side = v_debt then lx.eff else -lx.eff end as delta
      from lx
     where p_branch_id is null or lx.eff > 0),
  tot as (
    select coalesce(sum(ef.delta) filter (where ef.entry_date < p_from), 0)::bigint as opening_cents,
           coalesce(sum(ef.delta) filter (where ef.entry_date >= p_from and v_d is not null
                                            and (ef.entry_date, ef.order_key, ef.posting_seq, ef.line_no)
                                                <= (v_d, v_k, v_s, v_n)), 0)::bigint as before_cents,
           (count(*) filter (where ef.entry_date >= p_from))::integer as total_n
      from ef),
  pg as (
    select ef.*
      from ef
     where ef.entry_date >= p_from
       and (v_d is null or (ef.entry_date, ef.order_key, ef.posting_seq, ef.line_no) > (v_d, v_k, v_s, v_n))
     order by ef.entry_date, ef.order_key, ef.posting_seq, ef.line_no
     limit v_limit),
  rw as (
    select pg.id, pg.entry_id, pg.document_id, pg.account_id, pg.side, pg.amount_cents, pg.due_date,
           pg.entry_date, pg.line_no, pg.memo, pg.order_key, pg.posting_seq, pg.eff, pg.delta, pg.share,
           pg.share_names,
           d.seq, d.kind, d.voucher_type, d.point_of_sale, d.number, dl.reference,
           -- Lo de otra sucursal se muestra por lo que ya canceló acá: no queda nada abierto de eso.
           case when pg.share = 'other_branch' then 0
                else pg.amount_cents - coalesce(al.applied, 0) end as open_now
      from pg
      join public.acc_documents d on d.id = pg.document_id and d.tenant_id = p_tenant_id
      join public.acc_document_lines dl on dl.id = pg.document_line_id and dl.tenant_id = p_tenant_id
      left join al on al.line_id = pg.id),
  res as (
    select 0 as part, null::date as k_d, null::smallint as k_k, null::bigint as k_s, null::smallint as k_n,
           'opening'::text as o_row_kind, null::uuid as o_entry_id, null::uuid as o_document_id,
           null::bigint as o_document_seq, p_from as o_entry_date, 'Saldo anterior'::text as o_document_label,
           null::date as o_due_date, null::bigint as o_increase, null::bigint as o_decrease,
           tot.opening_cents as o_running, null::uuid as o_line_id, null::bigint as o_open,
           null::jsonb as o_cursor, tot.total_n as o_total, null::text as o_document_kind,
           null::uuid as o_account_id, null::text as o_memo, null::bigint as o_full, null::text as o_share,
           null::text as o_share_names
      from tot
     where p_after is null
    union all
    select 1, rw.entry_date, rw.order_key, rw.posting_seq, rw.line_no,
           'line'::text,
           rw.entry_id,
           rw.document_id,
           rw.seq,
           rw.entry_date,
           case when rw.kind = 'opening' then 'Saldo inicial' || coalesce(' · ' || nullif(btrim(rw.reference), ''), '')
                else public.acc_doc_label(rw.kind, rw.voucher_type, rw.point_of_sale, rw.number) end,
           rw.due_date,
           case when rw.side = v_debt then rw.eff end,
           case when rw.side <> v_debt then rw.eff end,
           (tot.opening_cents + tot.before_cents
              + sum(rw.delta) over (order by rw.entry_date, rw.order_key, rw.posting_seq, rw.line_no
                                    rows between unbounded preceding and current row))::bigint,
           rw.id,
           greatest(rw.open_now, 0)::bigint,
           jsonb_build_object('d', rw.entry_date, 'k', rw.order_key, 's', rw.posting_seq, 'n', rw.line_no),
           tot.total_n,
           rw.kind,
           rw.account_id,
           rw.memo,
           case when rw.share is not null then rw.amount_cents end,
           rw.share,
           rw.share_names
      from rw
      cross join tot)
  select o.o_row_kind, o.o_entry_id, o.o_document_id, o.o_document_seq, o.o_entry_date, o.o_document_label,
         o.o_due_date, o.o_increase, o.o_decrease, o.o_running, o.o_line_id, o.o_open, o.o_cursor, o.o_total,
         o.o_document_kind, o.o_account_id, o.o_memo, o.o_full, o.o_share, o.o_share_names
    from res o
   order by o.part, o.k_d, o.k_k, o.k_s, o.k_n;
end;
$function$;

revoke all on function public.acc_report_party_statement(uuid, uuid, uuid, date, date, jsonb, integer, uuid) from public;
grant execute on function public.acc_report_party_statement(uuid, uuid, uuid, date, date, jsonb, integer, uuid)
  to authenticated, service_role;

comment on function public.acc_report_party_statement(uuid, uuid, uuid, date, date, jsonb, integer, uuid) is
  'Estado de cuenta de un partícipe con saldo acumulado, paginado por keyset (F.7). INVOKER. Con p_branch_id, las '
  'deudas de comprobantes de esa sucursal y lo que las cancela: un pago (NC, cobro) cuenta donde está la deuda '
  'que canceló, y lo que no canceló nada queda en su sucursal (07/12/2026); full_amount_cents, branch_share '
  '(part | other_branch) y other_branch_names lo explican. Sin sucursal, todo el bar, como antes.';
