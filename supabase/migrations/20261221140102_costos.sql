-- ═════════════════════════════════════════════════════════════════════════════
-- Costos: fichas técnicas, precio de los insumos y cuánto se gana
-- (pedido de un socio, audios y video del 17/12/2026)
-- ═════════════════════════════════════════════════════════════════════════════
-- «Los chicos me pidieron que yo me encargue de pedirte la parte del insumo, las fichas técnicas y esas cosas», «a los
-- insumos tomalos de los que ya están subidos al sistema porque son los actualizados […] si me pide tanto de sal, vos ya
-- sabés lo que cuesta la sal» y «no hagas que por esto sustituya al otro, hacete una pestaña aparte, cosa que si la
-- erramos […] se puede arreglar y no nos perjudique al otro». Y en el video: «que yo pueda saber más o menos cuánto
-- estamos ganando y no solo cuánto estamos facturando».
--
-- Cómo queda (docs/features/costos.md):
--   · Pestañas nuevas (Resumen › Ganancia; Compras › Precios, Preparaciones y Fichas técnicas), con su interruptor
--     (`costs`, en la app) y su permiso (`costs`, de fábrica solo los dueños).
--   · Los insumos son los de Compras (`pur_items`): acá solo se les suma lo que Compras no tiene, el precio.
--     `cst_item_costs` guarda el precio vigente de cada insumo (lo que se paga por una presentación, la merma y las
--     equivalencias) y `cst_price_changes`, cada cambio con los platos que movió.
--   · `cst_recipes` + `cst_recipe_lines`: las fichas. Una ficha es un plato, un evento (lo que lleva la noche entera,
--     por persona) o una preparación (un lote que usan otras fichas). Cada renglón apunta a un insumo, a otra ficha o
--     queda sin vincular con el texto del papel. Se cargan de a una (`cst_save_recipe`) o muchas juntas desde una
--     planilla (`cst_import_recipes`).
--   · `cst_recipe_products`: con qué productos de la carta se vende cada ficha (media pizza = 0,5 de la ficha).
--   · El precio de venta es el de la carta y lo vendido sale del salón (`cst_sales_by_day`: lo mismo que cuenta
--     «En vivo», día por día).
--
-- Todo es nuevo: no cambia ninguna tabla, función ni fila de Compras, de la Carta o del salón. Lo único que toca de lo
-- que ya está son dos reglas de lectura que se suman (quien tiene el permiso `costs` puede leer insumos y proveedores)
-- y la lista de permisos, por un parche sobre su texto: si el texto no es el esperado, la migración frena sin tocar nada.

-- Si una lectura larga tiene tomada una tabla, mejor fallar en 5 s y reintentar que frenar el salón esperando.
set local lock_timeout = '5s';

create function pg_temp.costos_patch(p_fn regprocedure, p_old text, p_new text)
returns void
language plpgsql
as $$
declare
  v_def text := pg_get_functiondef(p_fn);
  v_hits integer := (length(v_def) - length(replace(v_def, p_old, ''))) / length(p_old);
begin
  if v_hits <> 1 then
    raise exception 'costos_patch: el fragmento aparece % veces en % (tenía que ser una): %', v_hits, p_fn, p_old;
  end if;
  execute replace(v_def, p_old, p_new);
end;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. El permiso (espejo en lib/tenant/permissions.ts). De fábrica, solo los dueños.
-- ─────────────────────────────────────────────────────────────────────────────

select pg_temp.costos_patch('private.all_permissions()'::regprocedure,
  $a$'purchasing', 'accounting_purchases', 'overtime'$a$, $b$'purchasing', 'accounting_purchases', 'overtime', 'costs'$b$);

-- Los insumos y los proveedores son de Compras. Quien lleva los costos los tiene que poder leer aunque no compre.
create policy pur_items_costs_read on public.pur_items for select to authenticated
  using (tenant_id in (select public.my_tenants_with('costs')));
create policy pur_suppliers_costs_read on public.pur_suppliers for select to authenticated
  using (tenant_id in (select public.my_tenants_with('costs')));

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. Ajustes del bar
-- ─────────────────────────────────────────────────────────────────────────────

