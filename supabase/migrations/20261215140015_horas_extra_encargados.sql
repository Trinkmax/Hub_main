-- ═════════════════════════════════════════════════════════════════════════════
-- Horas extra que cargan los encargados (audios de un socio, 14/12/2026)
-- ═════════════════════════════════════════════════════════════════════════════
-- «Necesito un espacio en el sistema para poder cargar las horas extra de los empleados […] poder separar eso en
-- ambas sucursales […] cargar la hora extra, cuántas, el empleado y el monto que se pagó, para poder hacer también un
-- control mensual de eso» y «si le podés dar el permiso a los encargados […] ellos van a ser los que lo van a cargar
-- al final del turno».
--
-- Cómo queda:
--   · `acc_overtime`: una fila por «X hizo N horas extra el día D en la sucursal S y se le pagaron $ A». La carga el
--     encargado al cerrar (permiso nuevo `overtime`, de fábrica en el Encargado) o un socio. No es un comprobante:
--     espera, como un retiro de la caja del salón, a que un socio la pase a los libros (`acc_client_ref`).
--   · Si se le pagó del cajón de un turno abierto, se anota además el retiro de la caja (`pos_cash_move`, destino
--     «horas extra», la función de siempre) para que el arqueo cierre. La fila apunta a ese retiro y en los libros
--     vale lo del retiro.
--   · `acc_overtime_report`: el control del mes, por sucursal: lo cargado acá, las horas extra que un socio cargó
--     directo en Sueldos y los retiros «horas extra» de la caja que no pasaron por acá (los de una app vieja).
--   · Sueldos cuenta lo que espera desde que se carga (`acc_report_payroll` › `pending_overtime`), como los retiros, y
--     los retiros dicen sus horas (`pending_cash` y `acc_pos_cash_pending` › `hours`).
--
-- Las funciones de siempre se cambian por parches sobre su texto: si el texto no es el esperado, la migración frena sin
-- tocar nada. No borra nada ni reescribe filas de nadie.

create function pg_temp.encargado_horas_patch(p_fn regprocedure, p_old text, p_new text)
returns void
language plpgsql
as $$
declare
  v_def text := pg_get_functiondef(p_fn);
  v_hits integer := (length(v_def) - length(replace(v_def, p_old, ''))) / length(p_old);
begin
  if v_hits <> 1 then
    raise exception 'encargado_horas_patch: el fragmento aparece % veces en % (tenía que ser una): %', v_hits, p_fn, p_old;
  end if;
  execute replace(v_def, p_old, p_new);
end;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. El permiso (espejo en lib/tenant/permissions.ts). De fábrica, el Encargado.
-- ─────────────────────────────────────────────────────────────────────────────

select pg_temp.encargado_horas_patch('private.all_permissions()'::regprocedure,
  $a$'purchasing', 'accounting_purchases'$a$, $b$'purchasing', 'accounting_purchases', 'overtime'$b$);

select pg_temp.encargado_horas_patch('private.role_permissions(public.tenant_role)'::regprocedure,
  $a$'reservations_export', 'menu_availability', 'accounting_purchases']$a$,
  $b$'reservations_export', 'menu_availability', 'accounting_purchases', 'overtime']$b$);

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. La tabla
-- ─────────────────────────────────────────────────────────────────────────────

create table public.acc_overtime (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  -- Dónde se hicieron (y se pagaron): la sucursal del encargado que las carga.
  branch_id uuid not null,
  employee_id uuid not null,
  -- El día de servicio: la madrugada es de la noche anterior.
  day date not null,
  hours numeric(5, 2) not null check (hours > 0 and hours <= 24),
  amount_cents bigint not null check (amount_cents between 1 and 100000000000),
  note text check (note is null or char_length(note) between 1 and 160),
  -- Salió del cajón de un turno: el retiro que se anotó con ella. En los libros vale lo del retiro.
  pos_cash_movement_id uuid unique references public.pos_cash_movements (id),
  -- Sin retiro: el comprobante con que un socio la pasó a los libros, o que dijo que no va.
  acc_client_ref uuid,
  acc_dismissed_at timestamptz,
  acc_dismissed_by uuid references auth.users (id) on delete set null,
  idempotency_key text check (idempotency_key is null or char_length(idempotency_key) between 8 and 80),
  created_by uuid references auth.users (id) on delete set null,
  created_by_name text,
  updated_by uuid references auth.users (id) on delete set null,
  voided_at timestamptz,
  voided_by uuid references auth.users (id) on delete set null,
  voided_by_name text,
  void_reason text check (void_reason is null or char_length(void_reason) <= 200),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint acc_overtime_branch_fk foreign key (branch_id, tenant_id) references public.branches (id, tenant_id),
  constraint acc_overtime_employee_fk foreign key (employee_id, tenant_id)
    references public.acc_employees (id, tenant_id),
  constraint acc_overtime_key_uq unique (tenant_id, idempotency_key),
  constraint acc_overtime_void_check check ((voided_at is null) = (voided_by_name is null and void_reason is null))
);

