-- Compras por sucursal, entrega 2 (HUB, 06/12/2026). Tomás, con la captura de la planilla «Insumos HUB CERRO LUGAR DE
-- GUARDADO»: «necesito separar el panel de compras en sucursales. Tengo distintos espacios de guardado y distinta gente
-- que hace el stock». Y en la lista de los socios: «posibilidad de modificar los días de entrega de PROVEEDORES, según la
-- sucursal».
--
-- 1. Las zonas del recorrido son de una sucursal (`pur_zones.branch_id`). Las que había quedan en la principal: son los
--    lugares de esa casa. Las otras sucursales arrancan sin zonas y las arman (a mano o con su planilla).
-- 2. Dónde se guarda cada insumo y cuánto tiene que haber, en cada sucursal (`pur_item_branches`): una fila por insumo y
--    sucursal, siempre (los disparadores la crean con el insumo y con la sucursal). El objetivo de hoy se copia a todas:
--    nada cambia hasta que alguien lo cambie en una.
--    La fila de la principal se copia en `pur_items.zone_id` y `target_qty`, y al revés: lo que todavía lea o escriba
--    esas columnas (una pantalla abierta con la versión anterior) sigue viendo y cambiando lo de la principal.
-- 3. Los días de entrega de un proveedor en una sucursal (`pur_supplier_branches`). Sin fila, los del proveedor: los
--    mismos que en Administración, que no cambian.
-- La lista de insumos, los proveedores, las recetas y los ajustes siguen siendo del bar.

-- Si una lectura larga tiene tomada la tabla, mejor fallar en 5 s y reintentar que frenar el salón esperando.
set local lock_timeout = '5s';

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. Las zonas, de una sucursal
-- ─────────────────────────────────────────────────────────────────────────────

alter table public.pur_zones add column branch_id uuid;

-- Sin tocar `updated_at`: el relleno no es un cambio de nadie.
alter table public.pur_zones disable trigger pur_zones_updated_at;
update public.pur_zones z
   set branch_id = b.id
  from public.branches b
 where b.tenant_id = z.tenant_id and b.is_default and z.branch_id is null;
alter table public.pur_zones enable trigger pur_zones_updated_at;

alter table public.pur_zones alter column branch_id set not null;
alter table public.pur_zones
  add constraint pur_zones_branch_fk foreign key (branch_id, tenant_id)
    references public.branches (id, tenant_id) on delete cascade,
  add constraint pur_zones_id_branch_uq unique (id, branch_id, tenant_id);

-- El nombre, único en cada sucursal (las dos pueden tener su «Almacén»).
drop index public.pur_zones_name_uq;
create unique index pur_zones_name_uq on public.pur_zones (tenant_id, branch_id, lower(btrim(name)));
create index pur_zones_branch_idx on public.pur_zones (tenant_id, branch_id, sort_order);

-- Una zona que llega sin sucursal (la pantalla anterior) es de la principal.
create trigger pur_zones_00_branch before insert on public.pur_zones
  for each row execute function private.pos_tg_default_branch();

comment on column public.pur_zones.branch_id is
  'La sucursal de la zona: cada una tiene su recorrido. Las de antes del 06/12/2026 quedaron en la principal.';

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. Zona y objetivo de cada insumo en cada sucursal
-- ─────────────────────────────────────────────────────────────────────────────

create table public.pur_item_branches (
  item_id uuid not null,
  branch_id uuid not null,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  -- Dónde se guarda en esta sucursal: una zona de ella (o ninguna).
  zone_id uuid,
  -- Cuánto tiene que haber en esta sucursal, en la unidad del insumo (null = sin objetivo).
  target_qty numeric(12, 3) check (target_qty is null or target_qty >= 0),
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (item_id, branch_id),
  constraint pur_item_branches_item_fk foreign key (item_id, tenant_id)
    references public.pur_items (id, tenant_id) on delete cascade,
  constraint pur_item_branches_branch_fk foreign key (branch_id, tenant_id)
    references public.branches (id, tenant_id) on delete cascade,
  constraint pur_item_branches_zone_fk foreign key (zone_id, branch_id, tenant_id)
    references public.pur_zones (id, branch_id, tenant_id) on delete set null (zone_id)
);
create index pur_item_branches_branch_idx on public.pur_item_branches (tenant_id, branch_id);
create index pur_item_branches_zone_idx on public.pur_item_branches (tenant_id, zone_id) where zone_id is not null;
comment on table public.pur_item_branches is
  'Compras: dónde se guarda cada insumo y cuánto tiene que haber, en cada sucursal. Una fila por insumo y sucursal.';