create table public.cst_settings (
  tenant_id uuid primary key references public.tenants (id) on delete cascade,
  -- Qué parte del precio se quiere gastar en mercadería, como mucho: 30 = «de cada $ 100, $ 30».
  target_cost_pct numeric(5, 2) not null default 30 check (target_cost_pct between 5 and 90),
  -- A los cuántos días un precio de compra se marca como viejo.
  price_stale_days smallint not null default 45 check (price_stale_days between 7 and 365),
  updated_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
comment on table public.cst_settings is 'Costos: el costo de mercadería que el bar se pone como techo y cuándo un precio se considera viejo.';

create trigger cst_settings_updated_at before update on public.cst_settings
  for each row execute function public.set_updated_at();

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. El precio de cada insumo
-- ─────────────────────────────────────────────────────────────────────────────

create table public.cst_item_costs (
  item_id uuid primary key,
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  -- Lo que se paga por la presentación entera. Sin precio (null) la fila guarda igual la presentación y las equivalencias.
  price_cents bigint check (price_cents is null or price_cents > 0),
  -- La presentación: `pack_qty` envases de `content_qty` `content_unit` cada uno («6 × 1,5 L», «1 × 5 kg», «1 × 192 u»).
  pack_qty numeric not null default 1 check (pack_qty > 0),
  content_qty numeric not null default 1 check (content_qty > 0),
  content_unit text not null check (content_unit in ('kg', 'g', 'L', 'ml', 'u')),
  -- Cuánto se aprovecha después de limpiar (100 = todo).
  yield_pct numeric(5, 2) not null default 100 check (yield_pct > 0 and yield_pct <= 100),
  -- Equivalencias, solo si una ficha lo usa en otra medida que la de compra.
  g_per_u numeric check (g_per_u is null or g_per_u > 0),
  ml_per_u numeric check (ml_per_u is null or ml_per_u > 0),
  kg_per_l numeric check (kg_per_l is null or kg_per_l > 0),
  -- De cuándo es el precio y si alguien lo tiene que confirmar (los que vienen de una planilla vieja).
  priced_on date not null default current_date,
  needs_review boolean not null default false,
  source text not null default 'manual' check (source in ('manual', 'bulk', 'import')),
  note text check (note is null or char_length(note) <= 200),
  updated_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint cst_item_costs_item_fk foreign key (item_id, tenant_id)
    references public.pur_items (id, tenant_id) on delete cascade
);
create index cst_item_costs_tenant_idx on public.cst_item_costs (tenant_id);
comment on table public.cst_item_costs is 'Costos: el precio de compra vigente de un insumo de Compras, con su presentación, su merma y sus equivalencias. Se escribe con cst_save_item_costs.';

create trigger cst_item_costs_updated_at before update on public.cst_item_costs
  for each row execute function public.set_updated_at();

create table public.cst_price_changes (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  item_id uuid not null,
  item_name text not null,
  -- El costo por kilo, litro o unidad aprovechable, antes y después, en centavos (con decimales).
  base_unit text not null check (base_unit in ('kg', 'L', 'u')),
  old_base_cents numeric,
  new_base_cents numeric,
  old_price_cents bigint,
  new_price_cents bigint,
  presentation text check (presentation is null or char_length(presentation) <= 60),
  source text not null default 'manual' check (source in ('manual', 'bulk', 'import')),
  batch_id uuid,
  -- Los platos que más se movieron con el cambio: [{ id, name, old, new }] (centavos por porción).
  impact jsonb not null default '[]'::jsonb check (jsonb_typeof(impact) = 'array'),
  impact_count integer not null default 0 check (impact_count >= 0),
  changed_by uuid references auth.users (id) on delete set null,
  changed_by_name text check (changed_by_name is null or char_length(changed_by_name) <= 80),
  created_at timestamptz not null default now(),
  constraint cst_price_changes_item_fk foreign key (item_id, tenant_id)
    references public.pur_items (id, tenant_id) on delete cascade
);
create index cst_price_changes_recent_idx on public.cst_price_changes (tenant_id, created_at desc);
create index cst_price_changes_item_idx on public.cst_price_changes (item_id, created_at desc);
comment on table public.cst_price_changes is 'Costos: el historial de precios de compra. Una fila por cambio, con los platos que movió. Solo se agrega.';

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. Las fichas
-- ─────────────────────────────────────────────────────────────────────────────

create table public.cst_recipes (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  -- `dish`: lo que se vende, por porción. `event`: lo que lleva un evento entero, por persona (se cobra con su
  -- producto «E-…»). `prep`: un lote que usan otras fichas (salsas, milanesas, lactonesa).
  kind text not null check (kind in ('dish', 'prep', 'event')),
  name text not null check (char_length(btrim(name)) between 1 and 100),
  category text check (category is null or char_length(btrim(category)) between 1 and 60),
  description text check (description is null or char_length(description) <= 600),
  -- Cuánto rinde la receta: porciones (u) en un plato; personas (u) en un evento; kilos, litros o unidades en una
  -- preparación.
  yield_qty numeric not null default 1 check (yield_qty > 0),
  yield_unit text not null default 'u' check (yield_unit in ('kg', 'g', 'L', 'ml', 'u')),
  yield_label text check (yield_label is null or char_length(yield_label) <= 60),
  g_per_u numeric check (g_per_u is null or g_per_u > 0),
  ml_per_u numeric check (ml_per_u is null or ml_per_u > 0),
  kg_per_l numeric check (kg_per_l is null or kg_per_l > 0),
  steps text[] not null default '{}'::text[] check (coalesce(array_length(steps, 1), 0) <= 60),
  notes text check (notes is null or char_length(notes) <= 2000),
  active boolean not null default true,
  -- Alguien de la cocina la leyó y la dio por buena.
  reviewed_at timestamptz,
  reviewed_by uuid references auth.users (id) on delete set null,
  -- De qué documento vino, para volver a cargarlo sin duplicar.
  import_key text check (import_key is null or char_length(import_key) between 1 and 80),
  created_by uuid references auth.users (id) on delete set null,
  updated_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint cst_recipes_id_tenant_uq unique (id, tenant_id),
  constraint cst_recipes_sold_in_portions check (kind = 'prep' or yield_unit = 'u')
);
create unique index cst_recipes_name_uq on public.cst_recipes (tenant_id, lower(btrim(name))) where active;
create unique index cst_recipes_import_uq on public.cst_recipes (tenant_id, import_key) where import_key is not null;
comment on table public.cst_recipes is 'Costos: las fichas técnicas. Un plato (por porción), un evento (por persona) o una preparación (un lote que usan otras fichas).';

create trigger cst_recipes_updated_at before update on public.cst_recipes
  for each row execute function public.set_updated_at();

create table public.cst_recipe_lines (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  recipe_id uuid not null,
  position integer not null default 0,
  -- A qué apunta: un insumo, otra ficha, o nada todavía (queda el texto del papel en `label`).
  item_id uuid,
  sub_recipe_id uuid,
  label text not null check (char_length(btrim(label)) between 1 and 120),
  qty numeric check (qty is null or qty >= 0),
  unit text check (unit is null or unit in ('kg', 'g', 'L', 'ml', 'u')),
  -- Como lo dice la ficha de papel («2 fetas (40 g)»), para quien cocina.
  qty_text text check (qty_text is null or char_length(qty_text) <= 80),
  note text check (note is null or char_length(note) <= 300),
  -- No suma costo: agua, sal a gusto.
  no_cost boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint cst_recipe_lines_recipe_fk foreign key (recipe_id, tenant_id)
    references public.cst_recipes (id, tenant_id) on delete cascade,
  -- Si en Compras borran el insumo, el renglón queda sin vincular con su texto: no se pierde ni frena a Compras.
  constraint cst_recipe_lines_item_fk foreign key (item_id, tenant_id)
    references public.pur_items (id, tenant_id) on delete set null (item_id),
  -- Una preparación que otra ficha usa no se borra (se archiva).
  constraint cst_recipe_lines_sub_fk foreign key (sub_recipe_id, tenant_id)
    references public.cst_recipes (id, tenant_id),
  constraint cst_recipe_lines_one_target check (item_id is null or sub_recipe_id is null),
  constraint cst_recipe_lines_not_itself check (sub_recipe_id is null or sub_recipe_id <> recipe_id)
);
create index cst_recipe_lines_recipe_idx on public.cst_recipe_lines (recipe_id, position);
create index cst_recipe_lines_item_idx on public.cst_recipe_lines (item_id) where item_id is not null;
create index cst_recipe_lines_sub_idx on public.cst_recipe_lines (sub_recipe_id) where sub_recipe_id is not null;
create index cst_recipe_lines_tenant_idx on public.cst_recipe_lines (tenant_id);
comment on table public.cst_recipe_lines is 'Costos: los ingredientes de una ficha. Cada uno apunta a un insumo de Compras, a otra ficha o queda sin vincular.';

create trigger cst_recipe_lines_updated_at before update on public.cst_recipe_lines
  for each row execute function public.set_updated_at();

-- Con qué producto de la carta se vende cada ficha. Un producto, una sola ficha; una ficha, los productos que haga falta.
create table public.cst_recipe_products (
  menu_item_id uuid primary key references public.menu_items (id) on delete cascade,
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  recipe_id uuid not null,
  -- Cuántas porciones de la ficha lleva el producto: media pizza = 0,5.
  portions numeric not null default 1 check (portions > 0 and portions <= 100),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  constraint cst_recipe_products_recipe_fk foreign key (recipe_id, tenant_id)
    references public.cst_recipes (id, tenant_id) on delete cascade
);
create index cst_recipe_products_recipe_idx on public.cst_recipe_products (recipe_id);
create index cst_recipe_products_tenant_idx on public.cst_recipe_products (tenant_id);
comment on table public.cst_recipe_products is 'Costos: el producto de la carta que se vende con cada ficha, y cuántas porciones de la ficha lleva.';

-- `menu_items` no tiene clave (id, tenant_id): que el producto sea del mismo bar lo cuida este disparador.
create function private.cst_tg_product_same_tenant()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.menu_items m where m.id = new.menu_item_id and m.tenant_id = new.tenant_id) then
    raise exception 'menu_item_of_another_tenant' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function private.cst_tg_product_same_tenant() from public, anon, authenticated;