comment on table public.acc_overtime is
  'Horas extra que carga el equipo (el encargado al cerrar) o un socio: quién, cuántas horas, cuánto se le pagó, qué día y '
  'en qué sucursal. Esperan a que un socio las pase a los libros. Se escriben por acc_overtime_save y compañía.';

create index acc_overtime_month_idx on public.acc_overtime (tenant_id, day);
create index acc_overtime_employee_idx on public.acc_overtime (tenant_id, employee_id, day);
create index acc_overtime_branch_idx on public.acc_overtime (branch_id, day);
create index acc_overtime_ref_idx on public.acc_overtime (tenant_id, acc_client_ref) where acc_client_ref is not null;

create trigger acc_overtime_updated_at before update on public.acc_overtime
  for each row execute function public.set_updated_at();

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. Quién: los socios (todo el bar), la contadora (para mirar) y el equipo (sus sucursales)
-- ─────────────────────────────────────────────────────────────────────────────

-- Los bares donde quien llama carga horas extra como parte del equipo: un rol con el permiso `overtime` (el encargado,
-- de fábrica) o un dueño con el nivel «solo compras y pagos». Con Administración prendida. Los socios (nivel completo)
-- van por `acc_writer_tenant_ids()`.
create function public.acc_overtime_staff_tenant_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select m.tenant_id
    from public.memberships m
    join public.tenants t on t.id = m.tenant_id
   where m.user_id = (select auth.uid())
     and t.feature_flags -> 'accounting' = 'true'::jsonb
     and (
       (m.role not in ('owner', 'accountant')
        and 'overtime' = any (private.member_permissions(m.tenant_id, m.role, m.role_ids)))
       or (m.role = 'owner' and exists (
             select 1 from public.acc_access a
              where a.tenant_id = m.tenant_id and a.user_id = m.user_id and a.revoked_at is null
                and a.scope = 'purchases'))
     )
$$;