create trigger pur_item_branches_updated_at before update on public.pur_item_branches
  for each row execute function public.set_updated_at();

alter table public.pur_item_branches enable row level security;
create policy pur_item_branches_read on public.pur_item_branches for select to authenticated
  using (tenant_id in (select public.my_tenants_with('stock', 'purchasing')));
create policy pur_item_branches_owner_write on public.pur_item_branches for all to authenticated
  using (tenant_id in (select public.my_tenants_with('purchasing')))
  with check (tenant_id in (select public.my_tenants_with('purchasing')));
grant select, insert, update, delete on public.pur_item_branches to authenticated, service_role;
revoke all on public.pur_item_branches from anon;

-- Todo insumo, en toda sucursal: la principal con su zona; el objetivo de hoy, en todas.
insert into public.pur_item_branches (item_id, branch_id, tenant_id, zone_id, target_qty)
select i.id, b.id, i.tenant_id, case when b.is_default then i.zone_id end, i.target_qty
  from public.pur_items i
  join public.branches b on b.tenant_id = i.tenant_id
on conflict (item_id, branch_id) do nothing;

-- Un insumo nuevo, en todas las sucursales: con su objetivo y, en la de su zona, con su zona.
create function private.pur_tg_item_branches_new()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_zone_branch uuid;
begin
  if new.zone_id is not null then
    select z.branch_id into v_zone_branch from public.pur_zones z where z.id = new.zone_id;
  end if;
  insert into public.pur_item_branches (item_id, branch_id, tenant_id, zone_id, target_qty)
  select new.id, b.id, new.tenant_id, case when b.id = v_zone_branch then new.zone_id end, new.target_qty
    from public.branches b
   where b.tenant_id = new.tenant_id
  on conflict (item_id, branch_id) do nothing;
  return null;
end;
$$;
create trigger pur_items_10_branches after insert on public.pur_items
  for each row execute function private.pur_tg_item_branches_new();

-- Lo que una pantalla anterior escriba en `pur_items.zone_id` / `target_qty` va a la fila de la principal (o, si la zona
-- es de otra sucursal, a la de esa: el insumo sigue con la zona de la principal en estas columnas).
create function private.pur_tg_item_legacy_place()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_default uuid;
  v_zone_branch uuid;
begin
  -- Si el cambio viene de la fila de la principal (abajo), ya está.
  if pg_trigger_depth() > 1 then
    return new;
  end if;
  select b.id into v_default from public.branches b where b.tenant_id = new.tenant_id and b.is_default;
  if v_default is null then
    return new;
  end if;
  if new.zone_id is distinct from old.zone_id then
    if new.zone_id is null then
      update public.pur_item_branches set zone_id = null where item_id = new.id and branch_id = v_default;
    else
      select z.branch_id into v_zone_branch from public.pur_zones z where z.id = new.zone_id;
      update public.pur_item_branches set zone_id = new.zone_id
       where item_id = new.id and branch_id = coalesce(v_zone_branch, v_default);
      if v_zone_branch is distinct from v_default then
        new.zone_id := old.zone_id;
      end if;
    end if;
  end if;
  if new.target_qty is distinct from old.target_qty then
    update public.pur_item_branches set target_qty = new.target_qty
     where item_id = new.id and branch_id = v_default;
  end if;
  return new;
end;
$$;
create trigger pur_items_10_legacy_place before update of zone_id, target_qty on public.pur_items
  for each row execute function private.pur_tg_item_legacy_place();

