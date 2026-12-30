-- ═════════════════════════════════════════════════════════════════════════════
-- Claude conectado a HUB (pedido de Nacho, 30/12/2026)
-- ═════════════════════════════════════════════════════════════════════════════
-- «Crea un MCP para conectar el sistema con claude, así los chicos pueden interactuar con el sistema a través de claude».
--
-- Cómo queda (docs/features/claude.md):
--   · Cada persona agrega HUB como conector en su Claude y entra con su usuario de HUB. Claude trabaja con la sesión de
--     esa persona: ve y hace lo que puede ella, con las mismas reglas (RLS) y las mismas acciones del panel.
--   · El ingreso lo da el servidor de OAuth de Supabase Auth. Acá se anota a qué bar se conectó cada quien
--     (`claude_connections`) y cada pedido lo vuelve a preguntar (`claude_session`): cortar una conexión, cerrar la
--     sesión o sacar el permiso vale en el acto, sin esperar a que venza el token.
--   · Ese token es un ingreso completo de la persona: por su cuenta podría leer y escribir en la base sin pasar por el
--     conector ni por el «sí» de nadie. Por eso la base le cierra la puerta a todo pedido que lo traiga y no venga del
--     conector (punto 8).
--   · Lo que Claude prepara queda como tique (`claude_actions`). Se guarda recién cuando la persona lo confirma, con la
--     acción de siempre.
--   · Quién puede: el permiso `claude` (de fábrica, solo los dueños) y el interruptor del bar (`claude`, apagado).
--
-- No cambia ninguna tabla ni fila de lo que ya está. De lo que existe toca dos cosas: la lista de permisos, con un parche
-- sobre su texto (si no es el esperado, la migración frena sin tocar nada), y la configuración de la API de datos, que
-- desde ahora pregunta en cada pedido si el token es de una app conectada. Para volver atrás eso último, está en el punto 8.

-- Si una lectura larga tiene tomada una tabla, mejor fallar en 5 s y reintentar que frenar el salón esperando.
set local lock_timeout = '5s';

create function pg_temp.conector_claude_patch(p_fn regprocedure, p_old text, p_new text)
returns void
language plpgsql
as $$
declare
  v_def text := pg_get_functiondef(p_fn);
  v_hits integer := (length(v_def) - length(replace(v_def, p_old, ''))) / length(p_old);
begin
  if v_hits <> 1 then
    raise exception 'conector_claude_patch: el fragmento aparece % veces en % (tenía que ser una): %', v_hits, p_fn, p_old;
  end if;
  execute replace(v_def, p_old, p_new);
end;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. El permiso (espejo en lib/tenant/permissions.ts). De fábrica, solo los dueños.
-- ─────────────────────────────────────────────────────────────────────────────

select pg_temp.conector_claude_patch('private.all_permissions()'::regprocedure,
  $a$'purchasing', 'accounting_purchases', 'overtime', 'costs'$a$, $b$'purchasing', 'accounting_purchases', 'overtime', 'costs',
    -- Usar HUB desde Claude
    'claude'$b$);

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. Quién conectó su Claude
-- ─────────────────────────────────────────────────────────────────────────────

create table public.claude_connections (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  -- El cliente que registró Claude en Supabase Auth (`auth.oauth_clients.id`). Sin clave foránea: ese esquema es de Auth
  -- y lo maneja Auth.
  client_id uuid not null,
  client_name text check (client_name is null or char_length(client_name) <= 120),
  -- La app (web, compu y celular comparten una sola conexión) o Claude Code, en la compu de cada uno.
  surface text not null check (surface in ('claude', 'claude_code')),
  connected_at timestamptz not null default now(),
  -- Vacío hasta el primer pedido.
  last_used_at timestamptz,
  revoked_at timestamptz,
  revoked_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  constraint claude_connections_one_per_client unique (tenant_id, user_id, client_id),
  constraint claude_connections_id_tenant unique (id, tenant_id)
);
create index claude_connections_user_idx on public.claude_connections (user_id);
create index claude_connections_revoked_by_idx on public.claude_connections (revoked_by) where revoked_by is not null;
comment on table public.claude_connections is 'Qué persona conectó su Claude a qué bar. Se escribe con claude_connect, claude_session y claude_disconnect.';

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. Lo que Claude preparó y qué pasó con eso
-- ─────────────────────────────────────────────────────────────────────────────

