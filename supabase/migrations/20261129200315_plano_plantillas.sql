-- Plantillas del plano (29/11/2026). Nacho: «en el salón, cuando editan, que puedan guardar plantillas de
-- disposición de sectores y del bar completo (todos los sectores juntos en una general del bar)».
--
-- Una plantilla es una foto de cómo está dibujado un sector, o toda la sucursal: sectores (tamaño y desde qué
-- número arranca), mesas (número, lugares, forma, lugar) y la decoración. «Usarla» deja todo así otra vez.
-- Antes de usar una, se guarda sola la foto de cómo estaba (kind = 'auto'): siempre se puede volver.
-- Las mesas con una cuenta abierta no se tocan: quedan donde están y se avisa cuáles.
-- La editan los mismos que editan el plano: dueño y caja.

create table public.floor_plan_templates (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  branch_id uuid not null,
  -- null = toda la sucursal; si no, el sector.
  area_id uuid references public.floor_plan_areas(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 60),
  kind text not null default 'saved' check (kind in ('saved', 'auto')),
  payload jsonb not null,
  tables_count integer not null default 0 check (tables_count >= 0),
  seats_count integer not null default 0 check (seats_count >= 0),
  created_by uuid references auth.users(id) on delete set null,
  created_by_name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint floor_plan_templates_branch_fk foreign key (branch_id, tenant_id)
    references public.branches(id, tenant_id) on delete cascade
);
create index floor_plan_templates_branch_idx on public.floor_plan_templates (branch_id, kind, created_at desc);
create trigger floor_plan_templates_updated_at before update on public.floor_plan_templates
  for each row execute function public.set_updated_at();

alter table public.floor_plan_templates enable row level security;
-- Se leen desde el editor (quien puede editar el plano); se escriben solo por las funciones de abajo.
create policy floor_plan_templates_select on public.floor_plan_templates
  for select to authenticated
  using (public.user_role_in_tenant(tenant_id) = any (array['owner', 'cashier']::public.tenant_role[]));
grant select on public.floor_plan_templates to authenticated;

-- La foto de un sector (o de toda la sucursal), como jsonb.
create or replace function private.fp_plan_snapshot(p_branch_id uuid, p_area_id uuid)
 returns jsonb
 language sql
 stable security definer
 set search_path to ''
as $function$
  with scope as (
    select a.* from public.floor_plan_areas a
     where a.branch_id = p_branch_id and (p_area_id is null or a.id = p_area_id)
  ),
  els as (
    select e.* from public.floor_plan_elements e
      join scope s on s.id = e.area_id
      left join public.physical_tables p on p.id = e.physical_table_id
     where e.kind <> 'table' or p.active
  )
  select jsonb_build_object(
    'version', 1,
    'areas', coalesce((select jsonb_agg(jsonb_build_object(
        'id', s.id, 'name', s.name, 'position', s.position, 'width', s.width, 'height', s.height,
        'number_start', s.number_start) order by s.position) from scope s), '[]'::jsonb),
    'tables', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'label', p.label, 'capacity', p.capacity)
                                         order by p.label)
                          from public.physical_tables p
                         where p.id in (select e.physical_table_id from els e where e.kind = 'table')), '[]'::jsonb),
    'elements', coalesce((select jsonb_agg(jsonb_build_object(
        'area_id', e.area_id, 'kind', e.kind, 'shape', e.shape, 'physical_table_id', e.physical_table_id,
        'x', e.x, 'y', e.y, 'width', e.width, 'height', e.height, 'rotation', e.rotation, 'z_index', e.z_index,
        'label', e.label, 'color', e.color, 'corner_radius', e.corner_radius) order by e.area_id, e.z_index, e.y, e.x)
                          from els e), '[]'::jsonb)
  );
$function$;

-- Quién puede usar las plantillas de una sucursal (y de qué bar es).
create or replace function private.fp_templates_guard(p_branch_id uuid)
 returns uuid
 language plpgsql
 stable security definer
 set search_path to ''
as $function$
declare
  v_tenant uuid;
begin
  select b.tenant_id into v_tenant from public.branches b where b.id = p_branch_id;
  if v_tenant is null then
    raise exception 'branch_not_found' using errcode = 'P0002';
  end if;
  if public.user_role_in_tenant(v_tenant) is distinct from 'owner'
     and public.user_role_in_tenant(v_tenant) is distinct from 'cashier' then
    raise exception 'owner_required' using errcode = '42501';
  end if;
  return v_tenant;
