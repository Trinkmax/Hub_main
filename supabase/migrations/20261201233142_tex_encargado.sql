-- Tex para el encargado (01/12/2026). Hasta ese día los encargados entraban como dueños y le preguntaban a Tex por las
-- mesas y las reservas; al pasarlos a Encargado (`cashier`), Alta Córdoba se quedó sin Tex. El encargado vuelve a entrar
-- al panel a las reservas y tiene a Tex ahí (lib/tex/enabled.ts › TEX_ROLES): lo que puede pedirle lo deciden las
-- herramientas de su rol y, al leer o escribir, la RLS de siempre.
--
-- Se rehacen las seis políticas «panel» de 20261105120200 con el encargado sumado. Lo demás no cambia: la charla sigue
-- siendo de quien la tuvo, nadie lee la de otro, y mozos y cocina siguen sin Tex.

drop policy if exists atxt_panel on public.acc_tex_threads;
create policy atxt_panel on public.acc_tex_threads for all to authenticated
  using (user_id = (select auth.uid()) and tenant_id in (
    select m.tenant_id from public.memberships m
    where m.user_id = (select auth.uid()) and m.role in ('owner', 'editor', 'host', 'accountant', 'cashier')
  ))
  with check (user_id = (select auth.uid()) and tenant_id in (
    select m.tenant_id from public.memberships m
    where m.user_id = (select auth.uid()) and m.role in ('owner', 'editor', 'host', 'accountant', 'cashier')
  ));

drop policy if exists atxm_panel_select on public.acc_tex_messages;
create policy atxm_panel_select on public.acc_tex_messages for select to authenticated
  using (user_id = (select auth.uid()) and tenant_id in (
    select m.tenant_id from public.memberships m
    where m.user_id = (select auth.uid()) and m.role in ('owner', 'editor', 'host', 'accountant', 'cashier')
  ));

drop policy if exists atxm_panel_insert on public.acc_tex_messages;
create policy atxm_panel_insert on public.acc_tex_messages for insert to authenticated
  with check (user_id = (select auth.uid()) and tenant_id in (
    select m.tenant_id from public.memberships m
    where m.user_id = (select auth.uid()) and m.role in ('owner', 'editor', 'host', 'accountant', 'cashier')
  ));

drop policy if exists atxa_panel_select on public.acc_tex_actions;
create policy atxa_panel_select on public.acc_tex_actions for select to authenticated
  using (user_id = (select auth.uid()) and tenant_id in (
    select m.tenant_id from public.memberships m
    where m.user_id = (select auth.uid()) and m.role in ('owner', 'editor', 'host', 'accountant', 'cashier')
  ));

drop policy if exists atxa_panel_insert on public.acc_tex_actions;
create policy atxa_panel_insert on public.acc_tex_actions for insert to authenticated
  with check (user_id = (select auth.uid()) and tenant_id in (
    select m.tenant_id from public.memberships m
    where m.user_id = (select auth.uid()) and m.role in ('owner', 'editor', 'host', 'accountant', 'cashier')
  ));

drop policy if exists atxa_panel_update on public.acc_tex_actions;
create policy atxa_panel_update on public.acc_tex_actions for update to authenticated
  using (user_id = (select auth.uid()) and tenant_id in (
    select m.tenant_id from public.memberships m
    where m.user_id = (select auth.uid()) and m.role in ('owner', 'editor', 'host', 'accountant', 'cashier')
  ))
  with check (user_id = (select auth.uid()) and tenant_id in (
    select m.tenant_id from public.memberships m
    where m.user_id = (select auth.uid()) and m.role in ('owner', 'editor', 'host', 'accountant', 'cashier')
  ));