create table public.claude_actions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  connection_id uuid,
  -- La herramienta que lo preparó y qué es («reserva», «compra»).
  tool text not null check (char_length(tool) between 1 and 80),
  kind text not null check (char_length(kind) between 1 and 40),
  status text not null default 'pending'
    check (status in ('pending', 'done', 'failed', 'declined', 'superseded', 'undone', 'expired')),
  -- Lo que se va a guardar. Se vacía cuando se decide: puede llevar un teléfono.
  payload jsonb not null,
  -- Lo que se le mostró a la persona.
  ticket jsonb not null,
  -- La llave de la tarjeta, resumida. La llave entera viaja solo a la tarjeta que ve la persona, nunca a Claude: por
  -- ese camino no se puede confirmar solo.
  key_hash text not null check (char_length(key_hash) = 64),
  document_id uuid,
  -- Dónde tocó: la tarjeta del chat, la pregunta de Claude o el panel.
  decided_via text check (decided_via is null or decided_via in ('card', 'form', 'panel')),
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  constraint claude_actions_connection_fk foreign key (connection_id, tenant_id)
    references public.claude_connections (id, tenant_id) on delete set null (connection_id)
);
create index claude_actions_mine_idx on public.claude_actions (tenant_id, user_id, created_at desc);
create index claude_actions_user_idx on public.claude_actions (user_id, status);
create index claude_actions_connection_idx on public.claude_actions (connection_id) where connection_id is not null;
comment on table public.claude_actions is 'Lo que Claude preparó para una persona. La escritura la hace la acción de siempre cuando esa persona confirma.';

alter table public.claude_connections enable row level security;
alter table public.claude_actions enable row level security;

-- Las conexiones: cada uno ve las suyas; un dueño, las de su bar (quién, desde cuándo y cuándo la usó).
create policy claude_connections_read on public.claude_connections for select to authenticated
  using (tenant_id in (
    select m.tenant_id from public.memberships m
     where m.user_id = (select auth.uid())
       and (m.role = 'owner' or claude_connections.user_id = (select auth.uid()))));

-- Los tiques: solo quien los pidió. Ni los dueños ven lo que otro le pidió a Claude; lo que se guardó queda en el
-- historial de siempre (`audit_log`).
create policy claude_actions_own_read on public.claude_actions for select to authenticated
  using (user_id = (select auth.uid()) and tenant_id in (select public.my_tenants_with('claude')));
create policy claude_actions_own_insert on public.claude_actions for insert to authenticated
  with check (user_id = (select auth.uid()) and tenant_id in (select public.my_tenants_with('claude')));
create policy claude_actions_own_update on public.claude_actions for update to authenticated
  using (user_id = (select auth.uid()) and tenant_id in (select public.my_tenants_with('claude')))
  with check (user_id = (select auth.uid()) and tenant_id in (select public.my_tenants_with('claude')));

revoke all on public.claude_connections, public.claude_actions from anon, authenticated;
grant select on public.claude_connections to authenticated;
grant select, insert, update on public.claude_actions to authenticated;
grant select, insert, update, delete on public.claude_connections, public.claude_actions to service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. El pedido de ingreso que está esperando respuesta
-- ─────────────────────────────────────────────────────────────────────────────

