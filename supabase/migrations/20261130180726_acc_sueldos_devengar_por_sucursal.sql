-- Sueldos: un devengamiento por mes y por sucursal (pedido de Nacho, 30/11/2026: «Uno por sucursal»).
--
-- «Devengar» es un asiento manual (D Sueldos y jornales / H Sueldos a pagar [Personal]) anotado en
-- `acc_payroll_accruals` por su `client_ref`. Hasta hoy era uno por mes para todo el bar. Desde ahora la pantalla
-- manda la sucursal en el comprobante (`branch_id`, que `private.acc_document_branch` ya respeta en un asiento
-- manual) y cada sucursal devenga lo suyo. Lo de antes (un asiento sin sucursal) sigue valiendo para todas.
--
-- Esta migración solo cambia el informe `acc_report_payroll`:
--   · `accruals`: los devengamientos vigentes del mes, cada uno con su `branch_id` (vacía = de todo el bar). Con
--     `p_branch_id`, los de esa sucursal y los de todo el bar.
--   · `accrual` (lo de siempre, para las pantallas y Tex de antes): el último de esos.
-- La firma no cambia (mismos permisos). No borra nada ni toca permisos.
--
-- Va como parche sobre la definición aplicada (la de `acc_sueldos_y_caja`, 23/11) y cada parte tiene que aparecer
-- exactamente una vez. Candado de entrada: el md5 del cuerpo (`prosrc`). Es el mismo en producción y en la base que
-- arma CI con las migraciones del repo (comprobado el 30/11 rehaciendo la cadena de parches); el del encabezado
-- podría cambiar con la versión de Postgres, por eso no se usa.

do $migration$
declare
  v_fn regprocedure := 'public.acc_report_payroll(uuid,date,uuid)'::regprocedure;
  v_def text := pg_get_functiondef(v_fn);
  v_src text := (select p.prosrc from pg_catalog.pg_proc p where p.oid = v_fn);
  v_new text;
  v_old text[] := array[
$old1$  v_accrual jsonb;
begin$old1$,
$old2$  select jsonb_build_object('document_id', d.id, 'date', d.accounting_date, 'amount_cents', d.total_cents)
    into v_accrual
    from public.acc_payroll_accruals a
    join public.acc_bundles b on b.client_ref = a.client_ref and b.tenant_id = a.tenant_id
    join public.acc_documents d on d.bundle_id = b.id and d.tenant_id = b.tenant_id and d.status = 'posted'
   where a.tenant_id = p_tenant_id and a.month = v_month
   order by d.seq desc
   limit 1;

  return jsonb_build_object('month', v_month, 'employees', v_rows, 'accrual', v_accrual);$old2$
  ];
  v_rep text[] := array[
$new1$  v_accrual jsonb;
  v_accruals jsonb;
begin$new1$,
$new2$  -- Un devengamiento por mes y por sucursal (30/11/2026): el comprobante dice de qué sucursal es; vacía = de todo
  -- el bar (los de antes, o un bar de una sola sucursal). Con p_branch_id, los de esa sucursal y los de todo el bar.
  select coalesce(jsonb_agg(jsonb_build_object(
           'document_id', x.id, 'date', x.accounting_date, 'amount_cents', x.total_cents, 'branch_id', x.branch_id
         ) order by x.seq desc), '[]'::jsonb)
    into v_accruals
    from (
      select d.id, d.accounting_date, d.total_cents, d.branch_id, d.seq
        from public.acc_payroll_accruals a
        join public.acc_bundles b on b.client_ref = a.client_ref and b.tenant_id = a.tenant_id
        join public.acc_documents d on d.bundle_id = b.id and d.tenant_id = b.tenant_id and d.status = 'posted'
       where a.tenant_id = p_tenant_id and a.month = v_month
         and (p_branch_id is null or d.branch_id is null or d.branch_id = p_branch_id)
    ) x;

  -- El de siempre (las pantallas y Tex de antes): el último de los que entran.
  v_accrual := case when jsonb_array_length(v_accruals) > 0 then (v_accruals -> 0) - 'branch_id' end;

  return jsonb_build_object(
    'month', v_month, 'employees', v_rows, 'accrual', v_accrual, 'accruals', v_accruals
  );$new2$
  ];
  v_count integer;
begin
  if md5(v_src) <> 'cbae28ee25fee82609ed302431391aba' then
    raise exception 'acc_report_payroll no es la que se esperaba (md5 del cuerpo %): revisar el parche', md5(v_src);
  end if;
  v_new := v_def;
  for i in 1 .. array_length(v_old, 1) loop
    v_count := (length(v_new) - length(replace(v_new, v_old[i], ''))) / length(v_old[i]);
    if v_count <> 1 then
      raise exception 'acc_report_payroll: la parte % aparece % veces (tiene que ser una)', i, v_count;
    end if;
    v_new := replace(v_new, v_old[i], v_rep[i]);
  end loop;
  execute v_new;
end
$migration$;

comment on function public.acc_report_payroll(uuid, date, uuid) is
  'La planilla de Sueldos de un mes. Con p_branch_id, la gente de esa sucursal. accruals: los devengamientos '
  'vigentes del mes con su sucursal (uno por sucursal desde el 30/11/2026; vacía = de todo el bar); accrual: el último.';
