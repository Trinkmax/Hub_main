-- ============================================================
-- Tareas, el tablero de todo el bar (31/12/2026)
-- ============================================================
-- POR QUÉ: los socios se armaron un tablero propio para organizarse entre ellos
-- (cocina, salón, compras, administración, marketing…) y pidieron tenerlo adentro
-- del sistema, tal cual. Lo que le faltaba al de acá:
--   · COLUMNAS PROPIAS («Sucursal: Cerro, Alta Córdoba, Ambas») y elegir qué
--     columnas muestra cada grupo.
--   · «LISTO» Y «COMPLETADOS»: una tarea lista se queda en su grupo hasta que
--     alguien la manda a Completados (`archived_at`). Conserva su grupo: al
--     reabrirla, vuelve.
--   · CONVERSACIÓN: menciones con @, respuestas, «me gusta» e imágenes adentro del
--     texto (`rich`).
--   · AVISOS a cada persona cuando la etiquetan o cambia una tarea suya.
--   · DESHACER, también lo borrado: se marca (`deleted_at`), no se pierde.
--   · VARIAS A LA VEZ: todo lo que se le hace a una tarea pasa por una sola función
--     (`marketing_apply_tasks`), en una sola transacción.
--
-- QUIÉN VE QUÉ: en el tablero de los socios hay balances, costos e ingresos, y al
-- de acá también entran quienes tienen el permiso de Tareas (la reservista). Por
-- eso cada grupo dice quién lo ve: todo el equipo de Tareas o solo los socios. Lo
-- cuida la base, no la pantalla: tareas, personas, mensajes, archivos y avisos.
--
-- LOS AVISOS LOS ESCRIBE LA BASE (disparadores), así también se entera la
-- campanita de lo que hacen Tex y Claude. Lo que cambia varias veces en diez
-- minutos es un solo aviso, y si vuelve a como estaba, desaparece. Lo que se
-- cambia junto (la misma transacción) comparte la hora: la pantalla lo lee como
-- «5 tareas».
--
-- LLEGA ANTES QUE EL CÓDIGO: todo es agregado. La pantalla anterior sigue andando
-- igual (no conoce lo nuevo y nada de lo que lee cambia de forma).
-- ============================================================

set local lock_timeout = '5s';

-- ─── 1. Los grupos: columnas que muestra, quién lo ve, papelera y un color más ───
alter table public.marketing_task_groups
  add column columns jsonb not null default '{}'::jsonb,
  add column visibility text not null default 'team',
  add column deleted_at timestamptz,
  add column deleted_by uuid references auth.users(id) on delete set null,
  add constraint mtg_columns check (jsonb_typeof(columns) = 'object' and pg_column_size(columns) <= 8000),
  add constraint mtg_visibility check (visibility in ('team', 'owners'));

alter table public.marketing_task_groups drop constraint mtg_color;
alter table public.marketing_task_groups add constraint mtg_color check (
  color in ('forest', 'sky', 'violet', 'rose', 'coral', 'amber', 'teal', 'slate', 'aqua')
);

comment on column public.marketing_task_groups.columns is
  'Qué columnas muestra: {owner,people,due,notes,files: false para esconderla; <id de columna propia>: true para mostrarla}.';
comment on column public.marketing_task_groups.visibility is
  'Quién lo ve: team (los que tienen el permiso de Tareas) u owners (solo los socios).';

-- ─── 2. Las columnas propias ─────────────────────────────────────────────────
create table public.marketing_task_fields (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  name text not null,
  -- [{ "id": "…", "label": "Cerro", "color": "forest" }]: cada tarea guarda el id de la opción, así renombrarla no pierde nada.
  options jsonb not null default '[]'::jsonb,
  position double precision not null default 0,
  created_by uuid references auth.users(id) on delete set null,
  deleted_at timestamptz,
  deleted_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint mtfd_id_tenant_uq unique (id, tenant_id),
  constraint mtfd_name_len check (char_length(btrim(name)) between 1 and 40),
  constraint mtfd_options check (jsonb_typeof(options) = 'array' and jsonb_array_length(options) between 1 and 30)
);

create index mtfd_tenant_position_idx on public.marketing_task_fields (tenant_id, position);
create index mtfd_created_by_idx on public.marketing_task_fields (created_by) where created_by is not null;
create index mtfd_deleted_by_idx on public.marketing_task_fields (deleted_by) where deleted_by is not null;

create trigger marketing_task_fields_updated_at
  before update on public.marketing_task_fields
  for each row execute function public.set_updated_at();

-- ─── 3. Las tareas ───────────────────────────────────────────────────────────
alter table public.marketing_tasks
  add column fields jsonb not null default '{}'::jsonb,
  add column archived_at timestamptz,
  add column deleted_at timestamptz,
  add column deleted_by uuid references auth.users(id) on delete set null,
  add constraint mt_fields check (jsonb_typeof(fields) = 'object' and pg_column_size(fields) <= 8000);

