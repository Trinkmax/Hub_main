# Editor visual de plano de mesas (floor plan) — guía técnica v3

> **Rediseño v3 (2026-06-08) — calidad SevenRooms.** Sobre la base v2
> (`react-zoom-pan-pinch` + pointer drag), v3 suma: **sillas dibujadas** alrededor
> de cada mesa (derivadas de `capacity`), **rotación** viva, **formas** reales
> (redonda/óvalo/cuadrada/rect/banquette), **vocabulario** de decoración
> (puerta/texto/escenario + barra en L con banquetas), **edición sin fricción**
> (guías de alineación + snap-a-objeto, multi-selección + group-drag, teclado,
> **deshacer/rehacer**, encajar-a-contenido, barra contextual flotante),
> **velocidad de armado** (duplicar, crear N mesas en grilla, impresión masiva de
> QR por área), y operación en vivo (**cambio de mesa cross-área**, tap-a-sentar).

Ruta: `/{tenantSlug}/local/mesas` (solo `owner`). Se entra desde Configuración › Salón › Plano del salón.

> **Servicio de mesa anterior retirado (2026-11-18).** Lo que sigue de esta guía describe también
> piezas que ya no existen; valen estas correcciones:
> - **Acceso:** el plano abre solo con `pos` (o superadmin). Los interruptores `floor_plan`,
>   `table_service`, `kitchen`, `table_qr` y `auto_accept` se borraron de `lib/platform/features.ts`,
>   y `getEffectiveFeatures` ya no agrega nada.
> - **Pantalla del staff:** `/salon/mesas` (y `/salon/cocina`, `/salon/mi-turno`) no existen más. El
>   salón del staff es el del punto de venta: `/salon/mapa`, `/salon/mesa`, `/salon/caja`.
> - **«En vivo»:** siempre sale de las comandas del punto de venta (`use-live-model.ts` con
>   `usePosPoke`). `live-floor.tsx`, `live-table-card.tsx`, `pan-zoom-stage.tsx` y
>   `move-table-sheet.tsx` se borraron.
> - **QR de mesa:** se retiraron (impresión `/print/qr`, `/print/qrs` y `lib/tables/qr-pdf.ts`). Un QR
>   de mesa viejo que siga pegado (`/m/<token>`) redirige a la carta del bar.
> - **`lib/tables/actions.ts`** quedó solo con `updateTable`.

> **Editor por sucursal (2026-11-13).** Con el punto de venta (`docs/features/pos.md`) el plano pasó a ser de
> cada sucursal y el editor se rehízo sobre la misma base:
> - **Sucursal:** pastillas arriba; la elección viaja en `?sucursal=<slug>` (`lib/floor-plan/branches.ts`,
>   `planHref`). Sectores, mesas, bandeja y lista son de esa sucursal. Crear un sector manda `branch_id`; el
>   nombre es único por sucursal.
> - **Acceso:** abre con `floor_plan` o con `pos` (`lib/floor-plan/access.ts`); además `pos` trae `floor_plan`
>   en los menús (`getEffectiveFeatures`).
> - **Vistas:** plano, plano y maqueta, maqueta. La maqueta es la del salón (`components/pos/floor/floor-model`),
>   se alimenta del estado en memoria y sigue el arrastre; al lado del plano no gira (`turn="never"`).
> - **Modos:** editar, en vivo (siempre la maqueta con estados reales: con `pos` salen de sus comandas; sin
>   `pos`, del servicio de mesa de siempre, ver «En vivo, igual en cualquier bar») y lista.
> - **Edición:** quitar no pide confirmación, se deshace; bandeja optimista; teclado completo (flechas, Shift,
>   Alt, R, Ctrl+Z, Ctrl+D, Supr, Enter).
> - El asistente no se para encima del editor (`data-tex-away="always"`).
> - Archivos nuevos en `_components/`: `editor-stage`, `editor-toolbar`, `sector-tabs`, `maqueta-pane`,
>   `side-panel`, `live-pane`, `use-live-model`, `glyphs`, `shortcut-list`, `papel.ts`,
>   `floor-editor.css`. En `lib/floor-plan/`: `access`, `branches`, `model`, `live-geometry`, `live-model`,
>   `arrange`. (`legacy-live` y `contextual-toolbar` se retiraron el 13/11/2026.)
> - Pendiente: los QR de mesa siguen detrás de `table_qr` (falta decidir si `pos` los trae); reordenar
>   sectores no se probó en el navegador; `lib/tables/actions.ts › createTable` no pasa sucursal y no se usa.

---

## v3 — qué cambió respecto a v2

### Modelo de datos (migraciones aditivas, idempotentes)
- `20260609000100_floor_plan_v2_enums.sql`: `floor_element_kind` += `door, text, stage, booth`;
  `floor_element_shape` += `banquette`.
- `20260609000200_floor_plan_v2_geometry.sql`: columna `corner_radius int` (0..200);
  CHECK `rotation` 0..359; publica `floor_plan_elements`/`floor_plan_areas` en `supabase_realtime`.
- `rotation` (existía, muerta en v2) ahora se **persiste** end-to-end (schema → `saveGeometryAction`
  → `getFloorPlan`/`getLiveFloor`). Tipos regenerados en `types/database.ts`.

