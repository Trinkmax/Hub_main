-- Administración por sucursal · tanda 2 (entrega 2): cierre del día, ventas, objetivos, plan de pagos y el Resumen.
--
-- Sigue a 20261123160922_acc_sucursales (tanda 1: compras, gastos, pagos, gastos fijos y cajas). Misma empresa y UN
-- libro; cada sucursal con lo suyo y «Todas» suma.
--
-- · Cierre del día: uno por sucursal por día y turno. El medio «Efectivo» va a la caja en efectivo de la sucursal
--   del cierre (acc_validate_line acepta la caja en efectivo de otra sucursal en lugar de la del medio; la guarda
--   treasury_other_branch de acc_write_document asegura que sea la de su sucursal).
-- · «Lo que entró» (acc_daily_cash_counts), objetivos (acc_sales_targets) y plan de pagos (acc_payment_budgets): la
--   clave suma la sucursal; cada sucursal carga lo suyo, también su parte de las cuentas de todo el bar.
-- · Informes con p_branch_id (vacío = igual que antes, «Todas»): sales_projection (+ closes_due), sales_summary,
--   net_by_method, sales_range_defaults y summary. El checklist del cierre de mes (de la empresa) detalla los cierres
--   que faltan por sucursal.
-- · Desde cuándo una sucursal debe cierres: acc_branch_close_starts (opened_on; si no, la principal desde el
--   arranque de los libros y otra sucursal desde su primer cierre; solo si el bar hace cierres).
--
-- Las funciones se modifican con parches exactos sobre su definición (cada parte aparece una sola vez).

set local lock_timeout = '5s';

-- ─── 1. Estructura ─────────────────────────────────────────────────────────────────────────────────────────

-- «Lo que entró» en cada caja: por sucursal (también las cuentas de todo el bar: cada local carga su parte).
alter table public.acc_daily_cash_counts add column branch_id uuid;
update public.acc_daily_cash_counts c
   set branch_id = b.id
  from public.branches b
 where b.tenant_id = c.tenant_id and b.is_default and c.branch_id is null;
alter table public.acc_daily_cash_counts alter column branch_id set not null;
alter table public.acc_daily_cash_counts
  add constraint adcc_branch_fk foreign key (branch_id, tenant_id) references public.branches (id, tenant_id);
alter table public.acc_daily_cash_counts
  drop constraint adcc_pk,
  add constraint adcc_pk primary key (tenant_id, branch_id, day, treasury_account_id);
create index adcc_day_idx on public.acc_daily_cash_counts (tenant_id, day);
create trigger acc_daily_cash_counts_default_branch
  before insert on public.acc_daily_cash_counts
  for each row execute function private.pos_tg_default_branch();
comment on column public.acc_daily_cash_counts.branch_id is
  'Sucursal que cargó lo que entró en esa caja ese día (en las cuentas de todo el bar, su parte). «Todas» suma.';

-- Objetivos y plan de pagos: la sucursal pasa a la clave (la columna existe desde la tanda 1).
alter table public.acc_sales_targets
  drop constraint astg_pk,
  add constraint astg_pk primary key (tenant_id, branch_id, day);
drop index public.astg_branch_idx;
create index astg_day_idx on public.acc_sales_targets (tenant_id, day);

alter table public.acc_payment_budgets
  drop constraint acc_payment_budgets_pkey,
  add constraint acc_payment_budgets_pkey primary key (tenant_id, branch_id, week_start, party_id);
drop index public.apb_branch_idx;
create index apb_week_idx on public.acc_payment_budgets (tenant_id, week_start);

-- Un cierre del día por sucursal (por día y turno).
drop index public.adoc_close_day_uq;
create unique index adoc_close_day_uq on public.acc_documents
  (tenant_id, branch_id, accounting_date, coalesce(shift, '')) nulls not distinct
  where status = 'posted' and kind = 'sales_close';

-- ─── 2. Desde cuándo debe cierres cada sucursal ────────────────────────────────────────────────────────────