create trigger cst_recipe_products_same_tenant before insert or update on public.cst_recipe_products
  for each row execute function private.cst_tg_product_same_tenant();

-- ─────────────────────────────────────────────────────────────────────────────
-- 5. Quién lee y quién escribe
-- ─────────────────────────────────────────────────────────────────────────────

alter table public.cst_settings enable row level security;
alter table public.cst_item_costs enable row level security;
alter table public.cst_price_changes enable row level security;
alter table public.cst_recipes enable row level security;
alter table public.cst_recipe_lines enable row level security;
alter table public.cst_recipe_products enable row level security;

create policy cst_settings_costs on public.cst_settings for all to authenticated
  using (tenant_id in (select public.my_tenants_with('costs')))
  with check (tenant_id in (select public.my_tenants_with('costs')));
create policy cst_recipes_costs on public.cst_recipes for all to authenticated
  using (tenant_id in (select public.my_tenants_with('costs')))
  with check (tenant_id in (select public.my_tenants_with('costs')));
create policy cst_recipe_lines_costs on public.cst_recipe_lines for all to authenticated
  using (tenant_id in (select public.my_tenants_with('costs')))
  with check (tenant_id in (select public.my_tenants_with('costs')));
create policy cst_recipe_products_costs on public.cst_recipe_products for all to authenticated
  using (tenant_id in (select public.my_tenants_with('costs')))
  with check (tenant_id in (select public.my_tenants_with('costs')));