### Render (sillas + formas)
- `lib/floor-plan/chairs.ts` — `computeChairs(shape, kind, w, h, capacity)` PURO + testeado
  (`tests/lib/floor-plan-chairs.test.ts`): reparte sillas por forma (círculo equiespaciado;
  rect por densidad de lados — 4-top 1/1/1/1, 8-top 3/3/1/1; banquette un solo lado);
  `computeBarStools` para la barra. Máx 12 sillas dibujadas.
- `components/floor-plan/table-glyph.tsx` (compartido editor + vivo + salón): `ChairsSvg`
  (SVG `overflow:visible`, fill por `--fp-seat`), `bodyRadius`, `decorSurfaceStyle/Class`,
  `DecorContent` (íconos puerta/escenario, texto sin caja).
- Tokens nuevos en `globals.css`: `--seat`/`--seat-border` (light+dark), clases `.fp-chair`/
  `.fp-stool`/`.fp-canvas` (grilla token-driven que arregla el dark + viñeta, en UNA regla).

### Edición sin fricción (`floor-plan-editor.tsx`)
- `lib/floor-plan/snap.ts` — `computeSnap` (guías de alineación + snap-a-objeto, testeado) +
  `alignBoxes`.
- Multi-selección (shift/cmd-click) + **group-drag** (los pares siguen vía `registerNode` +
  `onMoveLive`); teclado (flechas = 1px, Shift+flechas = grilla; Supr; Esc; `[`/`]` orden;
  `r` rotar 90°; **⌘Z/⌘⇧Z deshacer/rehacer** de geometría vía transacciones `runOp`);
  encajar-a-contenido (`fitTargetId` → `zoomToElement`); barra contextual flotante
  (`contextual-toolbar.tsx`); handle de rotación (`rotate-handle.tsx`).

### Velocidad de armado
- `duplicateElementAction` (⌘D / barra) — clona mesa (mintea PT+QR nuevo) o decoración.
- `bulkCreateTablesAction` + `bulk-create-dialog.tsx` — crea N mesas en grilla, auto-numeradas,
  cada una con su QR; agranda el área si no entran.
- **Impresión masiva de QR**: `/print/qrs/[areaId]` (owner-gated) + botón "Imprimir QRs" por área.

### Operación en vivo
- **Cambio de mesa (cross-área)**: `getMoveTargets` + `loadMoveTargetsAction` + `move-table-sheet.tsx`
  (compartido) sobre el RPC existente `move_session`. Wireado en el detalle de sesión del salón
  (dropdown "Mover de mesa") y en la vista En vivo del dueño.
- **Tap-a-sentar**: tocar una mesa libre en el plano del salón abre el flujo de activación.
- `LiveTableCard` memoizado (comparador por campos) — el live floor reemplaza `data` entero por refresh.

---

## Qué cambió respecto a v1

| Área | v1 | v2 |
|---|---|---|
| Ruta del editor | `/configuracion/mesas` | `/local/mesas` |
| Sidebar | "Configuración → Local" | Tab **"Local"** propia |
| Librería de canvas | dnd-kit v6 + modifiers custom | **react-zoom-pan-pinch v3.7** + pointer events |
| Colocar elementos | Clic en paleta → diálogo al centro | **Arrastrar** desde la paleta al lugar |
| Pan/zoom | Pan CSS transform + botones de zoom | `TransformWrapper` nativo (scroll, pinch, `+/-/fit`) |
| Drag a escala ≠ 1 | Bug: delta no dividido → drift | Correcto: `delta / scale` antes de snap |
| `a11y.ts` | Announcements dnd-kit es-AR | Retirado del plano (dnd-kit sigue en menu/flows/eventos). Lista accesible sigue canónica |
| Vista en vivo | No existía | **Live floor** + Realtime (dueño toggle + staff `/salon`) |
| Realtime | — | Migración publica 4 tablas; Supabase Realtime efectivo |

---

## TL;DR

| Capa | Qué hay | Dónde |
|---|---|---|
| DB | 2 tablas (`floor_plan_areas`, `floor_plan_elements`) + enums + triggers + RLS + seed HUB | `supabase/migrations/20260605000100_floor_plan_editor.sql` |
| DB | RPCs `fp_*` SECURITY DEFINER | `supabase/migrations/20260605000200_floor_plan_rpcs.sql` |
| DB | Publicación Realtime para `table_sessions`, `tickets`, `ticket_items`, `table_session_events` | `supabase/migrations/20260606000100_realtime_salon_publication.sql` |
| Tipos | tablas + enums `floor_element_kind` / `floor_element_shape` | `types/database.ts` |
| Lógica pura | grid/snap/clamp + `stagePointFromClient` + `freeDragPosition`/`commitDragPosition` (drag) | `lib/floor-plan/grid.ts` |
| Lógica servidor | `getFloorPlan` + `getLiveFloor` + `listFloorAreas` | `lib/floor-plan/queries.ts` |
| Server Actions | owner-only (`lib/floor-plan/actions.ts`) + live refetch (`lib/floor-plan/live-actions.ts`) | |
| Navegación | NavGroup "Local" + rutas movidas de `/configuracion` | `components/shell/nav-config.ts`, `app/(manager)/[tenantSlug]/local/` |
| UI editor | `pan-zoom-stage`, `floor-canvas`, `floor-element`, `resize-handles`, `element-palette`, `floor-plan-editor` | `app/(manager)/[tenantSlug]/local/mesas/_components/` |
| UI live | `live-floor`, `live-table-card` (compartidos dueño + staff) | |
| Tests | unit (grid + drag-commit math) + RLS (isolation + area scope + session join) | `tests/lib/floor-plan-grid.test.ts`, `tests/rls/floor-plan-live.test.ts` |