create function public.acc_branch_close_starts(p_tenant_id uuid)
returns table (branch_id uuid, branch_name text, sort integer, starts_on date)
language plpgsql
stable
security invoker
set search_path = ''
as $$
#variable_conflict use_column
begin
  perform public.acc_assert_reader(p_tenant_id);
  return query
  with fc as (
    select d.branch_id as bid, min(d.accounting_date) as first_close
      from public.acc_documents d
     where d.tenant_id = p_tenant_id and d.kind = 'sales_close' and d.status = 'posted' and d.branch_id is not null
     group by d.branch_id)
  select b.id, b.name, b.position,
         case
           when not b.active or not exists (select 1 from fc) then null
           when b.opened_on is not null then b.opened_on
           when b.is_default then case when fc.first_close is not null
                                       then (select s.books_start_date from public.acc_settings s
                                              where s.tenant_id = p_tenant_id) end
           else fc.first_close
         end
    from public.branches b
    left join fc on fc.bid = b.id
   where b.tenant_id = p_tenant_id
   order by b.position, b.name;
end;
$$;
revoke all on function public.acc_branch_close_starts(uuid) from public, anon;
grant execute on function public.acc_branch_close_starts(uuid) to authenticated, service_role;
comment on function public.acc_branch_close_starts(uuid) is
  'Desde cuándo debe cierres del día cada sucursal: su fecha de apertura (opened_on); si no tiene, la principal desde '
  'el arranque de los libros si tiene algún cierre y otra sucursal desde su primer cierre. Vacío = no debe (inactiva, '
  'o el bar no hace cierres).';

-- ─── 3. Funciones (parches sobre la definición de producción) ──────────────────────────────────────────────

-- Aplica reemplazos exactos sobre la definición de producción (cada parte tiene que aparecer UNA vez).
create function pg_temp.acc_suc_patch(p_sig text, p_pairs text[])
returns void
language plpgsql
as $f$
declare
  v text := pg_get_functiondef(to_regprocedure(p_sig));
  v_old text;
  v_n int;
begin
  if v is null then
    raise exception 'parche: no existe %', p_sig;
  end if;
  for i in 1 .. array_length(p_pairs, 1) / 2 loop
    v_old := p_pairs[2 * i - 1];
    v_n := (length(v) - length(replace(v, v_old, ''))) / length(v_old);
    if v_n <> 1 then
      raise exception 'parche %: la parte % aparece % veces (se esperaba una)', p_sig, i, v_n;
    end if;
    v := replace(v, v_old, p_pairs[2 * i]);
  end loop;
  execute v;
end
$f$;

-- La firma nueva hereda el comentario de la vieja (más una nota).
create function pg_temp.acc_suc_comment(p_old text, p_new text, p_note text)
returns void
language plpgsql
as $f$
begin
  execute format('comment on function %s is %L', p_new,
                 concat_ws(' ', obj_description(to_regprocedure(p_old), 'pg_proc'), p_note));
end
$f$;

-- private.acc_check_document(uuid,jsonb,jsonb): 1 cambio(s) en el cuerpo
select pg_temp.acc_suc_patch('private.acc_check_document(uuid,jsonb,jsonb)', array[
  $o1$and x.id is distinct from v_replaces) then
    perform private.acc_raise('daily_close_exists', w || jsonb_build_object('date', v_date));
$o1$,
  $n1$and x.id is distinct from v_replaces
         -- Uno por sucursal: el del Cerro no choca con el de Alta Córdoba del mismo día.
         and x.branch_id is not distinct from (select private.acc_document_branch(p_tenant, p_n))) then
    perform private.acc_raise('daily_close_exists', w || jsonb_build_object('date', v_date,
      'branch_id', (select private.acc_document_branch(p_tenant, p_n))));
$n1$
]);

-- private.acc_validate_line(uuid,jsonb,jsonb,jsonb): 1 cambio(s) en el cuerpo
select pg_temp.acc_suc_patch('private.acc_validate_line(uuid,jsonb,jsonb,jsonb)', array[
  $o1$       or (v_role = 'treasury' and not coalesce(v_m.kind = 'treasury' and v_m.treasury_account_id = v_tr_id, false))
$o1$,
  $n1$       or (v_role = 'treasury' and not coalesce(v_m.kind = 'treasury' and (v_m.treasury_account_id = v_tr_id
             -- Un medio en efectivo (su caja es de efectivo) puede ir a la caja en efectivo de otra sucursal: la del
             -- comprobante. La guarda treasury_other_branch de acc_write_document asegura que sea la de su sucursal.
             or (v_tr.kind = 'cash' and exists (select 1 from public.acc_treasury_accounts mt
                                                 where mt.id = v_m.treasury_account_id and mt.tenant_id = p_tenant
                                                   and mt.kind = 'cash'
                                                   and mt.branch_id is distinct from v_tr.branch_id))), false))
$n1$
]);

