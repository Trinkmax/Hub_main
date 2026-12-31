# Tareas del equipo + Link público de la bio

> Dos cosas que antes vivían fuera del sistema: las tareas (en un grupo de
> WhatsApp y en la cabeza de una sola persona) y el link de la bio de Instagram
> (en un Biolink de terceros, con la marca de ellos abajo y editable sólo por
> quien tuviera esa contraseña suelta).

## Qué hay

| Ruta | Quién entra | Qué es |
|---|---|---|
| `/[slug]/tareas` | quien tiene el permiso `tasks` (los socios, Contenido, Reservista) | El tablero de tareas. |
| `/[slug]/enlaces` | quien tiene `publishing` | Editor del link de la bio, con vista previa en vivo. |
| `/l/[slug]` | **cualquiera, sin sesión** | La página pública que va en Instagram. |

**Tareas** tiene su propia entrada en el menú desde el 31/12/2026: dejó de ser solo de
marketing. **Marketing** abre en el link de Instagram y sigue con Páginas y Entradas en
pestañas (`components/shell/section-tabs-config.ts`). En ⌘K: `Tareas`, `Nueva tarea` y
`Link de Instagram`.

---

## 1. El tablero — `/[slug]/tareas`

Los socios armaron su tablero en Claude («Tablero Hub», diciembre de 2026) y Nacho pidió
tenerlo «así como lo ves en el sistema». La pantalla lo copia: mismos colores, mismas
columnas, mismas palabras. Reemplaza a la de noviembre, que era solo de marketing.

### Qué se ve

- **Grupos** (Cocina, Salón, Administración…), cada uno con su color en el riel, su barrita
  con el reparto de estados y su «+ Agregar tarea» (Enter y queda listo para la próxima; pegar
  una lista carga una por renglón). Se pliegan, se ordenan arrastrando la cabecera y cada uno
  elige sus columnas (··· › Columnas).
- **La fila**: tarea · mensajes · Responsable · Involucrados · **Estado** (la celda entera
  pintada) · columnas propias · Vencimiento · Notas · Adjuntos. Se agarra de cualquier parte
  para arrastrarla; cada celda abre su menú. Las columnas responden al ancho del tablero
  (container queries), no al de la ventana.
- **Columnas propias**: «Sucursal» (Cerro, Alta Córdoba, Ambas) es una. Son del tablero entero
  y cada grupo decide si la muestra.
- **Estados** (teclas 1 a 6 en el menú): Por hacer · En curso · Interrumpido · Listo · Backlog
  · Esperando feedback.
- **Listo ≠ Completados.** Una tarea lista queda en su grupo, apagada y con «Mover a
  completados». «Completados» va al final y junta las de todos los grupos; cada una sabe de
  dónde vino («Volver a Cocina») y cambiarle el estado la devuelve sola. Con más de diez,
  arranca plegado.
- **Modelo Kanban**: las mismas tareas por estado, para arrastrar de columna en columna.
- **Elegir varias** (··· › Seleccionar, y desde ahí se toca cada una): estado, fecha,
  responsable, mover, duplicar, completar y borrar de una. Arrastrar una se lleva todas.
- **Filtros**: Mis tareas (responsable o involucrado), Persona, Ocultar listas y el buscador
  (tarea y notas, sin tildes). Los de personas van en la dirección (`?persona=yo,<id>`).
- **Todo se deshace** desde el aviso de abajo: mover, cambiar, completar y borrar.

### La tarea abierta

Se abre con los mensajes de la fila o con `?tarea=<id>` («Copiar link»). En la compu va al
costado, con la tabla a la vista; en Kanban y en el celular trae también los datos.

- **Actualizaciones**: escribir, etiquetar con **@** (una persona, «Todos en la tarea» o «Todo
  el equipo»), pegar fotos en el medio del texto, adjuntar archivos y links, responder y poner
  «Me gusta». Cada uno edita o borra lo suyo; un socio borra cualquiera. Lo que se está
  escribiendo no se pierde al cerrar.
- **Adjuntos**: todo lo que se sumó, suelto o adentro de un mensaje. Fotos, PDF, Word, páginas
  HTML y videos se ven acá mismo; el resto se descarga. Hasta 50 MB por archivo.
  - Un HTML se muestra en un `<iframe sandbox>` sin permisos, y un Word se lee en el navegador
    (`lib/marketing/docx.ts`, sin librerías) y se arma con React: nada de lo que sube alguien
    corre con la sesión de otro.