---

## Modelo de datos

Sin cambios respecto a v1. Ver sección "Modelo de datos" del README anterior para el
detalle completo de `floor_plan_areas` y `floor_plan_elements`.

### Migración de Realtime (`20260606000100_realtime_salon_publication.sql`)

Agrega idempotentemente cuatro tablas a la publicación `supabase_realtime`:

```sql
do $$
begin
  begin alter publication supabase_realtime add table public.table_sessions;       exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.tickets;              exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.ticket_items;         exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.table_session_events; exception when duplicate_object then null; end;
end $$;
```

RLS no cambia (realtime respeta las políticas SELECT existentes; solo `authenticated`
recibe). `db:types` no es necesario (sin cambio de schema).

**Por qué:** antes de esta migración, las suscripciones realtime a esas tablas en
`salon-view.tsx` y en `live-floor.tsx` nunca disparaban eventos; la UI se apoyaba solo
en el safety-net de 30 s. La migración hace efectivo el push en tiempo real.

---

## Navegación — tab "Local"

El sidebar del dueño tiene ahora un `NavGroup` "Local" independiente (antes las tres
páginas eran sub-secciones de "Configuración"):

| Ítem | Ruta | Icono |
|---|---|---|
| Plano | `/{slug}/local/mesas` | `LayoutGrid` |
| Captura QRs | `/{slug}/local/captura` | `QrCode` |
| Auto-aceptación | `/{slug}/local/auto-aceptacion` | `Zap` |

La sección "Local" fue eliminada de `configuracion/_components/settings-nav.tsx` y de
`configuracion/page.tsx`.

---

## La caja también edita el plano, desde el salón (28/11/2026)

Nacho, después de la primera noche con el salón completo: «Mapa editable para el cajero» y, antes de abrir
esa noche, «que sea todo editable». Eligió que los cajeros editen YA, guardando al instante como el dueño
(el modo «Editar → Confirmar» con borrador queda para después: `BACKLOG.md`).

- **Quién:** permiso `floor_plan` (de fábrica, dueño y encargado; `features/roles-y-permisos.md`). Lo usan las acciones del editor
  (`lib/floor-plan/actions.ts`, `live-actions.ts`) y el mapa (`canEditPlan`). La base lo espeja: migración
  `20261128234046_plano_editable_caja` (políticas `fpa_*`, `fpe_*`, `pt_*` y las funciones `fp_create_table`,
  `fp_delete_area`, `fp_delete_table`, `fp_merge_tables`, `fp_set_table_active`).
- **Dónde:** `/[bar]/salon/plano` (la caja no entra al panel). Es el mismo `FloorPlanEditor` que el panel, a
  pantalla completa (ruta `BARE` del salón: sin barra de arriba ni pestañas) con una barra fina «Volver al
  salón · Editando el plano». Elegir otra sucursal se queda en el salón (`branchHref`), y solo muestra las
  sucursales de la persona.
- **Entrada:** «Editar plano» en la barra del mapa (dueño y caja, en la compu y en tablets; en el celular no se
  muestra: la barra ya va justa y un plano no se edita en un teléfono). «Cambiar los tiempos» de la leyenda
  sigue siendo solo del dueño (lleva al panel).

**El plano del Cerro volvió al de 102 mesas el 28/11 a las 20:25** (con el «sí» de Nacho), con números fijos
por sector: Entrada 1–8, Salón 10–27, Barra 30–48, Patio 50–73, Lateral 80–86, Terraza 90–102, Bajo terraza
110–117, Cava 120–124 (312 lugares). Las 22 mesas con nombre de la inauguración quedaron apagadas. Se hizo con
el respaldo del 27/11 más un candado (huella md5 de piezas, números y lugares) que se deshace solo si algo no
coincide; el primer intento frenó (la base no deja poner la pieza de una mesa apagada) y no cambió nada.

## Plantillas del plano (29/11/2026)

Nacho: «en el salón, cuando editan, que puedan guardar plantillas de disposición de sectores y del bar
completo (todos los sectores juntos en una general del bar)». En el editor (panel y salón), «Plantillas» en la
fila de arriba:

- **Guardar lo que ves:** «Este sector» o «Todo el local». Se guarda una foto: sectores (tamaño y desde qué
  número arrancan), mesas (número, lugares, forma, lugar) y la decoración (`fp_save_template`; «Guardar lo de
  ahora acá» pisa una que ya existe).
- **Usar:** pide confirmar y deja el sector o el local como en la foto (`fp_apply_template`, todo o nada). Las
  mesas con una cuenta abierta no se tocan (quedan donde están y el aviso dice cuáles); las que la foto no
  tiene se apagan; una que ya no existe se vuelve a crear (con QR nuevo).
- **Siempre se puede volver:** antes de usar una plantilla la base guarda sola cómo estaba («Antes de «X»»,
  `kind = 'auto'`, las 10 últimas por sucursal). El aviso trae «Deshacer» y el panel las lista en «Para volver
  atrás».