-- public.acc_save_daily_cash(uuid,date,jsonb): 6 cambio(s) en el cuerpo, firma nueva
select pg_temp.acc_suc_patch('public.acc_save_daily_cash(uuid,date,jsonb)', array[
  $o1$p_items jsonb)
 RETURNS jsonb$o1$,
  $n1$p_items jsonb, p_branch_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb$n1$,
  $o2$  v_total bigint := 0;
begin
$o2$,
  $n2$  v_total bigint := 0;
  v_branch uuid;
  v_tbranch uuid;
begin
$n2$,
  $o3$  delete from public.acc_daily_cash_counts c where c.tenant_id = p_tenant_id and c.day = p_day;
$o3$,
  $n3$  -- Cada sucursal carga lo suyo (también su parte de las cuentas de todo el bar): se reemplaza solo lo de ella.
  v_branch := private.branch_for_write(p_tenant_id, p_branch_id);
  delete from public.acc_daily_cash_counts c
   where c.tenant_id = p_tenant_id and c.branch_id = v_branch and c.day = p_day;
$n3$,
  $o4$    select t.kind into v_kind from public.acc_treasury_accounts t where t.id = v_id and t.tenant_id = p_tenant_id;
$o4$,
  $n4$    select t.kind, t.branch_id into v_kind, v_tbranch
      from public.acc_treasury_accounts t where t.id = v_id and t.tenant_id = p_tenant_id;
$n4$,
  $o5$    if v_kind = 'credit_card' then
      raise exception 'invalid_payload' using errcode = 'P0001', detail = 'treasury_account_id';
    end if;
$o5$,
  $n5$    if v_kind = 'credit_card' then
      raise exception 'invalid_payload' using errcode = 'P0001', detail = 'treasury_account_id';
    end if;
    if v_tbranch is not null and v_tbranch <> v_branch then
      raise exception 'treasury_other_branch' using errcode = 'P0001';
    end if;
$n5$,
  $o6$    insert into public.acc_daily_cash_counts (tenant_id, day, treasury_account_id, amount_cents, updated_by, updated_at)
    values (p_tenant_id, p_day, v_id, v_amount, v_uid, now());
$o6$,
  $n6$    insert into public.acc_daily_cash_counts (tenant_id, branch_id, day, treasury_account_id, amount_cents, updated_by,
                                              updated_at)
    values (p_tenant_id, v_branch, p_day, v_id, v_amount, v_uid, now());
$n6$,
  $o7$    jsonb_build_object('day', p_day, 'count', v_count, 'total_cents', v_total));
  return jsonb_build_object('day', p_day, 'count', v_count, 'total_cents', v_total);
$o7$,
  $n7$    jsonb_build_object('day', p_day, 'branch_id', v_branch, 'count', v_count, 'total_cents', v_total));
  return jsonb_build_object('day', p_day, 'branch_id', v_branch, 'count', v_count, 'total_cents', v_total);
$n7$
]);
select pg_temp.acc_suc_comment('public.acc_save_daily_cash(uuid,date,jsonb)', 'public.acc_save_daily_cash(uuid,date,jsonb,uuid)', 'Por sucursal (p_branch_id; vacía = la principal): reemplaza solo lo de esa sucursal ese día; cada caja tiene que ser de la sucursal o de todo el bar (treasury_other_branch).');
drop function public.acc_save_daily_cash(uuid,date,jsonb);
revoke all on function public.acc_save_daily_cash(uuid,date,jsonb,uuid) from public, anon;
grant execute on function public.acc_save_daily_cash(uuid,date,jsonb,uuid) to authenticated, service_role;