-- La fila de la principal, copiada en `pur_items` (para lo que todavía lea esas columnas).
create function private.pur_tg_item_branch_mirror()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if pg_trigger_depth() > 1 then
    return null;
  end if;
  if exists (select 1 from public.branches b where b.id = new.branch_id and b.is_default) then
    update public.pur_items i
       set zone_id = new.zone_id, target_qty = new.target_qty
     where i.id = new.item_id
       and (i.zone_id is distinct from new.zone_id or i.target_qty is distinct from new.target_qty);
  end if;
  return null;
end;
$$;
create trigger pur_item_branches_10_mirror after insert or update of zone_id, target_qty on public.pur_item_branches
  for each row execute function private.pur_tg_item_branch_mirror();

-- Una sucursal nueva arranca con todos los insumos: sin zonas y con el objetivo de la principal.
create function private.pur_tg_branch_items()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.pur_item_branches (item_id, branch_id, tenant_id, zone_id, target_qty)
  select i.id, new.id, new.tenant_id, null, i.target_qty
    from public.pur_items i
   where i.tenant_id = new.tenant_id
  on conflict (item_id, branch_id) do nothing;
  return null;
end;
$$;
create trigger branches_10_pur_items after insert on public.branches
  for each row execute function private.pur_tg_branch_items();

-- Si cambia la principal, `pur_items` pasa a mostrar lo de la nueva.
create function private.pur_tg_branch_default_items()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.is_default and not old.is_default then
    update public.pur_items i
       set zone_id = p.zone_id, target_qty = p.target_qty
      from public.pur_item_branches p
     where p.item_id = i.id and p.branch_id = new.id
       and (i.zone_id is distinct from p.zone_id or i.target_qty is distinct from p.target_qty);
  end if;
  return null;
end;
$$;
create trigger branches_10_pur_default after update of is_default on public.branches
  for each row execute function private.pur_tg_branch_default_items();

revoke all on function private.pur_tg_item_branches_new(), private.pur_tg_item_legacy_place(),
  private.pur_tg_item_branch_mirror(), private.pur_tg_branch_items(), private.pur_tg_branch_default_items()
  from public, anon, authenticated;

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. Los días de entrega de un proveedor en una sucursal
-- ─────────────────────────────────────────────────────────────────────────────

create table public.pur_supplier_branches (
  supplier_id uuid not null,
  branch_id uuid not null,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  -- 0 = domingo … 6 = sábado, como en `pur_suppliers`. Vacío = a esta sucursal no le entrega en días fijos.
  delivery_weekdays smallint[] not null default '{}'
    check (delivery_weekdays <@ '{0,1,2,3,4,5,6}'::smallint[]),
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (supplier_id, branch_id),
  constraint pur_supplier_branches_supplier_fk foreign key (supplier_id, tenant_id)
    references public.pur_suppliers (id, tenant_id) on delete cascade,
  constraint pur_supplier_branches_branch_fk foreign key (branch_id, tenant_id)
    references public.branches (id, tenant_id) on delete cascade
);
create index pur_supplier_branches_branch_idx on public.pur_supplier_branches (tenant_id, branch_id);
comment on table public.pur_supplier_branches is
  'Compras: los días de entrega de un proveedor en una sucursal, si no son los suyos (sin fila = los del proveedor).';

create trigger pur_supplier_branches_updated_at before update on public.pur_supplier_branches
  for each row execute function public.set_updated_at();

alter table public.pur_supplier_branches enable row level security;
create policy pur_supplier_branches_read on public.pur_supplier_branches for select to authenticated
  using (tenant_id in (select public.my_tenants_with('stock', 'purchasing')));
create policy pur_supplier_branches_owner_write on public.pur_supplier_branches for all to authenticated
  using (tenant_id in (select public.my_tenants_with('purchasing')))
  with check (tenant_id in (select public.my_tenants_with('purchasing')));
grant select, insert, update, delete on public.pur_supplier_branches to authenticated, service_role;
revoke all on public.pur_supplier_branches from anon;
