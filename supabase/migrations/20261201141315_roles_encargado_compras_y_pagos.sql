-- ═════════════════════════════════════════════════════════════════════════════
-- El encargado entra a Compras y pagos por su rol (01/12/2026)
-- ═════════════════════════════════════════════════════════════════════════════
-- Pedido de Nacho: «quiero que los cajeros se llamen encargados, perfiles como el de Luz se llama reservista. Los
-- encargados ahora están puestos como dueños pero yo necesito que puedan ver de Administración únicamente: cuenta
-- corriente y cargar pagos; deberían poder ver los comprobantes». En sus respuestas: que carguen compras Y pagos, y
-- que el acceso venga con el rol (sin darlo persona por persona).
--
-- Los nombres (Encargado = rol `cashier`, Reservista = rol `host`) cambian solo en la app: el enum queda igual.
--
-- 1. El encargado ve y carga lo mismo que el nivel «solo compras y pagos» de los dueños (proveedores con su
--    cuenta corriente, comprobantes, cargar compras, gastos y pagos; nada más de Administración), sin fila en
--    `acc_access`. Todo lo de ese nivel ya pasa por `acc_buyer_tenant_ids()` (las 13 políticas `*_select_buyers`,
--    las 3 de los comprobantes en storage, `acc_assert_buyer(_writer)`, `acc_assert_poster`, `acc_allocate`,
--    `acc_save_party`, `acc_attach_document_file`), así que alcanza con sumarlo ahí y en `acc_my_access()`.
-- 2. Como ahora el rol abre Administración, lo gobierna quien da accesos, igual que a la contadora: sumar a
--    alguien como encargado, sacarlo de encargado o del equipo y cambiarle la contraseña piden «da accesos».
--    Solo con Administración prendida: sin ella, el encargado es el cajero de siempre y lo maneja cualquier dueño.
--
-- Parches sobre la definición viva cuando la función es larga (`acc_my_access`: el fragmento tiene que aparecer
-- exactamente una vez); las cortas se reescriben enteras, con su cuerpo de hoy más lo nuevo.

create function pg_temp.encargado_patch(p_fn regprocedure, p_old text, p_new text)
returns void
language plpgsql
as $$
declare
  v_def text := pg_get_functiondef(p_fn);
  v_hits integer := (length(v_def) - length(replace(v_def, p_old, ''))) / length(p_old);
begin
  if v_hits <> 1 then
    raise exception 'encargado_patch: el fragmento aparece % veces en % (tenía que ser una)', v_hits, p_fn;
  end if;
  execute replace(v_def, p_old, p_new);
end;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. Compras y pagos por el rol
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
  -- El encargado (rol `cashier`), por su rol: sin fila en acc_access.
  select m.tenant_id
    from public.memberships m
    join public.tenants t on t.id = m.tenant_id
   where m.user_id = (select auth.uid()) and m.role = 'cashier'
     and t.feature_flags -> 'accounting' = 'true'::jsonb
$function$;

-- Lo que la app sabe de quien mira: el encargado tiene `buy_read`, `buy_write` y el nivel «solo compras y pagos».
-- `read`, `write` y `admin` siguen siendo de los dueños con acceso (y `read` de la contadora).
select pg_temp.encargado_patch('public.acc_my_access(uuid)'::regprocedure,
  $o$'buy_read',   coalesce(t.enabled and s.set_up and (me.role = 'accountant' or (me.role = 'owner' and g.mine)), false),$o$,
  $n$'buy_read',   coalesce(t.enabled and s.set_up and (me.role = 'accountant' or me.role = 'cashier' or (me.role = 'owner' and g.mine)), false),$n$);

select pg_temp.encargado_patch('public.acc_my_access(uuid)'::regprocedure,
  $o$'buy_write',  coalesce(t.enabled and s.set_up and me.role = 'owner' and g.mine, false),$o$,
  $n$'buy_write',  coalesce(t.enabled and s.set_up and ((me.role = 'owner' and g.mine) or me.role = 'cashier'), false),$n$);

select pg_temp.encargado_patch('public.acc_my_access(uuid)'::regprocedure,
  $o$'scope',      case when me.role = 'owner' then g.my_scope end,$o$,
  $n$'scope',      case when me.role = 'owner' then g.my_scope when me.role = 'cashier' then 'purchases' end,$n$);

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. Al encargado lo maneja quien da accesos (con Administración prendida)
-- ─────────────────────────────────────────────────────────────────────────────