-- public.acc_save_sales_targets(uuid,jsonb): 6 cambio(s) en el cuerpo, firma nueva
select pg_temp.acc_suc_patch('public.acc_save_sales_targets(uuid,jsonb)', array[
  $o1$(p_tenant_id uuid, p_items jsonb)
 RETURNS jsonb$o1$,
  $n1$(p_tenant_id uuid, p_items jsonb, p_branch_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb$n1$,
  $o2$  v_deleted int := 0;
begin
$o2$,
  $n2$  v_deleted int := 0;
  v_branch uuid;
begin
$n2$,
  $o3$  for v_item in select e from jsonb_array_elements(p_items) e loop
$o3$,
  $n3$  v_branch := private.branch_for_write(p_tenant_id, p_branch_id);
  for v_item in select e from jsonb_array_elements(p_items) e loop
$n3$,
  $o4$    select * into v_old from public.acc_sales_targets t where t.tenant_id = p_tenant_id and t.day = v_day;
$o4$,
  $n4$    select * into v_old from public.acc_sales_targets t
     where t.tenant_id = p_tenant_id and t.branch_id = v_branch and t.day = v_day;
$n4$,
  $o5$      delete from public.acc_sales_targets t where t.tenant_id = p_tenant_id and t.day = v_day;
$o5$,
  $n5$      delete from public.acc_sales_targets t
       where t.tenant_id = p_tenant_id and t.branch_id = v_branch and t.day = v_day;
$n5$,
  $o6$      insert into public.acc_sales_targets (tenant_id, day, target_cents, note, updated_by, updated_at)
      values (p_tenant_id, v_day, v_target, v_note, v_uid, now())
      on conflict (tenant_id, day) do update
$o6$,
  $n6$      insert into public.acc_sales_targets (tenant_id, branch_id, day, target_cents, note, updated_by, updated_at)
      values (p_tenant_id, v_branch, v_day, v_target, v_note, v_uid, now())
      on conflict (tenant_id, branch_id, day) do update
$n6$,
  $o7$                       'saved', v_saved, 'deleted', v_deleted));
  return jsonb_build_object('saved', v_saved, 'deleted', v_deleted);
$o7$,
  $n7$                       'saved', v_saved, 'deleted', v_deleted, 'branch_id', v_branch));
  return jsonb_build_object('saved', v_saved, 'deleted', v_deleted, 'branch_id', v_branch);
$n7$
]);
select pg_temp.acc_suc_comment('public.acc_save_sales_targets(uuid,jsonb)', 'public.acc_save_sales_targets(uuid,jsonb,uuid)', 'Por sucursal (p_branch_id; vacía = la principal).');
drop function public.acc_save_sales_targets(uuid,jsonb);
revoke all on function public.acc_save_sales_targets(uuid,jsonb,uuid) from public, anon;
grant execute on function public.acc_save_sales_targets(uuid,jsonb,uuid) to authenticated, service_role;

-- public.acc_save_payment_budget(uuid,date,jsonb): 4 cambio(s) en el cuerpo, firma nueva
select pg_temp.acc_suc_patch('public.acc_save_payment_budget(uuid,date,jsonb)', array[
  $o1$p_items jsonb)
 RETURNS jsonb$o1$,
  $n1$p_items jsonb, p_branch_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb$n1$,
  $o2$  v_n integer := 0;
begin
$o2$,
  $n2$  v_n integer := 0;
  v_branch uuid;
begin
$n2$,
  $o3$  for r in
    select (e.value ->> 'party_id')::uuid as party_id$o3$,
  $n3$  v_branch := private.branch_for_write(p_tenant_id, p_branch_id);
  for r in
    select (e.value ->> 'party_id')::uuid as party_id$n3$,
  $o4$    insert into public.acc_payment_budgets (tenant_id, week_start, party_id, amount_cents, created_by, updated_by)
    values (p_tenant_id, p_week_start, r.party_id, r.amount_cents, v_uid, v_uid)
    on conflict (tenant_id, week_start, party_id) do update
$o4$,
  $n4$    insert into public.acc_payment_budgets (tenant_id, branch_id, week_start, party_id, amount_cents, created_by,
                                            updated_by)
    values (p_tenant_id, v_branch, p_week_start, r.party_id, r.amount_cents, v_uid, v_uid)
    on conflict (tenant_id, branch_id, week_start, party_id) do update
$n4$,
  $o5$    jsonb_build_object('week_start', p_week_start, 'items', v_n));
  return jsonb_build_object('saved', v_n);