end;
$function$;

-- Guardar lo que se ve como plantilla (o pisar una que ya existe con lo de ahora: `p_replace`).
create or replace function public.fp_save_template(p_branch_id uuid, p_area_id uuid, p_name text, p_replace uuid default null)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_tenant uuid := private.fp_templates_guard(p_branch_id);
  v_uid uuid := (select auth.uid());
  v_name text := nullif(left(btrim(coalesce(p_name, '')), 60), '');
  v_payload jsonb;
  v_tables integer;
  v_seats integer;
  v_id uuid;
begin
  if v_name is null then
    raise exception 'name_required' using errcode = '22023';
  end if;
  if p_area_id is not null and not exists (
    select 1 from public.floor_plan_areas a where a.id = p_area_id and a.branch_id = p_branch_id
  ) then
    raise exception 'area_not_found' using errcode = 'P0002';
  end if;
  v_payload := private.fp_plan_snapshot(p_branch_id, p_area_id);
  select count(*), coalesce(sum((t ->> 'capacity')::integer), 0)
    into v_tables, v_seats
    from jsonb_array_elements(v_payload -> 'tables') t;

  if p_replace is not null then
    update public.floor_plan_templates
       set name = v_name, payload = v_payload, tables_count = v_tables, seats_count = v_seats,
           area_id = p_area_id, kind = 'saved', created_by = v_uid,
           created_by_name = private.pos_actor_name(v_tenant, v_uid)
     where id = p_replace and branch_id = p_branch_id
    returning id into v_id;
    if v_id is null then
      raise exception 'template_not_found' using errcode = 'P0002';
    end if;
  else
    insert into public.floor_plan_templates (tenant_id, branch_id, area_id, name, kind, payload, tables_count,
                                             seats_count, created_by, created_by_name)
    values (v_tenant, p_branch_id, p_area_id, v_name, 'saved', v_payload, v_tables, v_seats, v_uid,
            private.pos_actor_name(v_tenant, v_uid))
    returning id into v_id;
  end if;
  return jsonb_build_object('id', v_id, 'tables', v_tables, 'seats', v_seats);
end;
$function$;

-- Usar una plantilla: el sector (o toda la sucursal) vuelve a quedar como en la foto.
create or replace function public.fp_apply_template(p_template_id uuid)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_tpl public.floor_plan_templates%rowtype;
  v_tenant uuid;
  v_uid uuid := (select auth.uid());
  v_scope uuid[];
  v_busy uuid[];
  v_tpl_tables uuid[];
  v_map jsonb := '{}'::jsonb;
  v_auto uuid;
  v_area jsonb;
  v_table jsonb;
  v_el jsonb;
  v_new uuid;
  v_created integer := 0;
  v_off integer := 0;
  v_busy_labels text[];
  v_gone uuid[];
