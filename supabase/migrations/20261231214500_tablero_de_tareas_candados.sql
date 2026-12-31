-- ============================================================
-- Tareas: las rendijas que encontró la revisión (31/12/2026)
-- ============================================================
-- POR QUÉ: antes de publicar el tablero de los socios se lo revisó buscando cómo
-- leer o escribir lo que no corresponde entrando por la API, sin la pantalla.
-- Mientras una tarea es de los socios, nadie más la lee. Las rendijas estaban
-- cuando algo pasa al equipo o se borra:
--   · LO BORRADO se seguía leyendo. Ahora lo ve solo quien lo puede traer de
--     vuelta: un socio o quien lo borró. El archivo tampoco se abre del bucket.
--   · EL AVISO de una tarea que vuelve al equipo contaba el nombre, la fecha y las
--     notas que había tenido entre los socios.
--   · LAS COLUMNAS PROPIAS las leían todos: ahora, las que muestra un grupo que ven.
--   · A UN MENSAJE AJENO se le podía colgar un archivo, y quien lo escribió traía de
--     vuelta lo que le había borrado un socio.
--   · SOBRE LO BORRADO se podía escribir (un grupo, una tarea, un mensaje): quedaba
--     guardado donde nadie lo ve, y la pantalla decía que se guardó.
--   · LAS FECHAS de una tarea o de un mensaje nuevos las podía inventar quien los manda.
--
-- EN VIVO: a quien deja de ver algo la base no le avisa (Realtime respeta las
-- políticas). Por eso borrar o sacar una tarea toca su grupo, y borrar un mensaje
-- toca su tarea: ese cambio sí le llega y su pantalla se pone al día.
--
-- Va después de …_tablero_de_tareas.sql y, como esa, ANTES que el código: la
-- pantalla anterior no borra marcando ni conoce nada de esto.
-- ============================================================

set local lock_timeout = '5s';

-- ─── 1. Lo borrado lo ve quien lo puede traer de vuelta ──────────────────────
-- Quien borra tiene que seguir viendo la fila: Postgres controla lo que queda contra estas mismas políticas.
create policy mt_deleted on public.marketing_tasks
  as restrictive for select to authenticated
  using (
    deleted_at is null
    or deleted_by = (select auth.uid())
    or tenant_id in (select public.marketing_manager_tenant_ids())
  );

create policy mtu_deleted on public.marketing_task_updates
  as restrictive for select to authenticated
  using (
    deleted_at is null
    or deleted_by = (select auth.uid())
    or tenant_id in (select public.marketing_manager_tenant_ids())
  );

-- Un archivo se borra con su mensaje: lo ve quien ve ese mensaje.
create policy mtf_deleted on public.marketing_task_files
  as restrictive for select to authenticated
  using (
    deleted_at is null
    or update_id in (select u.id from public.marketing_task_updates u)
    or tenant_id in (select public.marketing_manager_tenant_ids())
  );

create function private.marketing_file_is_gone(p_path text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
      from public.marketing_task_files f
      left join public.marketing_task_updates u on u.id = f.update_id
     where f.storage_path = p_path
       and f.deleted_at is not null
       and u.deleted_by is distinct from (select auth.uid())
       and f.tenant_id not in (select public.marketing_manager_tenant_ids())
  )
$$;

revoke all on function private.marketing_file_is_gone(text) from public, anon;
grant execute on function private.marketing_file_is_gone(text) to authenticated;

create policy marketing_files_not_deleted on storage.objects
  as restrictive for select to authenticated
  using (bucket_id <> 'marketing-files' or not private.marketing_file_is_gone(name));

-- Los avisos siguen a la vista aunque la tarea se haya borrado («Porte borró la tarea…»): alcanza con ver su grupo.
-- El de un mensaje borrado se va con el mensaje, que es lo que cita.
create function private.marketing_visible_task_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select t.id from public.marketing_tasks t where t.group_id in (select public.marketing_visible_group_ids())
$$;

revoke all on function private.marketing_visible_task_ids() from public, anon;
grant execute on function private.marketing_visible_task_ids() to authenticated;

alter policy mtn_own_select on public.marketing_task_notices
  using (
    user_id = (select auth.uid())
    and tenant_id in (select public.marketing_member_tenant_ids())
    and task_id in (select private.marketing_visible_task_ids())
    and (update_id is null or update_id in (select u.id from public.marketing_task_updates u))
  );

-- ─── 2. Las columnas propias: las que muestra algún grupo que ve ─────────────
-- La subconsulta pasa por las políticas de los grupos: al resto del equipo le llegan solo los suyos.
alter policy mtfd_member_select on public.marketing_task_fields
  using (
    tenant_id in (select public.marketing_manager_tenant_ids())
    or (
      tenant_id in (select public.marketing_member_tenant_ids())
      and deleted_at is null
      and exists (
        select 1
          from public.marketing_task_groups g
         where g.tenant_id = marketing_task_fields.tenant_id
           and g.deleted_at is null
           and g.columns -> marketing_task_fields.id::text = 'true'::jsonb
      )
    )
  );