comment on column public.marketing_tasks.fields is 'Las columnas propias: {<id de la columna>: <id de la opción>}.';
comment on column public.marketing_tasks.archived_at is
  'Cuándo pasó a «Completados». Conserva su grupo: si se reabre, vuelve ahí. Solo una tarea lista (done) puede tenerlo.';

-- Lo que ya estaba terminado estaba en «Terminadas»: pasa a «Completados».
update public.marketing_tasks
   set archived_at = coalesce(completed_at, updated_at)
 where status = 'done';

alter table public.marketing_tasks
  add constraint mt_archived_done check (archived_at is null or status = 'done');

create index mtg_deleted_by_idx on public.marketing_task_groups (deleted_by) where deleted_by is not null;
create index mt_deleted_by_idx on public.marketing_tasks (deleted_by) where deleted_by is not null;

-- ─── 4. Las actualizaciones: respuestas, menciones, «me gusta» ───────────────
alter table public.marketing_task_updates
  add column parent_id uuid,
  -- [{ "x": "texto" }, { "m": "<persona>" | "*task" | "*all" }, { "i": "<archivo>" }]. `body` sigue siendo el texto plano.
  add column rich jsonb,
  add column edited_at timestamptz,
  add column deleted_at timestamptz,
  add column deleted_by uuid references auth.users(id) on delete set null,
  add constraint mtu_id_task_uq unique (id, task_id),
  add constraint mtu_rich check (rich is null or (jsonb_typeof(rich) = 'array' and pg_column_size(rich) <= 60000)),
  add constraint mtu_not_own_parent check (parent_id is null or parent_id <> id);

alter table public.marketing_task_updates
  add constraint mtu_parent_same_task foreign key (parent_id, task_id)
    references public.marketing_task_updates (id, task_id) on delete cascade;

create index mtu_parent_idx on public.marketing_task_updates (parent_id, task_id) where parent_id is not null;
create index mtu_deleted_by_idx on public.marketing_task_updates (deleted_by) where deleted_by is not null;

alter table public.marketing_task_files
  add column deleted_at timestamptz;

create table public.marketing_task_update_likes (
  update_id uuid not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (update_id, user_id),
  constraint mtul_update_same_tenant foreign key (update_id, tenant_id)
    references public.marketing_task_updates (id, tenant_id) on delete cascade
);

create index mtul_user_idx on public.marketing_task_update_likes (user_id);
create index mtul_tenant_idx on public.marketing_task_update_likes (tenant_id);
create index mtul_update_tenant_idx on public.marketing_task_update_likes (update_id, tenant_id);

-- ─── 5. Los avisos ───────────────────────────────────────────────────────────
create table public.marketing_task_notices (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  -- Para quién es y quién hizo el cambio.
  user_id uuid not null references auth.users(id) on delete cascade,
  actor_id uuid not null references auth.users(id) on delete cascade,
  task_id uuid not null,
  -- El nombre que tenía: si después se borra, el aviso se sigue entendiendo.
  task_title text not null,
  update_id uuid,
  kind text not null,
  field_id uuid,
  old_value jsonb,
  new_value jsonb,
  excerpt text,
  read_at timestamptz,
  created_at timestamptz not null default now(),
  constraint mtn_task_same_tenant foreign key (task_id, tenant_id)
    references public.marketing_tasks (id, tenant_id) on delete cascade,
  constraint mtn_update_same_tenant foreign key (update_id, tenant_id)
    references public.marketing_task_updates (id, tenant_id) on delete cascade,
  constraint mtn_kind check (kind in (
    'mention', 'comment', 'reply', 'new', 'deleted',
    'status', 'group', 'due', 'owner', 'people', 'notes', 'title', 'field'
  )),
  constraint mtn_excerpt check (excerpt is null or char_length(excerpt) <= 200)
);

create index mtn_inbox_idx on public.marketing_task_notices (user_id, tenant_id, created_at desc);
create index mtn_task_idx on public.marketing_task_notices (task_id, tenant_id, user_id, kind);
create index mtn_update_idx on public.marketing_task_notices (update_id, tenant_id) where update_id is not null;
create index mtn_age_idx on public.marketing_task_notices (tenant_id, created_at);
create index mtn_actor_idx on public.marketing_task_notices (actor_id);

comment on table public.marketing_task_notices is
  'La campanita de Tareas: una fila por persona y cambio. La escriben los disparadores; cada uno lee y marca las suyas. Duran 15 días.';

-- ─── 6. Quién ve cada grupo ──────────────────────────────────────────────────
create function public.marketing_visible_group_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select g.id
    from public.marketing_task_groups g
   where g.tenant_id in (select public.marketing_manager_tenant_ids())
      or (g.visibility = 'team' and g.tenant_id in (select public.marketing_member_tenant_ids()))
$$;

comment on function public.marketing_visible_group_ids() is
  'Los grupos de Tareas que ve quien llama: los socios, todos; el resto del equipo de Tareas, los que son de todo el equipo.';

-- ¿Esa persona puede ver esa tarea? (para no asignarle algo que no le va a aparecer)
create function private.marketing_person_sees(p_task uuid, p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
      from public.marketing_tasks t
      join public.marketing_task_groups g on g.id = t.group_id
      join public.memberships m on m.tenant_id = t.tenant_id and m.user_id = p_user
     where t.id = p_task
       and (g.visibility = 'team' or m.role = 'owner')
  )