-- Los precios y su historial se leen; se escriben solo con cst_save_item_costs (cada cambio deja su renglón).
create policy cst_item_costs_read on public.cst_item_costs for select to authenticated
  using (tenant_id in (select public.my_tenants_with('costs')));
create policy cst_price_changes_read on public.cst_price_changes for select to authenticated
  using (tenant_id in (select public.my_tenants_with('costs')));

grant select, insert, update, delete on public.cst_settings, public.cst_recipes, public.cst_recipe_lines,
  public.cst_recipe_products to authenticated, service_role;
grant select on public.cst_item_costs, public.cst_price_changes to authenticated;
grant select, insert, update, delete on public.cst_item_costs, public.cst_price_changes to service_role;
revoke all on public.cst_settings, public.cst_item_costs, public.cst_price_changes, public.cst_recipes,
  public.cst_recipe_lines, public.cst_recipe_products from anon;

-- ─────────────────────────────────────────────────────────────────────────────
-- 6. Guardar una ficha entera (cabecera, ingredientes y productos) de una vez
-- ─────────────────────────────────────────────────────────────────────────────

create function public.cst_save_recipe(p_tenant_id uuid, p_recipe jsonb)
returns uuid
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_id uuid := nullif(p_recipe ->> 'id', '')::uuid;
  -- Una ficha nueva puede venir con su id ya elegido: la planilla lo necesita para que otra ficha del mismo archivo
  -- la lleve adentro. Si el id ya existe (acá o en otro bar), la clave primaria lo rechaza.
  v_new_id uuid := nullif(p_recipe ->> 'new_id', '')::uuid;
  v_kind text := p_recipe ->> 'kind';
  v_name text := btrim(coalesce(p_recipe ->> 'name', ''));
  v_expected timestamptz := nullif(p_recipe ->> 'expected_updated_at', '')::timestamptz;
  v_current timestamptz;
  v_steps text[];
  v_created boolean := false;
  v_lines integer;