-- Qué puede quien llama: 'full' (socio: todo el bar y los libros), 'read' (la contadora: mira), 'staff' (carga y
-- corrige en sus sucursales) o null. Sin la puesta en marcha de Administración, nada.
create function private.acc_overtime_level(p_tenant_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when not exists (select 1 from public.acc_settings s where s.tenant_id = p_tenant_id) then null
    when p_tenant_id in (select public.acc_writer_tenant_ids()) then 'full'
    when p_tenant_id in (select public.acc_overtime_staff_tenant_ids()) then 'staff'
    when p_tenant_id in (select public.acc_reader_tenant_ids()) then 'read'
  end
$$;

-- ¿Está en los libros? Un comprobante vigente con esa referencia.
create function private.acc_ref_posted(p_tenant_id uuid, p_client_ref uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_client_ref is not null and exists (
    select 1 from public.acc_bundles b
      join public.acc_documents d on d.bundle_id = b.id and d.tenant_id = b.tenant_id and d.status = 'posted'
     where b.tenant_id = p_tenant_id and b.client_ref = p_client_ref)
$$;

alter table public.acc_overtime enable row level security;

-- Leen: quien lee Administración entera, todo el bar; el equipo que carga horas extra, las de sus sucursales. Nadie
-- escribe directo: se carga, se corrige y se anula por las funciones, que validan y dejan auditoría.
create policy acc_overtime_select_readers on public.acc_overtime for select to authenticated
  using (tenant_id in (select public.acc_reader_tenant_ids()));
create policy acc_overtime_select_staff on public.acc_overtime for select to authenticated
  using (tenant_id in (select public.acc_overtime_staff_tenant_ids())
         and branch_id = any (public.user_branch_ids(tenant_id)));

revoke all on public.acc_overtime from anon, authenticated;
grant select on public.acc_overtime to authenticated;
grant select, insert, update, delete on public.acc_overtime to service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. A quién: el equipo de Sueldos (solo nombres), lo que se suele pagar la hora y los turnos abiertos
-- ─────────────────────────────────────────────────────────────────────────────

-- Lo que necesita el formulario: quiénes (activos, solo nombres y dónde trabajan), cuánto se le pagó la hora la
-- última vez a cada uno (para proponer el monto), lo que se suele pagar en el bar, en qué sucursales puede cargar y
-- los turnos abiertos de la caja (si quien carga puede sacar plata del cajón). Ni sueldos ni saldos.
create function public.acc_overtime_people(p_tenant_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_level text := private.acc_overtime_level(p_tenant_id);
  v_branches uuid[];
  v_cash boolean;
begin
  if (select auth.uid()) is null then
    raise exception 'unauthenticated' using errcode = '42501';
  end if;
  if v_level is null or v_level = 'read' then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  v_branches := public.user_branch_ids(p_tenant_id);
  -- Sacar plata del cajón: la caja (o ser dueño) con el punto de venta prendido.
  select (m.role = 'owner' or 'cash' = any (private.member_permissions(m.tenant_id, m.role, m.role_ids)))
         and t.feature_flags ->> 'pos' = 'true'
    into v_cash
    from public.memberships m
    join public.tenants t on t.id = m.tenant_id
   where m.tenant_id = p_tenant_id and m.user_id = (select auth.uid());

  return (
    with paid as (
      -- Lo cargado acá y, para un socio, también lo que se cargó directo en Sueldos (con sus horas). El equipo no ve
      -- los comprobantes de Sueldos: su tarifa sale solo de lo que cargó el equipo.
      select o.employee_id, o.day, o.created_at, o.amount_cents::numeric / o.hours as rate
        from public.acc_overtime o
        left join public.pos_cash_movements pm on pm.id = o.pos_cash_movement_id
       where o.tenant_id = p_tenant_id and o.voided_at is null and pm.voided_at is null
         and o.day >= current_date - 120
      union all
      select m.employee_id, d.accounting_date, m.created_at, d.total_cents::numeric / m.hours
        from public.acc_payroll_movements m
        join public.acc_bundles b on b.client_ref = m.client_ref and b.tenant_id = m.tenant_id
        join public.acc_documents d on d.bundle_id = b.id and d.tenant_id = b.tenant_id and d.status = 'posted'
                                   and d.kind = 'cash_movement'
       where v_level = 'full' and m.tenant_id = p_tenant_id and m.overtime and m.hours > 0
         and d.accounting_date >= current_date - 120
    ), last_rate as (
      select distinct on (p.employee_id) p.employee_id, round(p.rate)::bigint as rate_cents, p.day
        from paid p
       order by p.employee_id, p.day desc, p.created_at desc
    ), recent as (
      select p.employee_id, count(*) as n from paid p where p.day >= current_date - 45 group by p.employee_id
    )
    select jsonb_build_object(
      'level', v_level,
      'branches', to_jsonb(v_branches),
      'people', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'id', e.id, 'name', e.name, 'branch_id', e.branch_id,
                 'rate_cents', lr.rate_cents, 'recent', coalesce(r.n, 0))
               order by e.sort, lower(e.name))
          from public.acc_employees e
          left join last_rate lr on lr.employee_id = e.id
          left join recent r on r.employee_id = e.id
         where e.tenant_id = p_tenant_id and e.active), '[]'::jsonb),
      -- Lo que se suele pagar la hora en el bar: la mediana de lo último (para quien todavía no tiene).
      'usual_rate_cents', (
        select round(percentile_cont(0.5) within group (order by p.rate))::bigint
          from paid p where p.day >= current_date - 60),
      'shifts', case when coalesce(v_cash, false) then coalesce((
        select jsonb_agg(jsonb_build_object(
                 'id', sh.id, 'branch_id', sh.branch_id, 'service_day', sh.service_day, 'label', sh.label)
               order by sh.opened_at)
          from public.pos_shifts sh
         where sh.tenant_id = p_tenant_id and sh.status = 'open' and not sh.is_practice
           and sh.branch_id = any (v_branches)), '[]'::jsonb) else '[]'::jsonb end,
      'service_day', private.pos_service_day(p_tenant_id)
    )
  );
end;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 5. Cargar y corregir
-- ─────────────────────────────────────────────────────────────────────────────

