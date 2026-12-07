-- Solo para armar la base desde cero (el job de RLS de CI, `supabase start`): ahí todas las migraciones corren en una
-- misma sesión, y `20261205015952_sena_en_la_cuenta` deja creada la función temporal `pg_temp.sena_patch`, que
-- `20261205205408_sena_por_cobro` vuelve a crear con la misma firma. Desde el 05/12/2026 el job moría en «Start
-- Supabase» con «function "sena_patch" already exists with same argument types» y no corría ninguna prueba de `tests/rls`.
--
-- En producción no se aplica: cada `apply_migration` es su propia sesión y ahí no queda nada que borrar. Las dos de la
-- seña no se tocan (ya están aplicadas). De acá en más, cada migración con un ayudante temporal lo borra al final o usa
-- un nombre propio.

drop function if exists pg_temp.sena_patch(regprocedure, text, text);