begin
  if v_uid is null or not public.user_can(p_tenant_id, 'costs') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_recipe is null or jsonb_typeof(p_recipe) <> 'object'
     or v_kind is null or v_kind not in ('dish', 'prep', 'event') or v_name = ''
     or jsonb_typeof(coalesce(p_recipe -> 'lines', '[]'::jsonb)) <> 'array'
     or jsonb_typeof(coalesce(p_recipe -> 'steps', '[]'::jsonb)) <> 'array'
     or jsonb_typeof(coalesce(p_recipe -> 'products', '[]'::jsonb)) <> 'array'
     or jsonb_array_length(coalesce(p_recipe -> 'lines', '[]'::jsonb)) > 120
     or jsonb_array_length(coalesce(p_recipe -> 'steps', '[]'::jsonb)) > 60
     or jsonb_array_length(coalesce(p_recipe -> 'products', '[]'::jsonb)) > 60 then
    raise exception 'invalid_recipe' using errcode = '22023';
  end if;

  select coalesce(array_agg(btrim(s.value) order by s.ord), '{}'::text[])
    into v_steps
    from jsonb_array_elements_text(coalesce(p_recipe -> 'steps', '[]'::jsonb)) with ordinality as s (value, ord)
   where btrim(s.value) <> '';

  if v_id is null then
    insert into public.cst_recipes (id, tenant_id, kind, name, category, description, yield_qty, yield_unit, yield_label,
                                    g_per_u, ml_per_u, kg_per_l, steps, notes, created_by, updated_by)
    values (coalesce(v_new_id, gen_random_uuid()), p_tenant_id, v_kind, v_name,
            nullif(btrim(coalesce(p_recipe ->> 'category', '')), ''),
            nullif(btrim(coalesce(p_recipe ->> 'description', '')), ''),
            coalesce((p_recipe ->> 'yield_qty')::numeric, 1),
            coalesce(p_recipe ->> 'yield_unit', 'u'),
            nullif(btrim(coalesce(p_recipe ->> 'yield_label', '')), ''),
            (p_recipe ->> 'g_per_u')::numeric, (p_recipe ->> 'ml_per_u')::numeric, (p_recipe ->> 'kg_per_l')::numeric,
            v_steps, nullif(btrim(coalesce(p_recipe ->> 'notes', '')), ''), v_uid, v_uid)
    returning id into v_id;
    v_created := true;
  else
    select r.updated_at into v_current
      from public.cst_recipes r
     where r.id = v_id and r.tenant_id = p_tenant_id
       for update;
    if not found then
      raise exception 'recipe_not_found' using errcode = 'P0002';
    end if;
    -- Otra persona la guardó mientras se editaba: no se pisa.
    if v_expected is not null and v_current <> v_expected then
      raise exception 'recipe_changed' using errcode = 'P0001';
    end if;
    update public.cst_recipes r
       set kind = v_kind,
           name = v_name,
           category = nullif(btrim(coalesce(p_recipe ->> 'category', '')), ''),
           description = nullif(btrim(coalesce(p_recipe ->> 'description', '')), ''),
           yield_qty = coalesce((p_recipe ->> 'yield_qty')::numeric, 1),
           yield_unit = coalesce(p_recipe ->> 'yield_unit', 'u'),
           yield_label = nullif(btrim(coalesce(p_recipe ->> 'yield_label', '')), ''),
           g_per_u = (p_recipe ->> 'g_per_u')::numeric,
           ml_per_u = (p_recipe ->> 'ml_per_u')::numeric,
           kg_per_l = (p_recipe ->> 'kg_per_l')::numeric,
           steps = v_steps,
           notes = nullif(btrim(coalesce(p_recipe ->> 'notes', '')), ''),
           updated_by = v_uid
     where r.id = v_id and r.tenant_id = p_tenant_id;
    delete from public.cst_recipe_lines l where l.recipe_id = v_id and l.tenant_id = p_tenant_id;
  end if;

  insert into public.cst_recipe_lines (tenant_id, recipe_id, position, item_id, sub_recipe_id, label, qty, unit,
                                       qty_text, note, no_cost)
  select p_tenant_id, v_id, (e.ord - 1)::integer,
         nullif(e.value ->> 'item_id', '')::uuid,
         nullif(e.value ->> 'sub_recipe_id', '')::uuid,
         btrim(e.value ->> 'label'),
         (e.value ->> 'qty')::numeric,
         nullif(e.value ->> 'unit', ''),
         nullif(btrim(coalesce(e.value ->> 'qty_text', '')), ''),
         nullif(btrim(coalesce(e.value ->> 'note', '')), ''),
         coalesce((e.value ->> 'no_cost')::boolean, false)
    from jsonb_array_elements(coalesce(p_recipe -> 'lines', '[]'::jsonb)) with ordinality as e (value, ord);
  get diagnostics v_lines = row_count;

  -- Una ficha no puede terminar llevándose a sí misma (A lleva B, B lleva A).
  if exists (
    with recursive reach as (
      select l.sub_recipe_id as id
        from public.cst_recipe_lines l
       where l.recipe_id = v_id and l.sub_recipe_id is not null
      union
      select l.sub_recipe_id
        from public.cst_recipe_lines l
        join reach on l.recipe_id = reach.id
       where l.sub_recipe_id is not null
    )
    select 1 from reach where reach.id = v_id
  ) then
    raise exception 'recipe_cycle' using errcode = 'P0001';
  end if;

  -- Los productos de la carta: quedan los que vienen. Uno que estaba en otra ficha pasa a esta.
  delete from public.cst_recipe_products p
   where p.recipe_id = v_id and p.tenant_id = p_tenant_id
     and p.menu_item_id not in (
       select nullif(e.value ->> 'menu_item_id', '')::uuid
         from jsonb_array_elements(coalesce(p_recipe -> 'products', '[]'::jsonb)) as e (value)
        where nullif(e.value ->> 'menu_item_id', '') is not null);
  insert into public.cst_recipe_products (menu_item_id, tenant_id, recipe_id, portions, created_by)
  select distinct on ((e.value ->> 'menu_item_id')::uuid)
         (e.value ->> 'menu_item_id')::uuid, p_tenant_id, v_id,
         coalesce((e.value ->> 'portions')::numeric, 1), v_uid
    from jsonb_array_elements(coalesce(p_recipe -> 'products', '[]'::jsonb)) as e (value)
   where nullif(e.value ->> 'menu_item_id', '') is not null
  on conflict (menu_item_id) do update
     set recipe_id = excluded.recipe_id, portions = excluded.portions
   where public.cst_recipe_products.tenant_id = excluded.tenant_id;

  insert into public.audit_log (tenant_id, user_id, action, entity, entity_id, payload)
  values (p_tenant_id, v_uid, case when v_created then 'costs.recipe_created' else 'costs.recipe_saved' end,
          'cst_recipe', v_id, jsonb_build_object('name', v_name, 'kind', v_kind, 'lines', v_lines));

  return v_id;
