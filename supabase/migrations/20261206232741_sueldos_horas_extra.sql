-- Horas extra con la cantidad de horas (HUB, lista de los socios del 06/12/2026): «Agregar la posibilidad de cargar pago
-- de "Horas extra". Desplegable con nombre de empleado, cantidad de horas, monto abonado».
--
-- Las horas extra ya se cargaban (22/11, `acc_sueldos_y_caja`), pero solo con la plata. Ahora cada pago de horas extra
-- puede decir cuántas horas fueron (`acc_payroll_movements.hours`), y la planilla de Sueldos las suma por persona.
-- La plata sigue igual: se paga aparte del sueldo y no baja el saldo.

-- Si una lectura larga tiene tomada la tabla, mejor fallar en 5 s y reintentar que frenar el salón esperando.
set local lock_timeout = '5s';

alter table public.acc_payroll_movements
  add column hours numeric(5, 2),
  add constraint apm_hours check (hours is null or (hours > 0 and hours <= 300)),
  add constraint apm_hours_overtime check (hours is null or overtime);
comment on column public.acc_payroll_movements.hours is
  'Horas extra: cuántas horas fueron (vacío = no se dijo). Solo en las horas extra.';

-- El pago de sueldo, con las horas (las pantallas de antes no las mandan: queda vacío).
drop function public.acc_payroll_prepare(uuid, uuid, uuid, date, text, boolean, date, date);

create function public.acc_payroll_prepare(
  p_tenant_id uuid,
  p_client_ref uuid,
  p_employee_id uuid,
  p_month date,
  p_kind text,
  p_off_books boolean default false,
  p_period_from date default null,
  p_period_to date default null,
  p_hours numeric default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.acc_assert_writer(p_tenant_id);
  if p_kind is null or p_kind not in ('advance', 'payment', 'overtime') or p_client_ref is null then
    perform private.acc_raise('invalid_payload', '{"field":"kind"}');
  end if;
  if p_period_from is not null and p_period_to is not null and p_period_to < p_period_from then
    perform private.acc_raise('invalid_payload', '{"field":"period_to"}');
  end if;
  -- Las horas, solo en las horas extra, y razonables (de un rato a un mes entero).
  if p_hours is not null and (p_kind <> 'overtime' or p_hours <= 0 or p_hours > 300) then
    perform private.acc_raise('invalid_payload', '{"field":"hours"}');
  end if;
  if not exists (select 1 from public.acc_employees e where e.id = p_employee_id and e.tenant_id = p_tenant_id) then
    perform private.acc_raise('invalid_payload', '{"field":"employee_id"}');
  end if;
  insert into public.acc_payroll_movements (tenant_id, employee_id, month, kind, overtime, client_ref, created_by,
                                            off_books, period_from, period_to, hours)
  values (p_tenant_id, p_employee_id, date_trunc('month', p_month)::date,
          case when p_kind = 'overtime' then 'payment' else p_kind end, p_kind = 'overtime',
          p_client_ref, (select auth.uid()), coalesce(p_off_books, false), p_period_from, p_period_to,
          round(p_hours, 2))
  on conflict (tenant_id, client_ref) do nothing;
end;
$$;

revoke all on function public.acc_payroll_prepare(uuid, uuid, uuid, date, text, boolean, date, date, numeric)
  from public, anon;
grant execute on function public.acc_payroll_prepare(uuid, uuid, uuid, date, text, boolean, date, date, numeric)
  to authenticated;

-- La planilla de Sueldos: las horas de cada pago de horas extra y cuántas suma cada persona en el mes.
create function pg_temp.horas_extra_patch(p_fn regprocedure, p_old text, p_new text)
returns void
language plpgsql
as $$
declare
  v_def text := pg_get_functiondef(p_fn);
  v_hits integer := (length(v_def) - length(replace(v_def, p_old, ''))) / length(p_old);
begin
  if v_hits <> 1 then
    raise exception 'horas_extra_patch: el fragmento aparece % veces en % (tenía que ser una)', v_hits, p_fn;
  end if;
  execute replace(v_def, p_old, p_new);
end;
$$;

select pg_temp.horas_extra_patch(
  'public.acc_report_payroll(uuid, date, uuid)'::regprocedure,
  $old$m.off_books, m.period_from, m.period_to,$old$,
  $new$m.off_books, m.period_from, m.period_to, m.hours,$new$
);

select pg_temp.horas_extra_patch(
  'public.acc_report_payroll(uuid, date, uuid)'::regprocedure,
  $old$'overtime_cents', coalesce((select sum(mov.total_cents) from mov
                                        where mov.employee_id = e.id and mov.kind = 'overtime'), 0),$old$,
  $new$'overtime_cents', coalesce((select sum(mov.total_cents) from mov
                                        where mov.employee_id = e.id and mov.kind = 'overtime'), 0),
           'overtime_hours', (select sum(mov.hours) from mov
                               where mov.employee_id = e.id and mov.kind = 'overtime'),$new$
);

select pg_temp.horas_extra_patch(
  'public.acc_report_payroll(uuid, date, uuid)'::regprocedure,
  $old$'off_books', mov.off_books, 'period_from', mov.period_from,
                                     'period_to', mov.period_to)$old$,
  $new$'off_books', mov.off_books, 'period_from', mov.period_from,
                                     'period_to', mov.period_to, 'hours', mov.hours)$new$
);