$o5$,
  $n5$    jsonb_build_object('week_start', p_week_start, 'items', v_n, 'branch_id', v_branch));
  return jsonb_build_object('saved', v_n, 'branch_id', v_branch);
$n5$
]);
select pg_temp.acc_suc_comment('public.acc_save_payment_budget(uuid,date,jsonb)', 'public.acc_save_payment_budget(uuid,date,jsonb,uuid)', 'Por sucursal (p_branch_id; vacía = la principal).');
drop function public.acc_save_payment_budget(uuid,date,jsonb);
revoke all on function public.acc_save_payment_budget(uuid,date,jsonb,uuid) from public, anon;
grant execute on function public.acc_save_payment_budget(uuid,date,jsonb,uuid) to authenticated, service_role;

-- public.acc_report_sales_projection(uuid,date,date): 5 cambio(s) en el cuerpo, firma nueva
select pg_temp.acc_suc_patch('public.acc_report_sales_projection(uuid,date,date)', array[
  $o1$p_to date)
 RETURNS TABLE($o1$,
  $n1$p_to date, p_branch_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE($n1$,
  $o2$cash_counted_cents bigint)
 LANGUAGE$o2$,
  $n2$cash_counted_cents bigint, closes_due integer)
 LANGUAGE$n2$,
  $o3$       and d.accounting_date between p_from and p_to
$o3$,
  $n3$       and d.accounting_date between p_from and p_to
       and (p_branch_id is null or d.branch_id = p_branch_id)
$n3$,
  $o4$     where c.tenant_id = p_tenant_id and c.day between p_from and p_to
$o4$,
  $n4$     where c.tenant_id = p_tenant_id and c.day between p_from and p_to
       and (p_branch_id is null or c.branch_id = p_branch_id)
$n4$,
  $o5$     group by c.day)
  select g.dy,$o5$,
  $n5$     group by c.day),
  -- Desde cuándo debe cierres cada sucursal del alcance (acc_branch_close_starts).
  bs as (
    select s.starts_on as st
      from public.acc_branch_close_starts(p_tenant_id) s
     where p_branch_id is null or s.branch_id = p_branch_id)
  select g.dy,$n5$,
  $o6$         cc.amt
    from (select s::date as dy$o6$,
  $n6$         cc.amt,
         (select count(*)::integer from bs where bs.st <= g.dy)
    from (select s::date as dy$n6$,
  $o7$    left join public.acc_sales_targets t on t.tenant_id = p_tenant_id and t.day = g.dy
$o7$,
  $n7$    -- En «Todas» se suman los objetivos de las sucursales (las notas se juntan).
    left join (select x.day as dy, sum(x.target_cents)::bigint as target_cents,
                      string_agg(x.note, ' · ' order by b.position, b.name) as note
                 from public.acc_sales_targets x
                 join public.branches b on b.id = x.branch_id and b.tenant_id = x.tenant_id
                where x.tenant_id = p_tenant_id and x.day between p_from and p_to
                  and (p_branch_id is null or x.branch_id = p_branch_id)
                group by x.day) t on t.dy = g.dy
$n7$
]);
select pg_temp.acc_suc_comment('public.acc_report_sales_projection(uuid,date,date)', 'public.acc_report_sales_projection(uuid,date,date,uuid)', 'Por sucursal (p_branch_id; vacía = todas, se suman). closes_due: cuántas sucursales deben cierre ese día (0 antes de su apertura).');
drop function public.acc_report_sales_projection(uuid,date,date);
revoke all on function public.acc_report_sales_projection(uuid,date,date,uuid) from public, anon;
grant execute on function public.acc_report_sales_projection(uuid,date,date,uuid) to authenticated, service_role;