$$;

revoke all on function public.marketing_visible_group_ids() from public, anon;
grant execute on function public.marketing_visible_group_ids() to authenticated;
revoke all on function private.marketing_person_sees(uuid, uuid) from public, anon;
grant execute on function private.marketing_person_sees(uuid, uuid) to authenticated;

-- Restrictivas: se suman a las que ya están (nadie gana nada, solo se esconde lo de los socios).
create policy mtg_visible on public.marketing_task_groups
  as restrictive for all to authenticated
  using (visibility = 'team' or tenant_id in (select public.marketing_manager_tenant_ids()))
  with check (visibility = 'team' or tenant_id in (select public.marketing_manager_tenant_ids()));

create policy mt_visible on public.marketing_tasks
  as restrictive for all to authenticated
  using (group_id in (select public.marketing_visible_group_ids()))
  with check (group_id in (select public.marketing_visible_group_ids()));

-- Lo que cuelga de una tarea se ve si se ve la tarea (la subconsulta pasa por las políticas de arriba).
create policy mtp_visible on public.marketing_task_people
  as restrictive for all to authenticated
  using (task_id in (select t.id from public.marketing_tasks t))
  with check (task_id in (select t.id from public.marketing_tasks t));

create policy mtp_person_sees on public.marketing_task_people
  as restrictive for insert to authenticated
  with check (private.marketing_person_sees(task_id, user_id));

create policy mtu_visible on public.marketing_task_updates
  as restrictive for all to authenticated
  using (task_id in (select t.id from public.marketing_tasks t))
  with check (task_id in (select t.id from public.marketing_tasks t));

create policy mtf_visible on public.marketing_task_files
  as restrictive for all to authenticated
  using (task_id in (select t.id from public.marketing_tasks t))
  with check (task_id in (select t.id from public.marketing_tasks t));

-- Los archivos del bucket: <bar>/<tarea>/<archivo>. Los abre quien ve la tarea.
create policy marketing_files_visible on storage.objects
  as restrictive for all to authenticated
  using (
    bucket_id <> 'marketing-files'
    or (storage.foldername(name))[2] in (select t.id::text from public.marketing_tasks t)
  )
  with check (
    bucket_id <> 'marketing-files'
    or (storage.foldername(name))[2] in (select t.id::text from public.marketing_tasks t)
  );

-- ─── 7. Permisos de lo nuevo ─────────────────────────────────────────────────
alter table public.marketing_task_fields enable row level security;
alter table public.marketing_task_update_likes enable row level security;
alter table public.marketing_task_notices enable row level security;

create policy marketing_task_fields_no_accountant on public.marketing_task_fields
  as restrictive for all to authenticated
  using (tenant_id <> all (array(select public.acc_accountant_tenant_ids())))
  with check (tenant_id <> all (array(select public.acc_accountant_tenant_ids())));
create policy marketing_task_update_likes_no_accountant on public.marketing_task_update_likes
  as restrictive for all to authenticated
  using (tenant_id <> all (array(select public.acc_accountant_tenant_ids())))
  with check (tenant_id <> all (array(select public.acc_accountant_tenant_ids())));
create policy marketing_task_notices_no_accountant on public.marketing_task_notices
  as restrictive for all to authenticated
  using (tenant_id <> all (array(select public.acc_accountant_tenant_ids())))
  with check (tenant_id <> all (array(select public.acc_accountant_tenant_ids())));

-- Las columnas propias las arman los socios, como los grupos.
create policy mtfd_member_select on public.marketing_task_fields
  for select to authenticated
  using (tenant_id in (select public.marketing_member_tenant_ids()));
create policy mtfd_manager_insert on public.marketing_task_fields
  for insert to authenticated
  with check (tenant_id in (select public.marketing_manager_tenant_ids()));
create policy mtfd_manager_update on public.marketing_task_fields
  for update to authenticated
  using (tenant_id in (select public.marketing_manager_tenant_ids()))
  with check (tenant_id in (select public.marketing_manager_tenant_ids()));

-- «Me gusta»: cada uno pone y saca el suyo, en lo que ve.
create policy mtul_member_select on public.marketing_task_update_likes
  for select to authenticated
  using (
    tenant_id in (select public.marketing_member_tenant_ids())
    and update_id in (select u.id from public.marketing_task_updates u)
  );
create policy mtul_own_insert on public.marketing_task_update_likes
  for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and tenant_id in (select public.marketing_member_tenant_ids())
    and update_id in (select u.id from public.marketing_task_updates u)
  );
create policy mtul_own_delete on public.marketing_task_update_likes
  for delete to authenticated
  using (user_id = (select auth.uid()) and tenant_id in (select public.marketing_member_tenant_ids()));

-- Los avisos: cada uno lee los suyos (de las tareas que sigue viendo) y solo puede marcarlos como leídos.
create policy mtn_own_select on public.marketing_task_notices
  for select to authenticated
  using (
    user_id = (select auth.uid())
    and tenant_id in (select public.marketing_member_tenant_ids())
    and task_id in (select t.id from public.marketing_tasks t)
  );