end;
$$;

-- Muchas fichas de una vez (la planilla de Excel): todas o ninguna. Vienen ordenadas por quien llama, las que van
-- adentro de otra primero; cada una se guarda con las mismas reglas que a mano.
create function public.cst_import_recipes(p_tenant_id uuid, p_recipes jsonb)
returns integer
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_recipe jsonb;
  v_total integer := 0;
begin
  if v_uid is null or not public.user_can(p_tenant_id, 'costs') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_recipes is null or jsonb_typeof(p_recipes) <> 'array' or jsonb_array_length(p_recipes) = 0
     or jsonb_array_length(p_recipes) > 400 then
    raise exception 'invalid_recipes' using errcode = '22023';
  end if;
  for v_recipe in
    select e.value from jsonb_array_elements(p_recipes) with ordinality as e (value, ord) order by e.ord
  loop
    perform public.cst_save_recipe(p_tenant_id, v_recipe);
    v_total := v_total + 1;
  end loop;

  insert into public.audit_log (tenant_id, user_id, action, entity, entity_id, payload)
  values (p_tenant_id, v_uid, 'costs.recipes_imported', 'cst_recipe', null, jsonb_build_object('recipes', v_total));

  return v_total;
end;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 7. Guardar precios (uno o muchos) dejando el historial
-- ─────────────────────────────────────────────────────────────────────────────

create function private.cst_base_cents(p_price bigint, p_pack numeric, p_content numeric, p_unit text, p_yield numeric)
returns numeric
language sql
immutable
set search_path to ''
as $$
  select case
    when p_price is null or p_pack is null or p_content is null or p_yield is null
      or p_pack <= 0 or p_content <= 0 or p_yield <= 0 then null
    else p_price::numeric
         / (p_pack * p_content * (case when p_unit in ('g', 'ml') then 0.001 else 1 end) * (p_yield / 100))
  end
$$;
revoke all on function private.cst_base_cents(bigint, numeric, numeric, text, numeric) from public, anon, authenticated;

create function public.cst_save_item_costs(
  p_tenant_id uuid,
  p_rows jsonb,
  p_source text default 'manual',
  p_batch_id uuid default null,
  p_actor text default null
)
returns integer
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_row jsonb;
  v_item uuid;
  v_name text;
  v_old public.cst_item_costs%rowtype;
  v_had boolean;
  v_price bigint;
  v_pack numeric;
  v_content numeric;
  v_unit text;
  v_yield numeric;
  v_old_base numeric;
  v_new_base numeric;
  v_base_unit text;
  v_changed integer := 0;
  v_total integer := 0;