- **Quién:** dueño y caja (lo mismo que editar el plano; Nacho eligió que los mozos no). Tabla
  `floor_plan_templates` (solo lectura por RLS; se escribe por las funciones `fp_*_template`), migración
  `20261129200315_plano_plantillas`. Pruebas: `tests/lib/floor-plan-templates.test.ts` y
  `tests/rls/floor-plan-templates.test.ts`.

## Editor (modo Editar)

### El encuadre: el dibujo manda (13/11/2026)

Pedido de Nacho al verlo en una notebook (ventana de 1190 × 660): «hay muchísimos márgenes y está todo
super comprimido, es incómodo». Tenía razón: antes de llegar al plano había tres franjas (título, solapas y
barra de herramientas), el editor era un cuadro con margen y sombra adentro de la página, y «plano y
maqueta» partía la pantalla en dos. El plano quedaba en un recuadro de 470 × 340. Ahora:

- **El editor es la página.** Va de borde a borde y mide justo lo que queda debajo de la barra del panel
  (`calc(100dvh - 3.5rem)`): no hay que bajar con la página para ver el final del plano.
- **Una sola barra fina** (`fpe-bar`): sucursal, solapas de sector (con «+» y los ajustes del sector) y
  «Editar · En vivo · Lista». El título quedó solo para lectores de pantalla.
- **Las herramientas flotan sobre el tablero** (`fpe-board`): agregar y deshacer arriba a la izquierda, cómo
  mirar arriba a la derecha, la paleta en una tira al costado, el zoom abajo a la izquierda y lo que se
  puede hacer con lo elegido abajo a la derecha. El piso se encaja en lo que queda libre
  (`fitTransform` con `inset`, `FLOAT_INSET` en el editor), así nada arranca tapado.
- **«Los dos» (plano y maqueta) recién desde 1180 px de editor** (`SPLIT_MIN_WIDTH`): la maqueta va arriba
  de la ficha, en la columna de la derecha. Con menos ancho se mira de a uno (la opción ni se ofrece).
- **Celular (menos de 860 px):** nada flota. Las herramientas vuelven a ser filas y la página scrollea.

Con la misma ventana, el plano pasó a 620 × 480. La ficha de la derecha mide 17,5 rem.

Trampa que apareció al hacerlo: `.fpe button { font: inherit }` le ganaba por especificidad a cada clase
(`.fpe-btn`, `.fpe-tab`, `.fpe-tool`) y les borraba el tamaño y el grosor. Va con `:where()`.

### Segunda vuelta: nada le saca lugar al dibujo (13/11/2026)

El mismo día Nacho pidió ir más lejos: «interfaz más limpia», «unir mesas arrastrando», «acá en vivo
cambia al mapa común» y, sobre todo, «no quiero que te aferres a lo que yo hice». Lo que cambió respecto
del encuadre de arriba (que queda como historia):

- **Se fue la columna de la derecha.** Casi siempre mostraba texto de ayuda y le sacaba un tercio al plano.
  Ahora el tablero ocupa todo y va **a sangre** (`.fpe-body[data-bleed]`: sin margen, sin esquinas).
- **La ficha de lo elegido flota** (`.fpe-inspector`, 18 rem). Aparece solo con algo elegido y del lado
  donde no lo tapa: el editor mide lo elegido y la cambia de lado **solo cuando lo taparía**
  (`inspectorSide`, `INSPECTOR_REACH`), así no salta con cada toque. Mientras se arrastra algo se
  transparenta y no ataja el puntero (`.fpe-board[data-dragging]`): se puede soltar debajo de ella.
- **La ficha es corta.** Arriba, lo de siempre: número, lugares, forma y tres o cuatro teclas (girar,
  duplicar, imprimir QR, quitar). Lo de vez en cuando (juntar eligiendo de una lista, dividir, al frente o
  al fondo, cambiar el QR, desactivar) espera plegado en «Más opciones». Entra entera en 607 px de alto.
- **La paleta tiene la mesa arriba** (`fpe-tool-main`, en tinta) y «Varias» al lado; abajo, lo construido.
  Ya no hay un botón «Agregar mesa» aparte.
- **Una fila fina arriba** (`.fpe-top`): a la izquierda deshacer, «12 mesas · 46 lugares» y, si hay,
  «3 sin ubicar» (abre la bandeja en una ventanita); a la derecha el zoom (el porcentaje, además, encaja:
  un toque el piso entero, otro las mesas), cómo mirar, los QR y los atajos. `EditorStage` ya no dibuja su
  barra de zoom: expone `StageApi` (`apiRef`) y escribe el porcentaje donde le digan (`zoomLabelRef`).
- **«Los dos»** pone la maqueta al lado del plano (`.fpe-pane-side`), no arriba de una ficha.
- Se fue la barra de «lo elegido» de abajo a la derecha (`contextual-toolbar.tsx`): repetía la ficha.

En la ventana de 1190 × 660 el plano pasó de 620 × 480 a **930 × 555** (todo el ancho del editor).

### Acomodar solo (`lib/floor-plan/arrange.ts`, puro y testeado)

Tres decisiones que antes había que corregir a mano:

- **Una mesa nueva sigue la fila de la última** (`rowContinuation`): a la derecha de la de más abajo y más
  a la derecha, alineada con ella y con la separación que ya traía esa fila; si no entra, empieza otra
  fila debajo. Tocar «Mesa» cinco veces deja cinco mesas en fila. Solo si ese lugar está a la vista: con
  el plano acercado en otra parte, va al centro de lo que se mira.
- **Nada cae encima de otra cosa** (`findFreeSpot`): desde el lugar preferido da vueltas cada vez más
  lejos hasta encontrar uno libre, dejando aire para las sillas (`SEAT_GAP`). Antes «Agregar mesa» y
  «Ubicar» apilaban todo en el centro del sector.
- **El hueco aparece al toque** (`pendingSpots` en el editor): mientras el servidor crea la pieza se dibuja
  su contorno con el número que va a llevar. Sirve además para que dos toques seguidos no repitan ni el
  lugar ni el número (los dos se calculaban con lo que ya había llegado del servidor).

### Juntar dos mesas arrastrando

Arrastrar una mesa hasta dejar su centro adentro de otra es el gesto de juntarlas (`mergeTargetAt`; no
vale con un grupo elegido). En el aire, la que recibe se marca en verde y la que se arrastra dice «Soltá
para juntarlas» (clases `is-merge-target` / `is-merging`, puestas a mano en el nodo: nada pasa por React
mientras dura el gesto). Al soltar **se pregunta** (desactiva una mesa: no es un paso de «deshacer»), y
mientras tanto la mesa queda apoyada donde se soltó (su nodo conserva el corrimiento); con «Dejarlas
separadas» vuelve a su lugar.

Con el sí: `fp_merge_tables` (queda la mesa sobre la que se soltó, con su número; la otra sale del plano y
se desactiva) y después el editor agranda la que queda con `mergedTable` (suma los lugares, hasta 50, y la
alarga por su lado largo sin moverla de su centro; una redonda crece en superficie) y guarda los lugares
con `updateTable`. La lista de «Juntar con…» sigue en «Más opciones», para quien usa teclado.

En el **mapa del salón** el gesto es el mismo con mesas abiertas: se levanta una manteniéndola apretada
y, soltada sobre otra ocupada, pregunta si juntar las cuentas (`FloorModel` › `move.joins`,
`floor-live.tsx` › `joinTargets`; antes solo se podía tocándola).

### En vivo, igual en cualquier bar

«En vivo» es siempre `LivePane`: la maqueta del salón, a sangre, con lo que pasa ahora en una fila que
flota arriba. Antes, un bar sin `pos` veía ahí otro plano (el de `live-floor.tsx`, plano y con tarjetas).

- La foto llega siempre con la forma de `FloorSnapshot` (`refreshLiveModelAction`): con `pos` es
  `pos_floor_snapshot`; sin `pos` la arma `getLegacyFloorSnapshot` con las mesas abiertas del servicio de
  mesa de siempre, convertidas una por una con `legacyFloorSession` (testeado en
  `floor-plan-live-model.test.ts`).
- Ese servicio sabe menos de cada mesa (si hay algo en cocina, si hay algo listo, si pidieron la cuenta):
  alcanza para el estado, y lo que no registra **no se inventa**: esos estados van sin reloj y una mesa
  esperando comida no figura como demorada.
- Los avisos: con `pos`, el canal de la sucursal (`usePosPoke`); sin `pos`, los cambios de
  `table_sessions` y `tickets` del bar (`subscribeChanges`, canal `plan-live-<bar>`). Lo decide
  `useLiveModel` según `posEnabled`.
- Sin `pos`, la ficha de una mesa abierta ofrece «Cambiar de mesa» (`MoveTableSheet`): era lo único que el
  dueño hacía desde la vista anterior. Con `pos` eso se hace en el salón.

`live-floor.tsx` y sus piezas siguen existiendo: las usa el salón de siempre (`/salon/mesas`, pestaña
«Plano»).

### Canvas con `react-zoom-pan-pinch` v3.7

```tsx
<TransformWrapper
  ref={transformRef}
  initialScale={1}
  centerOnInit
  minScale={0.25}
  maxScale={4}
  limitToBounds={false}
  panning={{ excluded: ['floor-element'], velocityDisabled: true }}
  wheel={{ step: 0.2 }}
  pinch={{ step: 5 }}
>
  <TransformComponent wrapperStyle={{ width: '100%', height: '100%' }}>
    {/* Stage div position:relative, tamaño = área lógica, grilla CSS */}
    {/* Hijos: divs position:absolute en coords lógicas, className="floor-element" */}
  </TransformComponent>
</TransformWrapper>
```

- **Pan**: arrastrar el fondo (excluye `.floor-element`).
- **Zoom**: scroll/pinch + botones `+` / `−` / fit via `transformRef.current`.
- **`limitToBounds={false}`**: permite panear más allá de los bordes del área.

### Drag de elementos (pointer events, sin dnd-kit) — revisión v2.1 (2026-06-07)

> **Por qué cambió:** la v2 snapeaba a la grilla en **cada** `pointermove` y pintaba la
> posición desde `element.x/y` vía `setElements` por frame. Eso producía: movimiento "a
> saltos" de 20px, **zona muerta a zoom alto** (a `scale=4` una celda son 80px de
> pantalla, arrastres <40px resolvían a no-op → "no se mueve"), y jank por re-render
> O(n) de todos los elementos. Además `touch-action:'none'` estaba sólo en el wrapper y
> no en el `<button>` → en tablet el gesto se cortaba (`pointercancel`). La v2.1 adopta
> el patrón de tldraw/Excalidraw (el mismo que ya usaba el resize en este repo):
> **mover imperativamente durante el gesto, commitear una sola vez al soltar.**

