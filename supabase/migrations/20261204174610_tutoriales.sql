-- ═════════════════════════════════════════════════════════════════════════════
-- Tutoriales: los videos de cómo se usa, por rol
-- (reunión con Nacho Badra, 02/12/2026)
-- ═════════════════════════════════════════════════════════════════════════════
-- Lo que se habló: «armate acá un cosito que diga tutoriales […] cuando te dicen "Nacho, ¿tenés un video de esto?", le decís:
-- está en tutoriales, se llama tal», y «separado por roles: cada uno que le aparezcan sus videos». Los videos se suben a
-- YouTube (pueden ser «no listados»); acá se guarda el link.
--
--   · `tutorials`: un video. Para todos (`for_everyone`) o para algunos roles (`role_ids`, de `tenant_roles`: también los
--     que arma cada bar). Sin ninguno de los dos, es de los dueños. Los dueños ven todos.
--   · `tutorial_views`: quién lo vio. Cada uno ve lo suyo; los dueños, lo de todos («¿lo vieron los mozos nuevos?»).

create table public.tutorials (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  title text not null constraint tutorials_title_check check (length(btrim(title)) between 1 and 90),
  description text constraint tutorials_description_check check (char_length(description) <= 400),
  video_url text not null
    constraint tutorials_video_url_check check (video_url ~ '^https://' and char_length(video_url) <= 300),
  section text not null default 'general'
    constraint tutorials_section_check check (section ~ '^[a-z][a-z_]{1,23}$'),
  for_everyone boolean not null default false,
  role_ids uuid[] not null default '{}',
  position integer not null default 0,
  published boolean not null default true,
  created_by uuid references auth.users (id) on delete set null,
  updated_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint tutorials_id_tenant_key unique (id, tenant_id)
);

comment on table public.tutorials is
  'Videos de cómo se usa el sistema (links de YouTube), por rol. Los carga el dueño; cada uno ve los suyos en /[bar]/tutoriales.';
comment on column public.tutorials.section is
  'De qué parte es: general, salon, reservas, ventas, clientes, carta… La lista vive en lib/tutorials/sections.ts; una nueva no necesita migración.';
comment on column public.tutorials.role_ids is
  'Los roles que lo ven (tenant_roles). Con for_everyone no se mira. Vacío y sin for_everyone: solo los dueños.';

create index tutorials_tenant_idx on public.tutorials (tenant_id, position);

create trigger tutorials_updated_at
  before update on public.tutorials
  for each row
  when (new.position is not distinct from old.position)
  execute function public.set_updated_at();

create table public.tutorial_views (
  tutorial_id uuid not null,
  tenant_id uuid not null,
  user_id uuid not null references auth.users (id) on delete cascade,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  finished_at timestamptz,
  primary key (tutorial_id, user_id),
  constraint tutorial_views_tutorial_same_tenant
    foreign key (tutorial_id, tenant_id) references public.tutorials (id, tenant_id) on delete cascade
);

comment on table public.tutorial_views is
  'Quién vio cada tutorial: cuándo lo abrió y si lo terminó (o tocó «Ya lo vi»). La escribe mark_tutorial_seen.';

create index tutorial_views_tenant_user_idx on public.tutorial_views (tenant_id, user_id);

-- Otro video es otro tutorial: si cambia (se grabó de nuevo porque cambió la pantalla), quien vio el de antes no vio este y le
-- vuelve a quedar pendiente. Corregir el título, el tema o para quiénes es no toca lo que cada uno vio. Tampoco pegar el mismo
-- video de otra forma: se comparan los 11 caracteres del final, que son su número en YouTube.
create function private.tg_tutorial_new_video()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
begin
  delete from public.tutorial_views v where v.tutorial_id = new.id;
  return null;
end;
$$;

create trigger tutorials_new_video
  after update of video_url on public.tutorials
  for each row
  when (right(new.video_url, 11) is distinct from right(old.video_url, 11))
  execute function private.tg_tutorial_new_video();

-- Los roles de quien pregunta en un bar: los suyos o, si no tiene una lista, el de fábrica de su rol. Dueño y contadora:
-- ninguno (el dueño los ve todos igual).
create function public.my_role_ids(p_tenant uuid)
returns uuid[]
language sql
stable
security definer
set search_path to ''
as $$
  select coalesce(
    m.role_ids,
    (select array_agg(r.id) from public.tenant_roles r
      where r.tenant_id = m.tenant_id and r.base = m.role and r.is_builtin),
    '{}'::uuid[])
    from public.memberships m
   where m.tenant_id = p_tenant and m.user_id = (select auth.uid())
$$;