-- Auth da por aceptado el pedido de alguien que ya aceptó antes a esa misma app apenas se le preguntan los datos. Con
-- esto la pantalla sabe quién pide y a dónde vuelve ANTES de avisarle a Auth, así que siempre se pregunta.
create function public.claude_request(p_authorization_id text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_request jsonb;
begin
  if v_uid is null or p_authorization_id is null or char_length(p_authorization_id) > 200 then
    return null;
  end if;
  select jsonb_build_object(
           'client_name', c.client_name,
           'redirect_uri', a.redirect_uri,
           'resource', a.resource,
           'open', a.status = 'pending' and a.expires_at > now())
    into v_request
    from auth.oauth_authorizations a
    join auth.oauth_clients c on c.id = a.client_id and c.deleted_at is null
   where a.authorization_id = p_authorization_id
     and (a.user_id is null or a.user_id = v_uid);
  return v_request;
end;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 5. Conectar
-- ─────────────────────────────────────────────────────────────────────────────

-- Termina una conexión: queda cortada y el pase deja de existir en Auth, con su sesión y su token de renovación. Es lo
-- mismo que hace Auth cuando la persona le saca el permiso a una app, pero también lo puede pedir el dueño del bar.
create function private.claude_end(p_connection public.claude_connections, p_by uuid)
returns void
language plpgsql
set search_path = ''
as $$
begin
  update public.claude_connections set revoked_at = now(), revoked_by = p_by
   where id = p_connection.id and revoked_at is null;
  delete from auth.sessions
   where user_id = p_connection.user_id and oauth_client_id = p_connection.client_id;
  update auth.oauth_consents set revoked_at = greatest(now(), granted_at)
   where user_id = p_connection.user_id and client_id = p_connection.client_id and revoked_at is null;
end;
$$;
revoke all on function private.claude_end(public.claude_connections, uuid) from public;

create function public.claude_connect(p_slug text, p_authorization_id text, p_surface text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_tenant uuid;
  v_claims jsonb := (select auth.jwt());
  v_client uuid;
  v_name text;
  v_id uuid;
  v_old public.claude_connections%rowtype;
begin
  if v_uid is null then
    raise exception 'unauthenticated' using errcode = '28000';
  end if;
  -- Conectar es de la persona en su navegador: una app ya conectada no se da permisos a sí misma.
  if v_claims ->> 'client_id' is not null then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  -- Es un ingreso que después dura meses y se usa desde otro lado. En una compu del bar con la sesión de otro abierta, o
  -- con un PIN que se sabe, no alcanza: hay que haber puesto la contraseña recién.
  if not exists (
    select 1 from jsonb_array_elements(
             case jsonb_typeof(v_claims -> 'amr') when 'array' then v_claims -> 'amr' else '[]'::jsonb end) as m
     where m ->> 'method' = 'password'
       and to_timestamp((m ->> 'timestamp')::double precision) > now() - interval '15 minutes') then
    raise exception 'claude_password_required' using errcode = 'P0001';
  end if;

  select t.id into v_tenant
    from public.tenants t
    join public.memberships m on m.tenant_id = t.id and m.user_id = v_uid
   where t.slug = p_slug;
  if v_tenant is null or not public.user_can(v_tenant, 'claude') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if not exists (select 1 from public.tenants t where t.id = v_tenant and t.feature_flags ->> 'claude' = 'true') then
    raise exception 'claude_off' using errcode = 'P0001';
  end if;

  -- El pedido tiene que estar abierto y ser para este bar: la dirección que pidió Claude es la del conector.
  select a.client_id, left(c.client_name, 120) into v_client, v_name
    from auth.oauth_authorizations a
    join auth.oauth_clients c on c.id = a.client_id and c.deleted_at is null
   where a.authorization_id = p_authorization_id
     and a.status = 'pending'
     and a.expires_at > now()
     and (a.user_id is null or a.user_id = v_uid)
     and right(a.resource, char_length('/mcp/' || p_slug)) = '/mcp/' || p_slug;
  if v_client is null then
    raise exception 'claude_request_gone' using errcode = 'P0001';
  end if;

  insert into public.claude_connections (tenant_id, user_id, client_id, client_name, surface)
  values (v_tenant, v_uid, v_client, v_name, p_surface)
  on conflict (tenant_id, user_id, client_id) do update
    set client_name = excluded.client_name, surface = excluded.surface, connected_at = now(),
        revoked_at = null, revoked_by = null
  returning id into v_id;

  -- Quien saca el conector y lo vuelve a poner deja una conexión vieja que nadie usa, y un ingreso a medias deja una que
  -- nunca se usó: se cortan solas.
  for v_old in
    select c.* from public.claude_connections c
     where c.tenant_id = v_tenant and c.user_id = v_uid and c.id <> v_id and c.surface = p_surface
       and c.revoked_at is null
       and (greatest(c.last_used_at, c.connected_at) < now() - interval '14 days'
            or (c.last_used_at is null and c.connected_at < now() - interval '1 hour'))
  loop
    perform private.claude_end(v_old, v_uid);
  end loop;

  perform private.acc_audit(v_tenant, v_uid, 'claude.connected', 'claude_connection', v_id,
    jsonb_build_object('surface', p_surface));
  return v_id;
end;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 6. ¿Este pedido de Claude puede seguir?
-- ─────────────────────────────────────────────────────────────────────────────

-- Se pregunta en cada pedido. `reason`: `disconnected` (la cortaron, cerró sesión o nunca se conectó a este bar: hay que
-- volver a conectar), `forbidden` (su rol ya no tiene el permiso) u `off` (el bar lo tiene apagado).
create function public.claude_session(p_slug text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_claims jsonb := (select auth.jwt());
  v_client uuid;
  v_session uuid;
  v_conn public.claude_connections%rowtype;
begin
  begin
    v_client := (v_claims ->> 'client_id')::uuid;
    v_session := (v_claims ->> 'session_id')::uuid;
  exception when invalid_text_representation then
    v_client := null;
  end;
  -- Solo los tokens del servidor de OAuth llevan `client_id`: la sesión del navegador no entra por acá.
  if v_uid is null or v_client is null or v_session is null then
    return jsonb_build_object('ok', false, 'reason', 'disconnected');
  end if;

  select c.* into v_conn
    from public.claude_connections c
    join public.tenants t on t.id = c.tenant_id
   where t.slug = p_slug and c.user_id = v_uid and c.client_id = v_client;
  if v_conn.id is null or v_conn.revoked_at is not null
     -- El token vale hasta una hora; la sesión cerrada, ni un segundo más.
     or not exists (select 1 from auth.sessions s where s.id = v_session and s.user_id = v_uid) then
    return jsonb_build_object('ok', false, 'reason', 'disconnected');
  end if;

  if not public.user_can(v_conn.tenant_id, 'claude') then
    return jsonb_build_object('ok', false, 'reason', 'forbidden');
  end if;
  if not exists (select 1 from public.tenants t
                  where t.id = v_conn.tenant_id and t.feature_flags ->> 'claude' = 'true') then
    return jsonb_build_object('ok', false, 'reason', 'off');
  end if;

  -- Una vez por minuto alcanza: es para mostrar cuándo la usó, y para limpiar lo que quedó sin decidir en el bar.
  if v_conn.last_used_at is null or v_conn.last_used_at < now() - interval '1 minute' then
    update public.claude_connections set last_used_at = now() where id = v_conn.id;
    update public.claude_actions a
       set status = 'expired', payload = '{}'::jsonb, decided_at = now()
     where a.tenant_id = v_conn.tenant_id and a.status = 'pending' and a.decided_at is null
       and a.created_at < now() - interval '3 days';
  end if;

  return jsonb_build_object('ok', true, 'connection_id', v_conn.id, 'tenant_id', v_conn.tenant_id);
end;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 7. Cortar: la propia, o la de alguien de tu bar si sos dueño
-- ─────────────────────────────────────────────────────────────────────────────

-- `true` si la cortó ahora; `false` si ya estaba cortada. No pide el permiso `claude`: sacar lo propio se puede siempre.
create function public.claude_disconnect(p_connection_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_conn public.claude_connections%rowtype;
begin
  if v_uid is null then
    raise exception 'unauthenticated' using errcode = '28000';
  end if;
  select c.* into v_conn
    from public.claude_connections c
   where c.id = p_connection_id
     and (c.user_id = v_uid
          or exists (select 1 from public.memberships m
                      where m.tenant_id = c.tenant_id and m.user_id = v_uid and m.role = 'owner'))
     for update;
  if v_conn.id is null then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if v_conn.revoked_at is not null then
    return false;
  end if;
  perform private.claude_end(v_conn, v_uid);
  perform private.acc_audit(v_conn.tenant_id, v_uid, 'claude.disconnected', 'claude_connection', v_conn.id,
    jsonb_build_object('surface', v_conn.surface, 'own', v_conn.user_id = v_uid));
  return true;
end;
$$;

revoke all on function public.claude_request(text), public.claude_connect(text, text, text),
  public.claude_session(text), public.claude_disconnect(uuid) from public, anon;
grant execute on function public.claude_request(text), public.claude_connect(text, text, text),
  public.claude_session(text), public.claude_disconnect(uuid) to authenticated, service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- 8. El pase de Claude, solo por el conector
-- ─────────────────────────────────────────────────────────────────────────────

-- ¿Este pedido puede seguir? Casi todos sí, sin mirar nada más: la sesión de un navegador, un visitante o el servidor no
-- traen `client_id`. El pase de una app conectada, solo si lo manda el conector, que agrega un encabezado que sale de la
-- clave de los trabajos programados (`cron_secret` en Vault, `CRON_SECRET` en la app; lib/supabase/acting.ts).
-- Si esa clave no está, ningún pase de Claude abre nada; el resto del sistema sigue igual.
create function public.connected_app_allowed()
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_secret text;
begin
  if coalesce((select auth.jwt()) ->> 'client_id', '') = '' then
    return true;
  end if;
  select s.decrypted_secret into v_secret from vault.decrypted_secrets s where s.name = 'cron_secret' limit 1;
  return coalesce(
    nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-hub-connector'
      = encode(extensions.hmac('claude-connector', nullif(v_secret, ''), 'sha256'), 'hex'),
    false);
end;
$$;
comment on function public.connected_app_allowed() is
  'false si el token es de una app conectada (Claude) y el pedido no lo manda el conector de HUB.';

-- La API de datos la llama antes de cada pedido. NO BORRARLA sin sacar antes la configuración de abajo: sin ella no anda
-- ningún pedido del sistema.
create function public.guard_connected_apps()
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if not public.connected_app_allowed() then
    raise exception 'connected_app_outside' using errcode = '42501';
  end if;
end;
$$;
comment on function public.guard_connected_apps() is
  'La corre la API de datos antes de CADA pedido (pgrst.db_pre_request). Antes de borrarla: alter role authenticator reset pgrst.db_pre_request; notify pgrst, ''reload config'';';

-- La corre el rol de cada pedido, también el de un visitante.
grant execute on function public.connected_app_allowed(), public.guard_connected_apps()
  to anon, authenticated, service_role;

-- Los archivos van por otro lado (Storage): ahí es una regla más, que solo puede sacar.
create policy connected_apps_only_through_hub on storage.objects as restrictive for all to authenticated
  using ((select public.connected_app_allowed())) with check ((select public.connected_app_allowed()));

-- Para volver atrás:
--   alter role authenticator reset pgrst.db_pre_request; notify pgrst, 'reload config';
alter role authenticator set pgrst.db_pre_request = 'public.guard_connected_apps';
notify pgrst, 'reload config';

drop function pg_temp.conector_claude_patch(regprocedure, text, text);
