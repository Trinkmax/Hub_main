-- ═════════════════════════════════════════════════════════════════════════════
-- Roles y permisos que edita cada bar (reunión con Tomás Burgos, 02/12/2026)
-- ═════════════════════════════════════════════════════════════════════════════
-- Lo que se habló: «que vos puedas editar qué permisos tiene cada rol, de qué paneles, y que el día de mañana se puedan
-- crear nuevos roles»; y que una persona pueda tener dos («la Male es encargada y trabaja en el equipo de contenido»).
--
-- Cómo queda:
--   · `tenant_roles`: los roles del bar. Los de fábrica (Encargado, Mozo, Cocina, Contenido, Reservista) y los propios.
--     `permissions` vacío = lo que trae de fábrica (`private.role_permissions`). Dueño y Contabilidad no están: el dueño
--     puede todo y la contadora entra solo a Administración, por su lado.
--   · `memberships.role_ids`: los roles de la persona. Vacío = el de fábrica de `role`, como hasta hoy. `role` sigue siendo
--     quién es (dónde arranca, si atiende mesas, si aprueba descuentos): con varios roles, el de más peso.
--   · Lo que alguien puede hacer es la UNIÓN de sus roles (`private.member_permissions`), calculada en el momento.
--   · Las políticas y las funciones que decidían por una lista de roles pasan a decidir por un permiso. De fábrica, cada
--     permiso lo tienen los mismos roles de la lista que reemplaza: nadie gana ni pierde nada al aplicar esto, salvo lo
--     que se pidió en la reunión: el Encargado prende y apaga productos de la carta, y Contenido ve también el link de
--     Instagram y las páginas («la parte de marketing»).
--
-- El espejo en la app es `lib/tenant/permissions.ts`; `tests/lib/permissions.test.ts` compara los dos mapas.
-- No borra nada ni reescribe filas de nadie.

create function pg_temp.perm_patch(p_fn regprocedure, p_old text, p_new text)
returns void
language plpgsql
as $$
declare
  v_def text := pg_get_functiondef(p_fn);
  v_hits integer := (length(v_def) - length(replace(v_def, p_old, ''))) / length(p_old);
begin
  if v_hits <> 1 then
    raise exception 'perm_patch: el fragmento aparece % veces en % (tenía que ser una): %', v_hits, p_fn, p_old;
  end if;
  execute replace(v_def, p_old, p_new);
end;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. El catálogo
-- ─────────────────────────────────────────────────────────────────────────────

create function private.all_permissions()
returns text[]
language sql
immutable
set search_path to ''
as $$
  select array[
    -- El salón
    'floor', 'cash', 'kitchen', 'stock', 'loyalty', 'door', 'floor_plan',
    -- La agenda
    'reservations', 'reservations_export', 'event_formats', 'online_sales', 'own_numbers',
    -- Los clientes
    'customers', 'club', 'messaging',
    -- El negocio
    'menu', 'menu_availability', 'tasks', 'publishing', 'stats', 'event_results', 'reviews',
    -- La gestión
    'purchasing', 'accounting_purchases'
  ]::text[]
$$;

-- Lo que trae cada rol de fábrica. Espejo de `DEFAULT_PERMISSIONS` (lib/tenant/permissions.ts).
create function private.role_permissions(p_role public.tenant_role)
returns text[]
language sql
immutable
set search_path to ''
as $$
  select case p_role
    when 'owner' then private.all_permissions()
    when 'cashier' then array['floor', 'cash', 'stock', 'loyalty', 'door', 'floor_plan', 'reservations',
                              'reservations_export', 'menu_availability', 'accounting_purchases']
    when 'waiter' then array['floor', 'loyalty', 'door', 'reservations']
    when 'kitchen' then array['kitchen', 'stock']
    when 'editor' then array['menu', 'menu_availability', 'tasks', 'publishing']
    when 'host' then array['floor', 'door', 'reservations', 'reservations_export', 'event_formats', 'online_sales',
                           'own_numbers', 'tasks']
    else array[]::text[]
  end
$$;

-- Lo que se guarda: solo permisos que existen, sin repetir, y con lo que cada uno necesita para andar. La caja y el
-- plano se abren desde el mapa de mesas; la carta completa incluye prender y apagar; bajar la planilla y armar formatos
-- no son nada sin las reservas.
create function private.normalize_permissions(p_permissions text[])
returns text[]
language sql
immutable
set search_path to ''
as $$
  with asked as (
    select distinct x as p
      from unnest(coalesce(p_permissions, array[]::text[])) x
     where x = any (private.all_permissions())
  ), wanted as (
    select p from asked
    union select 'floor' from asked where p in ('cash', 'floor_plan')
    union select 'menu_availability' from asked where p = 'menu'
  )
  select coalesce(array_agg(w.p order by w.p), array[]::text[])
    from wanted w
   where w.p not in ('reservations_export', 'event_formats')
      or exists (select 1 from asked a where a.p = 'reservations')
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. Los roles del bar y los de cada persona
-- ─────────────────────────────────────────────────────────────────────────────

create table public.tenant_roles (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  -- A quién se parece: define dónde arranca y cómo lo trata el punto de venta (la mesa del mozo, quién aprueba).
  base public.tenant_role not null check (base not in ('owner', 'accountant')),
  is_builtin boolean not null default false,
  name text not null check (char_length(btrim(name)) between 2 and 40),
  description text check (char_length(description) <= 240),
  color text check (color ~ '^#[0-9a-f]{6}$'),
  -- Vacío solo en los de fábrica: lo que trae `private.role_permissions(base)`.
  permissions text[],
  position integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  constraint tenant_roles_own_permissions check (is_builtin or cardinality(permissions) > 0)
);
create unique index tenant_roles_builtin_uq on public.tenant_roles (tenant_id, base) where is_builtin;
create unique index tenant_roles_name_uq on public.tenant_roles (tenant_id, lower(btrim(name)));
create trigger tenant_roles_updated_at before update on public.tenant_roles
  for each row execute function public.set_updated_at();
comment on table public.tenant_roles is
  'Los roles de cada bar: los de fábrica y los propios. Se escriben por save_tenant_role y delete_tenant_role.';

alter table public.tenant_roles enable row level security;
create policy tenant_roles_read on public.tenant_roles for select to authenticated
  using (tenant_id in (select public.user_tenant_ids()));
create policy tenant_roles_no_accountant on public.tenant_roles as restrictive for all to authenticated
  using (tenant_id not in (select public.acc_accountant_tenant_ids()))
  with check (tenant_id not in (select public.acc_accountant_tenant_ids()));
revoke all on public.tenant_roles from anon, authenticated;
grant select on public.tenant_roles to authenticated;
grant all on public.tenant_roles to service_role;