Cada `floor-element` usa `onPointerDown` → `setPointerCapture` + `e.stopPropagation()`
+ congela el `scale` del stage en ese instante con **`readStageTransform(transformRef)`**.

> **Gotcha de react-zoom-pan-pinch (v2.1):** el ref que entrega `<TransformWrapper ref>`
> es `getControls(instance)` → `{ instance, zoomIn, … }`, que **NO tiene `.state`** (eso vive
> en `getContext`/render-prop). El tipo `ReactZoomPanPinchRef` declara `.state`, así que
> TypeScript no avisa, pero en runtime `ref.current.state` es `undefined` y leer
> `ref.current.state.scale` **lanza** "Cannot read properties of undefined (reading 'scale')"
> → el `onPointerDown` explotaba y el drag quedaba **congelado**. El estado vivo está en
> `instance.transformState`. El helper puro `lib/floor-plan/stage-transform.ts`
> (`readStageTransform`, testeado) centraliza el acceso correcto; lo usan el drag, el
> resize y el drop-from-palette.

- **`onPointerMove`**: calcula la posición **libre** (sin snap) con `freeDragPosition`
  (`origX + dxPantalla/scale`, sólo `clampToArea`) y la pinta **imperativamente** con
  `wrapperRef.style.transform = translate3d(freeX-origX, freeY-origY, 0)`, batcheada en
  un `requestAnimationFrame` deduplicado. **No toca el estado de React** → seguimiento
  1:1 a cualquier zoom, capa GPU, 0 re-render por frame.
- **`onPointerUp`/`onPointerCancel`**: calcula la posición final con `commitDragPosition`
  (`snap = !e.altKey` → **Alt** mueve libre sin snap), fija ese transform y llama
  `onMove(id, x, y)` **una sola vez** → `commitGeometry` + encola en `use-geometry-queue`
  (debounce 600ms, ahora 1 enqueue por gesto, no por pixel).
- **Sin parpadeo al soltar**: un `useLayoutEffect([element.x, element.y])` zera el
  `transform` **después** de que React aplica el nuevo `left/top` (mismo commit, antes
  del paint) → la mesa "cae" en su lugar.
- **Touch**: `touch-none` está también en el `<button>` (no se hereda del wrapper).
- **Guard anti-reseed**: `FloorElement` avisa `onDragStart`/`onDragEnd`; el editor pone
  `draggingRef` y el `useEffect([initialSig])` no pisa el estado optimista mid-gesto.
- **`React.memo`**: `FloorElement` está memoizado (comparador por geometría + selección
  + identidad de handlers) → seleccionar/cambiar de área no re-renderiza los N elementos.

`freeDragPosition` y `commitDragPosition` son **puras** y testeadas (a scale 0.25/1/4)
en `tests/lib/floor-plan-grid.test.ts`. La división por `scale` sigue siendo la
corrección del bug de v1 (a `scale=2` el drift era el doble del movimiento visual).

### `stagePointFromClient` (en `lib/floor-plan/grid.ts`)

Convierte un punto de pantalla (`clientX`/`clientY`) a coords lógicas del stage:

```ts
export function stagePointFromClient(
  clientX: number, clientY: number,
  rect: { left: number; top: number },
  scale: number, posX: number, posY: number,
): { x: number; y: number } {
  return {
    x: (clientX - rect.left - posX) / scale,
    y: (clientY - rect.top - posY) / scale,
  }
}
```

Donde `rect = wrapper.getBoundingClientRect()` y `{ scale, positionX, positionY } = readStageTransform(transformRef)`
(ver el gotcha del ref más arriba — NO `transformRef.current.state`).
Se usa tanto para el drop-from-palette como para la conversión inicial del drag.

### Colocar desde la paleta (drag-from-palette) — pointer events (v2.1)

> **Por qué cambió:** la v2 usaba HTML5 drag-and-drop (`draggable` +
> `dataTransfer`), que **no dispara en tablet/celular** — y el staff usa tablet. La v2.1
> lo reemplaza por un drag con **pointer events** (`use-palette-drag.tsx`), que funciona
> en mouse y touch por igual.

`element-palette.tsx` ya no es `draggable`; cada chip dispara `onChipPointerDown`. El
hook `usePaletteDrag({ wrapperRef, onDrop })`:

- Escucha `pointermove`/`pointerup`/`pointercancel` en `window` (handlers locales y
  estables, sin re-render — patrón del resize).
- Pinta un **ghost** `position:fixed pointer-events-none` siguiendo al puntero/dedo.
- Al soltar **dentro del rect del stage** (re-medido al soltar), llama
  `onDrop(kind, clientX, clientY)` = el `handleDropKind` del editor, que convierte a
  coords lógicas con `stagePointFromClient` y crea:
  - **Mesa** → `createTableInPlanAction` → abre el inspector (sin diálogo al centro).
    `create-table-dialog.tsx` fue retirado.
  - **Decoración** → `addDecorAction` con `ELEMENT_DEFAULTS[kind]`.