create policy mtn_own_update on public.marketing_task_notices
  for update to authenticated
  using (user_id = (select auth.uid()) and tenant_id in (select public.marketing_member_tenant_ids()))
  with check (user_id = (select auth.uid()) and tenant_id in (select public.marketing_member_tenant_ids()));

revoke all on public.marketing_task_fields from anon, authenticated;
revoke all on public.marketing_task_update_likes from anon, authenticated;
revoke all on public.marketing_task_notices from anon, authenticated;
grant select, insert, update on public.marketing_task_fields to authenticated;
grant select, insert, delete on public.marketing_task_update_likes to authenticated;
grant select on public.marketing_task_notices to authenticated;
grant update (read_at) on public.marketing_task_notices to authenticated;
grant all on public.marketing_task_fields to service_role;
grant all on public.marketing_task_update_likes to service_role;
grant all on public.marketing_task_notices to service_role;

-- ─── 8. Los candados de siempre, con lo nuevo ────────────────────────────────
create or replace function private.marketing_tasks_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
begin
  -- «Completados» es solo para lo que está listo: al reabrirla sale de ahí y vuelve a su grupo.
  if new.status <> 'done' then
    new.archived_at := null;
  end if;

  if v_uid is null then
    return new;
  end if;

  if tg_op = 'INSERT' then
    -- Nadie carga una tarea a nombre de otro.
    new.created_by := v_uid;
    new.deleted_at := null;
    new.deleted_by := null;
    if new.status = 'done' then
      new.completed_at := now();
      new.completed_by := v_uid;
    else
      new.completed_at := null;
      new.completed_by := null;
    end if;
    return new;
  end if;

  new.created_by := old.created_by;
  new.created_at := old.created_at;
  new.tenant_id := old.tenant_id;
  if new.status is distinct from old.status then
    if new.status = 'done' then
      new.completed_at := now();
      new.completed_by := v_uid;
    else
      new.completed_at := null;
      new.completed_by := null;
    end if;
  else
    new.completed_at := old.completed_at;
    new.completed_by := old.completed_by;
  end if;

  -- La borra un socio o quien la creó; la recupera un socio o quien la borró.
  if (new.deleted_at is null) is distinct from (old.deleted_at is null) then
    if old.tenant_id not in (select public.marketing_manager_tenant_ids())
       and v_uid is distinct from (case when new.deleted_at is null then old.deleted_by else old.created_by end) then
      raise exception 'Una tarea la borra un socio o quien la creó.' using errcode = '42501';
    end if;
    if new.deleted_at is null then
      new.deleted_by := null;
    else
      new.deleted_at := now();
      new.deleted_by := v_uid;
    end if;
  else
    new.deleted_at := old.deleted_at;
    new.deleted_by := old.deleted_by;
  end if;
  return new;
end;
$$;

create or replace function private.marketing_task_updates_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (select auth.uid()) is null then
    return new;
  end if;
  new.task_id := old.task_id;
  new.tenant_id := old.tenant_id;
  new.author_id := old.author_id;
  new.created_at := old.created_at;
  new.parent_id := old.parent_id;
  if new.body is distinct from old.body or new.rich is distinct from old.rich then
    new.edited_at := now();
  else
    new.edited_at := old.edited_at;
  end if;
  return new;
end;
$$;

-- Una respuesta cuelga siempre del mensaje de arriba de todo (un solo nivel).
create function private.marketing_task_updates_parent()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_top uuid;
begin
  if new.parent_id is null then
    return new;
  end if;
  select coalesce(u.parent_id, u.id) into v_top
    from public.marketing_task_updates u
   where u.id = new.parent_id and u.task_id = new.task_id;
  new.parent_id := coalesce(v_top, new.parent_id);
  return new;
end;
$$;

create trigger marketing_task_updates_parent
  before insert on public.marketing_task_updates
  for each row when (new.parent_id is not null)
  execute function private.marketing_task_updates_parent();

-- Una tarea que llega sin grupo va a uno que su autor vea (y que no esté borrado).
create or replace function private.marketing_tasks_default_group()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_label text;
  v_group uuid;
  v_manager boolean := (select auth.uid()) is null
    or new.tenant_id in (select public.marketing_manager_tenant_ids());
begin
  if new.group_id is not null then
    return new;
  end if;

  v_label := case new.category
               when 'eventos' then 'Eventos'
               when 'promociones' then 'Promociones'
               when 'impresiones' then 'Impresiones'
             end;

  select g.id into v_group
    from public.marketing_task_groups g
   where g.tenant_id = new.tenant_id
     and g.deleted_at is null
     and (v_manager or g.visibility = 'team')
   order by (lower(g.name) = lower(coalesce(v_label, ''))) desc, g.position asc, g.created_at asc
   limit 1;

  if v_group is null then
    -- Crear un grupo es cosa del dueño (o del sistema), también por esta puerta.
    if not v_manager then
      raise exception 'La tarea necesita un grupo y este bar no tiene ninguno: lo arma un socio.'
        using errcode = '23502';
    end if;
    insert into public.marketing_task_groups (tenant_id, name, color, position)
    values (new.tenant_id, coalesce(v_label, 'Tareas'), 'forest', 0)
    returning id into v_group;
  end if;

  new.group_id := v_group;
  return new;