- **La campanita** avisa a quien está en la tarea lo que hizo otro: lo etiquetaron, le
  respondieron, lo sumaron, cambió el estado, la fecha o una nota. Los escribe la base
  (disparadores), así que da igual si el cambio lo hizo la pantalla, Tex o Claude. Varios
  cambios seguidos de lo mismo son un solo aviso, y si vuelve a como estaba, ninguno. Duran 15
  días.

### Quién ve cada grupo

Un grupo es de **todo el equipo** o **solo de los socios** (candadito al lado del nombre;
··· › Nombre y quién lo ve). Hace falta porque el permiso de tareas también lo tienen la
encargada y las reservistas, y el tablero de los socios habla de sueldos y balances. Si hay
alguien que no es socio, un grupo nuevo nace «Solo los socios».

Lo que alguien no ve no existe para él en ninguna parte: ni la tarea, ni quién está, ni los
mensajes, ni los archivos del bucket, ni los avisos, ni una columna que muestran solo esos grupos.
Y no se lo puede asignar ni etiquetar ahí.

- **Pasar una tarea de los socios a un grupo de todos** la muestra entera, con sus mensajes y
  archivos: el aviso de abajo lo dice y se deshace. A quien ya estaba en ella le llega que se
  movió, no cómo se llamaba ni qué fecha tenía allá.
- **Lo borrado** lo ve solo quien lo puede traer de vuelta: un socio o quien lo borró.
- **«Ver como»** esconde esos grupos en la página: la sesión sigue siendo la del dueño que mira,
  así que ahí el recorte lo hace `asTeamSees` y no la base.

| | Socios | Contenido, Reservista |
|---|---|---|
| Ver los grupos del equipo y la rutina | ✓ | ✓ |
| Ver los grupos de los socios | ✓ | — |
| Crear, editar, asignar, comentar, adjuntar | ✓ | ✓ en lo que ven |
| Borrar una tarea | ✓ | la que creó |
| Borrar mensajes y archivos | ✓ | los suyos |
| Traer de vuelta lo borrado | ✓ | lo que borró uno mismo |
| Grupos, columnas y rutinas | ✓ | — |

Enforceado en el menú, el proxy, la página, las actions (permiso `tasks`; grupos, columnas y
rutinas, solo el dueño) y la base: `marketing_member_tenant_ids()`,
`marketing_manager_tenant_ids()` y **`marketing_visible_group_ids()`**, en políticas
restrictivas sobre las tareas y todo lo que cuelga de ellas. La contadora no ve nada.

### Cómo se guarda

- **Una sola puerta**: la RPC `marketing_apply_tasks(bar, cambios)`. Crear, cambiar una o
  cincuenta, moverlas, completarlas y borrarlas es la misma llamada: entra todo o nada, y
  «Deshacer» es otra llamada con lo de antes (`lib/marketing/patches.ts`).
- La pantalla **pinta primero** (`useOptimistic`) y si no se guardó vuelve atrás y lo dice.
- **Borrar es marcar** (`deleted_at`): por eso se deshace. Un grupo se lleva sus tareas y
  deshacerlo trae solo esas (`marketing_set_group_deleted`); un mensaje, sus respuestas y
  adjuntos (`marketing_set_update_deleted`).
- **Sobre lo borrado no se escribe**: ni una tarea en un grupo borrado, ni un mensaje en una
  tarea borrada, ni una respuesta a un mensaje borrado. Quedaría guardado donde nadie lo ve.
- Los disparadores fijan autor, bar, fechas, quién terminó y quién borró: por la API no se
  falsean. A un mensaje le cuelga archivos solo quien lo escribió.
- **En vivo** por Realtime (`use-live-board.ts`). A quien *deja* de ver algo la base no le avisa:
  por eso borrar o sacar una tarea «toca» su grupo, y borrar un mensaje toca su tarea. Lo único
  que espera (a volver a la pestaña, o al repaso de cada minuto y medio) es que un grupo entero
  pase a ser de los socios.
- Los archivos van **directo del navegador al bucket privado** `marketing-files` con la sesión
  de la persona: el servidor da la ruta (`prepareTaskUploads`), el navegador sube y el servidor
  registra. Si no se pudo registrar, el navegador borra lo que subió. Se ven con URLs firmadas.
- Cómo dejó la pantalla cada uno (tabla o Kanban, lo plegado) va en la cookie `hub_tareas`, así
  el servidor ya la dibuja así (`lib/marketing/prefs.ts`).

### Rutina de la semana