begin
  select * into v_tpl from public.floor_plan_templates t where t.id = p_template_id;
  if not found then
    raise exception 'template_not_found' using errcode = 'P0002';
  end if;
  v_tenant := private.fp_templates_guard(v_tpl.branch_id);
  -- Uno por vez por sucursal: dos «usar» seguidos no se mezclan.
  perform 1 from public.branches b where b.id = v_tpl.branch_id for update;

  -- 1) La foto de cómo está ahora, para poder volver (las automáticas: las 10 últimas por sucursal).
  insert into public.floor_plan_templates (tenant_id, branch_id, area_id, name, kind, payload, tables_count,
                                           seats_count, created_by, created_by_name)
  select v_tenant, v_tpl.branch_id, v_tpl.area_id, left('Antes de «' || v_tpl.name || '»', 60), 'auto', snap,
         jsonb_array_length(snap -> 'tables'),
         coalesce((select sum((t ->> 'capacity')::integer) from jsonb_array_elements(snap -> 'tables') t), 0),
         v_uid, private.pos_actor_name(v_tenant, v_uid)
    from (select private.fp_plan_snapshot(v_tpl.branch_id, v_tpl.area_id) as snap) s
  returning id into v_auto;
  delete from public.floor_plan_templates t
   where t.branch_id = v_tpl.branch_id and t.kind = 'auto'
     and t.id not in (select x.id from public.floor_plan_templates x
                       where x.branch_id = v_tpl.branch_id and x.kind = 'auto'
                       order by x.created_at desc limit 10);

  -- 2) Los sectores. Con toda la sucursal: cada sector de la foto vuelve a su nombre, orden, tamaño y número
  --    de arranque (si se borró, se crea). Con un sector: su tamaño y su número de arranque.
  if v_tpl.area_id is null then
    -- Primero un nombre provisorio: así dos sectores pueden intercambiar nombres sin chocar.
    update public.floor_plan_areas a
       set name = left(a.name, 40) || ' ~' || left(a.id::text, 8)
     where a.branch_id = v_tpl.branch_id
       and a.id in (select (x ->> 'id')::uuid from jsonb_array_elements(v_tpl.payload -> 'areas') x);
    for v_area in select * from jsonb_array_elements(v_tpl.payload -> 'areas') loop
      begin
      update public.floor_plan_areas a
         set name = v_area ->> 'name', position = (v_area ->> 'position')::integer,
             width = (v_area ->> 'width')::integer, height = (v_area ->> 'height')::integer,
             number_start = (v_area ->> 'number_start')::integer
       where a.id = (v_area ->> 'id')::uuid and a.branch_id = v_tpl.branch_id;
      if not found then
        insert into public.floor_plan_areas (id, tenant_id, branch_id, name, position, width, height, number_start)
        values ((v_area ->> 'id')::uuid, v_tenant, v_tpl.branch_id, v_area ->> 'name',
                (v_area ->> 'position')::integer, (v_area ->> 'width')::integer, (v_area ->> 'height')::integer,
                (v_area ->> 'number_start')::integer);
      end if;
      exception when unique_violation then
        raise exception 'sector_name_taken' using errcode = '23505', detail = v_area ->> 'name';
      end;
    end loop;
  else
    if not exists (select 1 from public.floor_plan_areas a where a.id = v_tpl.area_id) then
      raise exception 'area_not_found' using errcode = 'P0002';
    end if;
    v_area := v_tpl.payload -> 'areas' -> 0;
    update public.floor_plan_areas a
       set width = (v_area ->> 'width')::integer, height = (v_area ->> 'height')::integer,
           number_start = (v_area ->> 'number_start')::integer
     where a.id = v_tpl.area_id;
  end if;
  select array_agg((a ->> 'id')::uuid) into v_scope from jsonb_array_elements(v_tpl.payload -> 'areas') a;
  if v_tpl.area_id is not null then
    v_scope := array[v_tpl.area_id];
  end if;

  -- 3) Las mesas con gente no se tocan.
  select coalesce(array_agg(distinct s.physical_table_id), '{}') into v_busy
    from public.table_sessions s
    join public.physical_tables p on p.id = s.physical_table_id
   where p.branch_id = v_tpl.branch_id and s.status = 'open';
  select coalesce(array_agg((t ->> 'id')::uuid), '{}') into v_tpl_tables
    from jsonb_array_elements(v_tpl.payload -> 'tables') t;

  -- 4) Lo dibujado en esos sectores se borra, menos las mesas con gente que la foto no tiene (quedan donde
  --    están). Las mesas de la foto que hoy estén en otro sector también se levantan de ahí.
  select coalesce(array_agg(distinct p.label), '{}') into v_busy_labels
    from public.floor_plan_elements e join public.physical_tables p on p.id = e.physical_table_id
   where e.area_id = any (v_scope) and e.physical_table_id = any (v_busy)
     and not (e.physical_table_id = any (v_tpl_tables));
  with gone as (
    delete from public.floor_plan_elements e
     where (e.area_id = any (v_scope)
            and not (e.kind = 'table' and e.physical_table_id = any (v_busy)
                     and not (e.physical_table_id = any (v_tpl_tables))))
        or (e.kind = 'table' and e.physical_table_id = any (v_tpl_tables))
    returning e.physical_table_id
  )
  select coalesce(array_agg(g.physical_table_id) filter (where g.physical_table_id is not null), '{}')
    into v_gone from gone g;

  -- Las mesas que se levantaron de esos sectores y la foto no tiene (sin gente) se apagan.
  update public.physical_tables p
     set active = false
   where p.id = any (v_gone) and p.active
     and not (p.id = any (v_tpl_tables)) and not (p.id = any (v_busy));
  get diagnostics v_off = row_count;

  -- 5) Las mesas de la foto: su número y sus lugares, prendidas. Una que ya no existe se vuelve a crear.
  for v_table in select * from jsonb_array_elements(v_tpl.payload -> 'tables') loop
    update public.physical_tables p
       set label = v_table ->> 'label', capacity = nullif(v_table ->> 'capacity', '')::integer, active = true
     where p.id = (v_table ->> 'id')::uuid and p.branch_id = v_tpl.branch_id;
    if found then
      v_map := v_map || jsonb_build_object(v_table ->> 'id', v_table ->> 'id');
    else
      insert into public.physical_tables (tenant_id, branch_id, label, capacity, active)
      values (v_tenant, v_tpl.branch_id, v_table ->> 'label', nullif(v_table ->> 'capacity', '')::integer, true)
      returning id into v_new;
      v_map := v_map || jsonb_build_object(v_table ->> 'id', v_new::text);
      v_created := v_created + 1;
    end if;
  end loop;

  -- 6) Las piezas de la foto, en su lugar.
  for v_el in select * from jsonb_array_elements(v_tpl.payload -> 'elements') loop
    insert into public.floor_plan_elements (tenant_id, area_id, kind, shape, physical_table_id, x, y, width, height,
                                            rotation, z_index, label, color, corner_radius)
    values (v_tenant, (v_el ->> 'area_id')::uuid, (v_el ->> 'kind')::public.floor_element_kind,
            (v_el ->> 'shape')::public.floor_element_shape,
            case when v_el ->> 'physical_table_id' is null then null
                 else (v_map ->> (v_el ->> 'physical_table_id'))::uuid end,
            (v_el ->> 'x')::integer, (v_el ->> 'y')::integer, (v_el ->> 'width')::integer,
            (v_el ->> 'height')::integer, (v_el ->> 'rotation')::integer, (v_el ->> 'z_index')::integer,
            v_el ->> 'label', v_el ->> 'color', (v_el ->> 'corner_radius')::integer);
  end loop;

  perform private.pos_poke(v_tpl.branch_id, 'floor', null);
  return jsonb_build_object(
    'applied', true,
    'tables', v_tpl.tables_count,
    'seats', v_tpl.seats_count,
    'created', v_created,
    'turned_off', v_off,
    'kept_busy', to_jsonb(v_busy_labels),
    'undo_id', v_auto
  );
