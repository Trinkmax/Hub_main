-- ============================================================
-- Administración · saldos iniciales por sucursal y el día en que cobran los sueldos (01/12/2026)
-- ============================================================
-- Dos pedidos de los socios del 30/11/2026:
--
-- A. «Hay un apartado para cargar los saldos iniciales, pero no se puede seleccionar una sola sucursal.»
--    Hasta hoy la apertura era UNA para todo el bar: el primer asiento de apertura dejaba los saldos
--    iniciales cargados para siempre. Ahora cada sucursal carga los suyos una vez (cada una con sus cajas y lo
--    que les debía a sus proveedores), como el resto de Administración desde la entrega 1:
--      1. El índice único `adoc_one_opening_uq` (una apertura por bar) pasa a ser uno por sucursal, y
--         `acc_check_document` mira «ya hay saldos iniciales» (`opening_exists`) por sucursal. Una apertura
--         sin sucursal (de todo el bar) cubre a todas, y «Arrancar en cero» sigue siendo de todo el bar.
--      2. `acc_void_doc`: anular una apertura deja los saldos iniciales «pendientes» solo si no queda otra.
--      3. `acc_set_document_branch`: una apertura no se pasa a una sucursal que ya tiene la suya.
--    `acc_write_document` no cambia: guardar cualquier apertura deja el bar con saldos iniciales cargados.
--    La numeración de los asientos tampoco: las aperturas tienen la fecha de arranque y quedan primeras.
--
-- B. Gastos fijos de sueldos: «los de noviembre se pagan el 6 de diciembre y yo los veo en noviembre; siempre
--    es el 6. Que nos dé la opción de poner el vencimiento como le ponemos a lo otro» y «a cada uno cuándo
--    cobra, porque cobran distintos días».
--      4. `acc_settings.payroll_pay_day` + `payroll_pay_next_month`: el día en que vencen los sueldos de un mes
--         y si es del mes siguiente. Vacío = el último día del mes (lo de siempre). Lo guarda
--         `acc_save_payroll_schedule` (nueva, con auditoría).
--      5. `acc_employees.pay_day`: el día en que cobra cada persona, si no es el de todos.
--         `acc_save_employee` lo recibe (ausente = no se toca; vacío = el de todos).
--      6. `acc_report_payroll` devuelve `pay_day` de cada persona y `schedule` (claves nuevas en el JSON: una
--         app que no las conoce sigue andando igual).
--
-- Todo aditivo: columnas nuevas sin reescribir filas (vacías o con un default constante) y parches de pocos
-- renglones. Cada parche reemplaza un fragmento que tiene que aparecer exactamente una vez (el método de
-- `pos_estaciones_mozos_avisos`): si la función cambió y el fragmento no está, la migración no se aplica.

set local lock_timeout = '5s';

create function pg_temp.saldos_cobro_patch(p_fn regprocedure, p_old text, p_new text)
returns void
language plpgsql
as $$
declare
  v_def text := pg_get_functiondef(p_fn);
  v_hits integer := (length(v_def) - length(replace(v_def, p_old, ''))) / length(p_old);
begin
  if v_hits <> 1 then
    raise exception 'saldos_cobro_patch: el fragmento aparece % veces en % (tenía que ser una)', v_hits, p_fn;
  end if;
  execute replace(v_def, p_old, p_new);
end;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- A.1 Una apertura por sucursal
-- ─────────────────────────────────────────────────────────────────────────────
-- El candado de la base: una apertura vigente por sucursal (antes, una por bar). Como el del cierre del día
-- (`adoc_close_day_uq`): sin sucursal cuenta como una más (`nulls not distinct`). Que una sin sucursal cubra a
-- todas lo cuida `acc_check_document` (abajo).
create unique index adoc_one_opening_per_branch_uq
  on public.acc_documents (tenant_id, branch_id) nulls not distinct
  where status = 'posted' and kind = 'opening';

drop index public.adoc_one_opening_uq;

select pg_temp.saldos_cobro_patch(
  'private.acc_check_document(uuid, jsonb, jsonb)'::regprocedure,
  $old$    if s.opening_status <> 'pending' and v_replaces is null then
      perform private.acc_raise('opening_exists', w);
    end if;$old$,
  $new$    -- Una apertura por sucursal (01/12/2026). Una sin sucursal (de todo el bar) cubre a todas, y «Arrancar en
    -- cero» sigue siendo de todo el bar.
    if v_replaces is null and (s.opening_status = 'skipped' or exists (
         select 1 from public.acc_documents x
          where x.tenant_id = p_tenant and x.kind = 'opening' and x.status = 'posted'
            and (x.branch_id is null
                 or (select private.acc_document_branch(p_tenant, p_n)) is null
                 or x.branch_id = (select private.acc_document_branch(p_tenant, p_n))))) then
      perform private.acc_raise('opening_exists', w);
    end if;$new$
);

