-- El plano lo edita también la caja, desde el salón (28/11/2026, Nacho: «Mapa editable para el cajero» y
-- «que sea todo editable»). Mesas, piezas y sectores: el dueño y la caja.
-- Espejo de la migración aplicada en producción (20261128234046). En producción el parche llevó además un
-- candado con la huella md5 de cada función antes de cambiarla; acá no va (el texto puede variar entre bases).
alter policy fpa_owner_insert on public.floor_plan_areas
  with check (public.user_role_in_tenant(tenant_id) = any (array['owner', 'cashier']::public.tenant_role[]));
alter policy fpa_owner_update on public.floor_plan_areas
  using (public.user_role_in_tenant(tenant_id) = any (array['owner', 'cashier']::public.tenant_role[]))
  with check (public.user_role_in_tenant(tenant_id) = any (array['owner', 'cashier']::public.tenant_role[]));
alter policy fpa_owner_delete on public.floor_plan_areas
  using (public.user_role_in_tenant(tenant_id) = any (array['owner', 'cashier']::public.tenant_role[]));

alter policy fpe_owner_insert on public.floor_plan_elements
  with check (public.user_role_in_tenant(tenant_id) = any (array['owner', 'cashier']::public.tenant_role[]));
alter policy fpe_owner_update on public.floor_plan_elements
  using (public.user_role_in_tenant(tenant_id) = any (array['owner', 'cashier']::public.tenant_role[]))
  with check (public.user_role_in_tenant(tenant_id) = any (array['owner', 'cashier']::public.tenant_role[]));
alter policy fpe_owner_delete on public.floor_plan_elements
  using (public.user_role_in_tenant(tenant_id) = any (array['owner', 'cashier']::public.tenant_role[]));

alter policy pt_owner_insert on public.physical_tables
  with check (public.user_role_in_tenant(tenant_id) = any (array['owner', 'cashier']::public.tenant_role[]));
alter policy pt_owner_update on public.physical_tables
  using (public.user_role_in_tenant(tenant_id) = any (array['owner', 'cashier']::public.tenant_role[]))
  with check (public.user_role_in_tenant(tenant_id) = any (array['owner', 'cashier']::public.tenant_role[]));
alter policy pt_owner_delete on public.physical_tables
  using (public.user_role_in_tenant(tenant_id) = any (array['owner', 'cashier']::public.tenant_role[]));

-- Las funciones del editor: la misma condición, una vez en cada una (parche sobre el texto que tienen).
do $parche$
declare
  v_fn text;
  v_def text;
  v_old constant text := 'if v_role <> ''owner'' then';
  v_new constant text := 'if v_role not in (''owner'', ''cashier'') then';
begin
  foreach v_fn in array array['fp_create_table', 'fp_delete_area', 'fp_delete_table', 'fp_merge_tables', 'fp_set_table_active'] loop
    select pg_get_functiondef(p.oid) into v_def
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = v_fn;
    if v_def is null then
      raise exception 'falta la función %', v_fn;
    end if;
    if (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 then
      raise exception '% no tiene exactamente una condición de dueño', v_fn;
    end if;
    execute replace(v_def, v_old, v_new);
  end loop;
end
$parche$;