end;
$$;

-- ─── 9. Los avisos: a quién y cuándo ─────────────────────────────────────────
-- De esas personas, las que ven la tarea, menos quien hizo el cambio.
create function private.marketing_audience(p_tenant uuid, p_group uuid, p_users uuid[], p_actor uuid)
returns uuid[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(array_agg(distinct m.user_id), '{}'::uuid[])
    from public.memberships m
    join public.marketing_task_groups g on g.id = p_group and g.tenant_id = m.tenant_id
   where m.tenant_id = p_tenant
     and m.user_id = any (p_users)
     and m.user_id is distinct from p_actor
     and (m.role = 'owner'
          or (g.visibility = 'team'
              and 'tasks' = any (private.member_permissions(m.tenant_id, m.role, m.role_ids))))
$$;

create function private.marketing_crew(p_task uuid)
returns uuid[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(array_agg(distinct p.user_id), '{}'::uuid[])
    from public.marketing_task_people p
   where p.task_id = p_task
$$;

create function private.marketing_notify(
  p_task public.marketing_tasks,
  p_users uuid[],
  p_kind text,
  p_old jsonb default null,
  p_new jsonb default null,
  p_update uuid default null,
  p_excerpt text default null,
  p_field uuid default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select auth.uid());
  v_change constant boolean := p_kind in ('status', 'group', 'due', 'owner', 'people', 'notes', 'title', 'field');
  v_user uuid;
  v_prev public.marketing_task_notices;
begin
  if v_actor is null or cardinality(p_users) = 0 then
    return;
  end if;

  foreach v_user in array private.marketing_audience(p_task.tenant_id, p_task.group_id, p_users, v_actor)
  loop
    if v_change or p_kind = 'new' then
      -- Recién la sumaron a una tarea nueva: lo que se le termine de cargar en esos minutos ya lo va a ver al abrirla.
      if exists (
        select 1 from public.marketing_task_notices n
         where n.user_id = v_user and n.task_id = p_task.id and n.kind = 'new' and n.actor_id = v_actor
           and n.created_at > now() - interval '10 minutes'
      ) then
        continue;
      end if;
    end if;

    if v_change then
      select * into v_prev
        from public.marketing_task_notices n
       where n.user_id = v_user and n.task_id = p_task.id and n.kind = p_kind and n.actor_id = v_actor
         and n.field_id is not distinct from p_field
         and n.created_at > now() - interval '10 minutes'
       order by n.created_at desc
       limit 1
         for update;
      if found then
        if v_prev.old_value is not distinct from p_new then
          -- Quedó como estaba: no hay nada que avisar.
          delete from public.marketing_task_notices n where n.id = v_prev.id;
        else
          update public.marketing_task_notices n
             set new_value = p_new, task_title = p_task.title, created_at = now(), read_at = null
           where n.id = v_prev.id;
        end if;
        continue;
      end if;
    end if;

    insert into public.marketing_task_notices
      (tenant_id, user_id, actor_id, task_id, task_title, update_id, kind, field_id, old_value, new_value, excerpt)
    values
      (p_task.tenant_id, v_user, v_actor, p_task.id, p_task.title, p_update, p_kind, p_field, p_old, p_new, p_excerpt);
  end loop;

  delete from public.marketing_task_notices n
   where n.tenant_id = p_task.tenant_id and n.created_at < now() - interval '15 days';
end;
$$;

-- Cambió la tarea.
create function private.marketing_tasks_tell()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_crew uuid[];
  v_key text;
begin
  if (select auth.uid()) is null then
    return null;
  end if;
  if new.deleted_at is null and old.deleted_at is not null then
    -- Se arrepintieron: el «borró la tarea» se va.
    delete from public.marketing_task_notices n
     where n.task_id = new.id and n.kind = 'deleted' and n.created_at >= old.deleted_at;
    return null;
  end if;

  v_crew := private.marketing_crew(new.id);
  if cardinality(v_crew) = 0 then
    return null;
  end if;

  if new.deleted_at is not null then
    if old.deleted_at is null then
      perform private.marketing_notify(new, v_crew, 'deleted');
    end if;
    return null;
  end if;

  if new.status is distinct from old.status
     or (new.archived_at is null) is distinct from (old.archived_at is null) then
    perform private.marketing_notify(new, v_crew, 'status',
      jsonb_build_object('s', old.status, 'a', old.archived_at is not null),
      jsonb_build_object('s', new.status, 'a', new.archived_at is not null));
  end if;
  if new.group_id is distinct from old.group_id then
    perform private.marketing_notify(new, v_crew, 'group', to_jsonb(old.group_id), to_jsonb(new.group_id));
  end if;
  if new.due_date is distinct from old.due_date then
    perform private.marketing_notify(new, v_crew, 'due', to_jsonb(old.due_date), to_jsonb(new.due_date));
  end if;
  if new.title is distinct from old.title then
    perform private.marketing_notify(new, v_crew, 'title', to_jsonb(old.title), to_jsonb(new.title));
  end if;
  if new.notes is distinct from old.notes then
    -- El texto no viaja en el aviso: alcanza con saber si quedó igual que antes.
    perform private.marketing_notify(new, v_crew, 'notes',
      to_jsonb(md5(coalesce(old.notes, ''))), to_jsonb(md5(coalesce(new.notes, ''))));
  end if;
  if new.fields is distinct from old.fields then
    for v_key in
      select k from (select jsonb_object_keys(old.fields) union select jsonb_object_keys(new.fields)) as keys(k)
       where (old.fields -> k) is distinct from (new.fields -> k)
    loop
      perform private.marketing_notify(new, v_crew, 'field', old.fields -> v_key, new.fields -> v_key,
        p_field := v_key::uuid);
    end loop;
  end if;
  return null;
end;
$$;

create trigger marketing_tasks_tell
  after update on public.marketing_tasks
  for each row
  when ((old.status, old.archived_at, old.group_id, old.due_date, old.title, old.notes, old.fields, old.deleted_at)
        is distinct from
        (new.status, new.archived_at, new.group_id, new.due_date, new.title, new.notes, new.fields, new.deleted_at))
  execute function private.marketing_tasks_tell();

-- Cambiaron los responsables o los involucrados. Por sentencia: el que se suma junto con otros se entera de que lo sumaron.
create function private.marketing_people_tell()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select auth.uid());
  v_row record;
  v_task public.marketing_tasks;
  v_now uuid[];
  v_before uuid[];
begin
  if v_actor is null then
    return null;
  end if;

  for v_row in
    select c.task_id, c.role, array_agg(c.user_id) as users from changed c group by c.task_id, c.role
  loop
    select * into v_task from public.marketing_tasks t where t.id = v_row.task_id and t.deleted_at is null;
    if not found then
      continue;
    end if;

    if tg_op = 'INSERT' and v_task.created_by = v_actor and v_task.created_at > now() - interval '2 minutes' then
      perform private.marketing_notify(v_task, v_row.users, 'new');
      continue;
    end if;

    select coalesce(array_agg(p.user_id order by p.user_id), '{}'::uuid[]) into v_now
      from public.marketing_task_people p
     where p.task_id = v_row.task_id and p.role = v_row.role;
    if tg_op = 'INSERT' then
      select coalesce(array_agg(u order by u), '{}'::uuid[]) into v_before
        from unnest(v_now) as u where not (u = any (v_row.users));
    else
      select coalesce(array_agg(distinct u order by u), '{}'::uuid[]) into v_before
        from unnest(v_now || v_row.users) as u;
    end if;

    perform private.marketing_notify(
      v_task,
      private.marketing_crew(v_row.task_id) || v_row.users,
      case v_row.role when 'responsible' then 'owner' else 'people' end,
      to_jsonb(v_before),
      to_jsonb(v_now)
    );
  end loop;
  return null;
end;
$$;

create trigger marketing_task_people_added
  after insert on public.marketing_task_people
  referencing new table as changed
  for each statement execute function private.marketing_people_tell();

create trigger marketing_task_people_removed
  after delete on public.marketing_task_people
  referencing old table as changed
  for each statement execute function private.marketing_people_tell();

-- A quiénes etiqueta un mensaje: personas, «Todos en la tarea» y «Todo el equipo».
create function private.marketing_mentions(p_tenant uuid, p_rich jsonb, p_crew uuid[])
returns uuid[]
language sql
stable
security definer
set search_path = ''
as $$
  with marks as (
    select s ->> 'm' as m
      from jsonb_array_elements(coalesce(p_rich, '[]'::jsonb)) as s
     where jsonb_typeof(s) = 'object' and s ? 'm'
  )
  select coalesce(array_agg(distinct x.u), '{}'::uuid[])
    from (
      select m::uuid as u from marks where m ~ '^[0-9a-f-]{36}$'
      union
      select unnest(p_crew) where exists (select 1 from marks where m = '*task')
      union
      select ms.user_id from public.memberships ms
       where ms.tenant_id = p_tenant and exists (select 1 from marks where m = '*all')
    ) as x
$$;

create function private.marketing_updates_tell()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_task public.marketing_tasks;
  v_crew uuid[];
  v_mentions uuid[];
  v_thread uuid[];
  v_excerpt text := left(btrim(regexp_replace(new.body, '\s+', ' ', 'g')), 140);
begin
  if (select auth.uid()) is null then
    return null;
  end if;
  select * into v_task from public.marketing_tasks t where t.id = new.task_id and t.deleted_at is null;
  if not found then
    return null;
  end if;
  v_crew := private.marketing_crew(new.task_id);
  v_mentions := private.marketing_mentions(new.tenant_id, new.rich, v_crew);

  if tg_op = 'UPDATE' then
    -- Al editar solo se entera quien no estaba etiquetado antes.
    update public.marketing_task_notices n set excerpt = v_excerpt where n.update_id = new.id;
    perform private.marketing_notify(v_task,
      array(select unnest(v_mentions) except select unnest(private.marketing_mentions(old.tenant_id, old.rich, v_crew))),
      'mention', p_update := new.id, p_excerpt := v_excerpt);
    return null;
  end if;

  perform private.marketing_notify(v_task, v_mentions, 'mention', p_update := new.id, p_excerpt := v_excerpt);

  select coalesce(array_agg(distinct u.author_id), '{}'::uuid[]) into v_thread
    from public.marketing_task_updates u
   where new.parent_id is not null
     and u.author_id is not null
     and u.deleted_at is null
     and (u.id = new.parent_id or u.parent_id = new.parent_id);

  perform private.marketing_notify(v_task,
    array(select unnest(v_crew || v_thread) except select unnest(v_mentions)),
    case when new.parent_id is null then 'comment' else 'reply' end,
    p_update := new.id, p_excerpt := v_excerpt);
  return null;
end;
$$;

create trigger marketing_task_updates_new
  after insert on public.marketing_task_updates
  for each row execute function private.marketing_updates_tell();

create trigger marketing_task_updates_edited
  after update on public.marketing_task_updates
  for each row when (old.body is distinct from new.body or old.rich is distinct from new.rich)
  execute function private.marketing_updates_tell();

-- ─── 10. Todo lo que se le hace a una tarea (o a varias) ─────────────────────
-- Cada elemento de `p_items` lleva el id y solo lo que cambia:
--   { id, new?, title?, status?, due?, notes?, group?, position?, archived?, deleted?, fields?, owners?, involved? }
-- `fields` se mezcla con lo que había (null saca el valor). `owners` e `involved` van enteros. Corre como quien llama:
-- valen sus permisos. Es una sola transacción: si una falla, no queda ninguna a medias. Devuelve cuántas cambió.
create function public.marketing_apply_tasks(p_tenant uuid, p_items jsonb)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_item jsonb;
  v_id uuid;
  v_done integer := 0;
  v_role text;
  v_ids uuid[];
begin
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 500 then
    raise exception 'Se esperaba una lista de hasta 500 tareas.' using errcode = '22023';
  end if;

  for v_item in select value from jsonb_array_elements(p_items)
  loop
    v_id := (v_item ->> 'id')::uuid;

    if coalesce((v_item ->> 'new')::boolean, false) then
      insert into public.marketing_tasks
        (id, tenant_id, group_id, title, status, due_date, notes, fields, position, archived_at, created_by)
      values (
        v_id,
        p_tenant,
        (v_item ->> 'group')::uuid,
        btrim(v_item ->> 'title'),
        coalesce((v_item ->> 'status')::public.marketing_task_status, 'todo'),
        (v_item ->> 'due')::date,
        nullif(btrim(v_item ->> 'notes'), ''),
        jsonb_strip_nulls(coalesce(v_item -> 'fields', '{}'::jsonb)),
        coalesce((v_item ->> 'position')::double precision, 0),
        case when (v_item ->> 'archived')::boolean then now() end,
        v_uid
      );
    else
      update public.marketing_tasks t
         set title = case when v_item ? 'title' then btrim(v_item ->> 'title') else t.title end,
             status = case when v_item ? 'status'
                           then (v_item ->> 'status')::public.marketing_task_status else t.status end,
             due_date = case when v_item ? 'due' then (v_item ->> 'due')::date else t.due_date end,
             notes = case when v_item ? 'notes' then nullif(btrim(v_item ->> 'notes'), '') else t.notes end,
             group_id = case when v_item ? 'group' then (v_item ->> 'group')::uuid else t.group_id end,
             position = case when v_item ? 'position'
                             then (v_item ->> 'position')::double precision else t.position end,
             fields = case when v_item ? 'fields'
                           then jsonb_strip_nulls(t.fields || (v_item -> 'fields')) else t.fields end,
             archived_at = case when not (v_item ? 'archived') then t.archived_at
                                when (v_item ->> 'archived')::boolean then coalesce(t.archived_at, now()) end,
             deleted_at = case when not (v_item ? 'deleted') then t.deleted_at
                               when (v_item ->> 'deleted')::boolean then coalesce(t.deleted_at, now()) end
       where t.id = v_id and t.tenant_id = p_tenant;
      -- La borraron en otra pantalla, o no la ve: las demás siguen.
      continue when not found;
    end if;
    v_done := v_done + 1;

    foreach v_role in array array['responsible', 'involved']
    loop
      continue when not (v_item ? (case v_role when 'responsible' then 'owners' else 'involved' end));
      select coalesce(array_agg(distinct x::uuid), '{}'::uuid[]) into v_ids
        from jsonb_array_elements_text(v_item -> (case v_role when 'responsible' then 'owners' else 'involved' end)) as x;
      delete from public.marketing_task_people p
       where p.task_id = v_id and p.tenant_id = p_tenant and p.role = v_role and not (p.user_id = any (v_ids));
      insert into public.marketing_task_people (tenant_id, task_id, user_id, role, created_by)
      select p_tenant, v_id, u, v_role, v_uid
        from unnest(v_ids) as u
       where not exists (
         select 1 from public.marketing_task_people p where p.task_id = v_id and p.user_id = u and p.role = v_role
       );
    end loop;
  end loop;
  return v_done;
end;
$$;

-- Borrar un grupo se lleva sus tareas; deshacerlo trae de vuelta el grupo y esas mismas (no las que ya estaban borradas).
create function public.marketing_set_group_deleted(p_group uuid, p_deleted boolean)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_group public.marketing_task_groups;
  v_count integer;
begin
  select * into v_group from public.marketing_task_groups g where g.id = p_group for update;
  if not found then
    raise exception 'Ese grupo ya no está.' using errcode = 'P0002';
  end if;
  if (v_group.deleted_at is not null) = p_deleted then
    return 0;
  end if;

  if p_deleted then
    update public.marketing_tasks t set deleted_at = now()
     where t.group_id = p_group and t.deleted_at is null;
    get diagnostics v_count = row_count;
    update public.marketing_task_groups g set deleted_at = now(), deleted_by = v_uid where g.id = p_group;
  else
    update public.marketing_tasks t set deleted_at = null
     where t.group_id = p_group and t.deleted_at = v_group.deleted_at;
    get diagnostics v_count = row_count;
    update public.marketing_task_groups g set deleted_at = null, deleted_by = null where g.id = p_group;
  end if;
  return v_count;
end;
$$;

-- Un mensaje lo borra quien lo escribió o un socio, con sus respuestas y sus archivos; deshacerlo los trae a todos.
create function public.marketing_set_update_deleted(p_update uuid, p_deleted boolean)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_update public.marketing_task_updates;
  v_count integer;
  v_at timestamptz := now();
begin
  select * into v_update from public.marketing_task_updates u where u.id = p_update for update;
  if not found or v_uid is null
     or v_update.tenant_id not in (select public.marketing_member_tenant_ids())
     or not exists (
       select 1 from public.marketing_tasks t
        where t.id = v_update.task_id and t.group_id in (select public.marketing_visible_group_ids())) then
    raise exception 'Ese mensaje ya no está.' using errcode = 'P0002';
  end if;
  if v_update.author_id is distinct from v_uid
     and v_update.tenant_id not in (select public.marketing_manager_tenant_ids()) then
    raise exception 'Un mensaje lo borra quien lo escribió o un socio.' using errcode = '42501';
  end if;
  if (v_update.deleted_at is not null) = p_deleted then
    return 0;
  end if;

  if p_deleted then
    update public.marketing_task_updates u set deleted_at = v_at, deleted_by = v_uid
     where (u.id = p_update or u.parent_id = p_update) and u.deleted_at is null;
    get diagnostics v_count = row_count;
    update public.marketing_task_files f set deleted_at = v_at
     where f.deleted_at is null
       and f.update_id in (select u.id from public.marketing_task_updates u
                            where (u.id = p_update or u.parent_id = p_update) and u.deleted_at = v_at);
  else
    update public.marketing_task_files f set deleted_at = null
     where f.deleted_at = v_update.deleted_at
       and f.update_id in (select u.id from public.marketing_task_updates u
                            where u.id = p_update or u.parent_id = p_update);
    update public.marketing_task_updates u set deleted_at = null, deleted_by = null
     where (u.id = p_update or u.parent_id = p_update) and u.deleted_at = v_update.deleted_at;
    get diagnostics v_count = row_count;
  end if;
  return v_count;
end;
$$;

revoke all on function public.marketing_apply_tasks(uuid, jsonb) from public, anon;
revoke all on function public.marketing_set_group_deleted(uuid, boolean) from public, anon;
revoke all on function public.marketing_set_update_deleted(uuid, boolean) from public, anon;
grant execute on function public.marketing_apply_tasks(uuid, jsonb) to authenticated;
grant execute on function public.marketing_set_group_deleted(uuid, boolean) to authenticated;
grant execute on function public.marketing_set_update_deleted(uuid, boolean) to authenticated;

revoke all on function private.marketing_audience(uuid, uuid, uuid[], uuid) from public, anon, authenticated;
revoke all on function private.marketing_crew(uuid) from public, anon, authenticated;
revoke all on function private.marketing_notify(public.marketing_tasks, uuid[], text, jsonb, jsonb, uuid, text, uuid)
  from public, anon, authenticated;
revoke all on function private.marketing_mentions(uuid, jsonb, uuid[]) from public, anon, authenticated;

-- ─── 11. Archivos: se suma el HTML (se muestra adentro de un marco aislado) ──
update storage.buckets
   set allowed_mime_types = array_append(allowed_mime_types, 'text/html')
 where id = 'marketing-files'
   and allowed_mime_types is not null
   and not ('text/html' = any (allowed_mime_types));

-- ─── 12. En vivo ─────────────────────────────────────────────────────────────
do $$
begin
  if exists (select 1 from pg_catalog.pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table
      public.marketing_task_fields, public.marketing_task_update_likes, public.marketing_task_notices;
  end if;
end;
$$;