-- ─── 3. A un mensaje le cuelga archivos quien lo escribió ────────────────────
create policy mtf_own_message on public.marketing_task_files
  as restrictive for insert to authenticated
  with check (
    exists (
      select 1 from public.marketing_tasks t
       where t.id = marketing_task_files.task_id and t.deleted_at is null
    )
    and (
      update_id is null
      or exists (
        select 1 from public.marketing_task_updates u
         where u.id = marketing_task_files.update_id
           and u.task_id = marketing_task_files.task_id
           and u.author_id = (select auth.uid())
           and u.deleted_at is null
      )
    )
  );

-- ─── 4. Sobre lo borrado no se escribe ───────────────────────────────────────
-- Corre como su dueño: tiene que encontrar el grupo aunque quien la carga no lo vea (de eso se ocupan las políticas).
create or replace function private.marketing_tasks_guard()
returns trigger
language plpgsql
security definer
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

  -- A un grupo borrado no llega ninguna, ni nueva, ni movida, ni recuperada: quedaría viva donde nadie la ve.
  -- Lo traba hasta terminar: si justo lo están borrando, espera y se entera.
  if tg_op = 'INSERT'
     or (new.deleted_at is null and (new.group_id is distinct from old.group_id or old.deleted_at is not null)) then
    perform 1
       from public.marketing_task_groups g
      where g.id = new.group_id and g.deleted_at is null
        for share;
    if not found then
      raise exception 'Ese grupo ya no está.' using errcode = '23503';
    end if;
  end if;

  if tg_op = 'INSERT' then
    -- Nadie carga una tarea a nombre de otro, ni con otra fecha.
    new.created_by := v_uid;
    new.created_at := now();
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

-- Un mensaje que llega: dónde cuelga, con qué fecha, y que haya dónde ponerlo.
drop trigger marketing_task_updates_parent on public.marketing_task_updates;
drop function private.marketing_task_updates_parent();

create function private.marketing_task_updates_arrival()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_top uuid;
begin
  if new.parent_id is not null then
    -- Una respuesta cuelga siempre del mensaje de arriba de todo (un solo nivel).
    select coalesce(u.parent_id, u.id) into v_top
      from public.marketing_task_updates u
     where u.id = new.parent_id and u.task_id = new.task_id;
    new.parent_id := coalesce(v_top, new.parent_id);
  end if;

  if (select auth.uid()) is null then
    return new;
  end if;

  new.created_at := now();
  new.edited_at := null;
  new.deleted_at := null;
  new.deleted_by := null;

  if exists (select 1 from public.marketing_tasks t where t.id = new.task_id and t.deleted_at is not null) then
    raise exception 'Esa tarea ya no está.' using errcode = '23503';
  end if;
  if exists (select 1 from public.marketing_task_updates u where u.id = new.parent_id and u.deleted_at is not null) then
    raise exception 'El mensaje que querés responder se borró.' using errcode = 'P0002';
  end if;
  return new;
end;
$$;

create trigger marketing_task_updates_arrival
  before insert on public.marketing_task_updates
  for each row execute function private.marketing_task_updates_arrival();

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
  -- Borrar y recuperar va por `marketing_set_update_deleted` (corre como su dueño), que decide quién puede.
  if current_user = 'authenticated' then
    new.deleted_at := old.deleted_at;
    new.deleted_by := old.deleted_by;
  end if;
  if new.body is distinct from old.body or new.rich is distinct from old.rich then
    new.edited_at := now();
  else
    new.edited_at := old.edited_at;
  end if;
  return new;
end;
$$;