end;
$function$;

create or replace function public.fp_rename_template(p_template_id uuid, p_name text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_tpl public.floor_plan_templates%rowtype;
  v_name text := nullif(left(btrim(coalesce(p_name, '')), 60), '');
begin
  select * into v_tpl from public.floor_plan_templates t where t.id = p_template_id;
  if not found then
    raise exception 'template_not_found' using errcode = 'P0002';
  end if;
  perform private.fp_templates_guard(v_tpl.branch_id);
  if v_name is null then
    raise exception 'name_required' using errcode = '22023';
  end if;
  update public.floor_plan_templates set name = v_name, kind = 'saved' where id = p_template_id;
  return jsonb_build_object('id', p_template_id, 'name', v_name);
end;
$function$;

create or replace function public.fp_delete_template(p_template_id uuid)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_tpl public.floor_plan_templates%rowtype;
begin
  select * into v_tpl from public.floor_plan_templates t where t.id = p_template_id;
  if not found then
    return jsonb_build_object('id', p_template_id, 'deleted', false);
  end if;
  perform private.fp_templates_guard(v_tpl.branch_id);
  delete from public.floor_plan_templates where id = p_template_id;
  return jsonb_build_object('id', p_template_id, 'deleted', true);
end;
$function$;

revoke all on function public.fp_save_template(uuid, uuid, text, uuid) from public, anon;
revoke all on function public.fp_apply_template(uuid) from public, anon;
revoke all on function public.fp_rename_template(uuid, text) from public, anon;
revoke all on function public.fp_delete_template(uuid) from public, anon;
grant execute on function public.fp_save_template(uuid, uuid, text, uuid) to authenticated;
grant execute on function public.fp_apply_template(uuid) to authenticated;
grant execute on function public.fp_rename_template(uuid, text) to authenticated;
grant execute on function public.fp_delete_template(uuid) to authenticated;
revoke all on function private.fp_plan_snapshot(uuid, uuid) from public, anon, authenticated;
revoke all on function private.fp_templates_guard(uuid) from public, anon, authenticated;