-- ─────────────────────────────────────────────────────────────────────────────
-- A.2 Anular una apertura: «pendientes» solo si no queda ninguna
-- ─────────────────────────────────────────────────────────────────────────────
select pg_temp.saldos_cobro_patch(
  'private.acc_void_doc(uuid, uuid, text, uuid, text)'::regprocedure,
  $old$    update public.acc_settings s set opening_status = 'pending' where s.tenant_id = p_tenant and s.opening_status = 'posted';$old$,
  $new$    -- Vuelve a «pendientes» cuando no queda ninguna apertura vigente (una por sucursal desde el 01/12/2026).
    update public.acc_settings s set opening_status = 'pending'
     where s.tenant_id = p_tenant and s.opening_status = 'posted'
       and not exists (select 1 from public.acc_documents x
                        where x.tenant_id = p_tenant and x.kind = 'opening' and x.status = 'posted');$new$
);

-- ─────────────────────────────────────────────────────────────────────────────
-- A.3 Cambiar de sucursal una apertura
-- ─────────────────────────────────────────────────────────────────────────────
select pg_temp.saldos_cobro_patch(
  'public.acc_set_document_branch(uuid, uuid, uuid, text)'::regprocedure,
  $old$  perform set_config('acc.branch_move', p_tenant_id::text, true);$old$,
  $new$  -- Una apertura por sucursal (01/12/2026): no se pasa a una sucursal que ya tiene la suya.
  if v_doc.kind = 'opening' and v_doc.status = 'posted' and exists (
       select 1 from public.acc_documents x
        where x.tenant_id = p_tenant_id and x.kind = 'opening' and x.status = 'posted' and x.id <> v_doc.id
          and (x.branch_id is null or x.branch_id = v_branch)) then
    perform private.acc_raise('opening_exists', jsonb_build_object('document_id', p_document_id));
  end if;
  perform set_config('acc.branch_move', p_tenant_id::text, true);$new$
);

-- ─────────────────────────────────────────────────────────────────────────────
-- B.4 Cuándo vencen los sueldos de un mes
-- ─────────────────────────────────────────────────────────────────────────────
alter table public.acc_settings
  add column payroll_pay_day smallint,
  add column payroll_pay_next_month boolean not null default false;

alter table public.acc_settings
  add constraint acc_settings_payroll_pay_day_check check (payroll_pay_day between 1 and 31);

comment on column public.acc_settings.payroll_pay_day is
  'El día en que vencen los sueldos de un mes (Gastos fijos › la fila de los sueldos). Vacío = el último día del mes. Si el mes no tiene ese día, el último. Cada persona puede tener el suyo (acc_employees.pay_day).';
comment on column public.acc_settings.payroll_pay_next_month is
  'Los sueldos de un mes vencen en el mes siguiente (los de noviembre, el 6 de diciembre). Solo cuenta con payroll_pay_day.';

-- ─────────────────────────────────────────────────────────────────────────────
-- B.5 El día en que cobra cada persona
-- ─────────────────────────────────────────────────────────────────────────────
alter table public.acc_employees add column pay_day smallint;

alter table public.acc_employees
  add constraint acc_employees_pay_day_check check (pay_day between 1 and 31);

comment on column public.acc_employees.pay_day is
  'El día en que cobra esta persona, si no es el de todos (acc_settings.payroll_pay_day). El mes lo dice acc_settings.payroll_pay_next_month. Vacío = el de todos.';

-- acc_save_employee: ausente = no se toca; vacío = el de todos.
select pg_temp.saldos_cobro_patch(
  'public.acc_save_employee(uuid, jsonb)'::regprocedure,
  $old$  v_branch uuid;$old$,
  $new$  v_branch uuid;
  -- El día en que cobra (01/12/2026): la clave ausente no lo toca; vacía, vuelve al de todos.
  v_pay_day_set boolean := p_employee ? 'pay_day';
  v_pay_day_raw text := nullif(btrim(coalesce(p_employee ->> 'pay_day', '')), '');
  v_pay_day smallint;$new$
);

select pg_temp.saldos_cobro_patch(
  'public.acc_save_employee(uuid, jsonb)'::regprocedure,
  $old$perform public.acc_assert_writer(p_tenant_id);$old$,
  $new$perform public.acc_assert_writer(p_tenant_id);
  if v_pay_day_raw is not null then
    if v_pay_day_raw !~ '^[0-9]{1,2}$' or v_pay_day_raw::integer not between 1 and 31 then
      perform private.acc_raise('invalid_payload', '{"field":"pay_day"}');
    end if;
    v_pay_day := v_pay_day_raw::smallint;
  end if;$new$
);

select pg_temp.saldos_cobro_patch(
  'public.acc_save_employee(uuid, jsonb)'::regprocedure,
  $old$notes, created_by, updated_by,$old$,
  $new$notes, pay_day, created_by, updated_by,$new$
);