-- Los de fábrica existen en todos los bares, para poder asignarlos (y combinarlos) como a los propios.
create function private.seed_tenant_roles(p_tenant_id uuid)
returns void
language sql
security definer
set search_path to ''
as $$
  insert into public.tenant_roles (tenant_id, base, is_builtin, name, position)
  values (p_tenant_id, 'cashier', true, 'Encargado', 1), (p_tenant_id, 'waiter', true, 'Mozo', 2),
         (p_tenant_id, 'kitchen', true, 'Cocina', 3), (p_tenant_id, 'host', true, 'Reservista', 4),
         (p_tenant_id, 'editor', true, 'Contenido', 5)
  on conflict do nothing
$$;
create function private.tg_tenants_seed_roles()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
begin
  perform private.seed_tenant_roles(new.id);
  return null;
end;
$$;
create trigger tenants_seed_roles after insert on public.tenants
  for each row execute function private.tg_tenants_seed_roles();
select private.seed_tenant_roles(t.id) from public.tenants t;

alter table public.memberships
  add column role_ids uuid[] check (cardinality(role_ids) between 1 and 6);
comment on column public.memberships.role_ids is
  'Los roles de la persona (tenant_roles). Vacío: el de fábrica de `role`. Lo escribe set_member_roles.';

-- Lo que puede hacer alguien: la unión de sus roles. El dueño, todo; la contadora, nada de esto.
create function private.member_permissions(p_tenant_id uuid, p_role public.tenant_role, p_role_ids uuid[])
returns text[]
language sql
stable
security definer
set search_path to ''
as $$
  select case
    when p_role = 'owner' then private.all_permissions()
    when p_role = 'accountant' then array[]::text[]
    when p_role_ids is null then coalesce(
      (select r.permissions from public.tenant_roles r
        where r.tenant_id = p_tenant_id and r.base = p_role and r.is_builtin),
      private.role_permissions(p_role))
    else coalesce(
      (select array_agg(distinct x.p order by x.p)
         from public.tenant_roles r
        cross join lateral unnest(coalesce(r.permissions, private.role_permissions(r.base))) as x(p)
        where r.tenant_id = p_tenant_id and r.id = any (p_role_ids)),
      array[]::text[])
  end
$$;

-- Para las políticas: los bares donde tengo alguno de estos permisos. Se calcula una vez por consulta.
create function public.my_tenants_with(variadic p_permissions text[])
returns setof uuid
language sql
stable
security definer
set search_path to ''
as $$
  select m.tenant_id
    from public.memberships m
   where m.user_id = (select auth.uid())
     and private.member_permissions(m.tenant_id, m.role, m.role_ids) && p_permissions
$$;

-- Para las funciones: ¿puedo esto en este bar?
create function public.user_can(p_tenant uuid, p_permission text)
returns boolean
language sql
stable
security definer
set search_path to ''
as $$
  select exists (
    select 1 from public.memberships m
     where m.user_id = (select auth.uid()) and m.tenant_id = p_tenant
       and p_permission = any (private.member_permissions(m.tenant_id, m.role, m.role_ids)))
$$;

-- ¿Puede esto otra persona de mi bar? (a quién se le puede dar una tarea).
create function public.member_can(p_tenant uuid, p_user uuid, p_permission text)
returns boolean
language sql
stable
security definer
set search_path to ''
as $$
  select p_tenant in (select public.user_tenant_ids())
     and exists (
       select 1 from public.memberships m
        where m.user_id = p_user and m.tenant_id = p_tenant
          and p_permission = any (private.member_permissions(m.tenant_id, m.role, m.role_ids)))
$$;

-- Lo mío, para la app (get_tenant_access).
create function public.my_permissions(p_tenant uuid)
returns text[]
language sql
stable
security definer
set search_path to ''
as $$
  select coalesce(
    (select private.member_permissions(m.tenant_id, m.role, m.role_ids)
       from public.memberships m
      where m.user_id = (select auth.uid()) and m.tenant_id = p_tenant),
    array[]::text[])
$$;

revoke all on function public.my_tenants_with(text[]), public.user_can(uuid, text), public.member_can(uuid, uuid, text),
  public.my_permissions(uuid) from public, anon;
grant execute on function public.my_tenants_with(text[]), public.user_can(uuid, text), public.member_can(uuid, uuid, text),
  public.my_permissions(uuid) to authenticated, service_role;

-- Los roles de la persona siguen a `role`. Cambiarlo por la vía de siempre (o pasar a dueño o a Contabilidad) deja la
-- lista vacía; la lista solo lleva roles de este bar.
create function private.tg_memberships_roles()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
begin
  if new.role in ('owner', 'accountant') then
    new.role_ids := null;
  elsif tg_op = 'UPDATE' and new.role is distinct from old.role and new.role_ids is not distinct from old.role_ids then
    new.role_ids := null;
  end if;
  if new.role_ids is not null and exists (
       select 1 from unnest(new.role_ids) x
        where not exists (select 1 from public.tenant_roles r where r.id = x and r.tenant_id = new.tenant_id)) then
    raise exception 'role_not_found' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
-- Con 00 adelante corre antes que las guardas de Administración, que miran lo que queda.
create trigger memberships_00_roles before insert or update of role, role_ids on public.memberships
  for each row execute function private.tg_memberships_roles();

-- Un lugar en el equipo es de una persona en un bar: no se pasa a otra cuenta ni a otro bar. Cambiándole el `user_id`, un
-- dueño que no «da accesos» podía entrar a Administración con el lugar de la contadora o de un encargado.
create function private.tg_memberships_identity()
returns trigger
language plpgsql
set search_path to ''
as $$
begin
  if (select auth.uid()) is not null
     and (new.user_id is distinct from old.user_id or new.tenant_id is distinct from old.tenant_id) then
    raise exception 'membership_identity' using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger memberships_identity before update of user_id, tenant_id on public.memberships
  for each row execute function private.tg_memberships_identity();

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. Las políticas: de una lista de roles a un permiso
-- ─────────────────────────────────────────────────────────────────────────────

do $$
declare
  v_done integer := 0;
  v_expr text;
  r record;