comment on function public.my_role_ids(uuid) is
  'Los roles (tenant_roles) de quien pregunta en ese bar. Para lo que se reparte por rol: los tutoriales.';

-- ─────────────────────────────────────────────────────────────────────────────
-- Quién ve qué
-- ─────────────────────────────────────────────────────────────────────────────

alter table public.tutorials enable row level security;
alter table public.tutorial_views enable row level security;

create policy tutorials_select on public.tutorials
  for select to authenticated
  using (
    public.user_role_in_tenant(tenant_id) = 'owner'
    or (
      published
      and tenant_id in (select public.user_tenant_ids())
      and (for_everyone or role_ids && public.my_role_ids(tenant_id))
    )
  );

create policy tutorials_owner_write on public.tutorials
  for all to authenticated
  using (public.user_role_in_tenant(tenant_id) = 'owner')
  with check (public.user_role_in_tenant(tenant_id) = 'owner');

-- La contadora entra solo a Administración (la misma regla que el resto de las tablas).
create policy tutorials_no_accountant on public.tutorials
  as restrictive
  for all to authenticated
  using (tenant_id <> all (array(select public.acc_accountant_tenant_ids())))
  with check (tenant_id <> all (array(select public.acc_accountant_tenant_ids())));

create policy tutorial_views_select on public.tutorial_views
  for select to authenticated
  using (user_id = (select auth.uid()) or public.user_role_in_tenant(tenant_id) = 'owner');

create policy tutorial_views_no_accountant on public.tutorial_views
  as restrictive
  for all to authenticated
  using (tenant_id <> all (array(select public.acc_accountant_tenant_ids())))
  with check (tenant_id <> all (array(select public.acc_accountant_tenant_ids())));

-- ─────────────────────────────────────────────────────────────────────────────
-- «Lo vi»
-- ─────────────────────────────────────────────────────────────────────────────

create function public.mark_tutorial_seen(p_tutorial_id uuid, p_finished boolean default false)
returns void
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_t public.tutorials;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode = '42501'; end if;

  select * into v_t from public.tutorials where id = p_tutorial_id;
  -- El mismo criterio que la política de lectura: de un video que no es tuyo no se sabe ni que existe.
  if v_t.id is null
     or v_t.tenant_id not in (select public.user_tenant_ids())
     or v_t.tenant_id in (select public.acc_accountant_tenant_ids())
     or not (
       public.user_role_in_tenant(v_t.tenant_id) = 'owner'
       or (v_t.published and (v_t.for_everyone or v_t.role_ids && public.my_role_ids(v_t.tenant_id)))
     ) then
    raise exception 'tutorial_not_found' using errcode = 'P0001';
  end if;

  insert into public.tutorial_views as w (tutorial_id, tenant_id, user_id, finished_at)
  values (v_t.id, v_t.tenant_id, v_uid, case when p_finished then now() end)
  on conflict (tutorial_id, user_id) do update
    set last_seen_at = now(),
        finished_at = coalesce(w.finished_at, excluded.finished_at);
end;
$$;

comment on function public.mark_tutorial_seen(uuid, boolean) is
  'Anota que quien mira abrió un tutorial y, si corresponde, que lo terminó. Solo los que puede ver.';

-- El orden, arrastrando: con la sesión de quien ordena (la política del dueño decide).
create function public.reorder_tutorials(p_tenant_id uuid, p_ordered_ids uuid[])
returns integer
language sql
security invoker
set search_path to ''
as $$
  with places as (
    select x.id, x.place::integer as place
      from unnest(p_ordered_ids) with ordinality as x(id, place)
  ), moved as (
    update public.tutorials t
       set position = p.place
      from places p
     where t.id = p.id
       and t.tenant_id = p_tenant_id
       and t.position is distinct from p.place
    returning 1
  )
  select count(*)::integer from moved
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- Permisos de la API
-- ─────────────────────────────────────────────────────────────────────────────

grant select, insert, update, delete on public.tutorials to authenticated;
grant select on public.tutorial_views to authenticated;
grant select, insert, update, delete on public.tutorials, public.tutorial_views to service_role;

revoke all on public.tutorials, public.tutorial_views from anon;
revoke insert, update, delete on public.tutorial_views from authenticated;
revoke all on function public.my_role_ids(uuid), public.mark_tutorial_seen(uuid, boolean),
  public.reorder_tutorials(uuid, uuid[]) from public, anon;
revoke all on function private.tg_tutorial_new_video() from public, anon, authenticated;
grant execute on function public.my_role_ids(uuid), public.mark_tutorial_seen(uuid, boolean),
  public.reorder_tutorials(uuid, uuid[]) to authenticated;