-- public.acc_report_sales_summary(uuid,date,date): 2 cambio(s) en el cuerpo, firma nueva
select pg_temp.acc_suc_patch('public.acc_report_sales_summary(uuid,date,date)', array[
  $o1$p_to date)
 RETURNS TABLE($o1$,
  $n1$p_to date, p_branch_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE($n1$,
  $o2$       and d.accounting_date between p_from and p_to
$o2$,
  $n2$       and d.accounting_date between p_from and p_to
       and (p_branch_id is null or d.branch_id = p_branch_id)
$n2$,
  $o3$       and r.accounting_date between p_from and p_to
$o3$,
  $n3$       and r.accounting_date between p_from and p_to
       and (p_branch_id is null or o.branch_id = p_branch_id)
$n3$
]);
select pg_temp.acc_suc_comment('public.acc_report_sales_summary(uuid,date,date)', 'public.acc_report_sales_summary(uuid,date,date,uuid)', 'Por sucursal (p_branch_id; vacía = todas).');
drop function public.acc_report_sales_summary(uuid,date,date);
revoke all on function public.acc_report_sales_summary(uuid,date,date,uuid) from public, anon;
grant execute on function public.acc_report_sales_summary(uuid,date,date,uuid) to authenticated, service_role;

-- public.acc_report_net_by_method(uuid,date,date): 1 cambio(s) en el cuerpo, firma nueva
select pg_temp.acc_suc_patch('public.acc_report_net_by_method(uuid,date,date)', array[
  $o1$p_to date)
 RETURNS TABLE($o1$,
  $n1$p_to date, p_branch_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE($n1$,
  $o2$       and d.accounting_date between p_from and p_to),
$o2$,
  $n2$       and d.accounting_date between p_from and p_to
       and (p_branch_id is null or d.branch_id = p_branch_id)),
$n2$
]);
select pg_temp.acc_suc_comment('public.acc_report_net_by_method(uuid,date,date)', 'public.acc_report_net_by_method(uuid,date,date,uuid)', 'Por sucursal (p_branch_id; vacía = todas): los cierres de esa sucursal y su parte de cada liquidación.');
drop function public.acc_report_net_by_method(uuid,date,date);
revoke all on function public.acc_report_net_by_method(uuid,date,date,uuid) from public, anon;
grant execute on function public.acc_report_net_by_method(uuid,date,date,uuid) to authenticated, service_role;