begin
  if v_uid is null or not public.user_can(p_tenant_id, 'costs') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0
     or jsonb_array_length(p_rows) > 600 or p_source not in ('manual', 'bulk', 'import') then
    raise exception 'invalid_rows' using errcode = '22023';
  end if;

  for v_row in select e.value from jsonb_array_elements(p_rows) as e (value) loop
    v_item := (v_row ->> 'item_id')::uuid;
    select i.name into v_name from public.pur_items i where i.id = v_item and i.tenant_id = p_tenant_id;
    if not found then
      raise exception 'item_not_found' using errcode = 'P0002';
    end if;

    select c.* into v_old from public.cst_item_costs c where c.item_id = v_item and c.tenant_id = p_tenant_id for update;
    v_had := found;

    v_price := (v_row ->> 'price_cents')::bigint;
    v_pack := coalesce((v_row ->> 'pack_qty')::numeric, 1);
    v_content := coalesce((v_row ->> 'content_qty')::numeric, 1);
    v_unit := v_row ->> 'content_unit';
    v_yield := coalesce((v_row ->> 'yield_pct')::numeric, 100);
    if v_unit is null or v_unit not in ('kg', 'g', 'L', 'ml', 'u') then
      raise exception 'invalid_rows' using errcode = '22023';
    end if;

    v_old_base := case when v_had
      then private.cst_base_cents(v_old.price_cents, v_old.pack_qty, v_old.content_qty, v_old.content_unit, v_old.yield_pct)
      else null end;
    v_new_base := private.cst_base_cents(v_price, v_pack, v_content, v_unit, v_yield);
    v_base_unit := case when v_unit in ('kg', 'g') then 'kg' when v_unit in ('L', 'ml') then 'L' else 'u' end;

    insert into public.cst_item_costs (item_id, tenant_id, price_cents, pack_qty, content_qty, content_unit, yield_pct,
                                       g_per_u, ml_per_u, kg_per_l, priced_on, needs_review, source, note, updated_by)
    values (v_item, p_tenant_id, v_price, v_pack, v_content, v_unit, v_yield,
            (v_row ->> 'g_per_u')::numeric, (v_row ->> 'ml_per_u')::numeric, (v_row ->> 'kg_per_l')::numeric,
            coalesce((v_row ->> 'priced_on')::date, current_date),
            coalesce((v_row ->> 'needs_review')::boolean, false),
            p_source, nullif(btrim(coalesce(v_row ->> 'note', '')), ''), v_uid)
    on conflict (item_id) do update
       set price_cents = excluded.price_cents,
           pack_qty = excluded.pack_qty,
           content_qty = excluded.content_qty,
           content_unit = excluded.content_unit,
           yield_pct = excluded.yield_pct,
           g_per_u = excluded.g_per_u,
           ml_per_u = excluded.ml_per_u,
           kg_per_l = excluded.kg_per_l,
           priced_on = excluded.priced_on,
           needs_review = excluded.needs_review,
           source = excluded.source,
           note = excluded.note,
           updated_by = excluded.updated_by
     where public.cst_item_costs.tenant_id = excluded.tenant_id;
    v_total := v_total + 1;

    -- Al historial va solo lo que mueve el costo: confirmar un precio que sigue igual no deja renglón.
    if v_old_base is distinct from v_new_base
       or (v_had and v_old.content_unit is distinct from v_unit and v_new_base is not null
           and (case when v_old.content_unit in ('kg', 'g') then 'kg' when v_old.content_unit in ('L', 'ml') then 'L' else 'u' end) <> v_base_unit) then
      insert into public.cst_price_changes (tenant_id, item_id, item_name, base_unit, old_base_cents, new_base_cents,
                                            old_price_cents, new_price_cents, presentation, source, batch_id, impact,
                                            impact_count, changed_by, changed_by_name)
      values (p_tenant_id, v_item, v_name, v_base_unit, v_old_base, v_new_base,
              case when v_had then v_old.price_cents else null end, v_price,
              left(nullif(btrim(coalesce(v_row ->> 'presentation', '')), ''), 60), p_source, p_batch_id,
              case when jsonb_typeof(v_row -> 'impact') = 'array' then v_row -> 'impact' else '[]'::jsonb end,
              coalesce((v_row ->> 'impact_count')::integer, 0), v_uid, left(nullif(btrim(coalesce(p_actor, '')), ''), 80));
      v_changed := v_changed + 1;
    end if;
  end loop;

  insert into public.audit_log (tenant_id, user_id, action, entity, entity_id, payload)
  values (p_tenant_id, v_uid, 'costs.prices_saved', 'cst_item_cost', case when v_total = 1 then v_item else null end,
          jsonb_build_object('items', v_total, 'changed', v_changed, 'source', p_source, 'batch_id', p_batch_id));

  return v_changed;