- `shouldSuppressClick()` evita que el `click` posterior a un drag real dispare doble
  alta.

Fallback (tap/teclado sobre la chip → `onClick`): coloca el elemento en el centro del
área visible.

### Persistencia de geometría (reusado de v1)

`use-geometry-queue.ts` sin cambios: cola debounced 600 ms, flush en `beforeunload`,
rollback de ids afectados si falla. **v2.1:** `saveGeometryAction` ya **no** llama
`revalidatePath` — revalidar re-streameaba el RSC y pisaba el estado optimista a
mitad/fin del drag (la geometría es optimista con rollback propio; el próximo SSR trae
lo persistido). Las acciones estructurales (crear/borrar/split/merge) sí revalidan.

### Estilo de la decoración: "poche" sólido (v2.1)

> **Por qué cambió:** la decoración (paredes/columnas/barra/islas) usaba `var(--muted)`
> — un token de **superficie**, casi idéntico al `--card` del lienzo en light — con
> borde al 70% y label `opacity-70`; en la vista en vivo era peor (`bg-muted/60`,
> literalmente semitransparente). Se veía "lavada/transparente".

Tokens nuevos en `app/globals.css` (OKLCH, dark-safe, hue 165 estructural):
`--wall` (fill sólido oscuro), `--wall-foreground` (texto claro), `--wall-border`
(borde marcado), expuestos en `@theme` como `--color-wall*` → utilidades
`bg-wall`/`text-wall-foreground`/`border-wall-border`.

La decoración usa `backgroundColor: element.color ?? var(--wall)` (el color del dueño
tiene prioridad) + `border-2 border-wall-border` + `text-wall-foreground`, **sin** sombra
ni opacidad. Las mesas siguen claras (`bg-card`, `shadow-sm`, `cursor-grab`): la jerarquía
**mate-fija vs clara-flotante** comunica "estructura no interactiva vs mobiliario movible"
(convención OpenTable/Resy/SevenRooms). Mismo lenguaje en editor (`floor-element.tsx`) y
en vivo (`live-floor.tsx` `DecorBox`).

---

## Vista en vivo (modo En vivo)

### `getLiveFloor(tenantId, areaId)`

Query server-only en `lib/floor-plan/queries.ts`. Combina:

1. `floor_plan_elements WHERE area_id = $areaId` (geometría completa).
2. Para los `kind='table'`: join a `physical_tables` (label, capacity) y a la **única
   sesión abierta** por `physical_table_id` (`status='open'`).
3. Flag `kitchen`: `'ready'` si algún ticket de la sesión tiene `status='ready'`;
   `'preparing'` si tiene `'accepted'`/`'preparing'` y ninguno `'ready'`; `'none'` si no hay
   tickets activos.
4. Flag `bill_requested`: `true` si existe un `table_session_events` de tipo
   `'bill_requested'` para la sesión.

Patrón TS + supabase-js (anti-join/conteos en JS, como `listSalonTables`). RLS abre
SELECT a cualquier miembro del tenant (owner + staff).

### Tipos de la vista en vivo

```ts
type LiveSession = {
  id: string
  status: 'open' | 'paid' | 'merged' | 'abandoned'
  total_cents: number
  party_size: number | null
  alias: string | null
  opened_at: string
  kitchen: 'none' | 'preparing' | 'ready'
  bill_requested: boolean
}
type LiveTable  = { element_id, physical_table_id, x, y, width, height, shape, z_index, label, capacity, session: LiveSession | null }
type LiveDecor  = { element_id, kind, shape, x, y, width, height, z_index, label, color }
type LiveFloorData = { area: AreaRow; tables: LiveTable[]; decor: LiveDecor[] }
```

### Render (`live-floor.tsx`)

El mismo canvas (`TransformWrapper`) sin handles de resize ni drag de elementos
(`interactive={false}` en `PanZoomStage`). Cada mesa renderiza un `LiveTableCard`:

| Estado `session` | Color de fondo |
|---|---|
| `null` (libre) | Verde tenue |
| `open` | Ámbar |
| `paid` | Azul/slate |

Tarjeta completa: `alias ?? label`, `ARSFormat(total_cents)`, `party_size` (👥),
`elapsedLabel(opened_at)`, punto de cocina (ámbar = preparando / verde = lista), badge
"cuenta pedida".

Header: resumen ocupadas / libres / total vía `getSalonOccupancy`.

### Realtime

```ts
subscribeChanges({
  channel: `live-${tenantId}`,
  events: [
    { event: '*', table: 'table_sessions', filter: `tenant_id=eq.${tenantId}`, onChange },
    { event: '*', table: 'tickets',        filter: `tenant_id=eq.${tenantId}`, onChange },
  ],
})
```

`onChange` = `useDebouncedRefresh(() => refreshLiveFloorAction(slug, areaId))`.
Safety-net adicional de `setInterval` 30 s. Requiere la migración de publicación de
Realtime (ver arriba).

### Dónde vive

- **Dueño** (`/local/mesas`): desde el 13/11/2026 «En vivo» ya no monta `<LiveFloor>` sino la maqueta
  (`LivePane`, ver «En vivo, igual en cualquier bar»). Lo que sigue describe `<LiveFloor>`, que queda
  para el staff.