-- public.acc_sales_range_defaults(uuid): 1 cambio(s) en el cuerpo, firma nueva
select pg_temp.acc_suc_patch('public.acc_sales_range_defaults(uuid)', array[
  $o1$(p_tenant_id uuid)
 RETURNS jsonb$o1$,
  $n1$(p_tenant_id uuid, p_branch_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb$n1$,
  $o2$               and d.status = 'posted'
$o2$,
  $n2$               and d.status = 'posted' and (p_branch_id is null or d.branch_id = p_branch_id)
$n2$
]);
select pg_temp.acc_suc_comment('public.acc_sales_range_defaults(uuid)', 'public.acc_sales_range_defaults(uuid,uuid)', 'Por sucursal (p_branch_id; vacía = todas).');
drop function public.acc_sales_range_defaults(uuid);
revoke all on function public.acc_sales_range_defaults(uuid,uuid) from public, anon;
grant execute on function public.acc_sales_range_defaults(uuid,uuid) to authenticated, service_role;

-- public.acc_report_summary(uuid,date): 9 cambio(s) en el cuerpo, firma nueva
select pg_temp.acc_suc_patch('public.acc_report_summary(uuid,date)', array[
  $o1$(p_tenant_id uuid, p_as_of date)
 RETURNS jsonb$o1$,
  $n1$(p_tenant_id uuid, p_as_of date, p_branch_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb$n1$,
  $o2$    from public.acc_report_treasury_balances(p_tenant_id, v_as_of) b
$o2$,
  $n2$    from public.acc_report_treasury_balances(p_tenant_id, v_as_of, p_branch_id) b
$n2$,
  $o3$    from public.acc_report_party_balances(p_tenant_id, v_as_of, 'payables') b;
$o3$,
  $n3$    from public.acc_report_party_balances(p_tenant_id, v_as_of, 'payables', p_branch_id) b;
$n3$,
  $o4$      from public.acc_report_open_items(p_tenant_id, r.party_id, v_as_of, 'debt') oi
     where oi.days_overdue > 0;
$o4$,
  $n4$      from public.acc_report_open_items(p_tenant_id, r.party_id, v_as_of, 'debt', p_branch_id => p_branch_id) oi
     where oi.days_overdue > 0;
$n4$,
  $o5$      from public.acc_report_open_items(p_tenant_id, r.party_id, v_as_of, 'debt') oi
     where oi.bucket = 'due_soon';
$o5$,
  $n5$      from public.acc_report_open_items(p_tenant_id, r.party_id, v_as_of, 'debt', p_branch_id => p_branch_id) oi
     where oi.bucket = 'due_soon';
$n5$,
  $o6$            from public.acc_report_party_balances(p_tenant_id, v_as_of, 'receivables') x) b;
$o6$,
  $n6$            from public.acc_report_party_balances(p_tenant_id, v_as_of, 'receivables', p_branch_id) x) b;
$n6$,
  $o7$    select count(*)::int, min(g.day) into v_n, v_first
      from (select gs::date as day
              from generate_series(greatest(v_set.books_start_date, v_as_of - 30)::timestamp, v_upto::timestamp,
                                   interval '1 day') as gs) g
     where not exists (select 1 from public.acc_documents d
                        where d.tenant_id = p_tenant_id and d.kind = 'sales_close' and d.status = 'posted'
                          and d.accounting_date = g.day);
    if v_n > 0 then
      v_att := v_att || jsonb_build_object('kind', 'missing_daily_close', 'ref_id', null, 'label', null,
                                           'amount_cents', null, 'date', v_first, 'days', v_as_of - v_first,
                                           'party_id', null, 'count', v_n);
    end if;
$o7$,
  $n7$    -- Por sucursal, desde que debe cierres (acc_branch_close_starts). En «Todas», una fila por sucursal.
    for r in
      select s.branch_id, s.branch_name, s.starts_on
        from public.acc_branch_close_starts(p_tenant_id) s
       where s.starts_on is not null and (p_branch_id is null or s.branch_id = p_branch_id)
    loop
      select count(*)::int, min(g.day) into v_n, v_first
        from (select gs::date as day
                from generate_series(greatest(v_set.books_start_date, v_as_of - 30, r.starts_on)::timestamp,
                                     v_upto::timestamp, interval '1 day') as gs) g
       where not exists (select 1 from public.acc_documents d
                          where d.tenant_id = p_tenant_id and d.kind = 'sales_close' and d.status = 'posted'
                            and d.accounting_date = g.day and d.branch_id = r.branch_id);
      if v_n > 0 then
        v_att := v_att || jsonb_build_object('kind', 'missing_daily_close', 'ref_id', null, 'label', null,
                                             'amount_cents', null, 'date', v_first, 'days', v_as_of - v_first,
                                             'party_id', null, 'count', v_n,
                                             'branch_id', r.branch_id, 'branch_name', r.branch_name);
      end if;
    end loop;
$n7$,
  $o8$                     and e.status = 'posted' and not e.is_mirror) y
$o8$,
  $n8$                     and e.status = 'posted' and not e.is_mirror
                     and (p_branch_id is null or exists (select 1 from public.acc_documents dd
                                                          where dd.id = l.document_id and dd.tenant_id = p_tenant_id
                                                            and dd.branch_id = p_branch_id))) y
$n8$,
  $o9$           where rx.tenant_id = p_tenant_id and rx.active and rx.next_due_date <= v_as_of + rx.remind_days_before
$o9$,
  $n9$           where rx.tenant_id = p_tenant_id and rx.active and rx.next_due_date <= v_as_of + rx.remind_days_before
             and (p_branch_id is null or rx.branch_id = p_branch_id)
$n9$,
  $o10$   where d.tenant_id = p_tenant_id and d.status = 'posted' and d.accounting_date between v_month and v_as_of
$o10$,
  $n10$   where d.tenant_id = p_tenant_id and d.status = 'posted' and d.accounting_date between v_month and v_as_of
     and (p_branch_id is null or d.branch_id = p_branch_id)