-- p_entry: { id?, branch_id, employee_id, day, hours, amount_cents, note?, shift_id?, idempotency_key? }
--   · Sin `id`: una nueva. Con `shift_id` salió del cajón de ese turno (abierto): se anota también el retiro con
--     `pos_cash_move` y el día es el del turno. Con la misma `idempotency_key` no se anota dos veces.
--   · Con `id`: corregir una que todavía no está en los libros. La que salió del cajón cambia solo las horas y la nota
--     (la plata ya salió del cajón: para otro monto o para otra persona, se anula y se carga de nuevo).
-- El equipo carga y corrige en sus sucursales, desde 45 días atrás; un socio, en cualquiera y cualquier día pasado.
create function public.acc_overtime_save(p_tenant_id uuid, p_entry jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_level text := private.acc_overtime_level(p_tenant_id);
  v_today date := private.pos_service_day(p_tenant_id);
  v_id uuid;
  v_branch uuid;
  v_employee uuid;
  v_day date;
  v_hours numeric;
  v_amount bigint;
  v_note text;
  v_shift uuid;
  v_key text;
  v_row public.acc_overtime;
  v_sh public.pos_shifts;
  v_move jsonb;
  v_movement uuid;
  v_ref uuid;
begin
  if v_uid is null then
    raise exception 'unauthenticated' using errcode = '42501';
  end if;
  if v_level is null or v_level = 'read' then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_entry is null or jsonb_typeof(p_entry) <> 'object' then
    perform private.acc_raise('invalid_payload', null);
  end if;

  begin
    v_id := nullif(p_entry ->> 'id', '')::uuid;
    v_branch := nullif(p_entry ->> 'branch_id', '')::uuid;
    v_employee := nullif(p_entry ->> 'employee_id', '')::uuid;
    v_day := nullif(p_entry ->> 'day', '')::date;
    v_hours := round(nullif(p_entry ->> 'hours', '')::numeric, 2);
    v_amount := nullif(p_entry ->> 'amount_cents', '')::bigint;
    v_shift := nullif(p_entry ->> 'shift_id', '')::uuid;
  exception when others then
    perform private.acc_raise('invalid_payload', null);
  end;
  v_note := nullif(left(btrim(coalesce(p_entry ->> 'note', '')), 160), '');
  v_key := nullif(btrim(coalesce(p_entry ->> 'idempotency_key', '')), '');

  if v_hours is null or v_hours <= 0 or v_hours > 24 then
    perform private.acc_raise('invalid_payload', '{"field":"hours"}');
  end if;
  if v_amount is null or v_amount < 1 or v_amount > 100000000000 then
    perform private.acc_raise('invalid_payload', '{"field":"amount_cents"}');
  end if;
  if v_key is not null and char_length(v_key) not between 8 and 80 then
    perform private.acc_raise('invalid_payload', '{"field":"idempotency_key"}');
  end if;

  -- ── Corregir ──
  if v_id is not null then
    select * into v_row from public.acc_overtime o where o.id = v_id and o.tenant_id = p_tenant_id for update;
    if not found or (v_level = 'staff' and not (v_row.branch_id = any (public.user_branch_ids(p_tenant_id)))) then
      perform private.acc_raise('invalid_payload', '{"field":"id"}');
    end if;
    if v_row.voided_at is not null
       or exists (select 1 from public.pos_cash_movements pm
                   where pm.id = v_row.pos_cash_movement_id and pm.voided_at is not null) then
      perform private.acc_raise('overtime_voided', null);
    end if;
    -- El equipo corrige lo de los últimos 45 días; lo de antes, un socio.
    if v_level = 'staff' and v_row.day < v_today - 45 then
      perform private.acc_raise('invalid_payload', '{"field":"day"}');
    end if;
    v_ref := coalesce((select pm.acc_client_ref from public.pos_cash_movements pm
                        where pm.id = v_row.pos_cash_movement_id), v_row.acc_client_ref);
    if private.acc_ref_posted(p_tenant_id, v_ref) then
      perform private.acc_raise('overtime_in_books', null);
    end if;
    if v_row.pos_cash_movement_id is not null then
      -- Salió del cajón: lo que salió no se toca desde acá (lo que no vino queda como estaba).
      if (v_branch is not null and v_branch <> v_row.branch_id)
         or (v_employee is not null and v_employee <> v_row.employee_id)
         or (v_day is not null and v_day <> v_row.day) or v_amount <> v_row.amount_cents then
        perform private.acc_raise('overtime_from_register', null);
      end if;
    else
      if v_branch is null or v_employee is null or v_day is null then
        perform private.acc_raise('invalid_payload', null);
      end if;
      perform private.branch_for_write(p_tenant_id, v_branch);
      if v_day > v_today or v_day < date '2020-01-01'
         or (v_level = 'staff' and v_day < v_today - 45) then
        perform private.acc_raise('invalid_payload', '{"field":"day"}');
      end if;
      if not exists (select 1 from public.acc_employees e
                      where e.id = v_employee and e.tenant_id = p_tenant_id
                        and (e.active or e.id = v_row.employee_id)) then
        perform private.acc_raise('invalid_payload', '{"field":"employee_id"}');
      end if;
    end if;
    update public.acc_overtime o
       set branch_id = coalesce(v_branch, o.branch_id), employee_id = coalesce(v_employee, o.employee_id),
           day = coalesce(v_day, o.day), hours = v_hours, amount_cents = v_amount, note = v_note,
           updated_by = v_uid
     where o.id = v_row.id;
    perform private.acc_audit(p_tenant_id, v_uid, 'overtime.updated', 'acc_overtime', v_row.id,
      jsonb_build_object(
        'before', jsonb_build_object('branch_id', v_row.branch_id, 'employee_id', v_row.employee_id,
                                     'day', v_row.day, 'hours', v_row.hours, 'amount_cents', v_row.amount_cents),
        'after', jsonb_build_object('branch_id', coalesce(v_branch, v_row.branch_id),
                                    'employee_id', coalesce(v_employee, v_row.employee_id),
                                    'day', coalesce(v_day, v_row.day), 'hours', v_hours, 'amount_cents', v_amount)));
    return jsonb_build_object('id', v_row.id, 'duplicate', false);
  end if;

  -- ── Cargar ──
  if v_key is not null then
    select * into v_row from public.acc_overtime o where o.tenant_id = p_tenant_id and o.idempotency_key = v_key;
    if found then
      return jsonb_build_object('id', v_row.id, 'duplicate', true, 'movement_id', v_row.pos_cash_movement_id);
    end if;
  end if;
  if v_employee is null or not exists (
       select 1 from public.acc_employees e where e.id = v_employee and e.tenant_id = p_tenant_id and e.active) then
    perform private.acc_raise('invalid_payload', '{"field":"employee_id"}');
  end if;

  if v_shift is not null then
    select * into v_sh from public.pos_shifts sh where sh.id = v_shift and sh.tenant_id = p_tenant_id;
    if not found or v_sh.is_practice or (v_branch is not null and v_branch <> v_sh.branch_id) then
      perform private.acc_raise('invalid_payload', '{"field":"shift_id"}');
    end if;
    v_branch := v_sh.branch_id;
    v_day := v_sh.service_day;
    perform private.branch_for_write(p_tenant_id, v_branch);
    -- El retiro, como lo anota la caja: valida quién saca, que el turno siga abierto y no anota dos veces.
    v_move := public.pos_cash_move(v_shift, 'out', v_amount, v_note, 'overtime', null, v_employee, null, null, null,
                                   v_key);
    v_movement := (v_move ->> 'movement_id')::uuid;
    select * into v_row from public.acc_overtime o where o.pos_cash_movement_id = v_movement;
    if found then
      return jsonb_build_object('id', v_row.id, 'duplicate', true, 'movement_id', v_movement);
    end if;
  else
    if v_branch is null or v_day is null then
      perform private.acc_raise('invalid_payload', null);
    end if;
    perform private.branch_for_write(p_tenant_id, v_branch);
    if v_day > v_today or v_day < date '2020-01-01' or (v_level = 'staff' and v_day < v_today - 45) then
      perform private.acc_raise('invalid_payload', '{"field":"day"}');
    end if;
  end if;

  insert into public.acc_overtime (tenant_id, branch_id, employee_id, day, hours, amount_cents, note,
                                   pos_cash_movement_id, idempotency_key, created_by, created_by_name, updated_by)
  values (p_tenant_id, v_branch, v_employee, v_day, v_hours, v_amount, v_note, v_movement, v_key, v_uid,
          private.pos_actor_name(p_tenant_id, v_uid), v_uid)
  returning id into v_id;

  perform private.acc_audit(p_tenant_id, v_uid, 'overtime.created', 'acc_overtime', v_id,
    jsonb_build_object('branch_id', v_branch, 'employee_id', v_employee, 'day', v_day, 'hours', v_hours,
                       'amount_cents', v_amount, 'pos_cash_movement_id', v_movement));
  return jsonb_build_object('id', v_id, 'duplicate', false, 'movement_id', v_movement);
end;
$$;

-- Anular una que todavía no está en los libros. Si salió del cajón, se anula también el retiro (con las reglas de la
-- caja: con el turno cerrado, solo un dueño). Queda a la vista, tachada, con quién y por qué.
create function public.acc_overtime_void(p_tenant_id uuid, p_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_level text := private.acc_overtime_level(p_tenant_id);
  v_reason text := nullif(left(btrim(coalesce(p_reason, '')), 200), '');
  v_row public.acc_overtime;
  v_ref uuid;
begin
  if v_uid is null then
    raise exception 'unauthenticated' using errcode = '42501';
  end if;
  if v_level is null or v_level = 'read' then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select * into v_row from public.acc_overtime o where o.id = p_id and o.tenant_id = p_tenant_id for update;
  if not found or (v_level = 'staff' and not (v_row.branch_id = any (public.user_branch_ids(p_tenant_id)))) then
    perform private.acc_raise('invalid_payload', '{"field":"id"}');
  end if;
  if v_row.voided_at is not null then
    return jsonb_build_object('id', v_row.id, 'duplicate', true);
  end if;
  if v_reason is null then
    perform private.acc_raise('invalid_payload', '{"field":"reason"}');
  end if;
  -- El equipo anula lo de los últimos 45 días; lo de antes, un socio.
  if v_level = 'staff' and v_row.day < private.pos_service_day(p_tenant_id) - 45 then
    perform private.acc_raise('invalid_payload', '{"field":"day"}');
  end if;
  v_ref := coalesce((select pm.acc_client_ref from public.pos_cash_movements pm
                      where pm.id = v_row.pos_cash_movement_id), v_row.acc_client_ref);
  if private.acc_ref_posted(p_tenant_id, v_ref) then
    perform private.acc_raise('overtime_in_books', null);
  end if;
  if v_row.pos_cash_movement_id is not null then
    perform public.pos_void_cash_movement(v_row.pos_cash_movement_id, v_reason);
  end if;
  update public.acc_overtime o
     set voided_at = now(), voided_by = v_uid, voided_by_name = private.pos_actor_name(p_tenant_id, v_uid),
         void_reason = v_reason, updated_by = v_uid
   where o.id = v_row.id;
  perform private.acc_audit(p_tenant_id, v_uid, 'overtime.voided', 'acc_overtime', v_row.id,
    jsonb_build_object('pos_cash_movement_id', v_row.pos_cash_movement_id));
  return jsonb_build_object('id', v_row.id, 'duplicate', false);
end;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 6. Pasarla a los libros (los socios)
-- ─────────────────────────────────────────────────────────────────────────────

-- Antes de guardar el comprobante: dejar anotado con qué referencia (igual que `acc_pos_cash_link`). La que salió del
-- cajón ata el retiro. Deja de esperar recién cuando el comprobante existe.
create function public.acc_overtime_link(p_tenant_id uuid, p_id uuid, p_client_ref uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.acc_overtime;
begin
  perform public.acc_assert_writer(p_tenant_id);
  if p_client_ref is null then
    perform private.acc_raise('invalid_payload', '{"field":"client_ref"}');
  end if;
  select * into v_row from public.acc_overtime o where o.id = p_id and o.tenant_id = p_tenant_id for update;
  if not found or v_row.voided_at is not null then
    perform private.acc_raise('invalid_payload', '{"field":"overtime_id"}');
  end if;
  if v_row.pos_cash_movement_id is not null then
    perform public.acc_pos_cash_link(p_tenant_id, v_row.pos_cash_movement_id, p_client_ref);
    return;
  end if;
  if v_row.acc_client_ref is distinct from p_client_ref and private.acc_ref_posted(p_tenant_id, v_row.acc_client_ref) then
    perform private.acc_raise('pos_cash_already_passed', null);
  end if;
  update public.acc_overtime o
     set acc_client_ref = p_client_ref, acc_dismissed_at = null, acc_dismissed_by = null
   where o.id = v_row.id;
end;
$$;

-- «No va a los libros»: deja de esperar (se pagó por otro lado). La que salió del cajón lo dice del retiro.
create function public.acc_overtime_dismiss(p_tenant_id uuid, p_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_row public.acc_overtime;
begin
  perform public.acc_assert_writer(p_tenant_id);
  select * into v_row from public.acc_overtime o where o.id = p_id and o.tenant_id = p_tenant_id for update;
  if not found or v_row.voided_at is not null then
    perform private.acc_raise('invalid_payload', '{"field":"overtime_id"}');
  end if;
  if v_row.pos_cash_movement_id is not null then
    perform public.acc_pos_cash_dismiss(p_tenant_id, v_row.pos_cash_movement_id);
    return;
  end if;
  if v_row.acc_dismissed_at is not null or private.acc_ref_posted(p_tenant_id, v_row.acc_client_ref) then
    return;
  end if;
  update public.acc_overtime o set acc_dismissed_at = now(), acc_dismissed_by = v_uid where o.id = v_row.id;
  perform private.acc_audit(p_tenant_id, v_uid, 'overtime.dismissed', 'acc_overtime', v_row.id, '{}'::jsonb);
end;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 7. El control del mes
-- ─────────────────────────────────────────────────────────────────────────────

-- Todas las horas extra del mes de una sucursal (o de las que la persona ve), una por renglón:
--   · `entry`: las cargadas acá (por el encargado o un socio), salgan o no del cajón.
--   · `doc`: las que un socio cargó directo en Sueldos (o un retiro de la caja ya pasado), sin renglón acá. Solo para
--     quien lee los libros (los socios y la contadora): el equipo ve lo que cargó el equipo.
--   · `cash`: los retiros «horas extra» de la caja que no pasaron por acá (una app vieja) y no están en los libros.
-- `state`: waiting (falta pasarla a los libros), books, dismissed (no va a los libros) o voided (anulada).
-- La sucursal de cada una es donde se hizo; la de un comprobante de Sueldos, la del comprobante o la de la persona.
create function public.acc_overtime_report(p_tenant_id uuid, p_month date, p_branch_id uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_level text := private.acc_overtime_level(p_tenant_id);
  v_month date := date_trunc('month', p_month)::date;
  v_end date := (date_trunc('month', p_month) + interval '1 month' - interval '1 day')::date;
  v_mine uuid[];
  v_ids uuid[];
  v_books boolean;
  v_today date := private.pos_service_day(p_tenant_id);
begin
  if v_uid is null then
    raise exception 'unauthenticated' using errcode = '42501';
  end if;
  if v_level is null or p_month is null then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  v_books := v_level in ('full', 'read');
  v_mine := public.user_branch_ids(p_tenant_id);
  if p_branch_id is not null then
    if not (p_branch_id = any (v_mine)) and not v_books then
      raise exception 'forbidden' using errcode = '42501';
    end if;
    v_ids := array[p_branch_id];
  elsif v_books then
    v_ids := null;
  else
    v_ids := v_mine;
  end if;

  return (
    with entries as (
      select o.id, 'entry'::text as source, o.employee_id, e.name as employee_name, o.branch_id, o.day, o.hours,
             o.amount_cents, o.note, o.created_by_name as by_name, o.created_at as at,
             o.pos_cash_movement_id is not null as from_register, o.created_by = v_uid as mine,
             coalesce(o.voided_by_name, pm.voided_by_name) as voided_by_name,
             coalesce(o.void_reason, pm.void_reason) as void_reason,
             case
               when o.voided_at is not null or pm.voided_at is not null then 'voided'
               when private.acc_ref_posted(o.tenant_id, coalesce(pm.acc_client_ref, o.acc_client_ref)) then 'books'
               when coalesce(pm.acc_dismissed_at, o.acc_dismissed_at) is not null then 'dismissed'
               else 'waiting'
             end as state,
             sh.status = 'open' as shift_open,
             coalesce(pm.acc_client_ref, o.acc_client_ref) as ref
        from public.acc_overtime o
        join public.acc_employees e on e.id = o.employee_id and e.tenant_id = o.tenant_id
        left join public.pos_cash_movements pm on pm.id = o.pos_cash_movement_id
        left join public.pos_shifts sh on sh.id = pm.shift_id
       where o.tenant_id = p_tenant_id and o.day between v_month and v_end
         and (v_ids is null or o.branch_id = any (v_ids))
    ), taken as (
      -- Las referencias de lo cargado acá: sus comprobantes ya están en `entries`.
      select o.acc_client_ref as ref from public.acc_overtime o
       where o.tenant_id = p_tenant_id and o.acc_client_ref is not null
      union
      select pm.acc_client_ref from public.acc_overtime o
        join public.pos_cash_movements pm on pm.id = o.pos_cash_movement_id
       where o.tenant_id = p_tenant_id and pm.acc_client_ref is not null
    ), docs as (
      select d.id, 'doc'::text as source, m.employee_id, e.name as employee_name,
             coalesce(d.branch_id, e.branch_id) as branch_id,
             least(greatest(d.accounting_date, v_month), v_end) as day, m.hours, d.total_cents as amount_cents,
             null::text as note,
             coalesce(pm.created_by_name, private.pos_actor_name(m.tenant_id, m.created_by)) as by_name,
             coalesce(pm.created_at, m.created_at) as at, pm.id is not null as from_register,
             coalesce(pm.created_by, m.created_by) = v_uid as mine,
             null::text as voided_by_name, null::text as void_reason, 'books'::text as state,
             null::boolean as shift_open, m.client_ref as ref
        from public.acc_payroll_movements m
        join public.acc_bundles b on b.client_ref = m.client_ref and b.tenant_id = m.tenant_id
        join public.acc_documents d on d.bundle_id = b.id and d.tenant_id = b.tenant_id and d.status = 'posted'
                                   and d.kind = 'cash_movement'
        join public.acc_employees e on e.id = m.employee_id and e.tenant_id = m.tenant_id
        left join public.pos_cash_movements pm on pm.tenant_id = m.tenant_id and pm.acc_client_ref = m.client_ref
                                              and pm.purpose is not null
       where m.tenant_id = p_tenant_id and m.overtime and m.month = v_month
         and m.client_ref not in (select t.ref from taken t)
         and (v_ids is null or coalesce(d.branch_id, e.branch_id) = any (v_ids))
         -- Lo que un socio cargó directo en Sueldos es de los libros: el equipo no lo ve.
         and v_books
    ), cash as (
      select pm.id, 'cash'::text as source, pm.employee_id, coalesce(e.name, pm.employee_name) as employee_name,
             pm.branch_id, sh.service_day as day, null::numeric as hours, pm.amount_cents, null::text as note,
             pm.created_by_name as by_name, pm.created_at as at, true as from_register, pm.created_by = v_uid as mine,
             pm.voided_by_name, pm.void_reason,
             case
               when pm.voided_at is not null then 'voided'
               when pm.acc_dismissed_at is not null then 'dismissed'
               else 'waiting'
             end as state,
             sh.status = 'open' as shift_open, pm.acc_client_ref as ref
        from public.pos_cash_movements pm
        join public.pos_shifts sh on sh.id = pm.shift_id
        left join public.acc_employees e on e.id = pm.employee_id and e.tenant_id = pm.tenant_id
       where pm.tenant_id = p_tenant_id and pm.purpose = 'overtime' and pm.kind = 'out' and not sh.is_practice
         and sh.service_day between v_month and v_end
         and not exists (select 1 from public.acc_overtime o where o.pos_cash_movement_id = pm.id)
         and not private.acc_ref_posted(pm.tenant_id, pm.acc_client_ref)
         and (v_ids is null or pm.branch_id = any (v_ids))
    ), all_rows as (
      select * from entries union all select * from docs union all select * from cash
    )
    select jsonb_build_object(
      'month', v_month,
      'level', v_level,
      'service_day', v_today,
      'events', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'id', r.id, 'source', r.source, 'employee_id', r.employee_id, 'employee_name', r.employee_name,
                 'branch_id', r.branch_id, 'day', r.day, 'hours', r.hours, 'amount_cents', r.amount_cents,
                 'note', r.note, 'by_name', r.by_name, 'at', r.at, 'from_register', r.from_register,
                 'mine', coalesce(r.mine, false), 'state', r.state,
                 'voided_by_name', r.voided_by_name, 'void_reason', r.void_reason,
                 -- Lo que se puede hacer con cada una (la base lo vuelve a decidir al hacerlo).
                 'can_edit', r.source = 'entry' and r.state in ('waiting', 'dismissed') and v_level in ('full', 'staff')
                             and (v_level = 'full' or r.day >= v_today - 45),
                 'can_void', r.source = 'entry' and r.state in ('waiting', 'dismissed') and v_level in ('full', 'staff')
                             and (v_level = 'full' or (r.day >= v_today - 45
                                                       and (not r.from_register or coalesce(r.shift_open, false)))),
                 'can_pass', r.source in ('entry', 'cash') and r.state in ('waiting', 'dismissed') and v_level = 'full',
                 'document_id', case when v_books and r.source = 'doc' then r.id end)
               order by r.day desc, r.at desc)
          from all_rows r), '[]'::jsonb)
    )
  );
end;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 8. Sueldos cuenta lo que espera, y los retiros dicen sus horas
-- ─────────────────────────────────────────────────────────────────────────────

select pg_temp.encargado_horas_patch('public.acc_report_payroll(uuid, date, uuid)'::regprocedure,
  $a$'period_from', pm.period_from, 'period_to', pm.period_to) order by pm.created_at)$a$,
  $b$'period_from', pm.period_from, 'period_to', pm.period_to,
                      'hours', (select o.hours from public.acc_overtime o
                                 where o.pos_cash_movement_id = pm.id and o.voided_at is null)) order by pm.created_at)$b$);