-- ─── 5. Los avisos ───────────────────────────────────────────────────────────
-- Igual que antes; lo que cambia es el final: los de más de 15 días se borran sin esperar a nadie.
create or replace function private.marketing_notify(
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
   where n.id in (
     select o.id
       from public.marketing_task_notices o
      where o.tenant_id = p_task.tenant_id and o.created_at < now() - interval '15 days'
      limit 500
        for update skip locked
   );
end;
$$;

-- Cambió la tarea.
create or replace function private.marketing_tasks_tell()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_crew uuid[];
  v_saw uuid[];
  v_key text;
begin
  if (select auth.uid()) is null then
    return null;
  end if;

  -- A quien deja de verla (se borró, o pasó a un grupo que no ve) la base no le avisa en vivo: le llega este toque
  -- a su grupo. Uno por transacción; si otro lo está tocando, alcanza con el de él.
  if (new.deleted_at is null) is distinct from (old.deleted_at is null) or new.group_id is distinct from old.group_id then
    update public.marketing_task_groups g
       set updated_at = now()
     where g.id = (
       select x.id
         from public.marketing_task_groups x
        where x.id = old.group_id and x.updated_at is distinct from now()
          for no key update skip locked
     );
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

  -- Si vino de otro grupo, lo que decía allá se lo cuenta solo a quien también lo veía allá.
  v_saw := v_crew;
  if new.group_id is distinct from old.group_id then
    v_saw := private.marketing_audience(new.tenant_id, old.group_id, v_crew, null);
    perform private.marketing_notify(new, v_crew, 'group', to_jsonb(old.group_id), to_jsonb(new.group_id));
  end if;

  if new.status is distinct from old.status
     or (new.archived_at is null) is distinct from (old.archived_at is null) then
    perform private.marketing_notify(new, v_saw, 'status',
      jsonb_build_object('s', old.status, 'a', old.archived_at is not null),
      jsonb_build_object('s', new.status, 'a', new.archived_at is not null));
  end if;
  if new.due_date is distinct from old.due_date then
    perform private.marketing_notify(new, v_saw, 'due', to_jsonb(old.due_date), to_jsonb(new.due_date));
  end if;
  if new.title is distinct from old.title then
    perform private.marketing_notify(new, v_saw, 'title', to_jsonb(old.title), to_jsonb(new.title));
  end if;
  if new.notes is distinct from old.notes then
    -- El texto no viaja en el aviso: alcanza con saber si quedó igual que antes.
    perform private.marketing_notify(new, v_saw, 'notes',
      to_jsonb(md5(coalesce(old.notes, ''))), to_jsonb(md5(coalesce(new.notes, ''))));
  end if;
  if new.fields is distinct from old.fields then
    for v_key in
      select k from (select jsonb_object_keys(old.fields) union select jsonb_object_keys(new.fields)) as keys(k)
       where (old.fields -> k) is distinct from (new.fields -> k)
         and k ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
    loop
      perform private.marketing_notify(new, v_saw, 'field', old.fields -> v_key, new.fields -> v_key,
        p_field := v_key::uuid);
    end loop;
  end if;
  return null;
end;
$$;

-- ─── 6. Las tres puertas ─────────────────────────────────────────────────────
-- Igual que antes, salvo que una borrada no se edita: se la recupera primero.
create or replace function public.marketing_apply_tasks(p_tenant uuid, p_items jsonb)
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
       where t.id = v_id and t.tenant_id = p_tenant
         and (t.deleted_at is null or v_item ? 'deleted');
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
create or replace function public.marketing_set_group_deleted(p_group uuid, p_deleted boolean)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_group public.marketing_task_groups;
  v_count integer;
begin
  select * into v_group from public.marketing_task_groups g where g.id = p_group for no key update;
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
    -- Primero el grupo: a uno borrado no vuelve ninguna tarea.
    update public.marketing_task_groups g set deleted_at = null, deleted_by = null where g.id = p_group;
    update public.marketing_tasks t set deleted_at = null
     where t.group_id = p_group and t.deleted_at = v_group.deleted_at;
    get diagnostics v_count = row_count;
  end if;
  return v_count;
end;
$$;

-- Un mensaje lo borra quien lo escribió o un socio, con sus respuestas y sus archivos. Lo trae de vuelta un socio o
-- quien lo borró: lo que saca un socio no lo repone quien lo escribió.
create or replace function public.marketing_set_update_deleted(p_update uuid, p_deleted boolean)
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
  if (v_update.deleted_at is not null) = p_deleted then
    return 0;
  end if;
  if v_update.tenant_id not in (select public.marketing_manager_tenant_ids())
     and v_uid is distinct from (case when p_deleted then v_update.author_id else v_update.deleted_by end) then
    raise exception '%', case when p_deleted
      then 'Un mensaje lo borra quien lo escribió o un socio.'
      else 'Lo borró un socio: solo un socio lo trae de vuelta.' end using errcode = '42501';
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
    if exists (select 1 from public.marketing_task_updates u
                where u.id = v_update.parent_id and u.deleted_at is not null) then
      raise exception 'Respondía a un mensaje que se borró.' using errcode = 'P0002';
    end if;
    update public.marketing_task_files f set deleted_at = null
     where f.deleted_at = v_update.deleted_at
       and f.update_id in (select u.id from public.marketing_task_updates u
                            where u.id = p_update or u.parent_id = p_update);
    update public.marketing_task_updates u set deleted_at = null, deleted_by = null
     where (u.id = p_update or u.parent_id = p_update) and u.deleted_at = v_update.deleted_at;
    get diagnostics v_count = row_count;
  end if;

  -- El resto deja de verlo, y de eso no le avisa nadie: le llega este toque a la tarea.
  update public.marketing_tasks t set updated_at = now() where t.id = v_update.task_id;
  return v_count;
end;
$$;

-- ─── 7. «Me gusta» ───────────────────────────────────────────────────────────
-- Realtime manda la clave de lo que se borra a todos los que escuchan esa tabla, sin mirar de qué bar son: que sea un
-- id que no dice nada, y no quién y a qué mensaje.
alter table public.marketing_task_update_likes
  add column id uuid not null default gen_random_uuid(),
  drop constraint marketing_task_update_likes_pkey,
  add constraint marketing_task_update_likes_pkey primary key (id),
  add constraint mtul_once unique (update_id, user_id);