Lo que se repite **todas** las semanas: historias, reels, el mensaje al canal. No son tareas —
no tienen fecha ni responsable, tienen **cupo semanal** y se reinician solas cada lunes. Se
entra desde el pie del tablero (`?vista=rutina&semana=YYYY-MM-DD`; los viejos
`?seccion=organico` siguen andando). La arma el dueño; el resto tilda.

### Tex y Claude

`ver_tareas`, `preparar_tarea`, `preparar_estado_tarea`, `preparar_actualizacion_tarea`,
`ver_checklist_organico` y `preparar_tilde_rutina` (`lib/tex/tools/mensajeria/tareas.ts`), con
los mismos permisos: usan la sesión de la persona, así que tampoco ven un grupo que ella no ve.

El combo de personas sale del RPC **`get_marketing_team`** (cruza `memberships` con
`auth.users` y `reservation_managers` para el nombre real).

## 2. Link público de la bio — `/l/[slug]`

Una sola página, papel crema y tinta forest, con el logo del bar arriba y los
botones abajo. El botón *destacado* se pinta sólido (para el destino que el bar
quiere empujar esta semana); el resto va en contorno.

- **Se ve siempre en claro** (`force-light` + `viewport.themeColor` único): es la
  vitrina del bar, no tiene por qué cambiar de color según el modo oscuro del
  celular de quien mira.
- `title: { absolute: … }` para escapar del template global `%s · HUB`.
- Todos los `<a>` van con `target="_blank" rel="noopener noreferrer"`: son links
  de terceros cargados por el bar.
- Si la página está apagada (`public_link_pages.active = false`) o el slug no
  existe → 404 con su propio `not-found.tsx`.

### El editor — `/[slug]/enlaces`

Arriba, la URL pública lista para pegar en Instagram con botón de copiar y
*Ver página*. Abajo, dos columnas:

- **Izquierda**: encabezado (título, bajada, interruptor de publicada) y la lista
  de botones — reordenar con flechas, prender/apagar sin borrar, editar, eliminar.
- **Derecha**: la **vista previa** dentro de un marco de celular, sticky. Usa el
  **mismo componente** que la página real (`components/public-links/link-page-view.tsx`)
  — es lo único que garantiza que la previa no mienta. En modo previa los botones
  se ven pero no navegan.

Las URLs se normalizan al guardar: quien pega `wa.me/549351…` obtiene
`https://wa.me/549351…`. Pero si el texto **ya trae un esquema**, no se toca —
prefijarle `https://` a un `javascript:alert(1)` lo convertiría en una URL
formalmente válida y el filtro lo dejaría pasar (`tests/lib/public-links-schemas.test.ts`).

---

## Datos

```
marketing_task_groups      id, tenant_id, name, color, position, columns (qué columnas muestra),
                           visibility (team | owners), deleted_at/by
marketing_task_fields      id, tenant_id, name, options [{id, label, color}], position, deleted_at/by
                           ← las columnas propias («Sucursal»)
marketing_tasks            id, tenant_id, group_id, title, status, due_date, notes, position,
                           fields {columna: opción}, archived_at (Completados), deleted_at/by,
                           created_by, completed_at, completed_by
                           (+ las columnas del tablero de septiembre, sin uso hasta la migración de
                           limpieza: category, kind, specifications, file_url, responsible_user_id,
                           involved_user_id, ideal_date, defined_date)
marketing_task_people      task_id, user_id, role (responsible | involved)
marketing_task_updates     task_id, author_id, body, rich (texto, etiquetas y fotos en orden),
                           parent_id (respuesta), edited_at, deleted_at/by
marketing_task_update_likes  id, update_id, user_id (unique)
marketing_task_files       task_id, update_id?, kind (file | link), storage_path | url,
                           file_name, mime_type, size_bytes, deleted_at   ← bucket marketing-files
marketing_task_notices     user_id, actor_id, task_id, update_id?, kind, old_value, new_value,
                           excerpt, read_at                               ← la campanita
marketing_routines         id, tenant_id, title, description, slots, position, active
                           unique (id, tenant_id)  ← habilita la FK compuesta de abajo
marketing_routine_checks   id, tenant_id, routine_id, week_start, slot, completed_by
                           unique (routine_id, week_start, slot)
                           FK (routine_id, tenant_id) → marketing_routines (id, tenant_id)

public_link_pages          tenant_id (PK), headline, bio, active
public_links               id, tenant_id, label, description, url, icon,
                           highlight, position, active
```