- **Staff** (`/salon/mesas`): tab "Plano" renderiza `<LiveFloor>` con `interactive={false}`
  y `onTableOpen` navegando a `/salon/mesas/[sessionId]`.

---

## Componentes

### Nuevos

| Archivo | Descripción |
|---|---|
| `pan-zoom-stage.tsx` | Wrapper compartido `TransformWrapper` + stage + controles `+/-/fit` |
| `floor-plan-editor.tsx` | Orquestador (reescrito sin `DndContext`; toggle Editar/En vivo) |
| `floor-canvas.tsx` | Canvas editor (reescrito; usa `PanZoomStage`) |
| `floor-element.tsx` | Elemento editable (v2.1: drag imperativo `translate3d` + snap al soltar + `React.memo` + poche) |
| `resize-handles.tsx` | Handles de resize (reescrito; delta / scale) |
| `element-palette.tsx` | Chips de la paleta (v2.1: drag por pointer events, ya no HTML5) |
| `use-palette-drag.tsx` | Hook del drag-from-palette por pointer + ghost (v2.1) |
| `live-floor.tsx` | Vista en vivo read-only (nuevo; dueño + staff) |
| `live-table-card.tsx` | Tarjeta de mesa en vivo (nuevo) |

### Reusados sin cambios (o con ajustes mínimos)

`table-inspector.tsx`, `decor-inspector.tsx`, `area-manager.tsx`,
`tables-list-fallback.tsx`, `print-qr-button.tsx`, `floor-plan-error-boundary.tsx`,
`zero-area-cta.tsx`, `use-geometry-queue.ts`.

`unplaced-tray.tsx` fue reescrito para quitar la dependencia de dnd-kit: conserva el
botón **"Colocar"** como única ruta de ubicación (ya no hay handle de drag desde la
bandeja).

### Retirados

`create-table-dialog.tsx` (reemplazado por drop-from-palette + inspector),
`lib/floor-plan/a11y.ts` (era de dnd-kit), `contextual-toolbar.tsx` (la barra de «lo elegido»: repetía
la ficha) y `legacy-live.tsx` («En vivo» para bares sin `pos`: ahora es la misma maqueta).

---

## RPCs (`fp_*`) y Server Actions

Sin cambios funcionales respecto a v1. La única diferencia es que `revalidatePath`
ahora usa `/${slug}/local/mesas` en lugar de `/${slug}/configuracion/mesas`.

Nueva Server Action: `refreshLiveFloorAction(slug, areaId)` en
`lib/floor-plan/live-actions.ts` — cualquier miembro del tenant puede llamarla
(no es owner-only); revalidación de la vista en vivo vía Realtime.

---

## Accesibilidad

El canvas con `react-zoom-pan-pinch` no provee navegación por teclado nativa para mover
elementos.

- **Lista accesible (canónica):** la tab "Lista" siempre visible en el editor muestra
  `TablesListFallback` — una `<table>` HTML con todas las mesas y sus acciones. Es el
  camino canónico para usuarios de teclado/lector de pantalla, no un respaldo de segunda
  clase.
- **Elementos focusables:** cada `floor-element` es focusable (Tab), con `aria-label`
  (kind + etiqueta). Enter abre el inspector.
- **Nudge por flechas en el canvas:** fuera de alcance v2 (anotado en BACKLOG).
- **Staff `/salon/mesas`:** la tab "Lista" siempre visible muestra la grilla de cards,
  accesible por teclado sin depender del canvas.

---

## Multi-tenant / seguridad

Sin cambios respecto a v1. El live floor amplía el SELECT a `authenticated` (cualquier
miembro) por diseño — el staff debe ver la vista operativa. Realtime solo llega a
`authenticated`; `anon` (comensal) no recibe eventos (sin policy `to anon`).

---

## Testing

### Unit (Vitest, `tests/lib/`)

```bash
npx vitest run tests/lib/floor-plan-grid.test.ts
# Cubre: GRID/RESIZE_MIN/ELEMENT_DEFAULTS; snapToGrid (positivos/negativos/custom);
#         clampToArea (bordes, oversized); stagePointFromClient (scale 1/2/0.5, pan);
#         drag-commit math a scale 1 y 2 (documenta el bug de v1 y la corrección).
```

### RLS / integración (`tests/rls/`, CI contra Supabase local)

```bash
npx vitest run tests/rls/floor-plan.test.ts        # editor v1 (intacto)
npx vitest run tests/rls/floor-plan-live.test.ts   # live floor v2
```

`floor-plan-live.test.ts` cubre:
- Tenant B no ve áreas / elementos / sesiones de tenant A.
- Query scopeada a `areaA1` devuelve solo elementos de esa área (no `areaA2`).
- La sesión abierta de `tableA1` es visible vía join directo (total_cents, party_size,
  alias).
- `tableA2` sin sesión devuelve `length = 0`.
- Staff (waiter) también puede leer el floor y la sesión de su tenant.
- Staff de A no puede ver sesiones de B.

> Sin Docker local → migraciones aplicadas vía Supabase MCP `apply_migration`
> (proyecto `ogplsevtrclzxvyejlns`); `tests/rls` corre en CI contra Supabase local.

### Smoke manual

Checklist runnable en `docs/superpowers/plans/2026-06-06-floor-plan-rediseno-smoke.md`.