begin
  for r in
    select p.tablename, p.policyname, p.qual is not null as has_using, p.with_check is not null as has_check, w.perms
      from (values
      -- La carta
      (array['menu'], 'it_owner_delete it_owner_insert it_owner_update kitchen_stations_write mc_owner_delete mc_owner_insert
        mc_owner_update menu_item_branches_write mi_owner_delete mi_owner_insert mi_owner_update
        menu_modifier_groups_write menu_modifier_links_write menu_modifier_options_write
        menu_price_changes_read menu_revisions_editor_select'),
      -- El plano del salón
      (array['floor_plan'], 'fpa_owner_delete fpa_owner_insert fpa_owner_update fpe_owner_delete fpe_owner_insert fpe_owner_update
        floor_plan_templates_select pt_owner_delete pt_owner_insert pt_owner_update'),
      -- La caja
      (array['cash'], 'pos_cash_movements_read pos_closed_bills_read pos_payment_edits_read pos_payments_read pos_shifts_read'),
      -- El salón: lo que lee quien atiende mesas o cobra
      (array['floor', 'cash'], 'pos_approvals_read pos_discounts_read pos_invoices_read pos_invoicing_read pos_registers_read'),
      -- Los ajustes del punto de venta los lee también la cocina
      (array['floor', 'cash', 'kitchen'], 'pos_settings_read'),
      -- Reservas
      (array['reservations'], 'sr_staff_write set_staff_insert'),
      -- El calendario: también cambia cupos quien ve las ventas online
      (array['reservations', 'online_sales'], 'sev_staff_write'),
      -- Los formatos de evento
      (array['event_formats'], 'set_host_update'),
      -- Ventas online
      (array['online_sales'], 'ticket_orders_host_select'),
      -- Stock: lo que lee y cuenta la cocina (y quien maneja los pedidos)
      (array['stock', 'purchasing'], 'pur_count_lines_read pur_counts_read pur_event_plans_read pur_items_read pur_order_lines_read
        pur_orders_read pur_recipe_lines_read pur_recipes_read pur_settings_read pur_supplier_parties_read
        pur_suppliers_read pur_zones_read'),
      -- Compras: pedidos, insumos, recetas y proveedores
      (array['purchasing'], 'pur_event_plans_owner_write pur_items_owner_write pur_order_lines_owner_write pur_orders_owner_write
        pur_recipe_lines_owner_write pur_recipes_owner_write pur_settings_owner_write
        pur_supplier_parties_owner_delete pur_suppliers_owner_write pur_zones_owner_write'),
      -- El club
      (array['club'], 'lt_owner_delete lt_owner_insert lt_owner_update tb_owner_delete tb_owner_insert tb_owner_update
        partners_owner_delete partners_owner_insert partners_owner_update pben_owner_delete
        pben_owner_insert pben_owner_update pbt_owner_write pr_owner_delete pr_owner_insert pr_owner_update
        pct_owner_delete pct_owner_insert pct_owner_update pctt_owner_write rw_owner_delete rw_owner_insert
        rw_owner_update rr_owner_delete rr_owner_update wrc_owner_delete wrc_owner_insert wrc_owner_update
        ccl_owner_delete ccl_owner_insert ccl_owner_update'),
      -- Clientes
      (array['customers'], 'customers_delete_owner v_owner_delete v_owner_update ccs_owner_delete'),
      -- Mensajería (conectar los canales sigue siendo del dueño)
      (array['messaging'], 'audiences_owner_write broadcasts_owner_write flows_owner_write templates_owner_write'),
      -- Etiquetas y mensajes rápidos del chat: el encargado ya podía
      (array['messaging', 'cash'], 'conversation_tags_staff_write quick_messages_staff_write'),
      -- Link de Instagram y Páginas
      (array['publishing'], 'public_link_pages_owner_all public_links_owner_all landing_pages_owner_all landing_page_versions_owner_all
        landing_page_views_owner_read'),
      -- Cómo nos fue
      (array['event_results'], 'sem_owner_all bm_owner_all'),
      -- Estadísticas: las comisiones del equipo
      (array['stats'], 'cl_owner_select'),
      -- Reseñas (borrar una: el encargado ya podía)
      (array['reviews', 'cash'], 'reviews_staff_delete')
      ) as w(perms, names)
     cross join lateral regexp_split_to_table(w.names, '\s+') as n(name)
      join pg_catalog.pg_policies p on p.schemaname = 'public' and p.policyname = n.name
  loop
    v_expr := format('(tenant_id in (select public.my_tenants_with(%s)))',
                     (select string_agg(quote_literal(x), ', ') from unnest(r.perms) x));
    -- Solo para quien ingresó: nueve de estas valían también para un visitante, que no puede ejecutar la función.
    execute format('alter policy %I on public.%I to authenticated', r.policyname, r.tablename)
            || case when r.has_using then ' using ' || v_expr else '' end
            || case when r.has_check then ' with check ' || v_expr else '' end;
    v_done := v_done + 1;
  end loop;
  if v_done <> 114 then
    raise exception 'roles_y_permisos: se esperaban 114 políticas y se cambiaron %', v_done;
  end if;
end;
$$;

-- Las que piden algo más que el permiso.
alter policy pur_counts_insert on public.pur_counts
  with check (status = 'open' and tenant_id in (select public.my_tenants_with('stock', 'purchasing')));
alter policy pur_counts_update_open on public.pur_counts
  using (status = 'open' and tenant_id in (select public.my_tenants_with('stock', 'purchasing')))
  with check (status in ('open', 'discarded') and tenant_id in (select public.my_tenants_with('stock', 'purchasing')));
alter policy pur_count_lines_write_open on public.pur_count_lines
  using (tenant_id in (select public.my_tenants_with('stock', 'purchasing'))
         and exists (select 1 from public.pur_counts c where c.id = pur_count_lines.count_id and c.status = 'open'))
  with check (tenant_id in (select public.my_tenants_with('stock', 'purchasing'))
              and exists (select 1 from public.pur_counts c where c.id = pur_count_lines.count_id and c.status = 'open'));
alter policy pur_supplier_parties_owner_insert on public.pur_supplier_parties
  with check (tenant_id in (select public.my_tenants_with('purchasing'))
              and tenant_id in (select public.acc_writer_tenant_ids()));
alter policy flow_edges_owner_write on public.flow_edges to authenticated
  using (flow_id in (select f.id from public.flows f where f.tenant_id in (select public.my_tenants_with('messaging'))))
  with check (flow_id in (select f.id from public.flows f where f.tenant_id in (select public.my_tenants_with('messaging'))));
alter policy flow_nodes_owner_write on public.flow_nodes to authenticated
  using (flow_id in (select f.id from public.flows f where f.tenant_id in (select public.my_tenants_with('messaging'))))
  with check (flow_id in (select f.id from public.flows f where f.tenant_id in (select public.my_tenants_with('messaging'))));
alter policy flow_steps_owner_write on public.flow_steps to authenticated
  using (flow_id in (select f.id from public.flows f where f.tenant_id in (select public.my_tenants_with('messaging'))))
  with check (flow_id in (select f.id from public.flows f where f.tenant_id in (select public.my_tenants_with('messaging'))));
alter policy mita_owner_write on public.menu_item_tag_assignments
  using (exists (select 1 from public.menu_items mi
                  where mi.id = menu_item_tag_assignments.menu_item_id
                    and mi.tenant_id in (select public.my_tenants_with('menu'))))
  with check (exists (select 1 from public.menu_items mi
                        join public.item_tags t on t.tenant_id = mi.tenant_id
                       where mi.id = menu_item_tag_assignments.menu_item_id and t.id = menu_item_tag_assignments.tag_id
                         and mi.tenant_id in (select public.my_tenants_with('menu'))));

-- Las fotos de la carta y las de las páginas (la carpeta es el bar).
alter policy menu_images_owner_insert on storage.objects
  with check (bucket_id = 'menu-images' and (public.user_can(((string_to_array(name, '/'))[1])::uuid, 'menu')
              or public.user_can(((string_to_array(name, '/'))[1])::uuid, 'club')));
alter policy menu_images_owner_update on storage.objects
  using (bucket_id = 'menu-images' and (public.user_can(((string_to_array(name, '/'))[1])::uuid, 'menu')
              or public.user_can(((string_to_array(name, '/'))[1])::uuid, 'club')))
  with check (bucket_id = 'menu-images' and (public.user_can(((string_to_array(name, '/'))[1])::uuid, 'menu')
              or public.user_can(((string_to_array(name, '/'))[1])::uuid, 'club')));
alter policy menu_images_owner_delete on storage.objects
  using (bucket_id = 'menu-images' and (public.user_can(((string_to_array(name, '/'))[1])::uuid, 'menu')
              or public.user_can(((string_to_array(name, '/'))[1])::uuid, 'club')));
alter policy landing_media_owner_insert on storage.objects
  with check (bucket_id = 'landing-media' and name ~ '^[0-9a-fA-F-]{36}/'
              and public.user_can(((string_to_array(name, '/'))[1])::uuid, 'publishing'));
alter policy landing_media_owner_update on storage.objects
  using (bucket_id = 'landing-media' and name ~ '^[0-9a-fA-F-]{36}/'
         and public.user_can(((string_to_array(name, '/'))[1])::uuid, 'publishing'));
alter policy landing_media_owner_delete on storage.objects
  using (bucket_id = 'landing-media' and name ~ '^[0-9a-fA-F-]{36}/'
         and public.user_can(((string_to_array(name, '/'))[1])::uuid, 'publishing'));

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. Las funciones
-- ─────────────────────────────────────────────────────────────────────────────

-- Todo el punto de venta pasa por acá: cada función dice qué roles la usaban y eso se lee como un permiso.
create or replace function private.pos_require_role(p_tenant_id uuid, variadic p_roles text[])
returns public.tenant_role
language plpgsql
stable security definer
set search_path to ''
as $function$
declare
  v_role public.tenant_role;
  v_can text[];
begin
  if (select auth.uid()) is null then
    raise exception 'unauthenticated' using errcode = '28000';
  end if;
  select m.role, private.member_permissions(m.tenant_id, m.role, m.role_ids)
    into v_role, v_can
    from public.memberships m
   where m.tenant_id = p_tenant_id and m.user_id = (select auth.uid());
  if v_role is null or not (case
       when v_role = 'owner' then 'owner' = any (p_roles)
       -- Lo que también hace la cocina: avanzar comandas, mirar una mesa, imprimir. Quien solo sienta gente (la
       -- reservista) mira, pero no avanza comandas: como hasta hoy.
       when 'kitchen' = any (p_roles) then 'kitchen' = any (v_can)
         or ('floor' = any (v_can) and (v_role <> 'host' or 'host' = any (p_roles)))
       -- Atender: abrir mesas, cargar, cobrar.
       when 'waiter' = any (p_roles) then v_can && array['floor']
       -- La caja.
       when 'cashier' = any (p_roles) then v_can && array['cash']
       else false
     end) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.tenants t
     where t.id = p_tenant_id and t.feature_flags ->> 'pos' = 'true'
  ) then
    if not public.is_platform_admin() then
      raise exception 'pos_disabled' using errcode = '0A000';
    end if;
  end if;
  return v_role;
end;
$function$;

-- Las demás: en el lugar de la lista de roles, el permiso.
select pg_temp.perm_patch(x.fn::regprocedure, x.old, x.new)
  from (values
    -- Reservas
    ('public.transition_reservation_status(uuid,public.salon_reservation_status,integer)', $o$v_role not in ('owner', 'cashier', 'waiter', 'host')$o$, $n$not public.user_can(v_tenant, 'reservations')$n$),
    ('public.update_reservation_actual_guests(uuid,integer)', $o$v_role not in ('owner', 'cashier', 'waiter', 'host')$o$, $n$not public.user_can(v_tenant, 'reservations')$n$),
    ('public.recalc_reservation_commission(uuid)', $o$v_role not in ('owner', 'cashier', 'waiter', 'host')$o$, $n$not public.user_can(v_tenant, 'reservations')$n$),
    ('public.set_reservation_table_label(uuid,text,uuid)', $o$v_role not in ('owner', 'cashier', 'waiter', 'host')$o$, $n$not public.user_can(v_res.tenant_id, 'reservations')$n$),
    ('public.ensure_scheduled_event_for_template(uuid,date,time,integer,uuid)', $o$v_role not in ('owner','cashier','host','waiter')$o$, $n$not public.user_can(v_template.tenant_id, 'reservations')$n$),
    -- La puerta
    ('private.ticket_door_authorize(uuid)', $o$v_role not in ('owner', 'cashier', 'waiter', 'host')$o$, $n$not public.user_can(p_tenant_id, 'door')$n$),
    -- Sumar puntos, sellos y canjes
    ('public.award_points_by_amount(uuid,bigint)', $o$v_role not in ('owner','cashier','waiter')$o$, $n$not public.user_can(v_customer.tenant_id, 'loyalty')$n$),
    ('public.add_punch_stamp(uuid,uuid,integer,text,uuid)', $o$v_role not in ('owner', 'cashier', 'waiter')$o$, $n$not public.user_can(v_customer.tenant_id, 'loyalty')$n$),
    ('public.register_lunch_visit(uuid,uuid)', $o$v_role not in ('owner', 'cashier', 'waiter')$o$, $n$not public.user_can(v_customer.tenant_id, 'loyalty')$n$),
    ('public.get_redemption_by_token(text)', $o$v_role not in ('owner', 'cashier', 'waiter')$o$, $n$not public.user_can(v_row.tenant_id, 'loyalty')$n$),
    ('public.deliver_reward_redemption(text)', $o$v_role not in ('owner', 'cashier', 'waiter')$o$, $n$not public.user_can(v_row.tenant_id, 'loyalty')$n$),
    -- Canjear por el cliente y sacar un sello: quien maneja Clientes, y la caja como hasta hoy
    ('public.redeem_reward(uuid,uuid)', $o$v_role not in ('owner', 'cashier')$o$, $n$not (public.user_can(v_tenant_id, 'customers') or public.user_can(v_tenant_id, 'cash'))$n$),
    ('public.close_table(uuid,jsonb,text)', $o$v_role not in ('owner', 'cashier')$o$, $n$not (public.user_can(v_tenant_id, 'customers') or public.user_can(v_tenant_id, 'cash'))$n$),
    ('public.remove_punch_stamp(uuid,integer)', $o$v_role not in ('owner', 'cashier')$o$, $n$not (public.user_can(v_card.tenant_id, 'customers') or public.user_can(v_card.tenant_id, 'cash'))$n$),
    -- El plano del salón
    ('public.fp_create_table(uuid,text,public.floor_element_shape,integer,integer,integer)', $o$v_role not in ('owner', 'cashier')$o$, $n$not public.user_can(v_tenant, 'floor_plan')$n$),
    ('public.fp_delete_area(uuid)', $o$v_role not in ('owner', 'cashier')$o$, $n$not public.user_can(v_tenant, 'floor_plan')$n$),
    ('public.fp_delete_table(uuid)', $o$v_role not in ('owner', 'cashier')$o$, $n$not public.user_can(v_tenant, 'floor_plan')$n$),
    ('public.fp_merge_tables(uuid,uuid)', $o$v_role not in ('owner', 'cashier')$o$, $n$not public.user_can(v_tenant, 'floor_plan')$n$),
    ('public.fp_set_table_active(uuid,boolean)', $o$v_role not in ('owner', 'cashier')$o$, $n$not public.user_can(v_tenant, 'floor_plan')$n$),
    -- La carta
    ('public.menu_apply_price_changes(uuid,jsonb,boolean)', $o$v_role::text not in ('owner', 'editor')$o$, $n$not public.user_can(p_tenant_id, 'menu')$n$),
    ('public.move_category(uuid,uuid)', $o$v_role not in ('owner', 'editor')$o$, $n$not public.user_can(v_tenant, 'menu')$n$),
    ('public.move_menu_items(uuid[],uuid)', $o$v_role not in ('owner', 'editor')$o$, $n$not public.user_can(v_tenant, 'menu')$n$),
    ('public.reorder_menu_categories(uuid,uuid[])', $o$v_role not in ('owner', 'editor')$o$, $n$not public.user_can(v_tenant, 'menu')$n$),
    ('public.reorder_menu_items(uuid,uuid[])', $o$v_role not in ('owner', 'editor')$o$, $n$not public.user_can(v_tenant, 'menu')$n$),
    -- El club y la ficha del cliente
    ('public.reorder_partner_benefits(uuid,uuid[])', $o$v_role <> 'owner'$o$, $n$not public.user_can(v_tenant, 'club')$n$),
    ('public.reorder_rewards(uuid,uuid[])', $o$v_role <> 'owner'$o$, $n$not public.user_can(p_tenant_id, 'club')$n$),
    ('public.reorder_tier_benefits(uuid,uuid[])', $o$v_role <> 'owner'$o$, $n$not public.user_can(v_tenant, 'club')$n$),
    ('public.rotate_customer_qr_token(uuid)', $o$v_role <> 'owner'$o$, $n$not public.user_can(v_customer.tenant_id, 'customers')$n$),
    -- El stock de la cocina y los pedidos
    ('public.pur_events_between(uuid,date,date,uuid)', $o$public.user_role_in_tenant(p_tenant_id)::text not in ('owner', 'kitchen', 'cashier')$o$, $n$not (public.user_can(p_tenant_id, 'stock') or public.user_can(p_tenant_id, 'purchasing'))$n$),
    ('public.pur_receive_order(uuid,text,jsonb)', $o$public.user_role_in_tenant(v_order.tenant_id)::text not in ('owner', 'kitchen', 'cashier')$o$, $n$not (public.user_can(v_order.tenant_id, 'stock') or public.user_can(v_order.tenant_id, 'purchasing'))$n$),
    ('public.pur_submit_count(uuid,jsonb)', $o$public.user_role_in_tenant(v_count.tenant_id)::text not in ('owner', 'kitchen', 'cashier')$o$, $n$not (public.user_can(v_count.tenant_id, 'stock') or public.user_can(v_count.tenant_id, 'purchasing'))$n$)
  ) as x(fn, old, new);

select pg_temp.perm_patch('private.fp_templates_guard(uuid)'::regprocedure,
  $o$if public.user_role_in_tenant(v_tenant) is distinct from 'owner'
     and public.user_role_in_tenant(v_tenant) is distinct from 'cashier' then$o$,
  $n$if not public.user_can(v_tenant, 'floor_plan') then$n$);

select pg_temp.perm_patch('public.menu_force_refresh(uuid)'::regprocedure,
  $o$if not exists (
    select 1 from public.memberships m
     where m.user_id = v_uid
       and m.tenant_id = p_tenant
       and m.role in ('owner', 'editor')
  ) then$o$,
  $n$if not public.user_can(p_tenant, 'menu') then$n$);

-- Tareas de marketing: las ven, las trabajan y las reciben quienes tienen ese permiso.
create or replace function public.marketing_member_tenant_ids()
returns setof uuid
language sql
stable security definer
set search_path to ''
as $function$
  select t.id from public.my_tenants_with('tasks') as t(id)
$function$;
select pg_temp.perm_patch('public.get_marketing_team(uuid)'::regprocedure,
  $o$and m.role in ('owner', 'editor', 'host')$o$,
  $n$and 'tasks' = any (private.member_permissions(m.tenant_id, m.role, m.role_ids))$n$);
select pg_temp.perm_patch('public.get_marketing_team(uuid)'::regprocedure,
  $o$and m.role in ('owner', 'host', 'editor')$o$,
  $n$and 'tasks' = any (private.member_permissions(m.tenant_id, m.role, m.role_ids))$n$);
alter policy mtp_member_insert on public.marketing_task_people
  with check (tenant_id in (select public.marketing_member_tenant_ids())
              and public.member_can(tenant_id, user_id, 'tasks'));

-- Las charlas de Tex: de quien abre algo del panel de gestión, y de la contadora. El mismo corte que `opensPanel`
-- (lib/tenant/permissions.ts): lo que no es de la app del salón. Con la lista de roles, a una persona de Cocina con la carta
-- prendida le aparecía Tex y la primera charla fallaba.
create function public.my_panel_tenants()
returns setof uuid
language sql
stable
security definer
set search_path to ''
as $$
  select m.tenant_id
    from public.memberships m
   where m.user_id = (select auth.uid())
     and (m.role = 'accountant'
          or not (private.member_permissions(m.tenant_id, m.role, m.role_ids)
                  <@ array['floor', 'cash', 'kitchen', 'stock', 'loyalty', 'door', 'floor_plan']))
$$;

revoke all on function public.my_panel_tenants() from public, anon;
grant execute on function public.my_panel_tenants() to authenticated, service_role;

alter policy atxt_panel on public.acc_tex_threads
  using (user_id = (select auth.uid()) and tenant_id in (select public.my_panel_tenants()))
  with check (user_id = (select auth.uid()) and tenant_id in (select public.my_panel_tenants()));
alter policy atxm_panel_select on public.acc_tex_messages
  using (user_id = (select auth.uid()) and tenant_id in (select public.my_panel_tenants()));
alter policy atxm_panel_insert on public.acc_tex_messages
  with check (user_id = (select auth.uid()) and tenant_id in (select public.my_panel_tenants()));
alter policy atxa_panel_select on public.acc_tex_actions
  using (user_id = (select auth.uid()) and tenant_id in (select public.my_panel_tenants()));
alter policy atxa_panel_insert on public.acc_tex_actions
  with check (user_id = (select auth.uid()) and tenant_id in (select public.my_panel_tenants()));
alter policy atxa_panel_update on public.acc_tex_actions
  using (user_id = (select auth.uid()) and tenant_id in (select public.my_panel_tenants()))
  with check (user_id = (select auth.uid()) and tenant_id in (select public.my_panel_tenants()));

-- ─────────────────────────────────────────────────────────────────────────────
-- 5. Administración: «compras y pagos» es un permiso del rol
-- ─────────────────────────────────────────────────────────────────────────────

create or replace function public.acc_buyer_tenant_ids()
returns setof uuid
language sql
stable security definer
set search_path to ''
as $function$
  select m.tenant_id
    from public.memberships m
    join public.tenants t on t.id = m.tenant_id
    join public.acc_access a on a.tenant_id = m.tenant_id and a.user_id = m.user_id and a.revoked_at is null
                             and a.scope = 'purchases'
   where m.user_id = (select auth.uid()) and m.role = 'owner'
     and t.feature_flags -> 'accounting' = 'true'::jsonb
  union
  -- Quien lo tiene por su rol (el encargado, de fábrica): sin fila en acc_access.
  select m.tenant_id
    from public.memberships m
    join public.tenants t on t.id = m.tenant_id
   where m.user_id = (select auth.uid()) and m.role <> 'owner'
     and 'accounting_purchases' = any (private.member_permissions(m.tenant_id, m.role, m.role_ids))
     and t.feature_flags -> 'accounting' = 'true'::jsonb
$function$;

select pg_temp.perm_patch('public.acc_my_access(uuid)'::regprocedure, x.old, x.new)
  from (values
    ($o$with me as (select m.role from public.memberships m$o$,
     $n$with me as (select m.role,
                      m.role <> 'owner' and 'accounting_purchases' = any (private.member_permissions(m.tenant_id, m.role, m.role_ids)) as buys
                 from public.memberships m$n$),
    ($o$me.role = 'accountant' or me.role = 'cashier' or (me.role = 'owner' and g.mine)$o$,
     $n$me.role = 'accountant' or me.buys or (me.role = 'owner' and g.mine)$n$),
    ($o$((me.role = 'owner' and g.mine) or me.role = 'cashier')$o$, $n$((me.role = 'owner' and g.mine) or me.buys)$n$),
    ($o$when me.role = 'cashier' then 'purchases' end$o$, $n$when me.buys then 'purchases' end$n$)
  ) as x(old, new);

select pg_temp.perm_patch('public.acc_member_is_protected(uuid,uuid)'::regprocedure,
  $o$where m.tenant_id = p_tenant_id and m.user_id = p_user_id and m.role = 'cashier'$o$,
  $n$where m.tenant_id = p_tenant_id and m.user_id = p_user_id and m.role <> 'owner'
                    and 'accounting_purchases' = any (private.member_permissions(m.tenant_id, m.role, m.role_ids))$n$);
select pg_temp.perm_patch('private.acc_tg_protect_accounting_members()'::regprocedure,
  $o$or (old.role = 'cashier'$o$,
  $n$or (old.role <> 'owner'
              and 'accounting_purchases' = any (private.member_permissions(old.tenant_id, old.role, old.role_ids))$n$);

-- Dar o sacar Contabilidad o «compras y pagos» es abrir o cerrar Administración: lo hace quien da accesos.
create or replace function private.acc_tg_guard_accountant_membership()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_uid uuid := (select auth.uid());
  v_before boolean := false;
  v_after boolean := new.role <> 'owner'
    and 'accounting_purchases' = any (private.member_permissions(new.tenant_id, new.role, new.role_ids));
  v_accountant boolean := new.role = 'accountant';
begin
  if tg_op = 'UPDATE' then
    v_before := old.role <> 'owner'
      and 'accounting_purchases' = any (private.member_permissions(old.tenant_id, old.role, old.role_ids));
    v_accountant := v_accountant and old.role is distinct from new.role;
  end if;
  -- Sin Administración prendida, ese permiso no abre nada: lo maneja cualquier dueño.
  if not v_accountant and (v_after = v_before or not exists (
       select 1 from public.tenants t
        where t.id = new.tenant_id and t.feature_flags -> 'accounting' = 'true'::jsonb)) then
    return new;
  end if;
  -- Servicio (createMemberWithPassword): manda la guardia TS, que exige admin.
  if v_uid is null then return new; end if;
  if new.tenant_id in (select public.acc_admin_tenant_ids()) then return new; end if;
  -- accept_invitation corre con el uid de la invitada (inserta la membresía
  -- ANTES de marcar la invitación aceptada): vale si existe la invitación vigente
  -- con ese rol para su email (solo un admin pudo crearla).
  if v_uid = new.user_id and exists (
       select 1 from public.invitations i
        where i.tenant_id = new.tenant_id and i.role = new.role and i.accepted_at is null and i.expires_at > now()
          and lower(i.email::text) = lower(coalesce(auth.jwt() ->> 'email', ''))) then
    return new;
  end if;
  if v_accountant then
    raise exception 'accountant_requires_acc_admin' using errcode = '42501';
  end if;
  raise exception 'encargado_requires_acc_admin' using errcode = '42501';
end;
$function$;
create or replace trigger memberships_guard_accountant before insert or update of role, role_ids on public.memberships
  for each row execute function private.acc_tg_guard_accountant_membership();

-- La invitación por mail (de antes: hoy se suma a la gente desde Equipo) respeta lo mismo: cualquier rol que traiga «Compras y
-- pagos», y en cualquier cambio que la reviva (el mail, el vencimiento, volverla a abrir), no solo al cambiar el rol.
create or replace function private.acc_tg_guard_accountant_invitation()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_uid uuid := (select auth.uid());
begin
  if new.role = 'owner' then return new; end if;
  if new.role <> 'accountant' and not (
       'accounting_purchases' = any (private.member_permissions(new.tenant_id, new.role, null))
       and exists (select 1 from public.tenants t
                    where t.id = new.tenant_id and t.feature_flags -> 'accounting' = 'true'::jsonb)) then
    return new;
  end if;
  -- Aceptarla o acortarla no le da nada a nadie.
  if tg_op = 'UPDATE' and new.role = old.role and new.tenant_id = old.tenant_id and new.email = old.email
     and new.expires_at <= old.expires_at and (old.accepted_at is null or new.accepted_at is not null) then
    return new;
  end if;
  if v_uid is null then return new; end if;
  -- Se chequea a quien la escribe (auth.uid()), no invited_by: invited_by lo escribe el propio cliente.
  if new.tenant_id in (select public.acc_admin_tenant_ids()) then return new; end if;
  if new.role = 'accountant' then
    raise exception 'accountant_requires_acc_admin' using errcode = '42501';
  end if;
  raise exception 'encargado_requires_acc_admin' using errcode = '42501';
end;
$function$;

create or replace trigger invitations_guard_accountant before insert or update on public.invitations
  for each row execute function private.acc_tg_guard_accountant_invitation();

-- El chequeo de aislamiento de la contadora sabe que un permiso también la deja afuera (nunca tiene ninguno).
select pg_temp.perm_patch('public.acc_rpc_isolation_gaps()'::regprocedure,
  $o$and p.prosrc !~ '''(owner|cashier|waiter|kitchen|editor|host|accountant)'''$o$,
  $n$and p.prosrc !~ '''(owner|cashier|waiter|kitchen|editor|host|accountant)'''
     and p.prosrc !~ '(user_can|my_tenants_with|member_permissions)\('$n$);

-- ─────────────────────────────────────────────────────────────────────────────
-- 6. Lo que sabe la app
-- ─────────────────────────────────────────────────────────────────────────────

select pg_temp.perm_patch('public.get_tenant_access(text)'::regprocedure,
  $o$'branches', public.my_branches(t.id),$o$,
  $n$'branches', public.my_branches(t.id),
    'permissions', to_jsonb(public.my_permissions(t.id)),
    'role_names', (
      select jsonb_agg(r.name order by r.position, r.name)
      from public.tenant_roles r
      where r.tenant_id = t.id and r.id = any (m.role_ids)
    ),$n$);

-- El token lleva los permisos solo cuando no son los de fábrica de su rol: el resto los sabe la app.
select pg_temp.perm_patch('public.custom_access_token_hook(jsonb)'::regprocedure,
  $o$jsonb_build_object('id', t.id, 'slug', t.slug, 'role', m.role)$o$,
  $n$jsonb_strip_nulls(jsonb_build_object('id', t.id, 'slug', t.slug, 'role', m.role, 'p',
        case when private.member_permissions(m.tenant_id, m.role, m.role_ids) is distinct from private.member_permissions(null, m.role, null)
             then to_jsonb(private.member_permissions(m.tenant_id, m.role, m.role_ids)) end))$n$);
select pg_temp.perm_patch('public.custom_access_token_hook(jsonb)'::regprocedure,
  $o$select m.tenant_id, m.role, m.created_at$o$,
  $n$select m.tenant_id, m.role, m.role_ids, m.created_at$n$);

-- ─────────────────────────────────────────────────────────────────────────────
-- 7. Lo que hace un dueño desde Equipo
-- ─────────────────────────────────────────────────────────────────────────────

-- ¿Cambiar este permiso en un rol abre o cierra Administración para alguien? Entonces lo hace quien da accesos.
create function private.assert_role_accounting(p_tenant_id uuid, p_before text[], p_after text[])
returns void
language plpgsql
security definer
set search_path to ''
as $$
begin
  if ('accounting_purchases' = any (p_before)) is distinct from ('accounting_purchases' = any (p_after))
     and exists (select 1 from public.tenants t
                  where t.id = p_tenant_id and t.feature_flags -> 'accounting' = 'true'::jsonb)
     and p_tenant_id not in (select public.acc_admin_tenant_ids()) then
    raise exception 'encargado_requires_acc_admin' using errcode = '42501';
  end if;
end;
$$;

-- Crea un rol propio, lo edita, o cambia lo que puede uno de fábrica (`permissions` vacío: vuelve a como viene).
create function public.save_tenant_role(p_tenant_id uuid, p_role_id uuid, p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_role public.tenant_roles;
  v_before text[];
  v_after text[];
  v_base public.tenant_role;
  v_name text := btrim(coalesce(p_payload ->> 'name', ''));
  v_description text := nullif(btrim(coalesce(p_payload ->> 'description', '')), '');
  v_reset boolean := jsonb_typeof(p_payload -> 'permissions') is distinct from 'array';
begin
  if v_uid is null or public.user_role_in_tenant(p_tenant_id) is distinct from 'owner' then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if not v_reset then
    v_after := private.normalize_permissions(array(select jsonb_array_elements_text(p_payload -> 'permissions')));
    if cardinality(v_after) = 0 then
      raise exception 'role_without_permissions' using errcode = 'P0001';
    end if;
  end if;

  if p_role_id is null then
    v_base := (p_payload ->> 'base')::public.tenant_role;
    if v_reset or v_base is null or v_base in ('owner', 'accountant') then
      raise exception 'invalid_role' using errcode = 'P0001';
    end if;
    if (select count(*) from public.tenant_roles r where r.tenant_id = p_tenant_id and not r.is_builtin) >= 30 then
      raise exception 'too_many_roles' using errcode = 'P0001';
    end if;
    insert into public.tenant_roles (tenant_id, base, name, description, color, permissions, position, created_by, updated_by)
    values (p_tenant_id, v_base, v_name, v_description, lower(p_payload ->> 'color'), v_after,
            (select coalesce(max(r.position), 0) + 1 from public.tenant_roles r where r.tenant_id = p_tenant_id), v_uid, v_uid)
    returning * into v_role;
  else
    select * into v_role from public.tenant_roles r where r.id = p_role_id and r.tenant_id = p_tenant_id for update;
    if not found then
      raise exception 'role_not_found' using errcode = 'P0001';
    end if;
    if p_payload ? 'expected_updated_at'
       and (p_payload ->> 'expected_updated_at')::timestamptz is distinct from v_role.updated_at then
      raise exception 'stale_role' using errcode = 'P0001';
    end if;
    if v_reset and not v_role.is_builtin then
      raise exception 'invalid_role' using errcode = 'P0001';
    end if;
    v_before := coalesce(v_role.permissions, private.role_permissions(v_role.base));
    -- Quedó igual que de fábrica: es «como viene», y sigue lo que se sume más adelante.
    if v_role.is_builtin and v_after is not distinct from private.normalize_permissions(private.role_permissions(v_role.base)) then
      v_after := null;
    end if;
    perform private.assert_role_accounting(p_tenant_id, v_before, coalesce(v_after, private.role_permissions(v_role.base)));
    update public.tenant_roles r
       set permissions = v_after,
           name = case when r.is_builtin then r.name else v_name end,
           description = case when r.is_builtin then r.description else v_description end,
           color = case when r.is_builtin then r.color else lower(p_payload ->> 'color') end,
           updated_by = v_uid
     where r.id = v_role.id
    returning * into v_role;
  end if;

  insert into public.audit_log (tenant_id, user_id, action, entity, entity_id, payload)
  values (p_tenant_id, v_uid, case when p_role_id is null then 'role.created' else 'role.updated' end, 'tenant_role', v_role.id,
          jsonb_build_object('name', v_role.name, 'base', v_role.base, 'builtin', v_role.is_builtin,
                             'before', to_jsonb(v_before),
                             'after', to_jsonb(coalesce(v_role.permissions, private.role_permissions(v_role.base)))));
  return to_jsonb(v_role);
exception
  when unique_violation then
    raise exception 'role_name_taken' using errcode = 'P0001';
  when check_violation then
    raise exception 'invalid_role' using errcode = 'P0001';
end;
$$;

-- Un rol propio se borra cuando nadie lo tiene. Los de fábrica no se borran.
create function public.delete_tenant_role(p_tenant_id uuid, p_role_id uuid)
returns void
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_role public.tenant_roles;
begin
  if v_uid is null or public.user_role_in_tenant(p_tenant_id) is distinct from 'owner' then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select * into v_role from public.tenant_roles r where r.id = p_role_id and r.tenant_id = p_tenant_id for update;
  if not found or v_role.is_builtin then
    raise exception 'role_not_found' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.memberships m where m.tenant_id = p_tenant_id and p_role_id = any (m.role_ids)) then
    raise exception 'role_in_use' using errcode = 'P0001';
  end if;
  delete from public.tenant_roles r where r.id = v_role.id;
  insert into public.audit_log (tenant_id, user_id, action, entity, entity_id, payload)
  values (p_tenant_id, v_uid, 'role.deleted', 'tenant_role', v_role.id,
          jsonb_build_object('name', v_role.name, 'base', v_role.base, 'before', to_jsonb(v_role.permissions)));
end;
$$;

-- Los roles de una persona (uno o varios). A dueño y a Contabilidad se pasa cambiando `role`, como siempre.
create function public.set_member_roles(p_tenant_id uuid, p_user_id uuid, p_role_ids uuid[])
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_member public.memberships;
  v_ids uuid[];
  v_base public.tenant_role;
  v_names text[];
  v_single_builtin boolean;
begin
  if v_uid is null or public.user_role_in_tenant(p_tenant_id) is distinct from 'owner' then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select * into v_member from public.memberships m where m.tenant_id = p_tenant_id and m.user_id = p_user_id for update;
  if not found then
    raise exception 'member_not_found' using errcode = 'P0001';
  end if;
  if v_member.role = 'owner'
     and not exists (select 1 from public.memberships m
                      where m.tenant_id = p_tenant_id and m.role = 'owner' and m.user_id <> p_user_id) then
    raise exception 'last_owner' using errcode = 'P0001';
  end if;

  select array_agg(r.id order by r.position, r.name), array_agg(r.name order by r.position, r.name),
         -- Quién es, con varios roles: el que más pesa en el salón.
         (array_agg(r.base order by array_position(array['cashier', 'waiter', 'host', 'kitchen', 'editor'], r.base::text)))[1],
         count(*) = 1 and bool_and(r.is_builtin)
    into v_ids, v_names, v_base, v_single_builtin
    from public.tenant_roles r
   where r.tenant_id = p_tenant_id and r.id = any (p_role_ids);
  if v_ids is null or cardinality(v_ids) <> (select count(distinct x) from unnest(p_role_ids) x) then
    raise exception 'role_not_found' using errcode = 'P0001';
  end if;

  update public.memberships m
     set role = v_base, role_ids = case when v_single_builtin then null else v_ids end
   where m.id = v_member.id
  returning * into v_member;

  insert into public.audit_log (tenant_id, user_id, action, entity, entity_id, payload)
  values (p_tenant_id, v_uid, 'membership.roles_set', 'membership', v_member.id,
          jsonb_build_object('target_user_id', p_user_id, 'role', v_member.role, 'roles', to_jsonb(v_names)));
  return jsonb_build_object('role', v_member.role, 'role_ids', to_jsonb(v_member.role_ids), 'names', to_jsonb(v_names));
end;
$$;

-- Prender y apagar productos: con la carta completa o con ese solo permiso. Sin sucursal, en todo el bar.
create function public.menu_set_availability(p_tenant_id uuid, p_branch_id uuid, p_item_ids uuid[], p_available boolean)
returns uuid[]
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_ids uuid[];
begin
  if v_uid is null or not public.user_can(p_tenant_id, 'menu_availability') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_available is null or coalesce(cardinality(p_item_ids), 0) not between 1 and 5000 then
    raise exception 'invalid_items' using errcode = '22023';
  end if;
  v_ids := array(select i.id from public.menu_items i where i.tenant_id = p_tenant_id and i.id = any (p_item_ids));
  if p_branch_id is null then
    -- En toda la carta: un bar de una sola sucursal, o quien la edita entera. El resto, solo en la suya.
    if not public.user_can(p_tenant_id, 'menu')
       and (select count(*) from public.branches b where b.tenant_id = p_tenant_id and b.active) > 1 then
      raise exception 'branch_forbidden' using errcode = '42501';
    end if;
    update public.menu_items i set active = p_available
     where i.tenant_id = p_tenant_id and i.id = any (v_ids) and i.active is distinct from p_available;
  else
    -- Solo en una sucursal suya (y de este bar).
    perform private.branch_scope(p_tenant_id, p_branch_id);
    insert into public.menu_item_branches as b (branch_id, menu_item_id, tenant_id, available, updated_by)
    select p_branch_id, x, p_tenant_id, p_available, v_uid from unnest(v_ids) x
    on conflict (branch_id, menu_item_id) do update
      set available = excluded.available, updated_by = excluded.updated_by
      where b.available is distinct from excluded.available;
  end if;
  return v_ids;
end;
$$;

revoke all on function public.save_tenant_role(uuid, uuid, jsonb), public.delete_tenant_role(uuid, uuid),
  public.set_member_roles(uuid, uuid, uuid[]), public.menu_set_availability(uuid, uuid, uuid[], boolean) from public, anon;
grant execute on function public.save_tenant_role(uuid, uuid, jsonb), public.delete_tenant_role(uuid, uuid),
  public.set_member_roles(uuid, uuid, uuid[]), public.menu_set_availability(uuid, uuid, uuid[], boolean) to authenticated, service_role;