Enum `marketing_task_status`: todo · in_progress · blocked · done · backlog ·
waiting_feedback. Claves en inglés como el resto del schema; los labels en
español viven en `lib/marketing/constants.ts`. Todas las hijas cuelgan de la
tarea con FK compuesta `(task_id, tenant_id)` (nada cruza de bar) y la tarea del
grupo con `(group_id, tenant_id)`.

**RLS**: ver «Quién ve cada grupo». `revoke all … from anon` en todas. Las tablas del tablero
están en la publicación `supabase_realtime`. Las RPC son `security invoker`: manda la RLS (salvo
`marketing_set_update_deleted`, que también marca archivos y decide adentro quién puede).
`marketing_reorder_tasks` quedó sin uso (la usaba el tablero de noviembre).

**La página pública no lee con `anon`**: la sirve un Server Component con
`createServiceClient()` filtrando por `tenant_id`, igual que `/carta`.
`public.tenants` tampoco es legible por `anon` y abrirlo sólo para esto
expondría `feature_flags`, teléfonos de feedback y config de puntos.

Migraciones: `20260903213046_marketing_tasks_board.sql`,
`20260903213113_public_links_bio_page.sql`, y el tablero estilo Monday:
`20261115225856_marketing_task_status_v2.sql` (los dos estados nuevos, sola
porque un valor de enum no se usa en la misma transacción) y
`20261115230118_marketing_tasks_board_v2.sql` («expandir ahora, limpiar
después»: agrega todo y conserva las columnas viejas para que el código anterior
siguiera andando entre la migración y el deploy). El tablero de los socios es
`…_tablero_de_tareas.sql`, con el mismo criterio: solo suma, y la pantalla de noviembre
sigue andando hasta que sale la nueva. `…_tablero_de_tareas_candados.sql` cierra lo que encontró
la revisión de permisos (lo borrado, los avisos, las columnas).

---

## Ruta pública nueva: los tres lugares

Agregar `/l/` no fue una edición sino tres, y saltearse cualquiera rompe algo
distinto:

1. `PUBLIC_PREFIXES` en `lib/supabase/middleware.ts` — si no, el proxy exige
   sesión y manda a `/login`.
2. `RESERVED_SLUGS` en `lib/tenant/types.ts` — si no, un usuario logueado que
   entre a `/l/hub` cae en el ruteo por rol tratando `l` como slug de un bar.
3. El test `tests/lib/middleware-public-paths.test.ts`, que es el candado.

---

## Archivos

```
app/(manager)/[tenantSlug]/tareas/       page + loading + error + _components/
  board.tsx                 el tablero: estado optimista, filtros, dirección, lo que flota
  board.css                 todo el aspecto, bajo `.tablero` (claro, oscuro y por ancho)
  board-context.tsx         lo que comparten las piezas: gente, grupos, columnas, órdenes
  commands.ts               cada cambio, con lo que pinta, lo que guarda y cómo se deshace
  guard.ts                  llamar a una action sin que un corte de red rompa la pantalla
  board-header.tsx group-section.tsx task-row.tsx kanban.tsx selection-bar.tsx
  board-menu.tsx board-dialogs.tsx floating.tsx     menús y ventanas
  use-board-drag.ts         arrastrar tareas y grupos, con mouse y con el dedo
  use-live-board.ts         en vivo
  task-panel.tsx messages.tsx composer.tsx editor-dom.ts draft.ts
  attachments.tsx viewer.tsx upload.ts file-icon.tsx use-task-detail.ts
  bell.tsx use-toast.tsx avatar.tsx
  routine-screen.tsx organic-checklist.tsx routine-dialog.tsx
app/(manager)/[tenantSlug]/enlaces/      page + loading + _components/
  _components/links-manager.tsx          encabezado, lista, previa
  _components/link-dialog.tsx            alta/edición/borrado de botones
app/l/[tenantSlug]/                      page + not-found (pública)
components/public-links/link-page-view.tsx   ← compartido página real ↔ previa
components/ui/copy-button.tsx            (extraído: había 4 copias ad-hoc)
lib/marketing/                           sin React y con pruebas, salvo queries y actions
  board.ts patches.ts                    qué se ve y en qué orden; cambiar y deshacer
  rich.ts notices.ts                     mensajes con etiquetas; la campanita
  files.ts docx.ts prefs.ts week.ts constants.ts schemas.ts queries.ts actions.ts
lib/public-links/{schemas,queries,actions}.ts
tests/lib/marketing-{board,patches,messages,docx,files,prefs,schemas,week}.test.ts
tests/lib/public-links-schemas.test.ts
tests/rls/marketing-board.test.ts        quién ve qué, avisos, papelera, lo que no se puede
```
