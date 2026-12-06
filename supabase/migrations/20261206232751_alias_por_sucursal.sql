-- El alias para transferencias de cada sucursal (HUB, lista de los socios del 06/12/2026): «En "Configuración",
-- "Sucursales", poder diferenciar las sucursales, para modificar el alias de una o la otra».
--
-- Hasta acá había uno solo para todo el bar (`pos_settings.transfer_alias` / `transfer_holder`). Ahora cada sucursal
-- puede tener el suyo (`branches.transfer_alias` / `transfer_holder`); vacío = el del bar. La cuenta (`pos_bill`, y con
-- ella el cobro por transferencia, la cuenta impresa y el mostrador) muestra el de la sucursal de la mesa.

-- Si una lectura larga tiene tomada la tabla, mejor fallar en 5 s y reintentar que frenar el salón esperando.
set local lock_timeout = '5s';

alter table public.branches
  add column transfer_alias text
    check (transfer_alias is null or char_length(btrim(transfer_alias)) between 1 and 60),
  add column transfer_holder text
    check (transfer_holder is null or char_length(btrim(transfer_holder)) between 1 and 80);
comment on column public.branches.transfer_alias is
  'El alias o CBU para transferencias de esta sucursal. Vacío = el del bar (pos_settings.transfer_alias).';
comment on column public.branches.transfer_holder is
  'A nombre de quién sale el alias de esta sucursal. Vacío = el del bar.';

create function pg_temp.alias_sucursal_patch(p_fn regprocedure, p_old text, p_new text)
returns void
language plpgsql
as $$
declare
  v_def text := pg_get_functiondef(p_fn);
  v_hits integer := (length(v_def) - length(replace(v_def, p_old, ''))) / length(p_old);
begin
  if v_hits <> 1 then
    raise exception 'alias_sucursal_patch: el fragmento aparece % veces en % (tenía que ser una)', v_hits, p_fn;
  end if;
  execute replace(v_def, p_old, p_new);
end;
$$;

-- El alias de la sucursal de la mesa; sin uno propio, el del bar. El titular va con su alias: el de la sucursal si ella
-- tiene alias (o el del bar si no le cargaron titular), y si no, el del bar.
select pg_temp.alias_sucursal_patch(
  'public.pos_bill(uuid)'::regprocedure,
  $old$      'transfer_alias', v_settings.transfer_alias,
      'transfer_holder', v_settings.transfer_holder$old$,
  $new$      'transfer_alias', coalesce(
        (select b.transfer_alias from public.branches b
          where b.id = v_session.branch_id and b.tenant_id = v_session.tenant_id),
        v_settings.transfer_alias),
      'transfer_holder', coalesce(
        (select b.transfer_holder from public.branches b
          where b.id = v_session.branch_id and b.tenant_id = v_session.tenant_id
            and b.transfer_alias is not null),
        v_settings.transfer_holder)$new$
);