select pg_temp.saldos_cobro_patch(
  'public.acc_save_employee(uuid, jsonb)'::regprocedure,
  $old$v_notes, v_uid, v_uid, v_branch)$old$,
  $new$v_notes, v_pay_day, v_uid, v_uid, v_branch)$new$
);

select pg_temp.saldos_cobro_patch(
  'public.acc_save_employee(uuid, jsonb)'::regprocedure,
  $old$branch_id = coalesce(v_branch, e.branch_id),$old$,
  $new$branch_id = coalesce(v_branch, e.branch_id),
           pay_day = case when v_pay_day_set then v_pay_day else e.pay_day end,$new$
);

select pg_temp.saldos_cobro_patch(
  'public.acc_save_employee(uuid, jsonb)'::regprocedure,
  $old$jsonb_build_object('active', v_active, 'pay_frequency', v_freq)$old$,
  $new$jsonb_build_object('active', v_active, 'pay_frequency', v_freq)
      || case when v_pay_day_set then jsonb_build_object('pay_day', v_pay_day) else '{}'::jsonb end$new$
);

-- ─────────────────────────────────────────────────────────────────────────────
-- B.6 La planilla de Sueldos dice cuándo cobra cada uno y cuándo vencen los de todos
-- ─────────────────────────────────────────────────────────────────────────────
select pg_temp.saldos_cobro_patch(
  'public.acc_report_payroll(uuid, date, uuid)'::regprocedure,
  $old$'pay_frequency', e.pay_frequency, 'active', e.active,$old$,
  $new$'pay_frequency', e.pay_frequency, 'pay_day', e.pay_day, 'active', e.active,$new$
);

select pg_temp.saldos_cobro_patch(
  'public.acc_report_payroll(uuid, date, uuid)'::regprocedure,
  $old$'month', v_month, 'employees', v_rows, 'accrual', v_accrual, 'accruals', v_accruals$old$,
  $new$'month', v_month, 'employees', v_rows, 'accrual', v_accrual, 'accruals', v_accruals,
    'schedule', (select jsonb_build_object('pay_day', st.payroll_pay_day, 'next_month', st.payroll_pay_next_month)
                   from public.acc_settings st where st.tenant_id = p_tenant_id)$new$
);

-- ─────────────────────────────────────────────────────────────────────────────
-- B.4 (sigue) Guardar cuándo vencen los sueldos
-- ─────────────────────────────────────────────────────────────────────────────
create function public.acc_save_payroll_schedule(p_tenant_id uuid, p_pay_day smallint, p_next_month boolean)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_day smallint := p_pay_day;
  -- Sin día no hay «mes siguiente»: vuelve a ser el último día del mes.
  v_next boolean := p_pay_day is not null and coalesce(p_next_month, false);
  v_old_day smallint;
  v_old_next boolean;
begin
  perform public.acc_assert_writer(p_tenant_id);
  perform pg_advisory_xact_lock(private.acc_lock_key(p_tenant_id));
  if v_day is not null and v_day not between 1 and 31 then
    perform private.acc_raise('invalid_payload', '{"field":"pay_day"}');
  end if;
  select s.payroll_pay_day, s.payroll_pay_next_month into v_old_day, v_old_next
    from public.acc_settings s where s.tenant_id = p_tenant_id for update;
  if not found then
    perform private.acc_raise('not_set_up', '{}');
  end if;
  if v_old_day is not distinct from v_day and v_old_next = v_next then
    return jsonb_build_object('pay_day', v_day, 'next_month', v_next, 'changed', false);
  end if;
  update public.acc_settings s
     set payroll_pay_day = v_day, payroll_pay_next_month = v_next, updated_by = v_uid
   where s.tenant_id = p_tenant_id;
  perform private.acc_audit(p_tenant_id, v_uid, 'acc_settings.updated', 'acc_settings', p_tenant_id,
    jsonb_build_object('fields', jsonb_build_array('payroll_pay_day', 'payroll_pay_next_month'),
                       'from', jsonb_build_object('pay_day', v_old_day, 'next_month', v_old_next),
                       'to', jsonb_build_object('pay_day', v_day, 'next_month', v_next)));
  return jsonb_build_object('pay_day', v_day, 'next_month', v_next, 'changed', true);
end;
$$;

comment on function public.acc_save_payroll_schedule(uuid, smallint, boolean) is
  'Cuándo vencen los sueldos de un mes (Gastos fijos › la fila de los sueldos): el día y si es del mes siguiente. Sin día, el último del mes. Solo quien carga en Administración.';

revoke all on function public.acc_save_payroll_schedule(uuid, smallint, boolean) from public, anon;
grant execute on function public.acc_save_payroll_schedule(uuid, smallint, boolean) to authenticated, service_role;
