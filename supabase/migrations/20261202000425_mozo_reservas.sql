-- El mozo carga y ve reservas como el encargado (01/12/2026). Los socios: «no le demos tanta vuelta a lo que es mozo,
-- encargados. Vi que en el Cerro no podían cargar una reserva: eso lo tienen que poder hacer. Lo único que no me
-- interesa que vean es la administración, los números que ingresan, los sueldos». Espeja `RESERVATION_STAFF_ROLES`
-- (lib/tenant/roles.ts), que suma `waiter`. Hasta hoy el mozo solo operaba la reserva por RPC (llegó, mesa,
-- cubiertos), que ya lo incluían.
--
-- Rehace, con el mozo sumado: las reservas (`sr_staff_write`), los eventos del calendario (`sev_staff_write`), el
-- formato rápido desde el calendario (`set_staff_insert`; editar formatos sigue siendo de dueño y reservista), el
-- evento que se crea al reservar adentro de uno (`ensure_scheduled_event_for_template`, mismo texto que producción
-- salvo la lista de roles) y las seis políticas «panel» de las charlas de Tex.

drop policy if exists sr_staff_write on public.salon_reservations;
create policy sr_staff_write on public.salon_reservations for all to authenticated
  using (public.user_role_in_tenant(tenant_id) = any (array['owner', 'cashier', 'host', 'waiter']::public.tenant_role[]))
  with check (public.user_role_in_tenant(tenant_id) = any (array['owner', 'cashier', 'host', 'waiter']::public.tenant_role[]));

drop policy if exists sev_staff_write on public.scheduled_events;
create policy sev_staff_write on public.scheduled_events for all to authenticated
  using (public.user_role_in_tenant(tenant_id) = any (array['owner', 'cashier', 'host', 'waiter']::public.tenant_role[]))
  with check (public.user_role_in_tenant(tenant_id) = any (array['owner', 'cashier', 'host', 'waiter']::public.tenant_role[]));

drop policy if exists set_staff_insert on public.scheduled_event_templates;
create policy set_staff_insert on public.scheduled_event_templates for insert to authenticated
  with check (public.user_role_in_tenant(tenant_id) = any (array['owner', 'cashier', 'host', 'waiter']::public.tenant_role[]));

CREATE OR REPLACE FUNCTION public.ensure_scheduled_event_for_template(p_template_id uuid, p_event_date date, p_starts_at_local time without time zone DEFAULT '21:00:00'::time without time zone, p_capacity integer DEFAULT NULL::integer, p_branch_id uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := (select auth.uid());
  v_template public.scheduled_event_templates;
  v_role public.tenant_role;
  v_branch uuid;
  v_existing_id uuid;
  v_new_id uuid;
  v_capacity int;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;

  select * into v_template from public.scheduled_event_templates where id = p_template_id;
  if v_template.id is null then raise exception 'template_not_found' using errcode = 'P0001'; end if;

  v_role := public.user_role_in_tenant(v_template.tenant_id);
  if v_role is null or v_role not in ('owner','cashier','host','waiter') then
    raise exception 'forbidden' using errcode = 'P0001';
  end if;

  v_branch := private.branch_for_write(v_template.tenant_id, p_branch_id);

  select id into v_existing_id from public.scheduled_events
   where tenant_id = v_template.tenant_id
     and branch_id = v_branch
     and template_id = p_template_id
     and event_date = p_event_date;

  if v_existing_id is not null then return v_existing_id; end if;

  v_capacity := coalesce(p_capacity, v_template.default_capacity, 30);
  insert into public.scheduled_events (
    tenant_id, branch_id, template_id, event_date, starts_at_local,
    capacity, meal_type, full_bonus_active, notes, private_group
  ) values (
    v_template.tenant_id, v_branch, p_template_id, p_event_date, p_starts_at_local,
    v_capacity, v_template.default_meal_type, false,
    'Ad-hoc creado por reserva especial', true
  ) returning id into v_new_id;

  return v_new_id;
end; $function$;

-- Tex: el mozo también (TEX_ROLES en lib/tex/enabled.ts).
drop policy if exists atxt_panel on public.acc_tex_threads;
create policy atxt_panel on public.acc_tex_threads for all to authenticated
  using (user_id = (select auth.uid()) and tenant_id in (
    select m.tenant_id from public.memberships m
    where m.user_id = (select auth.uid()) and m.role in ('owner', 'editor', 'host', 'accountant', 'cashier', 'waiter')
  ))
  with check (user_id = (select auth.uid()) and tenant_id in (
    select m.tenant_id from public.memberships m
    where m.user_id = (select auth.uid()) and m.role in ('owner', 'editor', 'host', 'accountant', 'cashier', 'waiter')
  ));

drop policy if exists atxm_panel_select on public.acc_tex_messages;
create policy atxm_panel_select on public.acc_tex_messages for select to authenticated
  using (user_id = (select auth.uid()) and tenant_id in (
    select m.tenant_id from public.memberships m
    where m.user_id = (select auth.uid()) and m.role in ('owner', 'editor', 'host', 'accountant', 'cashier', 'waiter')
  ));

drop policy if exists atxm_panel_insert on public.acc_tex_messages;
create policy atxm_panel_insert on public.acc_tex_messages for insert to authenticated
  with check (user_id = (select auth.uid()) and tenant_id in (
    select m.tenant_id from public.memberships m
    where m.user_id = (select auth.uid()) and m.role in ('owner', 'editor', 'host', 'accountant', 'cashier', 'waiter')
  ));

drop policy if exists atxa_panel_select on public.acc_tex_actions;
create policy atxa_panel_select on public.acc_tex_actions for select to authenticated
  using (user_id = (select auth.uid()) and tenant_id in (
    select m.tenant_id from public.memberships m
    where m.user_id = (select auth.uid()) and m.role in ('owner', 'editor', 'host', 'accountant', 'cashier', 'waiter')
  ));

drop policy if exists atxa_panel_insert on public.acc_tex_actions;
create policy atxa_panel_insert on public.acc_tex_actions for insert to authenticated
  with check (user_id = (select auth.uid()) and tenant_id in (
    select m.tenant_id from public.memberships m
    where m.user_id = (select auth.uid()) and m.role in ('owner', 'editor', 'host', 'accountant', 'cashier', 'waiter')
  ));

drop policy if exists atxa_panel_update on public.acc_tex_actions;
create policy atxa_panel_update on public.acc_tex_actions for update to authenticated
  using (user_id = (select auth.uid()) and tenant_id in (
    select m.tenant_id from public.memberships m
    where m.user_id = (select auth.uid()) and m.role in ('owner', 'editor', 'host', 'accountant', 'cashier', 'waiter')
  ))
  with check (user_id = (select auth.uid()) and tenant_id in (
    select m.tenant_id from public.memberships m
    where m.user_id = (select auth.uid()) and m.role in ('owner', 'editor', 'host', 'accountant', 'cashier', 'waiter')
  ));