select pg_temp.encargado_horas_patch('public.acc_report_payroll(uuid, date, uuid)'::regprocedure,
  $a$'advances_cents', coalesce($a$,
  $b$'pending_overtime', coalesce((
             select jsonb_agg(jsonb_build_object(
                      'id', o.id, 'amount_cents', o.amount_cents, 'hours', o.hours, 'date', o.day,
                      'branch_id', o.branch_id, 'by_name', o.created_by_name) order by o.day, o.created_at)
               from public.acc_overtime o
              where o.tenant_id = e.tenant_id and o.employee_id = e.id and o.pos_cash_movement_id is null
                and o.voided_at is null and o.acc_dismissed_at is null
                and date_trunc('month', o.day)::date = v_month
                and not exists (select 1 from public.acc_bundles b3
                                  join public.acc_documents d3 on d3.bundle_id = b3.id and d3.tenant_id = b3.tenant_id
                                                               and d3.status = 'posted'
                                 where b3.tenant_id = o.tenant_id and b3.client_ref = o.acc_client_ref)), '[]'::jsonb),
           'advances_cents', coalesce($b$);

select pg_temp.encargado_horas_patch('public.acc_pos_cash_pending(uuid, uuid)'::regprocedure,
  $a$'by_name', m.created_by_name, 'has_photo', m.photo_path is not null$a$,
  $b$'by_name', m.created_by_name, 'has_photo', m.photo_path is not null,
             'hours', (select o.hours from public.acc_overtime o
                        where o.pos_cash_movement_id = m.id and o.voided_at is null)$b$);

-- ─────────────────────────────────────────────────────────────────────────────
-- 9. Quién puede llamar qué
-- ─────────────────────────────────────────────────────────────────────────────

revoke all on function private.acc_overtime_level(uuid), private.acc_ref_posted(uuid, uuid)
  from public, anon, authenticated;

revoke all on function
  public.acc_overtime_staff_tenant_ids(), public.acc_overtime_people(uuid), public.acc_overtime_save(uuid, jsonb),
  public.acc_overtime_void(uuid, uuid, text), public.acc_overtime_link(uuid, uuid, uuid),
  public.acc_overtime_dismiss(uuid, uuid), public.acc_overtime_report(uuid, date, uuid)
  from public, anon;
grant execute on function
  public.acc_overtime_staff_tenant_ids(), public.acc_overtime_people(uuid), public.acc_overtime_save(uuid, jsonb),
  public.acc_overtime_void(uuid, uuid, text), public.acc_overtime_link(uuid, uuid, uuid),
  public.acc_overtime_dismiss(uuid, uuid), public.acc_overtime_report(uuid, date, uuid)
  to authenticated, service_role;