-- ¿Cambiarle la contraseña pide «da accesos»? (Equipo › Resetear contraseña, `setMemberPassword`.)
create or replace function public.acc_member_is_protected(p_tenant_id uuid, p_user_id uuid)
 returns boolean
 language plpgsql
 stable security definer
 set search_path to ''
as $function$
begin
  if (select auth.uid()) is null then
    raise exception 'unauthenticated' using errcode = '42501';
  end if;
  if p_tenant_id is null or coalesce(public.user_role_in_tenant(p_tenant_id)::text, '') <> 'owner' then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return exists (select 1 from public.memberships m
                  where m.tenant_id = p_tenant_id and m.user_id = p_user_id and m.role = 'accountant')
      or exists (select 1 from public.acc_access a
                  where a.tenant_id = p_tenant_id and a.user_id = p_user_id and a.revoked_at is null)
      -- El encargado entra a compras y pagos por su rol.
      or exists (select 1 from public.memberships m
                   join public.tenants t on t.id = m.tenant_id
                  where m.tenant_id = p_tenant_id and m.user_id = p_user_id and m.role = 'cashier'
                    and t.feature_flags -> 'accounting' = 'true'::jsonb);
end;
$function$;

-- Sacar del equipo o cambiarle el rol a quien entra a Administración (ahora también el encargado).
create or replace function private.acc_tg_protect_accounting_members()
 returns trigger
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_uid uuid := (select auth.uid());
begin
  if tg_op = 'DELETE' and not exists (select 1 from public.tenants t where t.id = old.tenant_id) then
    return old;                                            -- cascada del bar entero
  end if;
  if tg_op = 'UPDATE' and new.role is not distinct from old.role then
    return new;                                            -- «update of role» sin cambio real
  end if;
  if v_uid is not null and v_uid <> old.user_id
     and (old.role = 'accountant'
          or exists (select 1 from public.acc_access a
                      where a.tenant_id = old.tenant_id and a.user_id = old.user_id and a.revoked_at is null)
          -- El encargado entra a compras y pagos por su rol.
          or (old.role = 'cashier'
              and exists (select 1 from public.tenants t
                           where t.id = old.tenant_id and t.feature_flags -> 'accounting' = 'true'::jsonb)))
     and old.tenant_id not in (select public.acc_admin_tenant_ids()) then
    raise exception 'protected_accounting_member' using errcode = '42501';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$function$;

-- Sumar a alguien como contadora o como encargado (alta, cambio de rol, invitación aceptada).
create or replace function private.acc_tg_guard_accountant_membership()
 returns trigger
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_uid uuid := (select auth.uid());
begin
  if new.role not in ('accountant', 'cashier') then return new; end if;
  if tg_op = 'UPDATE' and old.role = new.role then return new; end if;
  -- Sin Administración prendida, el encargado es el cajero de siempre: lo suma cualquier dueño.
  if new.role = 'cashier' and not exists (
       select 1 from public.tenants t
        where t.id = new.tenant_id and t.feature_flags -> 'accounting' = 'true'::jsonb) then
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
  if new.role = 'cashier' then
    raise exception 'encargado_requires_acc_admin' using errcode = '42501';
  end if;
  raise exception 'accountant_requires_acc_admin' using errcode = '42501';
end;
$function$;

-- Invitar a alguien como contadora o como encargado.
create or replace function private.acc_tg_guard_accountant_invitation()
 returns trigger
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_uid uuid := (select auth.uid());
begin
  if new.role not in ('accountant', 'cashier') then return new; end if;
  if tg_op = 'UPDATE' and old.role = new.role then return new; end if;
  if new.role = 'cashier' and not exists (
       select 1 from public.tenants t
        where t.id = new.tenant_id and t.feature_flags -> 'accounting' = 'true'::jsonb) then
    return new;
  end if;
  if v_uid is null then return new; end if;
  -- Se chequea a QUIEN INSERTA (auth.uid()), no invited_by: invited_by lo
  -- escribe el propio cliente.
  if new.tenant_id in (select public.acc_admin_tenant_ids()) then return new; end if;
  if new.role = 'cashier' then
    raise exception 'encargado_requires_acc_admin' using errcode = '42501';
  end if;
  raise exception 'accountant_requires_acc_admin' using errcode = '42501';
end;
$function$;