end;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 8. Lo vendido, día por día y producto por producto (para «Ganancia»)
-- ─────────────────────────────────────────────────────────────────────────────

-- Cuenta lo mismo que «En vivo» llama comandado: los renglones vivos de las comandas mandadas en cada día de servicio
-- (de 05:00 a 05:00: la madrugada es de la noche anterior), sin las de práctica. Solo lee.
create function public.cst_sales_by_day(p_tenant_id uuid, p_from date, p_to date, p_branch_id uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path to ''
as $$
declare
  v_zone text;
  v_ids uuid[];
  v_since timestamptz;
  v_until timestamptz;
begin
  -- Cuánto se vendió es de los socios, como «En vivo»: dueño, con el punto de venta, y con el permiso de Costos.
  perform private.pos_require_role(p_tenant_id, 'owner');
  if not public.user_can(p_tenant_id, 'costs') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 100 then
    raise exception 'invalid_range' using errcode = '22023';
  end if;
  -- Las sucursales que esta persona puede ver (o la pedida, si es una de esas).
  v_ids := private.branch_scope(p_tenant_id, p_branch_id);
  select coalesce(nullif(t.timezone, ''), 'America/Argentina/Cordoba') into v_zone
    from public.tenants t where t.id = p_tenant_id;
  v_since := (p_from + time '05:00') at time zone v_zone;
  v_until := ((p_to + 1) + time '05:00') at time zone v_zone;

  return jsonb_build_object(
    'from', p_from,
    'to', p_to,
    -- [día, producto, lado (comida, bebida u otro: la estación que lo prepara), unidades, centavos]
    'rows', (
      select coalesce(jsonb_agg(jsonb_build_array(x.day, x.menu_item_id, x.kind, x.units, x.cents)
                                order by x.day, x.menu_item_id, x.kind), '[]'::jsonb)
        from (
          select ((t.submitted_at at time zone v_zone) - interval '5 hours')::date as day,
                 ti.menu_item_id,
                 case when ks.id is null then 'other' when ks.kind = 'drink' then 'drink' else 'food' end as kind,
                 sum(ti.quantity)::numeric as units,
                 sum(ti.line_total_cents)::bigint as cents
            from public.tickets t
            join public.table_sessions s on s.id = t.session_id
            join public.ticket_items ti on ti.ticket_id = t.id
            left join public.kitchen_stations ks on ks.id = ti.station_id
           where t.tenant_id = p_tenant_id
             and not t.is_practice
             and t.submitted_at >= v_since
             and t.submitted_at < v_until
             and s.branch_id = any (v_ids)
             and ti.cancelled_at is null
             -- Una venta del mostrador que quedó armada y nunca salió a preparar ni se cobró no es una venta.
             and (s.kind <> 'quick'
                  or exists (select 1 from public.tickets f where f.session_id = s.id and f.fired_at is not null)
                  or exists (select 1 from public.pos_payments p
                              where p.session_id = s.id and p.status = 'ok' and p.amount_cents > 0))
           group by 1, 2, 3
        ) x
    ),
    -- Lo que no se cobró (descuentos e invitaciones) de las cuentas que cerraron cada día: [día, centavos]
    'discounts', (
      select coalesce(jsonb_agg(jsonb_build_array(d.day, d.cents) order by d.day), '[]'::jsonb)
        from (
          select ((cb.closed_at at time zone v_zone) - interval '5 hours')::date as day,
                 sum(cb.discount_cents)::bigint as cents
            from public.pos_closed_bills cb
           where cb.tenant_id = p_tenant_id
             and not cb.is_practice
             and cb.branch_id = any (v_ids)
             and cb.closed_at >= v_since
             and cb.closed_at < v_until
           group by 1
          having sum(cb.discount_cents) > 0
        ) d
    )
  );
end;
$$;

revoke all on function public.cst_save_recipe(uuid, jsonb), public.cst_import_recipes(uuid, jsonb),
  public.cst_save_item_costs(uuid, jsonb, text, uuid, text), public.cst_sales_by_day(uuid, date, date, uuid)
  from public, anon;
grant execute on function public.cst_save_recipe(uuid, jsonb), public.cst_import_recipes(uuid, jsonb),
  public.cst_save_item_costs(uuid, jsonb, text, uuid, text), public.cst_sales_by_day(uuid, date, date, uuid)
  to authenticated, service_role;

drop function pg_temp.costos_patch(regprocedure, text, text);