$n10$
]);
select pg_temp.acc_suc_comment('public.acc_report_summary(uuid,date)', 'public.acc_report_summary(uuid,date,uuid)', 'Por sucursal (p_branch_id; vacía = todas): cajas (las de la sucursal y las de todo el bar), a pagar, a cobrar, cierres que faltan, facturas que faltan, gastos fijos y el mes. Lo de la empresa (IVA, libros, cierre de mes, apertura, CUIT, primeros pasos) no cambia.');
drop function public.acc_report_summary(uuid,date);
revoke all on function public.acc_report_summary(uuid,date,uuid) from public, anon;
grant execute on function public.acc_report_summary(uuid,date,uuid) to authenticated, service_role;

-- public.acc_report_close_checklist(uuid,date): 5 cambio(s) en el cuerpo
select pg_temp.acc_suc_patch('public.acc_report_close_checklist(uuid,date)', array[
  $o1$  v_list jsonb;
$o1$,
  $n1$  v_list jsonb;
  v_branches jsonb;
$n1$,
  $o2$    select count(*)::int, coalesce(jsonb_agg(to_char(g.day, 'YYYY-MM-DD') order by g.day), '[]'::jsonb)
      into v_n, v_list
      from (select gs::date as day
              from generate_series(greatest(v_period.starts_on, v_set.books_start_date)::timestamp,
                                   v_upto::timestamp, interval '1 day') as gs) g
     where not exists (select 1 from public.acc_documents d
                        where d.tenant_id = p_tenant_id and d.kind = 'sales_close' and d.status = 'posted'
                          and d.accounting_date = g.day);
    if v_n > 0 then
      v_warn := v_warn || jsonb_build_object('key', 'missing_daily_closes', 'count', v_n, 'dates', v_list);
$o2$,
  $n2$    -- Por sucursal, desde que debe cierres (acc_branch_close_starts): count = total, dates = la unión,
    -- branches = el detalle de cada una.
    with mi as (
      select s.branch_id, s.branch_name, s.sort, g.day
        from public.acc_branch_close_starts(p_tenant_id) s
        cross join lateral (select gs::date as day
                              from generate_series(greatest(v_period.starts_on, v_set.books_start_date,
                                                            s.starts_on)::timestamp,
                                                   v_upto::timestamp, interval '1 day') as gs) g
       where s.starts_on is not null
         and not exists (select 1 from public.acc_documents d
                          where d.tenant_id = p_tenant_id and d.kind = 'sales_close' and d.status = 'posted'
                            and d.accounting_date = g.day and d.branch_id = s.branch_id)),
    pb as (
      select mi.branch_id, mi.branch_name, mi.sort, count(*)::int as n,
             jsonb_agg(to_char(mi.day, 'YYYY-MM-DD') order by mi.day) as dates
        from mi group by mi.branch_id, mi.branch_name, mi.sort)
    select (select count(*)::int from mi),
           coalesce((select jsonb_agg(x.d order by x.d)
                       from (select distinct to_char(mi.day, 'YYYY-MM-DD') as d from mi) x), '[]'::jsonb),
           coalesce((select jsonb_agg(jsonb_build_object('branch_id', pb.branch_id, 'name', pb.branch_name,
                                                         'count', pb.n, 'dates', pb.dates) order by pb.sort)
                       from pb), '[]'::jsonb)
      into v_n, v_list, v_branches;
    if v_n > 0 then
      v_warn := v_warn || jsonb_build_object('key', 'missing_daily_closes', 'count', v_n, 'dates', v_list,
                                             'branches', v_branches);
$n2$,
  $o3$jsonb_build_object('treasury_id', t.id, 'name', t.name, 'balance_cents', b.bal)$o3$,
  $n3$jsonb_build_object('treasury_id', t.id, 'name', t.name, 'balance_cents', b.bal,
                                                              'branch_id', t.branch_id)$n3$,
  $o4$                                                              'last_checked_on', t.last_checked_on)
$o4$,
  $n4$                                                              'last_checked_on', t.last_checked_on,
                                                              'branch_id', t.branch_id)
$n4$,
  $o5$                                                              'due_date', r.next_due_date, 'amount_cents', r.amount_cents)
$o5$,
  $n5$                                                              'due_date', r.next_due_date, 'amount_cents', r.amount_cents,
                                                              'branch_id', r.branch_id)
$n5$
]);

drop function pg_temp.acc_suc_patch(text, text[]);
drop function pg_temp.acc_suc_comment(text, text, text);

notify pgrst, 'reload schema';
