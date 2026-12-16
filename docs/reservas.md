# Reservas de salón + Comisiones — guía técnica

> Reemplaza el Google Form que llenaban Luz y Joaquin al conseguir reservas.
> Suma calendario de eventos programados, panel operativo en tiempo real,
> y motor de comisiones configurable por tenant.

---

## TL;DR

| Capa | Qué hay | Dónde |
|---|---|---|
| DB | 8 tablas nuevas + 5 RPCs + seeds HUB | `supabase/migrations/20260520*` |
| Server | Schemas zod, queries, Server Actions, motor TS de comisión | `lib/salon/*`, `lib/commissions/*` |
| UI manager | Lista de reservas (día / semana / mes) y calendario (mes + vista del día por servicio): se reserva desde los dos; alta y ficha de reserva, templates, config | `app/(manager)/[tenantSlug]/reservas/*`, `app/(manager)/[tenantSlug]/eventos/programados/*`, `app/(manager)/[tenantSlug]/configuracion/{comisiones,salon}/*` |
| Cupo | Cupo por servicio (almuerzo / merienda / cena) en TS puro | `lib/salon/segments.ts`, `lib/salon/segments-copy.ts`, `supabase/migrations/20260921120000_salon_segment_capacities.sql` |
| UI salón | Panel operativo full-screen con Realtime | `app/(salon)/[tenantSlug]/salon/reservas-operativo/*` |
| Stats | Liquidación por gestor con drill-down | `app/(manager)/[tenantSlug]/estadisticas/comisiones/*` |
| Stats | Señas por día (criterio reserva / carga, canceladas aparte) | `app/(manager)/[tenantSlug]/estadisticas/senas/*`, `lib/salon/deposits.ts` |
| Stats | Cómo nos fue: gente por noche y por evento | `app/(manager)/[tenantSlug]/estadisticas/como-nos-fue/*`, `lib/salon/events-report.ts` |
| Nav | Entrada "Reservas" del menú, con las pestañas Reservas, Operativo, Calendario y Ventas online (desde el 15/11/2026; antes eran entradas sueltas); "Cómo nos fue", "Señas" y "Comisiones" son pestañas de Estadísticas | `components/shell/nav-config.ts`, `components/shell/section-tabs-config.ts` |
| Tests | Motor TS (24 cases), schemas zod (24), RLS isolation | `tests/lib/commissions-engine.test.ts`, `tests/lib/salon-schemas.test.ts`, `tests/rls/salon-reservations.test.ts` |

---

## Modelo de datos

```
reservation_managers          ← quién puede figurar como gestor de una reserva
scheduled_event_templates     ← Sushi Libre, Pizza Libre, Ramen, etc.
scheduled_events              ← instancias calendizadas (fecha + cupo)
salon_zone_capacity_overrides ← override puntual por (zona, fecha) — sin UI desde 09/2026
salon_segment_settings        ← por servicio: hora sugerida al reservar + nota del aviso
salon_segment_capacities      ← cupo por (servicio, día de la semana) + aviso opcional
salon_segment_capacity_overrides ← cupo especial por (fecha, servicio): terraza, feriado
salon_reservations            ← la reserva del Google Form
commission_rate_tiers         ← matriz (meal_type × rango personas → cents/persona)
commission_bonus_rules        ← bonus full event (configurable por tenant)
commission_ledger             ← snapshot por reserva × gestor
```

### Gestores — el equipo entra solo

`reservation_managers` arrancó como un ABM 100% manual (Configuración →
Comisiones → tab «Gestores»). Nadie lo mantenía: HUB terminó con **un solo
gestor activo** y el combo "Gestor principal" ofrecía un único nombre aunque
el bar tuviera diez cuentas cargando reservas.

Desde `20260806190000_reservation_managers_from_memberships`:

- Un trigger `after insert on memberships` llama a
  `provision_reservation_manager(tenant, user)` → **todo miembro del equipo
  tiene su gestor espejo**, con el nombre de su cuenta y `commission_eligible
  = false` (la plata la habilita el dueño a mano).
- Un trigger `after delete on memberships` lo pone `active = false`. Nunca se
  borra: `salon_reservations` y `commission_ledger` lo referencian con
  `on delete restrict` y hay que preservar el historial.
- Los gestores **sin cuenta** siguen existiendo (una recepcionista que no usa
  la app, un turno genérico): se cargan a mano en el ABM. Si más adelante esa
  persona recibe cuenta y el `display_name` coincide, la provisión **vincula
  la fila existente** en vez de duplicarla; si no coincide, el dueño la
  vincula desde la columna "Cuenta del equipo".

En el form, el combo agrupa en **Equipo** (con cuenta) y **Otros gestores**, y
marca "Vos" + "$$" (cobra comisión) — ver `lib/salon/managers.ts`. El default
es *el último gestor usado en ese dispositivo* y recién después "sos vos":
quien carga la reserva no siempre es quien la tomó, y un default silencioso
mueve la comisión de persona.

### Capacidad — dos dimensiones simultáneas

- **Por zona** (`Planta Alta`, `Planta Baja`): default vive en
  `tenants.settings->>'salon_capacities'`. Override por fecha en
  `salon_zone_capacity_overrides`.
- **Por evento programado** (`scheduled_events.capacity`): cada instancia
  tiene su cupo.

Una reserva consume del bucket según estas reglas (ver `evaluate_day_capacity`):

| `zone` | `kind` | template.consume_special_reservations | Bucket de zona | Bucket de evento |
|---|---|---|---|---|
| `planta_alta` | cualquier | — | `zone:planta_alta` | — |
| `planta_baja` | cualquier | — | `zone:planta_baja` | — |
| `event_floating` | cualquier | — | `zone:event_floating` | `event:<scheduled_event_id>` |
| `planta_alta`/`baja` | `special` | true | `zone:<zona>` | `event:<scheduled_event_id>` |
| `planta_alta`/`baja` | `special` | false | `zone:<zona>` | — |

Los dos ejes son **ortogonales**: la zona dice *dónde se sienta*, el evento dice
*a qué vino*. Una reserva cae en exactamente UN bucket de zona (por eso sumar
los tres `zone:*` da el total del día sin doble conteo) y, si está atada a un
evento, además suma a su `event:<uuid>`. Nunca sumes zonas + eventos.

### Cupo por servicio (09/2026)

> Reemplaza a «Cubiertos = todo el mundo» (`summarizeDayCovers` +
> `aggregateMonthCapacity`, borrados). El jueves 10/09 el calendario decía
> **171 de 130** en rojo sin que hubiera sobrecupo: 19 al mediodía, 33 en la
> merienda y 119 en la cena, todo sumado contra PA + PB. El dueño pidió cupo
> **por servicio** y ver el desglose en el calendario.

El día ya no tiene un número propio: se lee como **Almuerzo · Merienda · Cena**
(más **Desayuno** el día que hay) y cada servicio muestra **personas sobre su cupo**. El 10/09 ahora dice
`Alm 19/70 · Mer 33/120 · Cena 119/120`, con la cena en ámbar y «Queda 1 lugar
para reservas normales». Un solo cálculo en TS puro (`computeDaySegments` en
`lib/salon/segments.ts`) alimenta el mes, la vista del día, el form, la vista
rápida, `/operativo` y el salón del staff, así que ninguna pantalla muestra un
número distinto para lo mismo. No hay RPC (R8): la capa server
(`segment-queries.ts`, `segment-actions.ts`) solo junta filas.

**Las reglas** (los tests de `tests/lib/salon-segments.test.ts` usan días reales
del HUB: 10/09, 19/09, 21/09, 22/09, 03/09, 15/09 y 03/10):

- **R1 · Cuatro servicios.** `breakfast` / `lunch` / `tea_time` / `dinner`
  (valores del enum `meal_type`); `hub_event` cuenta como cena. El desayuno
  volvió el 14/10/2026 por el «Desayuno libre» del Día de la Madre (domingo
  18/10, 09:30, cupo 70): contado como almuerzo, le apartaba 70 lugares al
  almuerzo de ese día. Es un servicio **de ocasión**: el alta lo ofrece siempre,
  pero el calendario, `/operativo` y el salón lo muestran solo el día que tiene
  algo (`shownSegmentKeys`), y **no se configura**: las tablas de cupo aceptan
  solo los otros tres (`CONFIGURABLE_SEGMENT_KEYS`), así que su cupo es siempre
  el general (PA + PB). Para darle cupo propio hay que ampliar los CHECK de
  `salon_segment_*` y sumarlo a los editores.
- **R2 · El evento cae por su hora de inicio.** Cortes fijos (`SEGMENT_CUTS`):
  antes de las 05:00 es la cena de esa noche, hasta las 12:00 desayuno, hasta
  las 15:00 almuerzo, hasta las 19:00 merienda y después cena. Salen de los
  datos: 0 contradicciones sobre 504 reservas (los almuerzos más tempranos del
  HUB son a las 12:00 justas). `scheduled_events.meal_type` se ignora (25 eventos dicen
  `hub_event` y Ramen figura `lunch` a las 21:00).
- **R3 · La reserva.** Atada a un evento del día → el servicio del evento. Sin
  evento → su `meal_type`. Por eso el form y la vista rápida mantienen hora y
  servicio sincronizados («Pasó a Cena»): si no, una reserva movida de 13:00 a
  21:00 quedaba contada en el almuerzo y con la tarifa de comisión vieja.
- **R4 · Personas.** Solo reservas activas (sin `cancelled` ni `no_show`), con
  `actual_guests ?? estimated_guests`.
- **R5 · El evento aparta su cupo dentro del servicio.** Con cupo `C`:
  `reservedForEvents = min(C, Σ cupos de eventos)`,
  `eventSeats = max(reservedForEvents, personas en eventos)`,
  `occupied = eventSeats + normales`. Estado: rojo si `occupied > C`; ámbar si
  llega al aviso o al 90 %; verde el resto. **Normal = sin `scheduled_event_id`**
  (no «zona ≠ evento»: el 21/09 hay 29 personas en PA colgadas de Pizza libre).
- **El número grande son PERSONAS, nunca `occupied`.** `occupied` solo decide el
  color y el «quedan N». Si no, el 19/09 (Pizza libre de 140 sin reservas + 133
  normales) diría **253 de 120**, el mismo tipo de número que motivó el pedido.
  Lo apartado y vacío se ve en la barra (tramo rayado con el color del formato)
  y en el desglose. Si el cupo de los eventos pasa el del servicio, aparece una
  nota informativa, no roja: «Pizza libre (cupo 140) se lleva toda la cena de
  120».
- **R6 · Cumples y tortas por separado.** Cumples = reservas `birthday`; tortas =
  Σ `cake_count`. Se cuentan en todo el servicio y aparte cuántos están adentro
  de eventos: «3 cumples (1 en el evento) · 1 torta (en el evento)».
- **R7 · De dónde sale el cupo**, primera regla que aplica:
  1. Cupo especial por fecha (`salon_segment_capacity_overrides`). No hereda el
     aviso semanal: si se abrió la terraza, el aviso en 50 ya no tiene sentido.
  2. Cupo semanal (`salon_segment_capacities`, día ISO 1 = lunes … 7 = domingo).
  3. Cupo general = PA + PB de `tenants.settings.salon_capacities` (130 en el
     HUB). Un bar recién creado no queda en cero.
  4. Si eso da 0 → «sin tope» (no se pinta semáforo).

  `0` = servicio cerrado ese día. El día de la semana sale de `Date.UTC` sobre
  el string `YYYY-MM-DD` (`isoDowOf`), nunca de `new Date(fecha)` en la TZ del
  server (Vercel corre en UTC).
- **R9 · Un solo criterio.** El total del día contra PA + PB desapareció de todas
  las pantallas (también de la lista `/reservas`, que al volver cuenta por
  servicio); las fichas PA/PB del form y del operativo muestran personas por
  zona **sin denominador** (el tope por planta mezclaba almuerzo y cena).
  `evaluate_day_capacity` queda solo por los buckets `event:*` (ver BACKLOG).
- **R10 · El calendario se ve siempre**, aunque el bar no tenga formatos: es una
  de las dos puertas para reservar (la otra es la lista).

**Sobrecupo (D3): avisa, no bloquea.** Antes de guardar, el form (y la vista
rápida) vuelve a pedir el día con `fetchDaySegments` —el calendario no tiene
Realtime y la anfitriona carga a la par de los socios— y proyecta la reserva
con `projectReservation`. Si queda en rojo y suma sobre lo que había, un
AlertDialog lo explica («Te pasás del cupo de la cena · Quedarían 123 de 120
(3 de más)») con «Revisar» / «Cargar igual». Reservar adentro de un evento que
todavía tiene lugar apartado no pregunta.

**Configuración** (`/[slug]/configuracion/salon`, solo owner): grilla servicio ×
día con aviso opcional, hora sugerida y nota del aviso por servicio, y cupos
especiales por fecha. Una celda vacía vuelve al cupo general. El editor por
planta quedó como «Cupo general por planta» (el fallback de R7).

### Dos puertas: la lista y el calendario (22/09/2026)

El 21/09 la lista `/[slug]/reservas` se ocultó detrás del calendario (redirect
307 en el proxy). Al día siguiente el dueño la pidió de vuelta: la anfitriona
trabaja con la lista (buscar, filtrar, pasar lista, exportar). Decisiones (no
reabrir):

1. **La sección Reservas vuelve completa al menú** (grupo Agenda, antes de
   Calendario): lista por día / semana / mes / rango, buscador, filtros de
   estado, zona y gestor, chips por servicio, **Pasar lista**, **Exportar** y
   **Nueva reserva**. Se reserva **desde los dos lados**.
2. **El contador del día de la lista es POR SERVICIO**, con la misma cuenta que
   el calendario (`getDaySegmentsSnapshot` + `computeDaySegments`; qué
   servicios se muestran lo decide `activeDaySegments` en
   `lib/salon/day-counter.ts`): un `SegmentChip` por servicio con actividad
   («Alm 19/70 · Mer 33/120 · Cena 119/120»). El «171/130» del total del día
   contra PA + PB **no vuelve**. En modo rango (semana, mes) la barra sigue
   dando el volumen del período sin tope (`getRangeReservationTotals`). La gente
   de cada evento en el renglón de hitos sale de la misma cuenta
   (`eventUsedById`), ya no del RPC.
3. **Al guardar se vuelve a la pantalla desde la que se entró.** Todos los links
   al alta o a la ficha que salen del calendario (vista del día: «Nueva reserva»
   por servicio y del pie, «Reservar en {evento}», «Edición completa» de la
   vista rápida; los chips de evento del mes y de la agenda; «Editar» del
   buscador; «Nueva reserva» de la ficha del evento) llevan
   `?volver=calendario` (`newReservationHref` / `editReservationHref` con
   `from: 'calendario'`). La página lo valida con zod
   (`newReservationParamsSchema`, `reservationDetailParamsSchema`) y le pasa al
   form el destino por prop (`returnTo`):

   | Entrada | Después de guardar | «Volver» del encabezado |
   |---|---|---|
   | con `?volver=calendario` | `/eventos/programados?month=…&day=D&res=ID` | «Volver al calendario» (día y servicio, o la fila resaltada) |
   | sin `?volver` (lista, operativo, resumen, onboarding, salón, ⌘K, comisiones) | alta: `/reservas?day=D&nueva=ID` · edición: `/reservas?day=D` | «Volver a reservas» (`/reservas?day=D`) |

   Las reglas viven en `reservationSavedHref` y `reservationBackLink`
   (`lib/salon/calendar-links.ts`), con tests. Cualquier otro valor de
   `?volver` se ignora (no es un redirect abierto: el destino siempre se arma
   con el slug).
4. **La anfitriona entra en `/reservas`** al iniciar sesión
   (`homePathForRole('host')`); sus prefijos siguen siendo `reservas`, `eventos`,
   `operativo` y `mis-numeros`.

Se fueron el redirect del proxy (`legacyReservasTarget`), `legacyReservasRedirect`
y el `alsoMatch` del sidebar: el alta y la ficha viven bajo `/reservas` y
resaltan Reservas por prefijo, se entre desde donde se entre. En ⌘K vuelven
«Ir a → Reservas» y «Nueva reserva» abre `/reservas/nuevo`. `?day=hoy` y
`?buscar=` del calendario siguen andando como links directos.

En la lista, «dónde se sienta» sale de `placeLabel` (`lib/salon/place-label.ts`):
«Pizza libre · Planta Alta» si la reserva del evento tiene planta, «Pizza
libre» si no. En el corte por zona del encabezado de cada servicio y en el
filtro de zona, las reservas de evento sin planta (`event_floating`) se llaman
**Sin ubicar**, como en el filtro de planta del calendario.

El calendario, en detalle:

- **Mes.** Cada celda muestra solo los servicios con actividad (`C 119/120` en
  tablet, `Cena 119/120` + desglose desde 1280 px) con una mini-barra; la agenda
  mobile, una línea de chips + el desglose. Leyenda única arriba del mes. Tocar
  un servicio abre el día anclado ahí; tocar un evento futuro abre el alta
  **adentro del evento** (D2). El arrastre de escritorio sigue igual.
- **Vista del día** (`day-view.tsx`, reemplaza a `DayReservationsDialog`):
  Dialog en escritorio, hoja inferior en mobile, manejada por `?day` en la URL
  (el Atrás del celu la cierra y el link funciona directo; `?day=hoy` abre
  hoy). Siempre las 3 secciones, también vacías («Libre · 120 lugares»), cada
  una con su «Nueva reserva» con la hora del servicio ya puesta (13:00 / 15:30
  / 21:00 por defecto), las tarjetas de evento con «Reservar en Sushi libre» y
  «Editar evento», y las filas que abren la vista rápida. Arriba: ← → para
  recorrer días, **Pasar lista** (hoy y días pasados) y **Cupo del día** (owner).
  Cuando llega el aviso del almuerzo, el dueño ve «Subir a 120 hoy», que crea el
  cupo especial con Deshacer. Si las reservas de un evento caen en otro servicio
  que el evento (Merienda Libre 03/10 cargada a las 21:00), el día lo avisa con
  el link para corregir la hora; el dato no se toca solo.
- **Alta.** `/reservas/nuevo` acepta `?date`, `?event`, `?meal`, `?time`,
  `?guest_name` y `?volver` (zod con `.catch`: un parámetro inválido se
  ignora). Con evento, el servicio sale de su hora (R2) y ya no copia su
  `meal_type`: **las reservas nuevas en eventos se guardan como `dinner` y
  cobran la tarifa de cena** (antes `hub_event`, sin tarifa). Al guardar vuelve
  al origen (tabla de arriba).
- **Buscar / Exportar** en el header del calendario: por nombre o teléfono
  (20 resultados, abre el día con la fila resaltada) y el CSV del mes con
  `/api/reservas/export`. Los filtros de estado, zona, gestor y rango siguen en
  la lista.

### Filtro de planta en el calendario (22/09/2026)

Decisión del dueño (no reabrir): el calendario se puede ver **Todo · Planta
alta · Planta baja · Sin ubicar** (`ZoneFilterControl`, un fieldset con radios
nativos debajo del título del mes). Vive en la URL como `?planta=alta|baja|sin`
(`calendarParamsSchema`, con `.catch`: un valor raro es «Todo») y se cambia con
`replaceState`, así que no ensucia el Atrás. Abrir un día, las flechas entre
días, cerrar el día y cambiar de mes lo conservan.

- **Con una planta**, el mes y el día muestran solo la gente de esa planta en
  cada servicio contra el **cupo de la planta** (`tenants.settings.salon_capacities`,
  «Cupo general por planta» en Configuración; en el HUB PA 60 / PB 70): con
  Planta alta el 10/09 dice «Cena 46/60» y la leyenda cambia a «Planta alta ·
  personas / cupo de la planta (60)». La cuenta es `zoneLoad`
  (`lib/salon/segments.ts`) y los textos, `segments-copy.ts`: rojo si
  personas > cupo, ámbar desde el 90 % (lleno justo es ámbar, «Planta Alta
  llena»), verde el resto. Cumples y tortas del chip y de la agenda también
  cuentan solo esa planta.
- **La planta la dice la zona real**, también para las reservas de evento con
  planta (ver la sección siguiente): 29 personas de Pizza libre en Planta Alta
  suman en PA.
- **«Sin ubicar»** = reservas de evento sin planta (`zone = event_floating`).
  No tiene cupo: muestra personas sin semáforo («Cena 22»).
- **El cupo del servicio no cambia.** El filtro es una lente: la vista del día
  filtrada agrega una línea con el servicio entero («Toda la cena: 119/120»)
  para que «Quedan 14 lugares en Planta Alta» no invite a vender lugares que la
  cena no tiene, y esconde lo que es del servicio entero («Subir a N», la nota
  del evento que se lleva el servicio). Si el servicio recorta la planta
  (cerrado con cupo 0, o con menos cupo que ella), manda el servicio: dice
  «Cerrado» con su motivo («Cupo especial: evento privado»), o la línea del
  servicio entero aunque esté vacío (`zoneSectionCopy`).
- **Vista del día filtrada:** chip «Viendo Planta alta · Ver todo»; las filas
  son solo las de esa planta; las tarjetas de evento dicen cuántos de ese
  evento están en la planta («29 personas en Planta Alta»). «Ver todo» limpia
  el filtro también del mes: cerrar con la X o con el Atrás vuelve al mes sin
  filtro, y el historial no guarda debajo el mes filtrado. Si desde la vista
  rápida se le cambia la planta a una reserva, su fila queda (con la planta
  nueva) hasta cerrar el popup.
- **Cuándo se pierde el filtro, a propósito:** al abrir un resultado del
  buscador y al volver del alta o la ficha (`reservationSavedHref` arma el link
  sin `planta`), para que la reserva buscada o recién cargada siempre se vea
  aunque esté en otra planta.
- Si el bar no cargó cupo por planta (PA + PB = 0), el filtro igual filtra y
  muestra personas sin semáforo.

### Planta dentro de un evento (22/09/2026)

Decisión del dueño (no reabrir): al reservar **adentro** de un evento (Pizza
libre, Ratatuille…) se puede elegir, **si hace falta**, Planta Alta o Planta
Baja. En datos es `zone = planta_alta | planta_baja` **con**
`scheduled_event_id`; sin elegir queda `zone = event_floating` («Sin ubicar»),
como siempre. El schema y el check de la DB ya lo permitían (solo rechazan
`event_floating` sin evento); lo impedía un efecto del form que borraba el
evento apenas la zona era una planta.

**La regla:** «es de evento» lo dice `scheduled_event_id`, **nunca la zona**
(`isEventReservation` en `lib/salon/event-floor.ts`). El cupo por servicio no
cambia: la reserva cuenta en el evento por su id (R5), tenga o no planta. La
planta solo dice dónde se sienta (y suma en el filtro de planta).

- **Alta / ficha** (`reservation-form.tsx`): con un evento elegido aparece
  «¿Dónde se sientan? (opcional)» con Sin definir · Planta Alta · Planta Baja
  (radios nativos) y cuánta gente del servicio ya hay en cada planta. Tocar un
  evento arranca en «Sin definir» (volver a tocar el mismo evento conserva la
  planta); tocar una tarjeta de planta suelta la convierte en reserva normal;
  «Sacarla del evento» conserva la planta elegida. Todo pasa en el
  onClick/onChange, sin `setValue` dentro de un efecto.
- **Vista rápida:** en una reserva de evento el chip de zona ofrece Sin
  definir / Planta Alta / Planta Baja sin sacarla del evento (`zoneChoicesFor`);
  en una normal, las dos plantas de siempre.
- **Cómo se nombra:** una sola función, `placeLabel`
  (`lib/salon/place-label.ts`): «Pizza libre · Planta Alta», «Pizza libre» o
  «Planta Baja». La usan la lista, la vista del día del calendario, la vista
  rápida, el operativo (tarjeta y panel) y la fila del salón del staff (que
  antes no decía dónde).
- **«Sin ubicar»** (`UNPLACED_LABEL`, un solo string) reemplaza a «En eventos» /
  «En evento» / «Sujeta a evento» en el pulso del operativo, el corte por zona
  de la lista, su filtro de zona y el filtro de planta del calendario.
- **CSV:** la columna Zona trae solo la planta (Planta Alta / Planta Baja / Sin
  ubicar) y el evento sigue en su columna Evento, para poder filtrar por planta
  en Excel sin perder las reservas de evento.
- **Modo rango de la lista** («… cubiertos (50 salón · 30 eventos)»):
  `tallyRangeTotals` separa por `scheduled_event_id`; antes separaba por zona y
  una reserva de evento con planta caía en «salón».

### Smoke manual — cupo por servicio y las dos puertas

1. `/hub/eventos/programados?month=2026-09` a 1280 px: el 10/09 dice
   `Alm 19/70 · Mer 33/120 · Cena 119/120`, la cena en ámbar; nunca un total del
   día. A 800 px, `C 119/120`. A 360 px, la agenda muestra los chips y
   «Cena: Queda 1 lugar para reservas normales · normales 46 de 50 · 3 cumples
   (1 en el evento) · 1 torta (en el evento)».
2. El 19/09: «Cena 133/120» en rojo (no 253) y la nota «Pizza libre (cupo 140)
   se lleva toda la cena de 120».
3. Tocar la cena del 10/09 → se abre el día anclado en la cena, la URL tiene
   `?day=2026-09-10&seg=dinner`; el Atrás del navegador lo cierra.
4. En el día, «Nueva reserva en la merienda» → la URL termina en
   `&volver=calendario`, el form arranca en Merienda a las 15:30 y el encabezado
   dice «Volver al calendario». Cambiar la hora a 21:00 → aparece «Pasó a Cena».
5. Cargar una normal de 4 en la cena del 10/09 desde el día → AlertDialog «Te
   pasás del cupo de la cena» → «Cargar igual» → vuelve **al día del
   calendario** con la fila resaltada y el toast «Reserva cargada · Cena · 123
   de 120».
6. Tocar un evento futuro en el mes → abre
   `/reservas/nuevo?date=…&event=…&volver=calendario` con el evento elegido y el
   servicio deshabilitado («El servicio lo define el evento»). En escritorio,
   arrastrar el mismo evento a otro día lo mueve.
7. Como owner, un jueves con 50+ al mediodía → «Conviene abrir la terraza» +
   «Subir a 120 hoy» → el almuerzo pasa a 120 y el toast ofrece Deshacer.
8. Sidebar → **Reservas** (antes de Calendario) → `/hub/reservas` es la lista
   (no redirige). En `?day=2026-09-10` el contador dice `Alm 19/70 · Mer 33/120
   · Cena 119/120` (el mismo semáforo que el calendario), nunca «Cubiertos
   171/130». «Esta semana» → la barra da reservas y cubiertos del período, sin
   tope. Filtro de zona «Sin ubicar» → solo reservas de evento sin planta.
9. En la lista, «Nueva reserva» → el encabezado dice «Volver a reservas»;
   guardar → `/hub/reservas?day=D&nueva={id}` con el aviso «Reserva de … creada»
   y la fila resaltada. «Abrir reserva» → la ficha; guardar → `/hub/reservas?day=D`.
10. En el calendario, vista rápida de una reserva → «Edición completa» → la
    ficha con `?volver=calendario`; guardar → el día del calendario con la fila
    resaltada. Lo mismo desde «Editar» del buscador. Desde `/hub/operativo`, la
    ficha vuelve a la lista.
11. Login como host → cae en `/hub/reservas` (el tour `reservas@2` no se relanza
    si ya lo vio); abre el calendario, `/hub/reservas/nuevo` y
    `/hub/reservas/{id}` sin rebote, y el sidebar resalta Reservas en el alta y
    la ficha.
12. ⌘K → «reserva» encuentra Reservas, Nueva reserva y Calendario; Nueva
    reserva abre `/hub/reservas/nuevo`.
13. `/hub/configuracion/salon` → guardar la grilla, vaciar una celda (vuelve al
    cupo general), agregar y borrar un cupo especial.
14. `/hub/operativo` y `/hub/salon/reservas-operativo` → un chip por servicio
    (el del reloj primero), sin «del salón» ni «Total».

**Filtro de planta** (a 360 px y en escritorio):

15. `/hub/eventos/programados?month=2026-09` → el filtro «Ver por planta» está
    debajo del título del mes, sin scroll horizontal a 360 px. «Planta alta» →
    la URL suma `?planta=alta` sin entrada nueva en el historial, la leyenda
    dice «… cupo de la planta (60)», el 19/09 muestra `C 76/60` en rojo y el
    10/09 `C 46/60`.
16. Tocar un servicio → el día abre con «Viendo Planta alta · Ver todo», solo
    filas de PA, las tarjetas de evento con «N personas en Planta Alta» y la
    línea «Toda la cena: …». Las flechas entre días y cambiar de mes conservan
    el filtro. «Ver todo» lo saca del día y, al cerrar, también del mes; el
    Atrás del celu después de «Ver todo» cierra el día al mes sin filtro, y
    otro Atrás ya no vuelve al mes filtrado. En la vista rápida de una reserva de PA,
    cambiarla a Planta Baja no cierra el popup; al cerrarlo, la fila se va.
17. «Sin ubicar» → conteos tipo «Cena 91» sin semáforo; en el día, solo
    reservas de evento sin planta.

**Planta dentro de un evento:**

18. Desde el calendario, «Reservar en Pizza libre» → el form muestra «¿Dónde
    se sientan? (opcional)» en Sin definir, con la gente de cada planta en ese
    servicio (a 360 px, las tres opciones entran). Elegir Planta Alta y
    guardar → vuelve al día del calendario.
19. La reserva se lee «Pizza libre · Planta Alta» en la vista del día, la
    lista, la vista rápida, `/hub/operativo` y el salón del staff. El chip de
    la cena **no cambia** respecto de cargarla en Sin definir (cuenta en el
    evento); con el filtro «Planta alta», sí suma en PA.
20. Abrir la ficha → la tarjeta del evento activa («Evento · Planta Alta») y
    Planta Alta marcada. Tocar la tarjeta suelta Planta Baja → pasa a reserva
    normal (sin evento).
21. En la vista rápida de una reserva de evento, el chip de zona cambia entre
    Sin definir / Planta Alta / Planta Baja sin sacarla del evento.
22. Exportar el mes → la reserva tiene Zona = Planta Alta y Evento = Pizza
    libre; una de evento sin planta, Zona = Sin ubicar. En la lista, «Este mes»
    → la reserva suma en «eventos», no en «salón».

### Al llegar: el sector y sus mesas libres (04/12/2026)

`components/reservations/{seat-picker,use-seating-plan}` · `lib/salon/seating{,-queries}.ts` · `fetchSeatingPlan` ·
pruebas `tests/lib/salon-seating.test.ts` y `tests/lib/seat-picker-render.test.tsx`. Sin migración.

**De dónde sale.** Pedido de los socios en la puerta: al tocar «Llegó» había que escribir el número de mesa y el único atajo
era «Barra». «Hay que agregarle terraza, bajo terraza, lo mismo que está en el sistema; y cuando se le accione "está en la
terraza", que le traiga únicamente las mesas asignadas a terraza».

**Cómo es.** «Llegó» (en el Operativo y en el salón) pregunta cuántos vinieron y dónde se sientan: los sectores del plano de
la sucursal, con cuántas mesas libres tiene cada uno, y al tocar uno, sus mesas libres. Se toca la mesa (varias si juntan) y
se confirma. El mismo elegidor cambia de lugar a quien ya está sentado. Todo es opcional.

- **Los sectores y las mesas son los del plano.** Cambiar el plano o aplicar una plantilla cambia lo que se ofrece. Están
  también los que no se ofrecen al reservar (el Lateral): para sentar gente sirven igual.
- **Tomada** es: con una cuenta abierta, o con otra reserva que ya llegó. Cobrar una mesa no cierra la reserva, así que si
  se cobró después de que llegaron, está libre otra vez. «Liberar» una cuenta abierta por error no cuenta. Las tomadas se ven
  con un toque y se pueden elegir igual (avisa y guarda): a veces se comparte.
- **Guarda la mesa y el sector** (`salon_reservations.area_id`) con la llegada, en una sola llamada. Primero la llegada, que
  es lo que liquida la comisión: si la mesa o el sector fallan, la llegada queda y se avisa. En una sucursal con plantas (Alta
  Córdoba) el sector no se guarda: ahí manda la planta, y la ventana abre en la que reservaron.
- **No espera:** la lista pide las mesas de antemano y, con la ventana abierta, se ponen al día cada 15 segundos.
- **La reserva y su cuenta van siempre a la misma mesa** (`lib/salon/open-account.ts`). Cambiar la mesa de una reserva con la
  cuenta abierta pasa la cuenta; si la mesa nueva tiene otra cuenta, avisa y no guarda nada. Y liberar una mesa abierta por error
  deja a la reserva como estaba: «por llegar», o «Llegó» con su mesa si ya la habían recibido. La primera noche (04/12) la
  reserva decía 65 y la cuenta seguía en la 60: en el salón la 65 se veía vacía con ocho personas.
- **Escribir otra** queda para lo que no está en el plano. Un bar sin plano tiene solo ese campo.

**Smoke (bar de ejemplo, Cerro):** Operativo → Llegó → Reservado → una mesa → Confirmar: la tarjeta muestra la mesa y el
sector. Llegó en otra reserva → Reservado: esa mesa ya no está entre las libres; «Ver ocupadas» dice quién la tiene. Tocar la
mesa en la tarjeta → otro sector → Guardar. Lo mismo desde el salón › Reservas con un mozo.

### Estado de la reserva — máquina

```
pending → arrived → seated → closed
              ↓
            no_show / cancelled  (terminales)
```

Cada transición legal está enumerada en `transition_reservation_status`.
Reversiones permitidas: `arrived → pending`, `seated → arrived`,
`closed → seated` (no expira por fecha — la valida el operador con AlertDialog).

---

## Comisiones — reglas HUB

Las tarifas viven en `commission_rate_tiers` (configurables por tenant).

**Desayuno / Almuerzo / Merienda** (cents):

| Personas | Por persona |
|---|---|
| 1–7 | $140 |
| 8–15 | $160 |
| 16–30 | $180 |
| 31+ | $220 |

**Cena**:

| Personas | Por persona |
|---|---|
| 1–7 | $90 |
| 8–15 | $120 |
| 16–30 | $130 |
| 31+ | $140 |

**Bonus full event**: +$200/persona si la suma de personas en el
`scheduled_event` alcanza o supera la capacidad. Configurable en
`commission_bonus_rules`.

**Split entre gestores**: si una reserva tiene `assistant_manager_id`
y ambos gestores son `commission_eligible=true`, se splittea 50/50 con
redondeo asimétrico (el primario se lleva el cent extra cuando es impar).
Si solo uno es eligible, recibe el 100%. Si ninguno, no se inserta entry.

**Auditabilidad**: `commission_ledger` guarda **snapshot** del rate
aplicado (no FK al tier), así un cambio de tarifa mid-mes no afecta
lo ya pagado. Entries con `paid_at != null` son inmutables.

**El sistema propone, los dueños aprueban** (migración `20260903130251`).
El flujo que definieron: los encargados cargan cuántos asistieron, los
dueños revisan el reporte de `/estadisticas/comisiones` y recién ahí marcan
pagado. Por eso la comisión SÍ se calcula sobre la asistencia
(`coalesce(actual_guests, estimated_guests)`): el número que sale del
sistema es una propuesta, no una liquidación — hay una persona revisando
antes de que sea plata.

Dos cosas se calculan sobre lo **reservado** a propósito, y no cambian con
la asistencia:

- **La tarifa.** `commission_rate_tiers` tiene escalones (cena: 1-7 $90,
  8-15 $120, 16-30 $130, 31+ $140). Con el escalón atado al número real,
  una cena de 16 a la que venían 15 caía de $130 a $120 el cubierto: esa
  única persona costaba $280 cuando el cubierto vale $130. Es una
  penalización por cruzar un borde, no cobrar por lo real.
- **El bonus de evento lleno.** "Lleno" es que se agotó el cupo, y el cupo
  se agota cuando se vende. Además vuelve determinístico un bonus que antes
  cambiaba según por dónde se hubiera cargado el número.

**Lo pagado es inmutable.** `commission_ledger` tiene UNIQUE
(reservation_id, manager_id) y el recálculo borra las impagas y reinserta;
si el gestor ya cobró esa reserva, el recálculo lo saltea. Antes chocaba
contra el índice y la operación fallaba entera — un camino que pasó de raro
a frecuente en cuanto los encargados empezaron a cargar asistencia de días
pasados. En un split 50/50 se evalúa por gestor: si el primario cobró y el
asistente no, el asistente se recalcula igual.

**Cuidado con el reporte**: hay reservas sin conteo, y esas se proponen
sobre el estimado. Las dos tablas de `/estadisticas/comisiones` lo marcan
("+N s/contar" en el resumen, "sin contar" en el detalle) para que nadie
apruebe plata sobre un número que nadie midió.

**Recálculo idempotente**: `recalc_reservation_commission` borra las entries
no pagadas de la reserva y reinserta según tarifas vigentes. Se dispara al
cambiar de estado la reserva, al editarla, al actualizar `actual_guests`, o
cuando el evento entero se llena (cascade sobre todas sus reservas).

---

## Realtime

Panel operativo (`/salon/reservas-operativo`) escucha cambios en:
- `salon_reservations` (filter `tenant_id`)
- `scheduled_events` (filter `tenant_id`)

Estrategia anti-flicker:
- `mergeRow` + filter por fecha en JS (Realtime no soporta `date=eq.x` cómodo).
- `useDebouncedRefresh(refresh, 600)` para coalescer ráfagas de cambios de capacidad.
- Safety-net `setInterval(refresh, 30s)` por si Realtime pierde un evento.
- Optimistic updates: las transiciones de estado se animan local antes de
  que llegue el confirm de Realtime; `mergeRow` deduplica por `id`.

---

## Aplicar la migración

```bash
# 1. Arrancar Supabase local (necesita Docker)
npm run db:start

# 2. Reset completo con todas las migraciones + seeds
npm run db:reset

# 3. Regenerar tipos TypeScript desde el schema actualizado
npm run db:types

# 4. Tests
npm test
```

Los seeds HUB se aplican automáticamente con `db:reset` siempre que el
tenant `hub` exista (lo crea `supabase/seed.sql`). Si no existe, los seeds
de reservas hacen no-op silencioso.

### Producción remota

```bash
# Para aplicar a un proyecto Supabase remoto (CUIDADO con rename de reservations):
npm run db:push

# Revisar el diff antes con:
npm run db:diff
```

> **IMPORTANTE — rename destructivo**: la migración
> `20260520000000_rename_legacy_reservations.sql` renombra la tabla
> `public.reservations` (sistema viejo de eventos masivos) a
> `public.event_attendees` para liberar el nombre `reservations` a la
> nueva entidad de negocio. En el commit se actualizan los 4 archivos
> dependientes: `lib/events/{reservations,queries}.ts`,
> `lib/flows/triggers.ts`, `tests/rls/events.test.ts`. Si tu deploy
> tiene workers o cron jobs externos que llaman `create_reservation`
> directo a Postgres, necesitan actualizarse a
> `create_event_attendance` etc.

---

## UX del form en < 30 segundos

1. Tap "Nueva reserva" en el servicio del día, desde el calendario (o ⌘K →
   «Nueva reserva», que abre el día de hoy). La hora del servicio ya viene puesta.
2. Combobox cliente → autocomplete con phone (`searchCustomers` debounced 200ms).
3. Quick chip de fecha (Hoy / Mañana / Viernes / Sábado).
4. Segmented service + zone radio cards (tap-friendly grandes).
5. Stepper de personas con +/− (incremento rápido).
6. Medidor del servicio inline a medida que sumás (verde → ámbar → rojo), con el
   mismo número que muestra la confirmación de sobrecupo.
7. Comisión estimada calculada client-side (motor TS, paridad con SQL).
8. `Cmd/Ctrl + Enter` para submit.

---

## Smoke manual (PR template)

Antes de mergear, verificar localmente:

- [ ] `npm test` verde (motor + schemas + RLS)
- [ ] `npm run typecheck` sin errores
- [ ] `npm run lint` verde
- [ ] Crear reserva desde `/reservas/nuevo` con cliente nuevo + horario + capacidad mostrada
- [ ] Cambiar a `kind=Cumpleaños` y validar que aparecen cake/champagne steppers
- [ ] Cambiar a `zone=Sujeta a evento` y validar que aparece selector de evento programado
- [ ] Crear evento programado en `/eventos/programados/nuevo` para mañana
- [ ] Abrir panel operativo en `/salon/reservas-operativo`, ver las barras de capacidad y la reserva creada
- [ ] Hacer transición `Llegó → Sentar → Cerrar mesa` con cantidad real, ver que se anima
- [ ] Como owner, abrir `/estadisticas/comisiones` y ver la entry generada en el período por defecto (mes en curso); ver también el addendum 2026-09-18 para el filtro de rango
- [ ] Login con otro tenant (o usuario sin membership) y verificar que `/reservas/nuevo` y `/eventos/programados` devuelven `notFound`

---

## Próximos pasos (post-MVP)

- Drag & drop para mover reservas entre zonas (panel operativo).
- Tabla materializada `daily_capacity_snapshot` con `pg_cron` si escalamos a cadenas con >1000 reservas/día.
- Asignación opcional de `physical_table_id` a la reserva.
- Hard-capacity lock (flag tenant) — hoy permite overbooking voluntario.
- ~~Vista "mi liquidación" para que cada gestor vea sus propias comisiones.~~
  Hecho: `/[slug]/mis-numeros` (ver addendum 2026-09-18).
- Recibo PDF de comisión por gestor/período.

---

## Addendum 2026-06 — Mejoras UX

- **Alta inline de formato**: en el alta de reserva (cumpleaños/especial) hay un
  botón "Crear formato nuevo" que inserta un `scheduled_event_templates` con
  campos mínimos. Lo puede usar staff (owner + cashier) — policy RLS
  `set_staff_insert`. La edición/borrado de formatos sigue siendo owner-only.
- **Popup de gestión rápida**: "Ver" en el listado abre `ReservationQuickView`
  (datos + controles Llegó/Sentar/Cerrar/cancelar). La edición a fondo sigue en
  `/reservas/[id]`. Los controles viven en `components/reservations/`.
- **Vista por día**: `/reservas` usa el param `?day=YYYY-MM-DD` (default hoy) con
  stepper de flechas + "Hoy" + contador de cubiertos. El rango (`from`/`to`)
  queda como filtro avanzado. *(El 21/09/2026 la lista se ocultó detrás del
  calendario y el 22/09 volvió al menú; el contador de cubiertos del día pasó a
  ser por servicio. Ver «Dos puertas: la lista y el calendario».)*
- **Calendario**: `/eventos/programados` muestra un badge `used/total` por día y
  un popup (`DayReservationsDialog`) con el listado completo de reservas del día
  y el desglose de capacidad. Capacidad mensual: `getMonthCapacity` +
  `aggregateMonthCapacity`. *(Reemplazado en 09/2026 por el cupo por servicio y
  la vista del día; esas piezas se borraron.)*
- **Torta/champagne**: selector con toggle Sí/No + stepper de cantidad
  (`BringsItemControl`).
- Bonus condicional por día de semana o estacionalidad.

---

## Addendum 2026-09 — Servicios, festejos y tortas

Tres pedidos del dueño del HUB, con el mismo diagnóstico de fondo: **la agenda
mostraba todo al mismo nivel y lo importante se perdía adentro**.

> **Nota 09/2026:** la lista `/reservas`, sus chips `?servicio=`,
> `ServiceSummary` y `DayHighlights` (el componente) se retiraron el 21/09 con
> el cupo por servicio y **volvieron el 22/09** junto con la lista (ver «Dos
> puertas: la lista y el calendario»). Lo único que cambió de lo que sigue es
> el contador del día, que ahora es por servicio contra el cupo de cada uno.

### 1. La agenda cortada por servicio

> "Necesito que muestres las reservas filtrado por desayuno, almuerzo, merienda
> y cena. Algo como desayuno: X reservas en salón, X en terraza — actualmente
> está todo junto y se mezcla para poder leerlo."

Armar el salón es una decisión **por servicio**, no por día: la merienda de 12
personas a las 17:00 y la cena de 2 a las 22:30 no comparten nada. Ahora:

- `lib/salon/services.ts` — `groupByService()` corta las filas por `meal_type`
  (orden cronológico, que coincide con el `enumsortorder` del enum en Postgres)
  y devuelve por servicio: cubiertos, **desglose por zona** (cubiertos **y**
  mesas: 38 personas pueden ser 9 mesas o 19, y para armar el salón hacen falta
  las dos), reservas activas, cumpleaños, tortas y la franja horaria real. Es genérico sobre `ServiceRow`
  (7 columnas), así que sirve tanto con reservas completas como con la query
  liviana del día.
- `components/reservations/service-summary.tsx` — el encabezado: barra apilada
  con la proporción por zona (`--chart-1` PA, `--chart-4` PB, `--chart-3`
  evento) + números. La proporción se lee antes que los dígitos.
- `/reservas` en modo día: chips de filtro (`?servicio=dinner`) y la tabla
  agrupada por servicio en vez de una lista plana. En modo rango se conserva el
  agrupado por día y el subheader suma el desglose por servicio.
- **`PAGE_SIZE_DAY` pasó de 25 a 200**: un servicio partido entre la página 1 y
  la 2 rompía justo lo que el corte vino a arreglar. El día más cargado del HUB
  tiene 33 reservas.
- Los contadores de los chips salen de `listDayServiceRows()` (el día entero),
  **no** de la página cargada: si salieran de la página, filtrar por Cena
  dejaría Merienda en 0 y no habría cómo volver.

### 2. Cumpleaños y eventos, al mismo nivel

> "El lunes 21 tenemos pizza libre. Metí un cumple de 15 que también va a comer
> pizza libre de casualidad. El problema es que es un cumple y lleva torta y se
> ve como pizza libre: no lo vamos a identificar. Debería ser cumpleaños y
> eventos como si fueran lo mismo, no el cumpleaños dentro del evento."

Es una corrección de **lectura**, no de datos: la reserva sigue colgada del
evento (consume su cupo y liquida su comisión). Lo que cambia es dónde se lee.

- `lib/salon/day-highlights.ts` — `buildDayHighlights()` mezcla eventos
  programados y celebraciones (`kind = birthday | special`) en una sola lista
  ordenada por hora. A igual hora el evento va primero: es el marco, la
  celebración pasa adentro. Las canceladas y no-show quedan afuera (un hito es
  algo que hay que preparar).
- `components/reservations/day-highlights.tsx` — el renglón "Lo que pasa este
  día". El cumple conserva **su zona real** (Planta Alta, aunque venga al
  evento) y dice a qué evento viene. Sin estado: se usa igual desde el RSC de
  `/reservas` y desde el diálogo del calendario.
- El calendario mensual marca los días con festejo (`monthCapacity.celebrations`
  → `CelebrationBadge`): a nivel mes el 21/09 decía "Pizza libre" y nada más.
- La lista de reservas de un evento (`EventReservationsList`) marca "Cumple" /
  "Especial" con pastilla propia.

### 3. Qué torta va — catálogo por bar

> "Agregamos la opción de personalizar la torta: cuando seleccionamos la opción
> que lleva torta, debería abrir un desplegable con las opciones. Cada torta
> trae dos rellenos."

La torta **la hace el bar**. Anotar "torta: 1" y no el sabor era el moco caro.

| Pieza | Dónde |
|---|---|
| Tabla `cake_options` (por tenant) + `salon_reservations.cake_option_id` | `supabase/migrations/20260904192724_cake_options_catalog.sql` |
| Schemas + actions CRUD (`upsertCakeOption`, `deleteCakeOption`, `reorderCakeOptions`) | `lib/salon/schemas.ts`, `lib/salon/actions.ts` |
| Editor del dueño | `/[slug]/configuracion/tortas` |
| Selector en el alta/edición de reserva | `components/reservations/cake-option-picker.tsx` |
| Chip de lectura (todas las pantallas) | `components/reservations/cake-chip.tsx` |

Decisiones:

- **Tarjetas, no un `<select>`.** Quien carga la reserva está eligiendo por
  teléfono con el cliente del otro lado: tiene que poder dictarle los tres
  bizcochuelos con sus rellenos de un vistazo. Son `<input type="radio">`
  visualmente ocultos, así que se navega con flechas.
- **"Todavía no saben cuál" es una opción de verdad**, no la ausencia de una: la
  reserva entra hoy y el sabor se decide después. Sin ese botón, "no elegí" y
  "eligieron y se borró" se ven igual. El chip lo muestra en ámbar: es una
  tarea pendiente del bar.
- **Una opción por reserva** (no una por torta). `cake_count` llega a 2 y en 194
  reservas históricas solo 2 tienen dos tortas; para ese caso raro con dos
  sabores distintos está el comentario. A cambio la opción viaja gratis en el
  `select *` que ya hacen todas las pantallas, con un solo join más.
- **`on delete restrict`** en la FK: borrar una opción que alguna reserva ya
  eligió dejaría a la cocina sin saber qué hacer. El editor solo ofrece borrar
  la que nadie usó; para el resto, desactivar (sale del selector, la historia
  queda intacta).
- **`cake_option_id` es "ausente ≠ vacío"** en la action de update, igual que
  los avisos de servicio y el horario de fin: el popup del listado manda un
  payload completo cada vez que se mueve la hora, y sin esa guarda cada toque
  borraría qué torta hay que hacer. `cake_count = 0` sí la limpia siempre.

### Seed HUB

```
Opción 1 · Bizcochuelo de vainilla   → Dulce de leche · Crema chantilly y frutillas
Opción 2 · Bizcochuelo de chocolate  → Mousse de chocolate · Crema y frutillas
Opción 3 · Bizcochuelo de vainilla   → Dulce de leche · Crema y durazno
```

### Correcciones de la revisión adversarial

El diff pasó por un panel de revisores por dimensión + verificación adversarial
(3 refutadores por hallazgo). Lo que sobrevivió y se arregló:

- **El filtro `?servicio=` quedaba pegado.** Los chips —única UI que lo pone y
  lo saca— se ocultaban con menos de dos servicios, así que filtrar "Merienda" y
  pasar a un día que es todo cena dejaba la lista vacía sin forma de volver.
  Ahora los chips se dibujan siempre que el filtro esté puesto (con el servicio
  elegido en 0 si ese día no tiene), "Limpiar" lo conoce, y cambiar de período
  lo borra (en modo rango no hay chips que lo muestren y la barra decía
  "130 reservas" arriba de 8).
- **Los hitos del día mezclaban dos fuentes.** Los eventos venían de su propia
  query y los festejos de la página YA filtrada: con `?zone=` puesto el panel
  mostraba "Pizza libre" y cero cumpleaños — el moco original de vuelta. Ahora
  las celebraciones tienen su propia query (`listDayCelebrations`) y hablan del
  día, no de la página.
- **La torta era inalcanzable si la reserva no era cumpleaños.** Hay una fila
  real así (28/05, `kind='normal'`, 2 tortas): mostraba el aviso ámbar "falta
  elegir torta" y el bloque para elegirla no se renderizaba. El bloque ahora se
  abre con `kind === 'birthday' || cake_count > 0 || champagne_count > 0`, y esas
  reservas también suben al renglón de hitos (variante `cake`).
- **Tres números para la misma pregunta.** El chip "Todo el día" contaba sin
  no-show y el header los contaba como activas. Ahora el chip cuenta lo que se
  lista.
- **Contraste.** `text-warning-foreground` es para ir sobre el ámbar SÓLIDO:
  sobre un tinte al 10% daba 1.3:1 en dark y el aviso "Falta elegir torta" —
  justo el que la feature vino a hacer visible— desaparecía. Se pasó a
  `text-foreground` con el ícono tintado, el patrón que el repo ya usa.
- **`--chart-1` y `--chart-3` son el mismo ámbar en dark** (ΔE 0.044): la barra
  de zonas se leía como un bloque. "En evento" pasó a `--chart-2` (terracota).
- **La FK de la torta fallaba en las dos direcciones con el mismo mensaje.**
  Borrar una torta en uso y elegir una torta borrada daban ambas "Desactivala en
  vez de borrarla" — imposible de seguir en el segundo caso. Ahora se discrimina
  por el verbo del mensaje de Postgres.
- **Integridad multi-tenant (migración `20260904204655`).** La FK simple dejaba
  meter la torta de OTRO bar en una reserva: RLS filtra filas al leer, no valores
  al escribir. Se pasó a FK compuesta `(cake_option_id, tenant_id) →
  cake_options(id, tenant_id)`, con test de RLS
  (`tests/rls/cake-options.test.ts`). De paso se sacó el `default '{}'` de
  `fillings`, que chocaba con su propio CHECK.
- **Editor de tortas**: el reorder numeraba sobre las guardadas y el alta sobre
  la lista completa, así que un borrador en el medio dejaba dos tortas
  empatadas; la `position` ahora viaja explícita desde el índice visible. Y la
  `key` de React ya no cambia al guardar (cambiaba de `nueva-0` al uuid y
  `AnimatePresence` desmontaba la tarjeta recién guardada, con pérdida de foco).
- **`/configuracion/tortas` era inalcanzable en mobile**: el nav lateral de
  Configuración es `lg:block` y la card apuntaba a Capacidad. Ahora Tortas tiene
  su propia card.
- **Realtime**: `mergeRow` conserva los joins viejos a propósito, así que en el
  panel del mozo el chip decía "Falta elegir torta" con la torta ya elegida (o
  mostraba la anterior). `CakeChip` recibe además `cake_option_id` y distingue
  "nadie eligió" de "el join no vino".

### Tests

- `tests/lib/salon-services.test.ts` — corte por servicio, zonas, canceladas,
  franja horaria, totales.
- `tests/lib/salon-day-highlights.test.ts` — el caso real 21/09 (Pizza libre +
  cumple de 15 con torta), orden, zona real, cubiertos por evento.
- `tests/lib/salon-cake-options.test.ts` — schema del catálogo, `describeCake` y
  los mensajes de error de la FK en sus dos direcciones.
- `tests/rls/cake-options.test.ts` — quién lee y quién escribe el menú, y que la
  torta de un bar no entre en la reserva de otro (corre en el job `rls` de CI).
- `tests/lib/salon-schemas.test.ts` — `cake_option_id`: uuid / vacío→null /
  ausente→undefined.

### Smoke manual

1. `/hub/reservas` en un día con varios servicios → aparecen los chips
   "Todo el día · Merienda 3 · Cena 12" y la tabla queda cortada por servicio
   con la barra de zonas.
2. Tocar "Cena" → la URL queda `?servicio=dinner`, la lista muestra solo cena y
   los otros chips **siguen mostrando su número**.
3. `/hub/eventos/programados` → el 21/09 tiene el badge 🎂 en la celda; abrir el
   día muestra "Pizza libre" y, debajo y al mismo nivel, la tarjeta de
   cumpleaños de Lourdes Roldan con 15p, Planta Alta, "en Pizza libre" y el chip
   de la torta.
4. `/hub/configuracion/tortas` → editar un relleno, guardar, ver el preview.
   Intentar borrar la Opción 2 (ya elegida) → el editor ofrece desactivar.
4b. En un día con dos servicios, cada encabezado dice `Cena · 62 cubiertos ·
   12 reservas` y abajo `Planta Alta 38 (9 mesas) · Planta Baja 16 (4 mesas) ·
   En evento 8 (2 mesas)`. Las tres zonas suman los cubiertos del servicio.
5. `/hub/reservas/nuevo` → Cumpleaños → "¿Lleva torta?" Sí → se abre el
   desplegable con las 3 opciones; elegir la 2 y guardar; abrir la reserva y
   confirmar que quedó.
6. Desde el popup del listado, mover la hora de esa reserva → la torta **sigue
   elegida** (regresión de "ausente ≠ vacío").

## Addendum 2026-09 — El tablero operativo (`/[slug]/operativo`)

Rediseño total de la pantalla que usan el dueño y la anfitriona durante el
servicio, pensada como app de celular (acceso directo / PWA) y con
master-detail en desktop. Lo que era una lista plana con botones pasó a ser
un tablero que late con el salón.

### Qué hace

- **Pulso de la noche**: cubiertos adentro sobre reservados (ticker), barra
  apilada en cubiertos (adentro · atrasados rayados · por llegar · no vinieron),
  pico estimado con sparkline de 30′, hitos del día (eventos con cupo, tortas,
  cumples). Las píldoras de la leyenda son alias de los filtros de la lista.
- **Barra de trabajo sticky** (`top-14`, bajo el topbar del manager): búsqueda
  instantánea client-side por nombre, apellido de la ficha, dígitos del
  teléfono, mesa y gestor (sin tildes, palabras en cualquier orden; con
  búsqueda activa el filtro de estado se ignora), chips Todas · Por llegar ·
  Adentro · Terminadas con contadores, "N tarde" cuando hay atrasadas, y un
  mini-rail de progreso cuando el pulso salió de la vista. En mobile suma los
  botones "Escanear QR" y "Nueva reserva".
- **Lista por servicio, en orden de hora y NUNCA por estado**: marcar "Llegó"
  no mueve la tarjeta. La línea **AHORA · 21:42** se cuela donde corresponde y
  al abrir el día de hoy la pantalla hace scroll hasta ella (una vez).
- **Tarjeta**: el riel izquierdo es la HORA mientras espera (con "hace 25 min"
  en ámbar si se atrasó más de 15′) y pasa a ser la MESA en serif grande una
  vez adentro ("Mesa?" punteado si no se asignó). A la derecha, la acción del
  momento: "Llegó" (success, 44 px), tilde cuando entró, "Apareció" si se la
  había dado por no venida, "No vino" chico cuando ya está atrasada.
- **Ficha** (sheet inferior en mobile, aside pegado en desktop; un solo nivel,
  el contenido se reemplaza): acciones por estado, mesa y personas editables,
  avisos/torta/champagne/comentario, panel del club, datos fríos, historia del
  turno y link a la edición completa.
- **Llegó = un gesto**: contador (arranca en lo reservado) + mesa (input libre
  "12", "12+13", "Barra" con atajos de las mesas de la noche y aviso no
  bloqueante si otra reserva ya la tiene) + botón con label vivo "Confirmar · 6
  personas · Mesa 12". Una sola Server Action (`transitionStatus` acepta
  `table_label`).
- **Puntos del club desde la reserva**: si tiene socio, nivel + saldo + "ya
  sumó +120 pts a las 22:41"; "Sumar puntos" pide el monto en pesos, muestra en
  vivo cuántos suma y al confirmar el saldo cuenta hasta el nuevo. Si no tiene
  socio pero sí teléfono: "Vincular al club" (busca por teléfono o crea la ficha
  con `acquisition_channel = 'reservation'`). El anfitrión ve todo en lectura
  ("los puntos los suma caja"): le falta el permiso `loyalty`, y la RPC también
  lo mira.
- **Optimista + Deshacer**: llegó, no vino, cerrar mesa y los reversos cambian
  la fila al toque y dejan un toast de 6 s con "Deshacer". La única que confirma
  es "me equivoqué, no llegó" desde adentro (recalcula comisión). Si la action
  falla, se vuelve atrás y se explica.
- **Realtime** (canal `operativo-<tenant>-<fecha>`): lo que marca el mozo desde
  `/salon` aparece solo, con un tinte de 1,2 s en la fila. Guard de
  `updated_at` para que un payload viejo no pise un cambio optimista; refetch
  debounced tras un INSERT (llega sin joins); red de seguridad cada 60 s;
  pill "Sin conexión" con `navigator.onLine`.
- **Día de servicio**: hasta las **5 AM** "hoy" sigue siendo la noche anterior
  (`serviceDayInCordoba`), y el reloj del tablero sigue contando desde 24:00
  (`boardClockMinutes`) para que "hace 40 min" y la línea de AHORA sean verdad a
  la 1:30. Una reserva a las 00:30 se lee al final de la noche
  (`serviceMinutes`), no antes del desayuno. Solo aplica a `/operativo`; el
  salón y `/reservas` siguen con el día calendario.
- **Desktop**: `/` enfoca la búsqueda, `↑↓`/`j k` recorren, `Enter` abre,
  `Esc` limpia/cierra. Sin reserva elegida, el aside muestra el "pulso
  extendido" (ocupación por zona, eventos con cupo, tortas a preparar, salón
  armado).

### Modelo de datos y backend

- `salon_reservations.table_label text` (check 1..24 tras trim) — migración
  `20260905150000_reservation_table_label.sql`. Texto libre a propósito: se
  juntan mesas para los grupos y el plano físico vive detrás de feature-flag.
- `transition_reservation_status` admite `no_show → pending` y `no_show →
  arrived` — migración `20260905150100_transition_no_show_revert.sql`. Cancelada
  sigue siendo terminal.
- `RESERVATION_JOIN_SELECT` trae además `customer.points_balance` y
  `customer.tier(name, color)` (normalizado en `flattenReservation`).
- Actions nuevas en `lib/salon/actions.ts`: `updateReservationTableLabel`
  (STAFF, espeja `sr_staff_write`), `closeTable` (OPERATORS; encadena
  `arrived → seated → closed`), `linkReservationCustomer` (STAFF; busca por
  teléfono o crea, chequea el error del insert). `transitionStatus` acepta
  `table_label` (UPDATE posterior a la RPC; si falla, la llegada queda y se
  avisa). `updateSalonReservation` respeta "ausente ≠ vacío" para la mesa.
- `lib/points/queries.ts#listRecentQrAwards` + `fetchOperativoExtras`
  (capacidad + eventos + acreditaciones del día en una invocación).
- Lógica pura en `lib/salon/operativo.ts` (búsqueda, ranking, orden, franjas,
  pulso, mesas ocupadas, máquina de estados de la UI, día de servicio) y
  `lib/salon/update-payload.ts`.

### Tests

- `tests/lib/salon-operativo.test.ts` — reloj del servicio, franjas,
  búsqueda (tildes, orden, teléfono, mesa), orden estable, filtros, marcador de
  ahora, pulso, mesas, máquina de estados.
- `tests/lib/salon-schemas.test.ts` — `reservationTableLabelSchema`
  (trim/normalización, '' → null, ausente → undefined, tope) y `table_label`
  en la transición y en la edición completa.
- `tests/lib/operativo-board-render.test.tsx` — SSR del tablero entero con una
  noche realista (todos los estados, evento, torta, cancelada, trasnoche), día
  vacío y día futuro.

### Smoke manual (hacer en producción con el celular)

1. `/hub/operativo` un día con reservas → pulso con "N / M cubiertos", barra
   apilada, pico, hitos; barra de búsqueda pegada al scrollear; línea AHORA
   entre las reservas y el mini-rail verde bajo la búsqueda al pasar el pulso.
2. Escribir "gar" → solo García(s), resaltado, contador "2 coincidencias"; la
   búsqueda ignora el chip activo. Borrar con la × o Esc.
3. Tocar **Llegó** en una pendiente → sheet con contador (arranca en lo
   reservado) y mesa; poner "12" (o tocar un atajo), confirmar → la tarjeta
   pasa a verde, el riel muestra **12** grande, el toast ofrece Deshacer, el
   pulso tickea. Ver en `/hub/salon/reservas-operativo` (otro dispositivo) que
   aparece "Mesa 12" sin recargar.
4. Marcar **No vino** en una atrasada (botón chico bajo Llegó) → toast con
   Deshacer; tocar "Apareció" en la tarjeta → vuelve a pendiente.
5. Abrir una reserva adentro → cambiar personas con el stepper (se guarda solo)
   y la mesa desde el botón "Mesa" → "12+13". Dueño: "Cerrar mesa" → contador →
   cerrada; "Reabrir mesa" la devuelve.
6. Reserva con socio → "Sumar puntos" → $12.000 → "Suma 12 puntos" → confirmar
   → animación +12 pts, saldo nuevo, chip "+12 pts" en la tarjeta, "Ya sumó…"
   en la ficha. Entrar con un usuario `host` → el panel del club es solo
   lectura.
7. Reserva sin socio con teléfono → "Vincular al club" → aparece la ficha con
   saldo 0 y ya se puede sumar.
8. Flechas de fecha → mañana muestra el banner ámbar y no ofrece Llegó; ayer
   sí. A la 1:30 de la madrugada, "Hoy" sigue siendo la noche anterior.
9. Desktop ≥ 1024 px: la ficha se abre al costado; `/`, `↑↓`, `Enter`, `Esc`.

### Exportar el listado (2026-09-05)

Botón **Exportar** en la cabecera de `/[slug]/reservas`: descarga una planilla
CSV con **todo lo que se está viendo** (el día o el rango elegido, con los
filtros activos: búsqueda, estado, zona, servicio, gestor), sin paginar y
ordenado por fecha, hora (la madrugada al final de su noche) y nombre. Abre
directo en Excel/Sheets: separador `;`, BOM UTF-8 (tildes bien), fechas
`dd/MM/yyyy`, seña en pesos, avisos y estados con las palabras del bar.

- Ruta: `GET /api/reservas/export?slug=&day=|from=&to=&q=&status=&zone=&servicio=&manager=`
  (`app/api/reservas/export/route.ts`). Permiso `reservations_export`: de fábrica,
  dueño, encargado y reservista; cada descarga queda en `audit_log`
  (`salon_reservations.exported`, con período y cantidad, sin PII).
- Lógica pura en `lib/salon/export.ts` (`sortForExport`, `reservationToExportRow`,
  `reservationsToCsv`, `exportFilename`); query `listSalonReservationsForExport`
  comparte los filtros con el listado (`applyReservationFilters`). Tope de
  2000 filas: si se supera, la respuesta lleva `X-Export-Truncated: true`.
- Tests: `tests/lib/salon-export.test.ts`.
- Smoke manual: en un día con reservas, tocar **Exportar** → baja
  `reservas-hub-2026-09-05.csv`; abrirlo en Excel → columnas separadas, "García"
  con tilde, filas en orden de hora y nombre; con "Esta semana" activo el
  archivo se llama `reservas-hub-<lunes>_<domingo>.csv` y trae toda la semana.

---

## Addendum 2026-09 — Reporte de señas (`/[slug]/estadisticas/senas`)

Lo pidió el dueño así: *"un reporte del dinero que ingresa por señas, que me
muestre cuánto ingresó por día, teniendo en cuenta todas las reservas"*.

### Las dos decisiones que definen los números

**1. Dos criterios de fecha, con interruptor.** No existe una fecha de cobro
guardada: `salon_reservations.deposit_cents` es la única columna de plata de
seña en todo el schema, y no hay tabla de pagos ni de devoluciones. Entonces el
día se puede leer de dos maneras y ninguna es "la correcta":

| Criterio | Columna | Qué contesta |
|---|---|---|
| **Día de la reserva** (default) | `reservation_date` | Cuánta seña respalda cada fecha de servicio. |
| **Día de carga** | `created_at` en `America/Argentina/Cordoba` | Cuánta plata entró ese día. |

No son intercambiables: septiembre 2026 daba **$3.347.304** por fecha de reserva
y **$2.679.304** por fecha de carga (20% de diferencia), y los días más altos ni
siquiera coinciden. Por eso el criterio activo está siempre rotulado y el
subtítulo explica qué está midiendo.

**2. Las canceladas y las no-show SUMAN, pero se muestran aparte.** La plata
entró igual (el bar en general se la queda). Al revés que `covers.ts`,
`month-capacity.ts` y `getRangeReservationTotals` —que descartan esos estados
porque cuentan cubiertos—, acá contamos plata. La barra del día viene partida y
hay una StatCard propia. **No copiar `.not('status', 'in', '(cancelled,no_show)')`
en este agregador**: borra $79.004 reales de septiembre.

### Piezas

| Qué | Dónde |
|---|---|
| Agregador puro (buckets, totales, mediana, CSV) | `lib/salon/deposits.ts` |
| Query + bordes del histórico | `getDepositsByDay` / `getDepositsBounds` en `lib/salon/queries.ts` |
| Helpers de zona horaria | `cordobaDayStartUtc`, `nextIsoDay`, `isoDayInCordoba`, `eachIsoDayInclusive` en `lib/salon/date-presets.ts` |
| Pantalla (owner-only) | `app/(manager)/[tenantSlug]/estadisticas/senas/*` |
| Planilla | `GET /api/senas/export?slug&from&to&fecha` |
| Tests | `tests/lib/salon-deposits.test.ts` (21 casos) |

### Detalles que no son obvios

- **El rango viene denso.** El agregador devuelve un bucket por día del rango,
  con ceros. Entre la primera y la última reserva del HUB, el 74% de los días de
  calendario no tiene ninguna: sin ceros el gráfico no tendría eje continuo.
  Y un día con reservas y sin señas se pinta como una rayita, no como un hueco:
  "nadie dejó seña" es información distinta de "no hubo nada".
- **El relleno denso tiene tope (`MAX_DENSE_DAYS`, 800 días) y el agregador NO
  se apoya en él para decidir qué cuenta.** Si una fila cae dentro de
  `[from, to]` pero fuera de la lista rellenada, `aggregateDepositsByDay` crea
  el bucket al vuelo y ordena. Al revés —confiando en la lista— un histórico más
  largo que el tope descartaba plata en silencio: los totales se suman
  recorriendo los días, no las filas, así que no habría quedado ningún rastro.
- **Las fechas de la URL se validan de verdad.** `2026-13` o `2026-02-31` pasan
  un regex de forma pero no existen: Postgres devuelve 22008 y `fromZonedTime`
  un `Invalid Date`. El mes cae al actual (`YM_RE` exige 01-12 y un año
  plausible) y el CSV devuelve 400 (`isRealIsoDay`), no un 500.
- **Mediana y promedio, los dos.** En septiembre difieren ($106.502 vs
  $138.887) porque una sola seña de $254.300 corre el promedio. La línea
  punteada del gráfico es la mediana.
- **`created_at` se filtra con instantes UTC** (`fromZonedTime`) en rango medio
  abierto `[00:00 del from, 00:00 del to+1)`. El Postgres del proyecto corre en
  UTC: una carga de las 21:00 de Córdoba —horario pico— cae al día siguiente si
  se compara contra un `yyyy-MM-dd` pelado.
- **`requireRole(['owner'])` explícito** en la página y en la route del CSV: la
  RLS `sr_select_member` deja leer `deposit_cents` a cualquier miembro del
  tenant, mozo y cocina incluidos.
- **Techo de 1000 filas + flag `truncated`.** PostgREST corta sin error; un
  reporte de plata truncado daría un total equivocado sin ningún síntoma.
- **El CSV va en pesos enteros sin símbolo** y escribe `0` en los días sin seña
  (al revés que `lib/salon/export.ts`, que deja la celda vacía): es una serie
  temporal y un hueco rompe cualquier gráfico hecho en Excel.

### Smoke manual

> Las cifras de abajo son del 08/09/2026 y la base está viva: si no dan
> exactas, contrastá contra el SQL del día, no contra este texto. Lo que tiene
> que cerrar siempre es pantalla = CSV = `GROUP BY` en Postgres.

1. `/hub/estadisticas/senas` como owner → abre en el mes actual con **Día de la
   reserva** activo. Septiembre 2026: total **$3.347.304**, vigente
   **$3.268.300**, canceladas/no vino **$79.004**, 195 de 213 reservas con seña.
2. Cambiar a **Día de carga** → la URL pasa a `?fecha=carga`, aparece el aviso, y
   los totales cambian a **$2.679.304** (vigente $2.608.300, caídas $71.004,
   171 reservas). Día más alto: **08/09 $586.304**.
3. ← Mes anterior hasta junio 2026 → mes casi vacío, con días que tienen
   reservas y cero señas (11/06 y 21/06): en el gráfico se ven como rayita.
4. **Todo el histórico** → ~162 días, el eje pasa a rotular meses en vez de días
   y el total tiene que coincidir con `sum(deposit_cents)` de todo el tenant.
5. Exportar en los dos criterios → bajan `senas-hub-…csv` y
   `senas-hub-carga-…csv`, abren en columnas en Excel es-AR y la columna Total
   suma lo mismo que la pantalla.
6. Entrar como `cashier` → redirect a `/hub/salon`. Como `host` → redirect a
   `/hub/reservas`. Ninguno ve la plata.
7. `⌘K` → "senas" o "señas" trae la entrada; el sidebar marca activo solo el
   hijo **Señas** (no Comisiones ni el padre Estadísticas).

---

## Addendum 2026-09 — Cómo nos fue (`/[slug]/estadisticas/como-nos-fue`)

Lo pidió el dueño así: *"un dashboard donde pueda seleccionar por evento o día y
ver cómo nos fue. Que solo nos tire: personas totales, reservas totales,
promedio de personas por reserva"*. El ejemplo que dio es el contrato: el Ramen
del lunes 7 de septiembre, y abajo las reservas normales de esa misma noche.

### Las tres decisiones que definen los números

**1. Las canceladas y las no-show NO cuentan.** Decisión del dueño, y es la
inversa de la del reporte de Señas: allá la seña de una reserva caída es plata
que entró igual, acá contamos gente que se sentó y la que no vino no se sentó.
Quedan como nota al costado del número de reservas: `3 canceladas (6 personas)`.
El Ramen del 7/9 da **53 / 21 / 2,5**; con las canceladas daría 59 / 24 / 2,46.

**2. El corte de bloque es `scheduled_event_id`, nunca la zona.** Hay reservas
de evento sentadas en Planta Alta: filtrar por zona pierde gente. Es el mismo
bug que ya se corrigió dos veces (`covers.ts`, `month-capacity.ts`).

**3. "Asistieron" no va en el podio, y no es un porcentaje.** `actual_guests`
está en NULL en la mayoría de las reservas — en el Ramen del 7/9, 20 de 24
mesas—. Un `14` al lado del `53` se leería "vino un cuarto de la gente" y es
falso. La pantalla dice lo que sabe: *"Contamos 14 personas en 3 de 21 mesas.
Las otras 18 quedaron sin cerrar."* Y un NULL no es un campo que alguien olvidó:
es una mesa que nunca se cerró, así que la copy usa esas palabras.
Con cobertura completa recién ahí aparece el delta, y como diferencia absoluta:
*"Vinieron 65 · 3 más de las reservadas"* (Pizza libre del 3/9).
**Prohibido**: `%` de asistencia, dona, gauge o `Progress` con techo 100. El
numerador está incompleto y el ratio real se pasa de 100.

### El muro de mesas

Es la pieza visual de la pantalla y no es decorativa. **Una mesa es un tablero
con una silla por persona**, alternando arriba y abajo. El ancho sigue siendo
exactamente `personas × --mw-seat` (7px en celular, 9px desde `sm`) y la unidad
es la misma en toda la pantalla. Sin piso de ancho, a propósito — con un
`min-width`, una mesa de 2 y una de 3 miden igual y el muro deja de valer la
gente justo en el valor más frecuente del bar.

Hay un `<span>` por persona: una mesa más larga que su fila se parte sola con
`flex-wrap`, sin `ResizeObserver` y sin esconder gente (la de 48 del 05/09 se
parte en dos renglones dentro de la ficha de 328px). El número exacto se lee
arriba al pasar el mouse, **tocar** (en iPhone antes no aparecía nunca) o
tabular: el muro es una sola parada de Tab y las flechas recorren las mesas.

Sirve para tres cosas que un gráfico no hace:

- Explica el tercer número. "2,5 por reserva" no dice nada solo; un muro de
  mesitas de dos dice *"vinieron todos de a dos"* y un muro con una mesa
  larguísima dice *"esto fue un cumpleaños con relleno"*. El 12/09 es el caso de
  manual: Merienda y Arte 16 personas en 5 mesas, y Sin evento con más de 120
  en 5.
- Transporta la asistencia sin un porcentaje: silla llena = vino, silla hueca =
  reservó y no vino, silla tenue sobre tablero rayado = la mesa nunca se cerró,
  silla afuera del tablero sobre una línea punteada = se sumó alguien, rayita
  gris en su propia fila = se cayó. La cuenta de qué silla es qué vive en
  `lib/salon/tables-wall.ts` (`seatStates`, `tableReadout`, `legendFlags`).
- Compara bloques sin compartir eje: como la unidad es la misma, un evento de 16
  al lado de uno de 125 se ve como lo que es.

**La tinta es la del evento, domada.** `lib/salon/event-ink.ts` toma el tono
del template y le recorta luz y croma (claro: L ≤ 0,50 y C ≤ 0,14; oscuro:
L ≥ 0,78 y C ≤ 0,12) para que los 14 colores vivos se lean a más de 4,5:1 sobre
la ficha en los dos temas (está testeado). La ficha la pasa inline como
`--ev-l` / `--ev-d` y `.ev-ink` elige según el tema; sin color cae a
`--primary`. Los tokens del muro llevan prefijo `--mw-` porque `--seat` y
`--wall` ya son colores del plano de mesas.

**La tira de "Por evento" NO comparte unidad con el muro.** Tiene su propio
`--u` (3px / 5px): con el asiento del muro las barras crecían un tercio y se
salían de la fila en las fechas grandes. Son dos gráficos distintos.

### Piezas

| Qué | Dónde |
|---|---|
| Agregador puro + tipos + CSV + `eventTitle()` + `aggregateEditions()` | `lib/salon/events-report.ts` |
| Muro: sillas por mesa, lectura, leyenda | `lib/salon/tables-wall.ts` |
| Tinta del evento | `lib/salon/event-ink.ts` + `.ev-ink` / `.wall` en `app/globals.css` |
| Queries | `getDayReport`, `getTemplateReport`, `listRecentReservationDays`, `listEventTemplateOptions` en `lib/salon/queries.ts` |
| Pantalla (owner-only) | `app/(manager)/[tenantSlug]/estadisticas/como-nos-fue/*` |
| Planilla | `GET /api/como-nos-fue/export?slug&vista=dia|evento|pauta&dia|evento|mes` |
| Tests | `tests/lib/salon-events-report.test.ts` (32 casos) |

`eventTitle()` es el primer helper para el ternario
`name_override ?? template.name ?? 'Evento'`, que estaba copiado a mano en 14
lugares del repo; además normaliza los espacios de más, que existen en los datos
("Tapeo  y Malbec"). Los otros 14 sitios siguen con su copia: migrarlos es un
barrido aparte.

### Detalles que no son obvios

- **La vista por día bucketea por `reservation_date`; la vista por evento, por
  `scheduled_event_id`.** Hoy todas las reservas de evento caen en la fecha de
  su evento, pero nada en el schema lo garantiza. Si alguien mueve una fecha,
  cada vista sigue contando lo suyo sin contradecirse, y una reserva atada a un
  evento de otro día cuenta como reserva normal del día que dice la reserva.
- **El bloque "Sin evento" se devuelve siempre**, aunque esté en cero: que la
  noche haya sido íntegramente del evento es información. Y cuando no hay
  evento, ese bloque se promueve a protagonista — es todo lo que pasó.
- **Las flechas ‹ › se mueven de a un día real.** Un martes sin nadie ES el
  dato. El salto largo vive en el calendario, que además lista las últimas
  noches con gente. El default sí abre en la última noche con movimiento.
- **La edición de HOY no cuenta como concluida.** Una noche que arranca a las
  21:00 todavía está vendiendo: no puede ser "la última fecha", ni "la mejor",
  ni entrar en el promedio de referencia, ni tener flecha de comparación. Va con
  `isTonight` aparte de `isFuture` y la tira la rotula *"es esta noche"*.
- **Una fecha vendiendo ahora no puede ser el hero, pero se nombra.** Si ninguna
  edición concluida tuvo reservas y la de hoy (o una futura) sí, el texto lo
  dice: *"Todavía no terminó ninguna fecha de Sushi libre con reservas. La de
  esta noche va 70 personas en 28 reservas."* Decir "ninguna tuvo reservas"
  arriba de una fila que muestra 70 personas era contradecirse en el mismo
  scroll — y la planilla la exportaba igual, marcada "es hoy".
- **La leyenda del muro sale de las mesas que están DIBUJADAS.** `NightCard`
  esconde el muro cuando el bloque no tiene reservas en pie, y en la vista por
  evento solo dibuja muro el hero. Contar las caídas de una edición colapsada
  prendía el ítem "se cayó" sin un solo chip caído en pantalla (pasa con Fernet
  Libre + Lomo: sus 2 canceladas viven en el 28/08, que ni se lista).
- **El selector de eventos ordena por gente que YA se sentó.** Cuenta solo
  fechas concluidas: ordenar por lo anotado a futuro ponía primero a Ratatuille
  —dos ediciones, las dos futuras, cero historia— por encima del Ramen, y el
  default abría en un evento que nunca corrió. Lo que viene se cuenta aparte.
- **El atajo "Últimas noches con gente" cuenta reservas EN PIE.** Sin eso
  ofrecía el 27/08 con un "2" que en la ficha valía 0, porque sus dos únicas
  reservas se habían cancelado. Y si la ventana de lectura se llena, el día más
  viejo se descarta en vez de mostrar un conteo partido al medio.
- **Una noche que se cayó entera no es una noche vacía.** El estado vacío exige
  que tampoco haya caídas; si no, la nota *"Se cayó entera: 2 canceladas"* —que
  es justo lo que el dueño viene a ver— quedaba tapada por un "no hubo ninguna
  reserva".
- **Sin línea de tendencia ni proyección.** Los eventos tienen entre 1 y 7
  ediciones y varias son futuras: una recta sobre n=2 es adivinación con
  estética de dato. El delta contra la edición anterior va en absoluto y con la
  base nombrada (`+49 que el 06/08`), nunca en porcentaje — de 4 a 53 personas
  es "+1225%" y la base eran dos reservas.
- **El cupo no se compara entre ediciones.** `capacity` cambia por edición
  (Merienda y Arte: 99 → 30 → 40 → 100), así que va como texto dentro de una
  sola edición (`de 100 lugares`, o `52 de 50 lugares · se pasó`), sin barra.
- **Un promedio de una sola mesa se pinta en gris** y dice `una sola mesa`: el
  `12,0` del bloque Sin evento del 7/9 no es un promedio de nada.

### Smoke manual

> Las cifras son del 09/09/2026 y la base está viva: si no dan exactas,
> contrastá contra el SQL del día. Lo que tiene que cerrar siempre es
> pantalla = CSV = `GROUP BY` en Postgres.

1. `/hub/estadisticas/como-nos-fue` como owner → abre en la última noche con
   gente, vista **Por día**.
2. Ir al **07/09** (calendario → "Últimas noches con gente"). Tiene que decir
   **Ramen · 21:00 → 53 personas / 21 reservas / 2,5 por reserva**, hint
   `de 100 lugares`, `3 canceladas (6 personas)`, `de 2 a 6 por mesa`, y abajo
   *"Contamos 14 personas en 3 de 21 mesas. Las otras 18 quedaron sin cerrar."*
   La franja **Sin evento** debajo: 12 personas · 1 reserva · 12,0 con `una sola
   mesa` y *"Vinieron 13 · 1 más de la reservada."*
   **Ojo**: el dueño escribió 57/22/2,5 en su ejemplo. Con su propia decisión de
   no contar las caídas, la pantalla dice 53/21/2,5. No es un bug.
3. **03/09** → dos fichas lado a lado (Pizza libre 62/17/3,6 con cobertura
   completa y *"Vinieron 65 · 3 más de las reservadas"*, y Fernet Libre + Lomo
   2/1/2,0).
4. **12/09** → Merienda y Arte 16/5/3,2 arriba y Sin evento 125/5/25,0 abajo: el
   muro de abajo tiene que verse muchísimo más largo y hecho de piezas enormes.
5. **05/09** → no hay evento: la franja Sin evento se promueve a ficha
   protagonista (135/6/22,5).
6. **22/09** → 2x1 Burger Martes con `Nadie reservó para este evento` al lado de
   Ratatuille 28/12/2,3, y el aviso de que la noche todavía no pasó.
7. **Por evento → Ramen** → hero con la última fecha pasada (07/09) y la tira de
   todas sus fechas; la del 28/09 marcada como *todavía no pasó*, la primera con
   `primera fecha`, y las fechas sin reservas agrupadas al pie. *(Desde el
   02/10 no hay hero: arriba van directo «Rentabilidad» y «Conversión». Ver el
   addendum 2026-10-02.)*
8. Clic en una fecha de la tira → vuelve a **Por día** en esa noche. Clic en
   *"Ver todas sus fechas"* desde el día → vuelve a **Por evento**. El ida y
   vuelta no pierde la selección.
9. Exportar en las dos vistas → `como-nos-fue-hub-2026-09-07.csv` y
   `como-nos-fue-hub-ramen.csv`, en columnas en Excel es-AR. *(Desde el 02/10,
   «Por evento» baja un cuadro por vez: `…-ramen-rentabilidad.csv` y
   `…-ramen-conversion.csv`.)*
10. Entrar como `cashier` → redirect a `/hub/salon`. Como `host` → redirect a
    `/hub/reservas`.
11. `⌘K` → "como nos fue" / "gente" / "evento" trae la entrada; el sidebar marca
    activo solo ese hijo.

---

## Addendum 2026-09-15 — Pauta en Meta dentro de «Cómo nos fue»

Nacho (marketing, entra como `owner`) carga lo que dice Ads Manager de cada
fecha de evento, y los socios leen cuánto costó traer a la gente que ya cuenta
la ficha. No hay integración con la API de Meta: son cuatro números a mano por
edición.

### Dónde vive

- **Tabla** `scheduled_event_marketing` (migración
  `20260915120000_scheduled_event_marketing.sql`): una fila por
  `scheduled_event_id`, con `ad_spend_usd_cents` (0 = «No tuvo pauta»),
  `messages`, `reach`, `revenue_ars_cents`, `usd_ars_rate` y `notes` (≤ 280).
  Check: una fila sin pauta va pelada. El 19/09 se le agregaron dos columnas
  (ingreso y costo por persona) y se **borró** el check que ataba facturación y
  dólar — ver el addendum 2026-09-19.
- **RLS solo dueño, SELECT incluido** (`sem_owner_all`, como
  `commission_ledger`). Se aparta a propósito de la regla general: host y cajero
  leen `scheduled_events`, pero la plata de la pauta no.
- **FK compuesta `(scheduled_event_id, tenant_id)` SIN cascade.** Un host puede
  borrar fechas del calendario y no ve la pauta: un cascade le borraría plata
  sin enterarse. `deleteScheduledEvent` traduce el 23503 a *"No se puede borrar:
  esta fecha tiene pauta cargada en «Cómo nos fue». Un dueño tiene que borrarla
  primero."* Borrar el tenant sí cascadea.

### Las reglas (encabezado de `lib/salon/event-marketing.ts`)

1. **Un solo denominador: el bloque en pantalla.** Reservas = reservas en pie, y
   personas = su gente: los mismos tres números grandes de la ficha.
2. **Faltante no es cero.** Sin fila = «Sin cargar»; gasto 0 = «No tuvo pauta»;
   gasto sin mensajes = «Incompleta»; mensajes 0 = «No escribió nadie».
3. **El cierre nunca pasa de 100 %.** Con más reservas que mensajes se dice en
   palabras: *"parte llegó por otro lado"*.
4. **El cierre es un techo y el costo por reserva un piso**: cuentan todas las
   reservas en pie, también las que no vinieron por el anuncio.
   `salon_reservations.origin` defaultea a `whatsapp` y no sirve para atribuir.
5. **Los totales son cocientes de sumas sobre el mismo conjunto**, con la base
   nombrada. Nunca promedio de cocientes.
6. **Hoy y lo que viene es «Por ahora»**: fuera de los cocientes agrupados y de
   los pendientes, pero su gasto sí suma en lo invertido del mes, rotulado aparte.
7. **Facturación no es ganancia.** El verbo es «facturó», nunca «volvió». Desde
   el 19/09 convive con el **resultado de la noche**, que sí resta costos — pero
   tampoco es «la ganancia del bar»: ver el addendum 2026-09-19.
8. **Sin benchmarks ni semáforos.** La única alerta es aritmética: el evento
   facturó menos de lo que costó la pauta.
9. **Pantalla = CSV**: mismo redondeo, mismo formateador (hecho a mano, sin
   `Intl` para `%`: Node y el browser no coinciden y rompía la hidratación).

### Tres lugares

- **La ficha del evento** (Por día y el hero de Por evento): sección «Pauta en
  Meta» con oración, tres fichas (por mensaje, de cierre, por reserva), ficha
  técnica, recuadro de retorno y «¿Cómo se calcula?». Se carga en línea; «No
  tuvo pauta» es optimista con Deshacer 6 s. Guardar NO es optimista. "Sin
  evento" nunca tiene sección.
- **Por evento**: segunda línea por fecha en la tira y resumen agrupado arriba
  (solo con 2 fechas o más con mensajes). Una fecha con pauta y cero reservas NO
  colapsa al pie: esa es la que más hay que ver.
- **Pestaña «Pauta»** (`?vista=pauta&mes=YYYY-MM`): recuadro de pendientes con
  el mismo formulario en línea (Nacho se pone al día sin navegar), oración del
  mes, fichas con su base, lista cronológica y notas al pie. Cada fila de
  «Fechas con pauta» y cada fecha de «Sin pauta» tiene **Editar** (pedido del
  dueño, 15/09: corregir un número mal cargado sin ir a buscar la noche): abre
  el mismo formulario debajo de la fila, con Borrar pauta incluido. Un solo form
  abierto a la vez en toda la pestaña; se monta en la tabla (≥ `md`) o en la
  tarjeta, nunca en las dos.

**Concurrencia**: el guardado filtra por el `updated_at` que el dueño tenía
delante; si otro dueño guardó en el medio, vuelve `stale`, se refresca y el form
queda abierto con lo tipeado. Toda mutación va a `audit_log` sin la nota (texto
libre).

### Piezas

| Qué | Dónde |
|---|---|
| Fórmulas, formateo, parser de números, oraciones, mes, CSV | `lib/salon/event-marketing.ts` |
| Schemas zod y mapeo a la DB | `lib/salon/event-marketing-schemas.ts` |
| Borrador del form (chequeo con el mismo schema del server, copy) | `lib/salon/event-marketing-draft.ts` |
| Server Actions (`saveEventMarketing`, `markEventWithoutAds`, `deleteEventMarketing`) | `lib/salon/event-marketing-actions.ts` |
| Queries (`listEventMarketing`, `getLastUsdArsRate`, `getMonthMarketingReport`) | `lib/salon/queries.ts` |
| UI | `_components/event-marketing-section.tsx`, `marketing-report.tsx`, `marketing-form.tsx`, `money-field.tsx`, `marketing-month-view.tsx` |
| Planillas | día y evento suman las columnas de pauta; `vista=pauta&mes=` baja el mes |
| Tests | `tests/lib/salon-event-marketing*.test.ts`, `tests/rls/scheduled-event-marketing.test.ts` |

### Smoke manual

1. **09/09, Noche Astral** → 29 / 11 / 2,6; muro en rosa: 27 sillas llenas, 2
   huecas y aparte `se cayeron · 2 (4 personas)`. Sección `Sin cargar` en ámbar.
2. `Cargar pauta`, pegar `US$175,26`, Tab, `51` → la vista previa dice
   `US$ 3,44 por mensaje`, `21,6 % de cierre`, `US$ 15,93 por reserva · US$ 6,04
   por persona`. Enter guarda: oración, tres fichas, `Cargó … · dd/MM HH:mm` y
   toast.
3. Editar: alcance `8.420` → `US$ 20,81` y `0,6 % (6 de cada 1.000)`.
   Facturación `2.480.000` sin dólar → **se guarda igual** (desde el 19/09; un
   aviso debajo del campo dice que falta el dólar para el retorno, pero no
   bloquea). Con el chip o `1.450` →
   `Por cada US$ 1 de pauta, el evento facturó US$ 9,76.`, `$ 254.127`,
   `10,2 %` y el por persona **repartido entre la gente que consumió**, no
   entre la reservada: con las 27 contadas al cerrar las once mesas,
   `$ 91.852 por cada una de las 27 personas que consumieron` (si quedan mesas
   sin cerrar, el divisor y el número cambian).
4. `1,234.50` en Gastado → al salir queda `1.234,50`. `51,5` en Mensajes →
   `Va sin decimales.` y `Corregí «Mensajes» para guardar.`
5. Dos sesiones de dueño sobre la misma fecha → la segunda recibe el toast de
   stale y ve los números nuevos.
6. Fecha pasada sin reservas → `No tuvo pauta` y Deshacer vuelve a `Sin cargar`.
7. Fecha futura con US$ 60 / 12 → `Por ahora: pusimos …`; no aparece en
   pendientes, sí en Invertido con `(1 todavía no pasó)`.
8. 05/09 y toda ficha "Sin evento" → sin sección de pauta.
9. Pestaña **Pauta**, septiembre → cargar una pendiente en línea y que salga del
   recuadro; a 400px la lista son tarjetas.
9b. En «Fechas con pauta», **Editar** en una fila → el form abre debajo con los
   números guardados; cambiar Mensajes y guardar actualiza la fila, las fichas y
   la oración del mes, y el foco vuelve a Editar. Tocar una fecha de «Sin pauta»
   abre el mismo form vacío. Abrir otro Editar (o un «Cargar» del recuadro)
   cierra el anterior. A 400px pasa lo mismo en las tarjetas.
10. Exportar las tres vistas → en Excel es-AR `175,26` y `21,6` en columnas.
11. Como host: la página no se sirve, `select` sobre la tabla devuelve `[]` y
    borrar del calendario una fecha con pauta muestra el mensaje del 23503.
12. Antes de mergear: confirmar en el Ads Manager del bar los nombres «Importe
    gastado», «Conversaciones con mensajes iniciadas», «Costo por resultado» y
    «Alcance».

---

## Addendum 2026-09-18 — Liquidar por rango de fechas

Pedido del dueño, textual: *«A Luz le pagamos del 15 al 15 normalmente, puede
cambiar, pero qué pasa, nosotros tenemos del 15 de agosto al 15 de septiembre,
yo lo que necesito es que el filtro me permita mostrar del 1 de septiembre al
15 de septiembre.»*

El período dejó de ser un mes calendario. Antes las tres pantallas navegaban con
`?month=YYYY-MM` y botones «Mes anterior / Mes siguiente»; ahora son **dos
fechas libres, `?from=&to=`**, sin chips de atajos ni ciclo configurable en
Ajustes (decisión del dueño: no queremos una pantalla de configuración para
esto).

### Un solo lugar decide el rango

`lib/commissions/period.ts` — `resolveCommissionPeriod({from, to, month}, today)`
es el **único** lugar donde se resuelve qué período se está mirando. Lo llaman
las tres páginas y también la Server Action del pago por rango, así que los
bordes no pueden divergir. Orden de decisión (gana el primero que aplica):

1. `from` **y** `to` válidos → mandan. **Si vienen al revés se dan vuelta**: el
   dueño va a tipear mal alguna vez y una pantalla en cero se lee como «no hay
   comisiones», que es mentira.
2. Uno solo de los dos → el otro completa **el mes de ese día**.
3. `?month=YYYY-MM` → mes completo. **Los links viejos siguen abriendo** (hay
   bookmarks dando vuelta); el filtro borra el `month` de la URL apenas se
   aplica un rango.
4. Nada → mes en curso según `todayInCordoba()` (el calendario del bar, no el
   `new Date()` del server, que en UTC ya cambió de día mientras en Córdoba son
   las 21:30).

Y siempre, al final, el tope de `MAX_COMMISSION_PERIOD_DAYS = 400`. **Cuando
recorta lo dice en el label** (`… (recortado a 400 días)`): un total
silenciosamente parcial sería plata mal contada.

Todo viaja como `yyyy-MM-dd` y se compara como string —
`salon_reservations.reservation_date` es `date` puro, sin hora. La aritmética va
sobre `Date.UTC` porque las funciones locales de `Date` usan el TZ del runtime y
un rango calculado en Vercel (UTC) se corría un día respecto del navegador. Los
nombres de mes y día están a mano y no con `Intl`: el label se renderiza en el
server y se re-hidrata en el browser, y las diferencias de ICU («septiembre» vs
«sept.») disparaban un mismatch de hidratación.

`shiftPeriod(period, ±1)` corre el rango su propio largo sin huecos ni solapes
(del 1–15 al 16–30). **Está testeada pero hoy no tiene consumidor**: quedó para
cuando alguien pida «período anterior», y no se cableó ningún botón porque
convivir con el rango libre lo pisaba.

### El filtro es uno solo, compartido

`components/commissions/period-filter.tsx` (no en un `_components/` de una ruta:
lo usan dos rutas distintas y dos copias divergen justo en el borde que importa).
No calcula fechas — sólo empuja `?from=&to=` a la URL, mergeando lo que ya está
ahí para no perder el `?as=` con el que el dueño espía a otro gestor. El rango
que se muestra siempre es el que resolvió el server.

Está en las **tres** pantallas:

| Pantalla | Rol | Qué muestra |
|---|---|---|
| `/estadisticas/comisiones` | owner | Totales del período, torta y tabla por gestor. Cada «Detalle» lleva el **mismo** `?from=&to=` que hay en pantalla. |
| `/estadisticas/comisiones/[managerId]` | owner | Entries del gestor en el rango + el botón de liquidar. El link «Liquidación» vuelve con el rango puesto. |
| `/mis-numeros` | host (Luz) y owner | Lo mismo que ve el dueño, para el gestor propio. |

`/mis-numeros` **no filtra por rol en el cliente**: el host sólo resuelve su
propio gestor con `getManagerForUser`, y el `?as=<managerId>` que permite mirar
a otro se ignora salvo que el rol sea `owner`. Encima manda la RLS
(`cl_manager_self_select`).

### Marcar pagado todo el período

Botón en el detalle del gestor, con `AlertDialog` que dice **cuántas reservas y
cuánta plata** antes de tocar nada. Se mantiene el tildado de a una; lo que
cambia es que el botón de liquidar todo **se esconde mientras hay entries
tildadas**: dos botones de pagar juntos, uno por «las 3 que elegí» y otro por
«las 47 del período», es un error caro.

- `markCommissionRangePaid(slug, {manager_id, from, to})` (`lib/salon/actions.ts`)
  **no recibe ids del browser**. Con el rango vuelve a preguntarle a la DB quién
  está impago (`listUnpaidCommissionLedgerIds`), así el cliente no puede colar la
  entry de otro gestor ni de un período que el dueño no está mirando. El número
  del diálogo es informativo; el que paga es el del servidor.
- Valida con `isRealIsoDay` **antes** de pasar por `resolveCommissionPeriod`, y
  no cae al default: con el fallback puesto, un `from` basura habría marcado como
  pagado el mes en curso entero.
- **Nunca paga una reserva que todavía no ocurrió.** El período por defecto es el
  mes calendario completo, así que el 18/09 el rango llega al 30/09 y el ledger
  ya tiene entries de esas reservas (el recalc las crea con el estimado). El
  borde de arriba se topea contra hoy con `payableUpperBound(period.to, today)`
  (`lib/commissions/period.ts`, testeada) **en el server**: ni un `?to=2062-09-15`
  ni un POST armado a mano pasan. Es irreversible en la otra dirección — si
  después se cancela o vienen menos, la fila ya pagada no se corrige, porque el
  recalc sólo toca las impagas. La pantalla cuenta lo mismo: `payableNow` filtra
  por `reservation_date <= today` (el `today` baja como prop desde la page, no se
  calcula en el browser) y alimenta el recuadro, el «Seleccionar todas» y el
  diálogo. Las futuras se siguen viendo en la tabla, con badge **futura**.
- Reusa la RPC `mark_commission_paid` (SECURITY DEFINER, exige `owner`, sólo toca
  `paid_at is null`) de a **500 ids** por tanda — el tope que ya estaba probado.
  Un doble click no paga dos veces. Si una tanda falla a mitad de camino el
  mensaje dice cuántas quedaron marcadas: las anteriores ya commitearon.
- Un solo `paid_at` para toda la liquidación: es un pago, no N pagos.
- Auditoría: `commission.paid_range` con `{manager_id, from, to, count_marked,
  count_read, cents_read}` + `to_effective` si el borde se topeó contra hoy, y el
  `user_id` de quien liquidó. Sin PII. Los campos se llaman por lo que son:
  `count_marked` sale de la RPC y `count_read`/`cents_read` de la lectura previa,
  que pueden diferir. El tildado de a una sigue escribiendo `commission.paid`.
- Si el conteo de la RPC no coincide con lo leído, el toast **no muestra el
  monto** y **no infiere la causa**: vuelve a leer los impagos del rango y dice el
  número real. No alcanza con «el resto ya figuraba pagado», porque un recalc de
  la reserva (tocar «Llegó», corregir cubiertos, cancelar) borra la entry impaga
  y la reinserta con **otro id**: ese id desaparecido cuenta igual que uno ya
  pagado, y esa plata sigue sin cobrar. Esa frase se dice sólo cuando el
  re-chequeo la confirma.

### El techo de 1000 filas

`COMMISSION_MAX_ROWS = 1000` en `lib/salon/queries.ts`, igual que
`DEPOSITS_MAX_ROWS`. **PostgREST corta en 1000 filas sin error**, y un total de
plata truncado no tiene ningún síntoma: se ve igual de prolijo, sólo que con
menos plata. Mientras el período fue siempre un mes calendario no se llegaba ni
cerca (el mes más cargado del HUB ronda las 250 reservas); con el rango libre de
hasta ~13 meses sí se llega. Las tres lecturas
(`listCommissionSummary`, `listCommissionBreakdown`,
`listUnpaidCommissionLedgerIds`) piden el tope y devuelven `truncated`, y las
tres pantallas muestran el recuadro ámbar. En el pago por rango el toast pide
**repetir la acción**, porque ahí el corte silencioso sería peor: dejaría
comisiones sin marcar creyendo que se pagó todo.

Tres detalles que no son cosméticos:

- `truncated` sale de `isTruncated(count, rows)`, con el **conteo exacto**
  (`{ count: 'exact' }`, que viaja en el `Content-Range` de la misma respuesta,
  sin round-trip extra). `rows.length >= 1000` prendía el aviso con exactamente
  1000 filas sin faltar ninguna, y en el pago por rango eso mandaba a repetir una
  liquidación ya completa. Una fila **sonda** (`limit + 1`) tampoco alcanza acá:
  PostgREST tiene su propio `max_rows = 1000` (`supabase/config.toml`) y se la
  comería, y entonces el aviso no volvería a prenderse nunca. Los ids y los
  totales salen siempre de las filas que volvieron, nunca del conteo.
- `listUnpaidCommissionLedgerIds` ordena por `calculated_at` **descendente, igual
  que `listCommissionBreakdown`**. Con órdenes opuestos la pantalla prometía las
  1000 más nuevas y la acción marcaba las 1000 más viejas: otro conjunto y otro
  monto que el que se confirmó en el diálogo.
- Con `truncated`, el botón de liquidar todo el período **no aparece** (el
  recuadro ámbar explica por qué). Tildar de a una sigue andando: ahí se pagan
  ids concretos que el dueño vio en la tabla, sin divergencia posible.

### Piezas

| Qué | Dónde |
|---|---|
| Resolución del período, label es-AR, tope, `shiftPeriod` | `lib/commissions/period.ts` |
| Filtro compartido (dos fechas + Aplicar) | `components/commissions/period-filter.tsx` |
| `markPaidRangeSchema` | `lib/salon/schemas.ts` |
| `markCommissionRangePaid` | `lib/salon/actions.ts` |
| `listUnpaidCommissionLedgerIds`, `COMMISSION_MAX_ROWS` | `lib/salon/queries.ts` |
| Tests (27 casos: legacy `month`, rango dado vuelta, bisiesto, tope, label, tope contra hoy) | `tests/lib/commissions-period.test.ts` |

### Smoke manual

1. **El caso del dueño.** Entrar a `/[slug]/estadisticas/comisiones` sin
   parámetros → mes en curso. Poner **Desde 15/08/2026 / Hasta 15/09/2026** y
   Aplicar → el header dice `Liquidación de 15/08/2026 → 15/09/2026` y el filtro
   `Mostrando 15/08/2026 → 15/09/2026 · 32 días`. Anotar el total.
2. Cambiar a **01/09/2026 → 15/09/2026** → el label pasa a `1 al 15 de
   septiembre de 2026 · 15 días` y el total baja. Es el pedido textual.
3. **El link «Detalle» lleva el rango**: tocar Detalle en la fila de Luz → la URL
   trae `?from=2026-09-01&to=2026-09-15` y el header repite el mismo período.
   Volver por «Liquidación» → el rango sigue puesto (no vuelve al mes en curso).
4. **Legacy**: abrir a mano `…/comisiones?month=2026-08` → mes completo de
   agosto. Aplicar cualquier rango → el `month` desaparece de la URL. Probar lo
   mismo en `/mis-numeros?month=2026-08`.
5. **Rango dado vuelta**: `?from=2026-09-15&to=2026-08-15` → se da vuelta solo y
   muestra 32 días, no una pantalla vacía. Después, **tipear** Desde 30/09 /
   Hasta 01/09 y Aplicar → el server devuelve el mismo período y **los dos inputs
   vuelven a mostrarlo** (01/09 y 30/09), no lo tipeado. Mismo chequeo con el
   tope: desde `01/01/2026 → 04/02/2027`, poner Hasta `31/12/2027` → el input
   vuelve a `04/02/2027` y el label dice `(recortado a 400 días)`.
6. **Liquidar todo**: en el detalle de Luz del 01→15/09, sin nada tildado, el
   recuadro dice `Quedan N reservas sin pagar … por $X`. Tocar el botón → el
   diálogo repite N y $X. Confirmar → toast `Marqué N reservas como pagadas por
   $X.`, las filas quedan «Cobrada» y **el recuadro y el botón desaparecen**.
   Tocarlo de nuevo (recargando antes) → `No había nada pendiente en ese
   período.`
7. **No se paga el futuro**: entrar al detalle de Luz **sin query** (período =
   mes completo, que llega a fin de mes). Las reservas posteriores a hoy se ven
   en la tabla con el badge **futura** y su fecha, pero el recuadro dice
   `Quedan N …` contando sólo hasta hoy, avisa `Hay K reservas más adelante en el
   calendario`, y «Seleccionar todas» tilda sólo las de hasta hoy. Confirmar →
   las futuras siguen en `Pendiente`. Probar también `?to=2062-09-15` a mano: el
   botón liquida sólo hasta hoy (y el `audit_log` guarda `to_effective`).
8. **No conviven los dos botones**: tildar 2 reservas → el recuadro de liquidar
   todo se esconde y sólo queda la barra flotante («2 reservas seleccionadas»).
   Destildar → vuelve el recuadro.
9. **Vista de Luz (host), en celular**: entrar a `/[slug]/mis-numeros` con la
   cuenta de Luz → el filtro de rango está, los KPIs responden al período y **no
   aparece** el picker «Ver los números de otro gestor». Probar
   `?as=<id de otro gestor>` a mano → sigue mostrando los números de Luz.
   Verificar que los dos `<input type="date">` entran a lo ancho a 400px
   (iOS Safari a veces se niega a achicarlos).
10. **Tope**: `?from=2020-01-01&to=2026-01-01` → el label termina en
   `(recortado a 400 días)` y el `to` real es `2021-02-03`.

---

## Addendum 2026-09-19 — La cuenta de la noche (ingreso y costo por persona)

Pedido del dueño, textual: *«hace falta en el panel que hiciste de marketing y
demás para las métricas, poder cargar el costo por persona del evento y el
ingreso por persona del evento. El 2x1 no se sabe exactamente, pero por ejemplo,
una noche de ramen que ponele sale 27 mil pesos por persona y capaz el costo por
persona es de 15 mil pesos, ahí podés calcular la ganancia teniendo en cuenta
esto y restándole la pauta, para poder sacar la ganancia.»*

Con la pauta sola se sabía cuánto costó traer gente, no si la noche dejó plata.
Ahora cada fecha puede llevar **cuánto deja una persona** y **cuánto cuesta
servirla**, y el sistema cierra la cuenta.

### La cuenta, en orden

```
personas      = billableGuests  (por mesa: lo contado al cerrarla; si quedó sin
                                 cerrar, lo reservado)
ingreso       = facturación real si está cargada,  si no  personas × ingreso por persona
costo         = personas × costo por persona
margen bruto  = ingreso − costo
pauta en $    = gastado USD × dólar del día
RESULTADO     = margen bruto − pauta en $
```

Con el ejemplo del dueño (29 personas, $ 27.000 y $ 15.000, US$ 175,26 a
$ 1.450): `29 × $ 27.000 = $ 783.000 · costo $ 435.000 · margen $ 348.000 ·
pauta $ 254.127 → quedan $ 93.873`.

**Nunca se llama «la ganancia del bar».** No descuenta sueldos, alquiler ni
impuestos, y la pantalla lo dice con esas palabras (`NIGHT_RESULT_DISCLAIMER`)
cada vez que muestra el número. Si da negativo se dice **en palabras** («la
noche quedó $ 341.127 abajo»), nunca un `-$` suelto: un número rojo pelado se
lee como un monto a cobrar.

### Cuatro decisiones del dueño (no reabrir)

1. **Los dos números se cargan en CADA FECHA**, junto al resto de la pauta, no
   por formato. Dos fechas del mismo evento pueden tener valores distintos y el
   resultado del mes suma cada una con los suyos.
2. **«Facturación del evento» se queda**, opcional, y **manda** sobre el
   estimado por persona cuando está cargada: si la caja ya dijo cuánto entró, no
   hay por qué estimarlo. La pantalla avisa cuál de los dos mandó y cuánto daba
   el otro.
3. **La gente tiene que ser lo más precisa posible**: `billableGuests`, el mismo
   criterio que el motor de comisiones (`coalesce(actual_guests,
   estimated_guests)` mesa por mesa). **No** es lo reservado, que es lo que
   divide la pauta. Cada texto nombra su base, y cuando no coinciden la ficha lo
   explica sola: *«Se calculó con 29 personas: 27 contadas y 2 de mesas sin
   cerrar.»*
4. **El dólar dejó de ir de a pares con la facturación.** Ahora hace falta para
   pasar la **pauta** a pesos, así que entra solo. Si falta, la pantalla muestra
   el margen bruto y lo avisa en vez de rebotar la carga.

### Migración `20260919120000_event_marketing_unit_economics.sql`

- `+ revenue_per_guest_ars_cents bigint` y `+ cost_per_guest_ars_cents bigint`,
  en centavos de **peso**, `between 0 and 100000000`. El 0 entra a propósito: es
  un número que el dueño puede haber tipeado en serio.
- `sem_no_ads_is_bare` **rehecho** para incluirlas: una fecha «No tuvo pauta»
  sigue sin admitir un solo número de plata colgado.
- `sem_revenue_needs_rate` **borrado** (decisión 4).

### Regla 13: cuándo existe la cuenta

> **Reemplazada el 02/10/2026** (C2 de los socios): la cuenta está SIEMPRE en la
> ficha de un evento, y la facturación sola la abre también con pauta. Ver el
> addendum 2026-10-02. Lo de abajo queda como historia.

La decide **un solo dato** — que esté cargado el ingreso **o** el costo por
persona (`hasNightAccount` en `event-marketing.ts`) — y la preguntan los tres
lados: la ficha, la vista previa del formulario y las ocho columnas nuevas del
CSV, que salen juntas o no sale ninguna. «Juntas» es de `marketingCsvCells`:
encima corre el blanqueo por fase (`MARKETING_LIVE_BLANK_HEADERS`), que en una
fecha que todavía no pasó deja solo los dos por persona.

**La facturación sola no alcanza**, aunque sea plata. Las fechas que ya estaban
cargadas cuando llegó esta pantalla tienen facturación y dólar y nada más: si
contaran, a todas les aparecería de un día para el otro una sección que repite
la facturación que «Retorno» ya muestra y que encima reclama en ámbar un dato
que nadie les pidió. **Una fecha vieja se sigue viendo exactamente como se
veía**; la cuenta aparece cuando el dueño la empieza a cargar.

### Dónde se ve

- **Ficha del evento** → bloque «La cuenta de la noche», entre la ficha técnica
  y «Retorno» (va antes porque es lo que el dueño pidió; «Retorno» es un número
  de la pauta, no de la noche). Titular, la cuenta paso a paso con los números
  resaltados, qué falta si falta algo, lo que dejó cada persona, con cuánta
  gente se calculó y el disclaimer.
- **Recuadro «Retorno»** → su `$ X por persona` reparte la facturación entre la
  misma gente del cálculo, para no decir dos «por persona» distintos en la
  misma ficha. Como la oración de arriba muestra la **reservada**, el texto
  nombra su base cuando no coinciden: `$ 91.852 por cada una de las 27 personas
  que consumieron`. Hace falta porque la línea que lo explica (`guestBasisLine`)
  vive dentro de «La cuenta de la noche», y una fecha con facturación sola no la
  tiene.
- **Formulario** → los dos campos arriba de «Facturación del evento» dentro del
  desplegable «Sumar la plata de la noche». Se cargan en cualquier fecha
  (también futuras: el cubierto se sabe de antemano); la facturación real no.
  La vista previa recibe la **fase**, así que en una fecha que todavía no pasó
  dice lo mismo que va a decir la ficha al guardar («por ahora quedan …»). Un
  `0` en «Gastado» cuenta como pauta sin cargar: cierra con «falta la pauta para
  cerrar la cuenta» en vez de mostrar el margen bruto como resultado.
- **Pestaña «Pauta»** → columna **Resultado** por fecha (aparece solo si alguna
  fecha del mes tiene la cuenta completa), ficha «Resultado» del mes, la cuenta
  del mes paso a paso y dos notas al pie. El resultado del mes suma **solo** las
  fechas con ingreso, costo y dólar: a una fecha a la que le falta el dólar se
  le vería el margen en su fila, pero sumarlo sin poder restarle su pauta
  inflaría el mes.
- **Planillas** → `Personas del cálculo`, `Ingreso por persona ARS`, `Costo por
  persona ARS`, `Ingreso ARS`, `Costo ARS`, `Margen ARS`, `Pauta ARS`,
  `Resultado ARS`, antes de `Nota`. En el CSV el resultado negativo va **con
  signo** (Excel lo lee como número); en pantalla, el mismo caso se dice
  «abajo». Los dos por persona se escriben con sus centavos si los tienen
  (`27500,50`): son los únicos que en Excel se multiplican por la gente de al
  lado. `Pauta ARS` sale solo si hay `Margen ARS`, igual que en la ficha: sola,
  al lado de un margen vacío, invita a una resta que no es la cuenta. Una fecha
  que todavía no pasó no lleva las seis calculadas —`Personas del cálculo`
  incluida, que sin la noche cerrada todavía puede cambiar—; `Ingreso por
  persona ARS` y `Costo por persona ARS` viajan tal cual se cargaron, igual que
  `Pauta USD` y `Dólar`.

### Smoke manual

1. **09/09, Noche Astral** (ya cargada, con facturación y dólar) → la ficha se
   ve **igual que antes**: oración, tres fichas, ficha técnica y «Retorno».
   **No** aparece «La cuenta de la noche». La pestaña Pauta no muestra columna
   «Resultado».
2. Una fecha de ramen → `Pauta en Meta` → `Editar` → `Sumar la plata de la
   noche` → Ingreso `27.000`, Costo `15.000`. La vista previa cierra con
   `29 personas × $ 27.000 = $ 783.000 · costo $ 435.000 · margen $ 348.000 ·
   pauta $ 254.127 → quedan $ 93.873`.
3. Guardar → aparece «La cuenta de la noche» con `La noche dejó $ 93.873.`,
   `Cada persona dejó $ 12.000 y la pauta se cubrió con 22 personas.`,
   `Se calculó con 29 personas: 27 contadas y 2 de mesas sin cerrar.` y la
   aclaración de que no es la ganancia del bar.
4. Borrar el dólar y guardar → **se guarda** (no rebota): titular
   `El margen de la noche fue $ 348.000.` y, en ámbar, `Falta el dólar del día
   para pasar la pauta a pesos: por ahora, esto es el margen bruto.`
5. Poner Ingreso `12.000` → `La noche quedó $ 341.127 abajo.` en ámbar, y ni un
   solo `-$` en toda la sección.
6. Cargar Facturación `900.000` → el primer paso pasa a decir `facturación
   $ 900.000` y abajo aparece `El ingreso es la facturación real de la caja:
   manda sobre los $ 27.000 por persona, que daban $ 783.000.` El recuadro
   «Retorno» sigue abajo sin contradecirlo.
7. Fecha futura → el desplegable de plata abre, con ingreso, costo y dólar, pero
   **sin** «Facturación del evento». Los textos hablan en presente («Por ahora
   la noche va dejando …»), **también la vista previa** «Con estos números»
   (`→ por ahora quedan $ 93.873`, nunca `la noche quedó …`).
8. «No tuvo pauta» sobre una fecha sin cargar → queda pelada; `Cambiar` abre el
   form con `0` en Gastado (desde el addendum del 22/09, ver abajo).
9. Pestaña **Pauta** del mes con dos fechas cargadas → columna `Resultado`, la
   línea de la cuenta del mes, la ficha `Resultado` con su base y las dos notas
   al pie (la segunda avisa que la gente del cálculo puede no coincidir con la
   columna «Personas»). Una fecha sin dólar muestra `—` con el motivo.
10. Exportar el mes → las ocho columnas nuevas llenas en las fechas con cuenta y
    **todas vacías** en las que no la tienen; la fila de total
    `… con ingreso y costo cargados (N fechas)` cuadra con la pantalla.

## Addendum 2026-09-22 — Noches orgánicas: la cuenta sin pauta

Pedido del dueño con Ratatuille (14/09): *«fue todo orgánico y debería poder dejarme
cargar eso solo aunque sea 0 en pauta»*. Hasta acá una fecha «No tuvo pauta»
tenía que ir pelada (`sem_no_ads_is_bare`), así que la noche que se llenó sola
—justo la que más interesa saber cuánto dejó— no podía cargar su ingreso ni su
costo por persona.

### La regla nueva (regla 14 de `event-marketing.ts`)

- **Gasto 0 = «No tuvo pauta», y puede traer la plata de la noche**: ingreso y
  costo por persona, la facturación de la caja y la nota.
- **Lo que sigue sin tener sentido con gasto 0**: mensajes y alcance (salen del
  Administrador de anuncios; sin anuncio no existen) y el dólar del día (está
  para pasar la pauta a pesos).
- **El resultado es el margen**, y la cuenta lo dice en palabras:
  `margen $ 854.400 · sin pauta → quedan $ 854.400`. Sin el «sin pauta», un
  margen igual al resultado parece una resta a la que le falta un número.
- **Sin pauta, la facturación sola ya abre la cuenta** (extensión de la regla
  13): no hay recuadro «Retorno» que la muestre, y sin eso quedaría cargada y
  sin dibujarse en ningún lado. Con pauta no cambia nada: las fechas viejas se
  siguen viendo igual.
- **No suma en los totales de la pestaña Pauta**, que son de las fechas CON
  pauta (y su CSV lo dice en el nombre: `Total con pauta que ya pasó, con
  ingreso y costo cargados`). Su resultado se ve en su ficha, en su renglón de
  «Sin pauta» (`Ratatuille 14/09 (dejó $ 854.400)`) y en la planilla, donde va
  con `Pauta ARS` en `0`: no es un dato que falta, es una pauta que no hubo.

### Migración `20260922120000_event_marketing_organic_nights.sql`

- `sem_no_ads_is_bare` → **`sem_no_ads_no_meta_numbers`**: con gasto 0 solo
  exige `messages`, `reach` y `usd_ars_rate` en null. Solo afloja: toda fila que
  cumplía el CHECK viejo cumple el nuevo. Cambia de nombre porque el viejo decía
  lo contrario de la regla.

### Cómo se carga

Dos puertas, porque cada una es el gesto natural de un momento distinto:

1. **Desde la ficha, sobre una fecha marcada «No tuvo pauta»** → botón
   `+ Sumar la plata de la noche`: abre el form con la plata desplegada y el
   foco en «Ingreso por persona». *(Desde el 02/10 es el botón de la caja «La
   cuenta de la noche» —«Cargar la cuenta» / «Completar la cuenta» / «Editar la
   cuenta»—, en todas las fechas.)*
2. **Tipeando `0` en Gastado** (lo que el dueño probó primero) → el form lo
   entiende: la ayuda pasa a `Sin pauta: la noche va sin gasto en Meta.`,
   Mensajes, Alcance y Dólar se **apagan en su lugar** (vacíos, con `—` y el
   porqué debajo) y no viajan. Esconderlos movería el form a cada tecla
   mientras se tipea `0,50`; lo escrito se conserva en el borrador y vuelve si
   el 0 era un error. El vacío sigue siendo un error (`Poné cuánto se gastó. Si
   no hubo pauta, poné 0.`): vacío es «todavía no lo cargué», no «no hubo».

La vista previa distingue los tres estados de Gastado: vacío (`falta la pauta
para cerrar la cuenta`), 0 (un solo renglón `Sin pauta · …` y la cuenta
cerrada) y cualquier otro número. «Lo que decide es el centavo», como en la DB:
`0,004` es sin pauta (`isNoAdsSpend`).

Una noche orgánica con su cuenta se lee como una pauta cargada (firma
`Cargó Nacho B. · …` y `Editar` arriba), pero sin nada de Meta: «La cuenta de la
noche», la nota y un «¿Cómo se calcula?» que no habla de mensajes.

### Smoke manual

1. Ratatuille 14/09 (marcada «No tuvo pauta») → `+ Sumar la plata de la noche` →
   Ingreso `25.000`, Costo `7.200`. Previa: `Sin pauta · …` y
   `48 personas × $ 25.000 = $ 1.200.000 · costo $ 345.600 · margen $ 854.400 ·
   sin pauta → quedan $ 854.400`.
2. Guardar → la ficha dice `La noche dejó $ 854.400.` y `Cada persona dejó
   $ 17.800.`, sin fichas de mensaje/cierre/reserva.
3. Una fecha sin cargar → `Cargar pauta` → Gastado `0` → Mensajes, Alcance y
   Dólar se apagan; el chip `Usar $ 1.550` desaparece. Cambiar Gastado a `50`
   → vuelven con lo que tenían.
4. Pestaña Pauta → `Sin pauta: … Ratatuille 14/09 (dejó $ 854.400)`; el
   resultado del mes **no** cambia.
5. Exportar el mes → la fila de Ratatuille con `Pauta USD 0,00`, la cuenta
   entera y `Pauta ARS 0`.

## Addendum 2026-09-23 — Cumpleaños en «Cómo nos fue»

Pedido del dueño: una sección de cumpleaños que diga, día por día del mes,
cuántos cumples hubo y con cuánta gente; el total del mes y el promedio de
personas por cumple; y poder cargar la **pauta de cumpleaños** (una campaña de
Meta que corre todo el mes, para cualquier fecha) para ver cuánto cierra y qué
falta.

Es la cuarta pestaña: **Por día · Por evento · Pauta · Cumpleaños**
(`?vista=cumples&mes=2026-09`). Las cuentas y los textos viven en
`lib/salon/birthdays-report.ts` (puro, testeado en
`tests/lib/salon-birthdays-report.test.ts`).

### Dos decisiones del dueño (no reabrir)

1. **La pauta se mide contra los cumples RESERVADOS en el mes**
   (`salon_reservations.created_at`, en el calendario del bar), sean para la
   fecha que sean. Es lo que producen los mensajes de ese mes. Los festejados
   en el mes se reservaron en parte con la pauta del anterior: de los 58 de
   septiembre, 12 se reservaron en agosto; y en septiembre se reservaron 11 para
   octubre. La pantalla lo dice: `En septiembre se reservaron 57 cumples: 46
   para septiembre y 11 para octubre.`
2. **Entran todos los cumples, también los reservados dentro de un evento** (13
   en septiembre). Se aclara cuántos fueron dentro de uno.

### Qué cuenta como qué

- **Cumpleaños** = reserva `kind = 'birthday'` **en pie**. Canceladas y no-show
  no cuentan, y se dicen aparte (`No cuentan 4 cumples que se cayeron: 3 se
  cancelaron y 1 no vino.`).
- **Personas** = lo contado al cerrar cada mesa y, si no se cerró, lo reservado
  (`actual_guests ?? estimated_guests`), el mismo criterio que la cuenta de la
  noche. Si no coincide con lo reservado, se dice.
- **Calendario y totales** van por el **día del festejo**. **La pauta**, por el
  día de la reserva (decisión 1).
- **Cierre** = cumples reservados ÷ mensajes. Nunca pasa de 100 %: si hay más
  cumples que mensajes, se dice en palabras. Es un techo, porque cuenta también
  los cumples que llegaron por otro lado.
- **Lo que falta cerrar** = mensajes − cumples reservados: las conversaciones
  que no terminaron en un cumple.
- El mes en curso habla en «Por ahora»; uno que no empezó, en futuro.

### Tabla `birthday_marketing` (migración `20260923120000`)

Una fila por mes (`month` = primer día; unique `(tenant_id, month)`): gastado en
US$ (centavos, **de 1 para arriba**), mensajes, alcance opcional y nota. **No
hay «no tuvo pauta»**: un mes sin campaña de cumpleaños no se carga (sin fila =
«Sin cargar»). RLS `bm_owner_all`, solo dueño, SELECT incluido (es plata), con
GRANT a `authenticated` y revoke a `anon`. Verificada contra la base real: el
anfitrión, el mozo y alguien de otro bar no ven ni escriben; se rechazan el
gasto 0, un día que no sea el 1 y el mes repetido.

Guardar y borrar (`lib/salon/birthday-marketing-actions.ts`) siguen el mismo
contrato que la pauta de eventos: alta con `insert` pelado (23505 → «otro dueño
la cargó»), edición y borrado filtrados por el `updated_at` que se tenía en
pantalla, y `audit_log` en cada cambio.

### La pantalla

1. **Mes** con flechas.
2. **La oración del mes** y tres números grandes: Cumpleaños, Personas y Por
   cumple (promedio con un decimal: `17,3`). Debajo, las aclaraciones: cuántos
   fueron dentro de un evento, los que se cayeron, con qué gente se contó y el
   día con más cumples.
3. **Día por día**: una grilla que arranca el lunes. Cada día dice cuántos
   cumples tuvo (y cuánta gente, desde tablet). El color sube con la cantidad,
   relativo al día más cargado del mes; los días que todavía no pasaron llevan
   borde punteado y hoy lleva un anillo. Tocar un día abre «Por día» en esa
   fecha.
4. **Pauta de cumpleaños**: sin cargar muestra los cumples reservados en el mes y
   «Cargar pauta de cumpleaños». Cargada: la oración, cuatro números (por
   mensaje, de cierre, por cumple, por persona), «Lo que falta cerrar», la ficha
   técnica si hay alcance, el desglose de reservados por mes, la nota y «¿Cómo se
   calcula?». El formulario tiene vista previa con la misma cuenta.

**Exportar** baja `como-nos-fue-<bar>-cumpleanos-2026-09.csv`: un renglón por
día, el total y, abajo, la pauta en dos columnas (dato; valor), con los mismos
números que la pantalla.

### Smoke manual

1. `Cómo nos fue` → `Cumpleaños` → septiembre 2026: `Por ahora, septiembre
   tiene 58 cumpleaños con 1.001 personas…`, `58 · 1.001 · 17,3`, `13 fueron
   dentro de un evento.` y el sábado 19/09 con 6 cumples como el día más
   cargado.
2. Tocar el 19 → abre «Por día» en el sábado 19/09.
3. `Cargar pauta de cumpleaños` → Gastado `300`, Mensajes `400` → la vista previa
   dice `US$ 0,75 por mensaje · 14,3 % de cierre · US$ 5,26 por cumple · …` y
   `343 conversaciones no terminaron en un cumple reservado.`
4. Guardar → la sección muestra lo mismo, con `Cargó <nombre> · …` y el chip
   «Por ahora».
5. Gastado `0` → `Poné cuánto se gastó. Si ese mes no hubo pauta de cumpleaños,
   no la cargues.` y «Guardar» apagado.
6. Exportar → la planilla trae los 30 días, el total `58;1001;17,3` y la pauta.
7. Borrar pauta → vuelve a «Sin cargar».

## Addendum 2026-09-30 — Consolidado por evento y bebida por persona

Dos pedidos del dueño el mismo día, textuales:

- *«un consolidado al lado [de la tira] como para poder comparar todo de forma
  más rápida y decir, por ejemplo, en este 2x1 no nos fue tan bien, este sí,
  en este sí, en este no»*. Boceto que eligió: `Fecha | Pers | Pauta | $/pers |
  Bebida/p | Resultado`, con ✓ / ✗.
- *«también agregar ingreso por bebida por persona. A veces este puede ser 0
  porque tiene por ejemplo el vino incluido, pero a veces es 35 mil pesos más
  bebida»*.

### Tres decisiones del dueño (no reabrir)

1. **D1 — El consolidado compara las fechas del MISMO evento** (cada 2x1 Burger
   Martes). Va en la pestaña «Por evento», al lado de la tira de fechas, con las
   columnas del boceto: una fila por fecha y el Resultado con ✓ / ✗.
2. **D2 — «Nos fue bien» = la noche DEJÓ PLATA.** ✓ si ingreso − costo − pauta
   en pesos da positivo; ✗ si quedó abajo. Sin la cuenta cerrada **no se
   juzga**, y se dice por qué: falta ingreso, costo o dólar, o todavía no pasó.
3. **D3 — La bebida son dos campos por FECHA**: ingreso de bebida por persona y
   costo de bebida por persona. **0 es un valor real** (bebida incluida, el
   vino); vacío = sin cargar. Ejemplo del dueño: el cubierto sale $ 35.000 y la
   bebida se cobra aparte.

Siguen valiendo las de siempre: plata en pesos en la UI (centavos solo en la
DB), negativo en palabras («$ X abajo», con signo solo en el CSV), pantalla =
CSV, faltante no es cero, una fecha vieja se sigue viendo como se veía (la
regla 13) y totales = cociente de sumas.

### La cuenta con bebida

```
personas   = billableGuests          (la bebida la consume la misma gente)
ingreso    = facturación real si está cargada (ya trae la bebida)
             si no: personas × (ingreso por persona + ingreso de bebida por persona)
costo      = personas × (costo por persona + costo de bebida por persona)
             ← también con facturación: la caja dice cuánto entró, no cuánto costó
margen     = ingreso − costo
pauta en $ = gastado USD × dólar del día (0 sin pauta)
RESULTADO  = margen − pauta en $
```

Vacío contra 0:

| Campo | Vacío (sin cargar) | 0 |
|---|---|---|
| Ingreso por persona | Sin facturación, la cuenta no cierra. Con facturación, no hace falta. | Cubierto $ 0. |
| Costo por persona | No cierra. | Costo $ 0. |
| Ingreso de bebida | Con el costo de bebida también vacío: **la cuenta va sin bebida y no la nombra** (las 21 fechas cargadas hasta el 30/09). Con el costo de bebida cargado y sin facturación: no cierra, y el aviso termina en `Si la bebida está incluida, poné 0.` Con facturación: no hace falta. | **Bebida incluida**: `$ 27.000 (bebida incluida)` en la cuenta, `0` en la planilla, `incluida` en el consolidado. |
| Costo de bebida | Con el ingreso de bebida también vacío: sin bebida. Con el ingreso de bebida cargado: no cierra, **también con facturación**. | `+ $ 0 de bebida`: la bebida no cuesta aparte. |

El `?? 0` del motor corre solo cuando la bebida no está en la cuenta o cuando
manda la facturación: **nunca completa un faltante**. El encabezado de
`lib/salon/event-marketing.ts` suma dos reglas:

- **15. La bebida entra entera o no entra.** Con sus dos números vacíos, la
  cuenta es la de siempre y ningún texto la nombra. En cuanto se carga uno,
  hacen falta los dos (salvo el ingreso cuando manda la facturación).
- **16. ✓ / ✗ es el signo del resultado que se LEE** (`resultSign`, redondeado a
  pesos): −$ 0,40 se lee «$ 0» y en $ 0 no hay marca. Es aritmética, no un
  semáforo contra un umbral (regla 8).

### Migración `20260930120000_event_marketing_drinks.sql`

- `+ drink_revenue_per_guest_ars_cents bigint` y `+ drink_cost_per_guest_ars_cents
  bigint`, en centavos de **peso**, de 0 a 100.000.000 (el mismo tope de
  $ 1.000.000 que los otros dos por persona). Los CHECK llevan nombre propio
  (`sem_drink_revenue_per_guest_range`, `sem_drink_cost_per_guest_range`): el
  automático pasaba de 63 caracteres y Postgres lo recortaba.
- Van también en noches **sin pauta**: `sem_no_ads_no_meta_numbers` solo exige en
  null los números de Meta y el dólar, y la bebida es plata de la noche.
- Sin pares en la DB: una sin la otra se guarda y la pantalla dice qué falta.
- Sin GRANT nuevo: los privilegios de `20260915120000` son de TABLA y cubren las
  columnas nuevas (`authenticated` con `sem_owner_all`; `anon`, nada). Sin
  políticas nuevas.
- Reescribe los comentarios de `revenue_per_guest_ars_cents` y
  `cost_per_guest_ars_cents`: ahora dicen que son sin la bebida.
- `types/database.ts` se editó **a mano** (`npm run db:types` está roto): las
  dos columnas en Row, Insert y Update.

**ORDEN DE DEPLOY — primero la migración, después el código.**
`EVENT_MARKETING_DB_SELECT` pide las columnas nuevas y `listEventMarketing` hace
`throw`: si el código sale antes, «Cómo nos fue» entera tira error.

1. Aplicar la migración en el remoto (MCP `apply_migration`, name
   `event_marketing_drinks`), **solo con el OK del dueño**: es DDL en producción.
2. Verificar (solo lectura):
   - `select conname from pg_constraint where conrelid =
     'public.scheduled_event_marketing'::regclass and conname like 'sem_drink%'`
     → 2 filas.
   - `select has_column_privilege('anon', 'public.scheduled_event_marketing',
     'drink_revenue_per_guest_ars_cents', 'SELECT')` → `false`; con
     `authenticated` → `true`.
   - `select count(*) from public.scheduled_event_marketing where
     drink_revenue_per_guest_ars_cents is not null or
     drink_cost_per_guest_ars_cents is not null` → `0`.
3. Merge con el pre-commit en verde, deploy a Vercel y el smoke de abajo.

**Costos viejos con la bebida adentro.** Hasta el 30/09 la ayuda de «Costo por
persona» decía «comida y bebida». Si en una fecha vieja se suma el costo de
bebida sin bajar el costo por persona, la bebida se cuenta dos veces. La ayuda
nueva lo avisa (`Si ya está en «Costo por persona», poné 0.`), pero no se puede
detectar por dato: la pregunta al dueño está en el BACKLOG.

### Dónde se ve

- **La ficha** («La cuenta de la noche»): los pasos llevan la bebida (`65
  personas × ($ 18.000 + $ 6.000 de bebida) = $ 1.560.000 · costo 65 ×
  ($ 7.000 + $ 2.500 de bebida) = $ 617.500 · …`), lo que falta se dice en
  palabras (`Falta el costo de bebida por persona para sacar el resultado de la
  noche.`), la nota de la facturación aclara que la caja ya trae la bebida y
  «¿Cómo se calcula?» la nombra. **Sin bebida, la ficha no cambia ni una
  palabra.**
- **El formulario** (desplegable «Sumar la plata de la noche»): dos campos
  después de «Costo por persona», **sin placeholder** (un «0» gris se leería
  como «incluida»). Grilla: cubierto | costo · bebida | costo de bebida ·
  facturación | dólar. Ayudas: `La que se cobra aparte, en promedio. 0 si está
  incluida, ej. el vino.` y `Lo que cuesta la bebida de cada persona, también la
  incluida. Si ya está en «Costo por persona», poné 0.` Tipear «incluida» en el
  ingreso de bebida contesta `Si la bebida está incluida, poné 0.` «Quitar la
  plata» vacía los seis números. Se cargan también en fechas futuras y en noches
  sin pauta.
- **Pestaña «Pauta»**: la base del resultado suma `(1 con bebida)`, aparece la
  nota `Donde se cargó la bebida, el ingreso y el costo la incluyen; una fecha
  con la bebida a medio cargar no suma hasta completarla.` y la celda «—» del
  Resultado nombra TODO lo que falta, dólar incluido (`faltan el ingreso y el
  costo por persona, y el dólar del día`; antes decía solo `falta el ingreso por
  persona`).
- **Por evento → el consolidado**, al lado de la tira (a la izquierda, columna
  fija de 32rem, desde un contenedor de 64rem) y arriba en el celular. Es
  container query y no breakpoint: plegar la barra lateral cambia el ancho sin
  cambiar la pantalla (a 1280 con la barra abierta van apilados; plegándola, lado
  a lado). Debajo de 30rem la tabla pasa a tarjetas. La tira se adapta sola: en
  menos de 56rem la barra de cada fecha va en su propio renglón.
- **Planillas**: día, evento y mes suman `Ingreso de bebida por persona ARS` y
  `Costo de bebida por persona ARS` entre `Costo por persona ARS` e `Ingreso ARS`
  (vacío = sin cargar; `0` = incluida; con centavos si los tiene; viajan también
  en fechas futuras). El bloque de la cuenta pasa a 10 columnas, que salen juntas
  o no sale ninguna. La del evento suma la columna `¿Dejó plata?` (entre
  `Todavía no pasó` y `Pauta USD`) y una fila de total. **Cualquier Excel armado
  por posición se rompe.**

### El consolidado, en detalle

> Desde el 02/10/2026 el consolidado se llama **«Rentabilidad»** y la tira
> «Todas las fechas», **«Conversión»**; cada uno baja su propia planilla (la
> planilla mezclada del evento ya no existe). Ver el addendum 2026-10-02.

Todo sale armado de `lib/salon/event-consolidated.ts` (puro, reglas C1–C8 en su
encabezado); el componente solo dibuja.

- **Filas**: las fechas que ya pasaron, con reservas o con pauta gastada, desde
  la PRIMERA que tiene fila de pauta. Hoy y lo que viene van a una nota (`Las 4
  fechas que vienen se juzgan cuando pasen.`); las anteriores con reservas, a
  otra (`Antes del 12/09 no se cargó la plata: 29/08 · 31/07.`); las vacías no
  aparecen. Sin ninguna fila no hay consolidado y la tira va a lo ancho.
- **Pers = la gente de la cuenta** (`billableGuests`), para que Pers × $/pers dé
  el ingreso. Puede no coincidir con la tira (15/09: 65 contra 62) y una nota al
  pie lo dice, solo si pasa.
- **Resultado**: ✓ `$ 355.979` · ✗ `$ 136.488 abajo` en ámbar · `$ 0` sin marca
  · sin juzgar, con el motivo corto (`sin cargar`, `ninguna reserva`, `sin gente`,
  `falta el costo de bebida`, `faltan ingreso, costo y dólar`…). «Sin gente» va
  antes que «sin cargar»: no se pide plata que no arreglaría la cuenta. El lector
  oye la frase entera (`La noche dejó $ 355.979.`, `Sin juzgar: …`).
- **Las fechas viejas sin bebida se juzgan** (la bebida no está entre lo que D2
  pide) con `—` en Bebida/p y una nota. Con facturación real, $/pers y Bebida/p
  dicen `caja`: el precio tipeado no hizo la cuenta.
- **Orden cronológico**, de la más nueva a la más vieja, como la tira. Sin
  ranking: una barra con signo sobre un eje común (con 2 juzgadas o más) deja ver
  la mejor y la peor.
- **Desglose**: tocar la fecha abre la cuenta de la ficha tal cual
  (`nightResultReport`), y se pueden abrir varias para comparar. Termina en
  `Ver la noche →` (Por día de esa fecha).
- **Total**, solo con 2 juzgadas o más y sobre ellas: sumas y cocientes de sumas.
  $/pers y Bebida/p solo si todas lo tienen y ninguna usa la caja. Las noches sin
  pauta **sí suman**: es el total del evento, otra base que la pestaña Pauta
  (regla 14), y lo nombra.
- **Notas al pie**, en orden y solo si aplican: lo que viene, las anteriores, la
  gente de la cuenta, la caja, la bebida (`La bebida no está cargada en ninguna
  fecha…` o `Sin la bebida cargada: 08/09 · 01/09. …`) y `No es la ganancia del
  bar: …`.

### Correcciones de la revisión (30/09)

- **La fila de total de la planilla no cerraba.** La pauta y el resultado se
  redondeaban por separado: en Noche Astral la pauta es 814.068,5 y el
  resultado 636.131,5, los dos subían medio peso e Ingreso − Costo − Pauta daba
  636.131 contra un Resultado de 636.132. Ahora se redondean UNA vez las sumas
  parciales de la cuenta (ingreso, margen y resultado, que es el de la pantalla)
  y el costo y la pauta salen por diferencia: `814.068`. Se descartó armar el
  margen como «ingreso − costo» ya redondeados: con centavos en el cubierto o el
  costo, una serie sin pauta terminaba con `Pauta ARS 1` al lado de `Pauta USD
  0,00`. Las filas por fecha y la ficha siguen redondeando cada número por su
  lado (09/09: `margen $ 513.000 · pauta $ 271.669 → quedan $ 241.332`):
  tocarlas cambia fechas viejas (regla 13) y lo decide el dueño (BACKLOG).
- **La nota «La bebida no está cargada en ninguna fecha»** salía aunque una fila
  mostrara la bebida (una fecha sin juzgar: el 15/09 del paso 6 de abajo, o una
  a la que le falta el dólar). Ahora sale solo si ninguna fila de la tabla tiene
  algo de la bebida; si no, va la lista de las juzgadas sin ella.
- **El lector no oía el monto del total** en $/pers ni en Bebida/p: el texto
  para el lector reemplaza al visible y decía solo «promedio de las 3 fechas,
  sobre 152 personas». Ahora empieza por el monto.
- **Guarda de desborde de la tabla.** Con montos anchos (una pérdida de 7
  cifras, centavos en $/pers y en Bebida/p, pauta de 4 cifras) la tabla mide
  516 px en una columna de 510: se salía 6 px de la tarjeta y, apilada, le daba
  hasta 35 px de scroll horizontal a la página. La envoltura pasó a `relative
  overflow-x-auto` y lo que sobra se desplaza adentro. El `relative` hace falta:
  los `sr-only` (son `absolute`) quedaban fuera del recorte y seguían corriendo
  la página 24 px con la sección en 482 px (medido en Chrome con Inter y el CSS
  real). Con los datos del 2x1 no hay scroll en ningún ancho.

### Piezas

| Qué | Dónde |
|---|---|
| La cuenta con bebida, `nightGap`, `nightResultReason`, textos, mes y CSV (reglas 13–16) | `lib/salon/event-marketing.ts` |
| Consolidado: veredicto por fecha, filas, total, notas y la fila de total de la planilla | `lib/salon/event-consolidated.ts` |
| Planilla del evento (`¿Dejó plata?` y fila de total) | `lib/salon/events-report.ts` → `templateReportToCsv` |
| Schemas, mapeo a la DB y mensajes | `lib/salon/event-marketing-schemas.ts` |
| Borrador del form (`withoutMoney`, ayudas, «incluida» → poné 0) | `lib/salon/event-marketing-draft.ts` |
| Auditoría (`auditNumbers` suma la bebida) | `lib/salon/event-marketing-actions.ts` |
| UI | `_components/event-consolidated.tsx` (nuevo), `como-nos-fue-dashboard.tsx` (EventView), `editions-strip.tsx`, `marketing-form.tsx`, `marketing-report.tsx` (exporta `MathStep`), `event-marketing-section.tsx`, `marketing-month-view.tsx` |
| Migración y tipos | `supabase/migrations/20260930120000_event_marketing_drinks.sql`, `types/database.ts` |
| Tests | `tests/lib/salon-event-consolidated.test.ts`, `salon-event-marketing-drinks.test.ts`, `salon-event-marketing-drinks-form.test.ts` (nuevos); `salon-event-marketing*.test.ts` y `salon-events-report.test.ts` (actualizados); `tests/rls/scheduled-event-marketing.test.ts` (rango del CHECK, 0 = incluida, sin pauta; corre solo en el job `rls`) |

`lib/salon/queries.ts`, la ruta de exportar, `night-card.tsx`, `money-field.tsx`
y `page.tsx` no cambian: toman las columnas nuevas del
`EVENT_MARKETING_DB_SELECT` y la ruta ya llamaba `templateReportToCsv(report,
report.marketing)`.

### Smoke manual

Datos al 30/09 (contrastar con SQL si cambió la gente).

1. **Por evento → 2x1 Burger Martes, a 1440 con la barra lateral** → el
   consolidado a la izquierda y la tira a la derecha. Titular `Dejó plata en 2
   de 3 fechas con la cuenta cerrada. 2 fechas sin juzgar.` Filas: 29/09 `sin
   cargar` · 22/09 `faltan ingreso, costo y dólar` · 15/09 ✓ `$ 355.979` ·
   08/09 ✓ `$ 194.515` · 01/09 ✗ `$ 136.488 abajo` (ámbar). Total `152 ·
   US$ 301,48 · $ 12.230 · — · $ 414.006` y debajo `$ 2.724 por persona`.
   Cuatro notas: `Las 4 fechas que vienen se juzgan cuando pasen.`, la de la
   gente de la cuenta, `La bebida no está cargada en ninguna fecha: …` y `No es
   la ganancia del bar: …`.
2. **Tocar 01/09 y 15/09** → se abren los dos desgloses. El del 01/09: `28
   personas × $ 8.500 = $ 238.000 · costo $ 154.000 · margen $ 84.000 · pauta
   $ 220.488 → la noche quedó $ 136.488 abajo`. `Ver la noche` lleva a Por día
   01/09 con la misma cuenta.
3. **Anchos** → a 1280 con la barra lateral, apilados; plegándola, lado a lado.
   A 360: tarjetas, sin scroll horizontal. En la tira de Pizza libre, la barra
   del 21/09 (104 personas) no pisa nada.
4. **Por día 15/09 → Editar → Sumar la plata de la noche** → aparecen «Ingreso
   de bebida por persona» y «Costo de bebida por persona», vacíos y sin «0».
   Tipear `6.000` y `2.500`: la previa dice `65 personas × ($ 14.500 + $ 6.000
   de bebida) = $ 1.332.500 · costo 65 × ($ 6.500 + $ 2.500 de bebida) =
   $ 585.000 · margen $ 747.500 · pauta $ 164.021 → quedan $ 583.479`. Guardar
   → la ficha dice `La noche dejó $ 583.479.`; el consolidado, ✓ `$ 583.479`
   con Bebida/p `$ 6.000`, el total `$ 641.506` y la nota `Sin la bebida
   cargada: 08/09 · 01/09. Ahí el resultado sale solo del ingreso y el costo por
   persona.` En la pestaña Pauta de septiembre, la base dice `(1 con bebida)` y
   aparece la nota de bebida.
5. **Ingreso de bebida `incluida`** → el campo dice `Si la bebida está incluida,
   poné 0.` Con `0`: la cuenta dice `$ 14.500 (bebida incluida)`, el
   consolidado `incluida` y el resultado `$ 193.479`. Exportar el día 15/09:
   `Ingreso de bebida por persona ARS` dice `0`.
6. **Borrar el costo de bebida y guardar** → se guarda igual. La ficha dice en
   ámbar `Falta el costo de bebida por persona…`; el consolidado, `falta el
   costo de bebida`; el titular pasa a `Dejó plata en 1 de 2 fechas con la cuenta
   cerrada. 3 fechas sin juzgar.` y la nota sigue siendo la lista `Sin la bebida
   cargada: 08/09 · 01/09. …` (nunca «en ninguna fecha», con el 15/09 mostrando
   `incluida`). Volver a dejar el 15/09 como estaba: los dos de bebida vacíos.
7. **Ratatuille** → dos ✓ `sin pauta` (`$ 925.600` y `$ 936.000`) y el total
   `$ 1.861.600`. En la pestaña Pauta, el resultado del mes **no** cambia
   (regla 14).
8. **Merienda y Arte** → `Todavía no hay ninguna fecha con la cuenta cerrada.` y
   `Antes del 12/09 no se cargó la plata: 29/08 · 31/07.` **Comida Coreana** →
   no hay consolidado y la tira va a lo ancho.
9. **Exportar el evento (2x1)** → la columna `¿Dejó plata?` dice 4 veces `sin
   juzgar: todavía no pasó`, después `sin juzgar: sin cargar`, `sin juzgar:
   faltan ingreso, costo y dólar`, `sí`, `sí` y `no`; las 2 columnas de bebida
   van antes de `Ingreso ARS`, y la última fila es:

   ```
   Total con la cuenta cerrada (3 fechas);;;;;;;;;;2 de 3;301,48;;;;;;;;;;;152;12230;;;;1859000;977700;881300;467294;414006;
   ```

   **Exportar Noche Astral** → la fila de total termina en
   `2840000;1389800;1450200;814068;636132;`: Ingreso − Costo − Pauta da justo
   el Resultado.
10. **Exportar día y mes** → las 2 columnas nuevas antes de `Ingreso ARS`,
    vacías donde no se cargó la bebida (el `0` de la incluida se ve en el paso 5).
11. **Pestaña Pauta, septiembre**, con el 15/09 de vuelta como estaba (paso 6)
    → la base ya no dice `con bebida` y la nota de bebida no aparece.
12. **Teclado + VoiceOver y tema oscuro** → Tab recorre los botones de fecha y
    después la tira. Se oye «Personas de la cuenta», «La noche quedó $ 136.488
    abajo.» y, en el total, «Ingreso por persona, $ 12.230, promedio de las 3
    fechas, sobre 152 personas».
13. **Montos anchos (con DevTools, sin tocar datos)** → cambiar el texto de un
    Resultado a `$ 1.730.488 abajo` y el de un $/pers a `$ 27.500,50`: la tabla
    no se sale de la tarjeta (lo que sobra se desplaza adentro) y, con la ventana
    en ~520 px, la página no gana scroll horizontal.
14. **Como cajero o host** → la página no se sirve. Por SQL, un `select` de las
    columnas nuevas devuelve `[]`.

## Addendum 2026-10-02 — Comentarios de los socios: grupos privados, la cuenta siempre, Rentabilidad y Conversión, y la dona

Los socios leyeron «Cómo nos fue» y dejaron siete comentarios, textuales:

- **C1 (Por día)** *«usamos los templates para ver en el calendario cuando hay
  una "merienda libre" o "pizza libre", y el reporte lo toma como un evento que
  se pautó. Al mismo tiempo te da la opción de poner "no se pautó", no sería
  problema. Pero deberían salir del reporte porque estamos viendo EVENTOS.»*
- **C2 (Por día, 22/09)** *«no entiendo porque a veces hace "la cuenta de la
  noche" y a veces no.. Para el ojo de los que leemos los reportes, es ideal que
  siempre tenga la misma info»* (Ratatuille la mostraba y el 2x1 no).
- **C3 (Por evento)** *«El resumen de la "ultima fecha", me parece al pedo y
  confuso. Lo puedo ver, por dia, y seleccionando esa noche particular.»*
- **C4 (Por evento)** *«Estos cuadritos son la clave, y deberian ser exportables
  ambos. Pero el reporte que sale, es como una mezcla sin forma de ambos
  reportes. Estaria bueno ver, con el cuadro de la izquierda rentabilidad. Con
  el cuadro de la derecha, conversión.»*
- **C5 (Por evento)** y **C6 (Pauta)**: un gráfico de torta con la participación
  de «Pauta, costo, ganancia».
- **C7 (Cumpleaños)** *«Cuando podamos el objetivo seria linkear el gasto de la
  mesa, para ver la rentabilidad de los cumpleaños tambien»*.

### Decisiones (no reabrir)

1. **C1 — Tilde por FECHA**: «Grupo privado — no sale en Cómo nos fue»
   (`scheduled_events.private_group`). Nace tildado si la fecha la crea una
   reserva especial pidiendo un formato (`ensure_scheduled_event_for_template`)
   o si el formato está marcado «Se usa para grupos privados»
   (`scheduled_event_templates.default_private_group`; Merienda Libre). Pizza
   libre es MIXTO (hay noches abiertas con pauta): no se excluye por formato. Un
   grupo privado SIGUE ocupando cupo (calendario, cupos por servicio,
   comisiones, puntos por asistencia) y sus cumples siguen contando en
   Cumpleaños: solo sale del reporte de EVENTOS. No se le pide pauta.
2. **C2 — «La cuenta de la noche» SIEMPRE** en la ficha de cada evento, con la
   misma estructura y un botón para cargarla cuando falta. Reemplaza a la regla
   13 del 19/09 («una fecha vieja se sigue viendo como se veía»).
3. **C3 — Sin el hero «Última fecha»** en Por evento.
4. **C4 — Los dos cuadros se llaman RENTABILIDAD (izquierda) y CONVERSIÓN
   (derecha)**, cada uno con su «Exportar», que baja exactamente lo que muestra.
   La planilla mezclada se va.
5. **C5/C6 — Una dona** de pauta / costo / resultado sobre el ingreso: una por
   evento (sus fechas con la cuenta cerrada) y una del mes en Pauta.
6. **C7 — No se hace ahora**: no hay en la base un gasto por mesa que se pueda
   atar a un cumple. Plan en el BACKLOG.

### C1 — Grupos privados

**Migración `20261002120000_private_group_events.sql`** (sin datos):

- `scheduled_events.private_group boolean not null default false` y
  `scheduled_event_templates.default_private_group boolean not null default
  false`, con sus comentarios.
- `ensure_scheduled_event_for_template` idéntica a la de `20260901003129` salvo
  `private_group = true` en el insert ad-hoc. Si el formato ya estaba ese día,
  devuelve esa fecha sin tocarla. Se repiten los permisos y se le saca EXECUTE a
  `anon` (el default privileges se lo daba; nunca le sirvió).
- **Invariante «un grupo privado no lleva pauta ni la plata de la noche»**, con
  dos triggers SECURITY DEFINER (el anfitrión y el cajero marcan desde el
  calendario y no ven la pauta por RLS):
  - marcar privada una fecha con plata (solo en la transición a privada) →
    `private_group_has_money`;
  - cargar plata en una fecha privada → `event_is_private_group`.
  «Plata» = gasto > 0 o cualquier número de la noche. Una «No tuvo pauta» pelada
  convive con el tilde. Si las dos cosas pasan **al mismo tiempo**, lo cubre un
  lock: el trigger de la pauta toma `for share` sobre la fila de la fecha, que
  choca con el UPDATE que la marca; el que llega segundo espera y rebota con su
  error (con dos EXISTS sin lock, los dos pasaban y quedaba una privada con
  pauta). Ese trigger es AFTER, así corre después de la RLS: al dueño de otro
  bar no le dice si una fecha ajena es privada.
- De paso, el comentario de `usd_ars_rate` deja de decir «Obligatorio si hay
  facturación» (BACKLOG del 30/09).
- **RLS y GRANT sin cambios**: no hay tablas nuevas; las columnas quedan
  cubiertas por los GRANT de tabla y por `sev_staff_write` (fecha: owner,
  cashier, host) y `set_owner_write` + `set_host_update` (formato).
- `types/database.ts` a mano (`npm run db:types` sigue roto).

**ORDEN DE DEPLOY: primero la migración, después el código** (las queries piden
las columnas nuevas). El **paso de datos del HUB va aparte**, con el OK del
dueño. **Aplicado el 02/10/2026 con criterio conservador** (esconder del
reporte un evento real es peor que dejar un grupo privado a la vista, que se
destilda en dos segundos):

- Merienda Libre → «Se usa para grupos privados», y sus 4 fechas privadas.
- Pizza libre (es mixto): privada solo si no tiene pauta > 0 ni plata **y**
  además ya pasó, o nació de una reserva especial (`full_bonus_active = false`),
  o su cupo es justo el del grupo (`capacity` ≤ personas reservadas).

Resultado: 1 formato y 16 fechas (4 Merienda Libre + 12 Pizza libre). Siguen
como evento Pizza libre 03/09 y 21/09 (tuvieron pauta) y 06/10 y 05/12 (futuras,
con el cupo de 140 de una noche abierta). Ninguna privada quedó con plata.

**Dónde se ve:**

- **Por día**: su gente no desaparece. Va en su propia franja (`kind:
  'private'` de `aggregateDayReport`), después de los eventos y antes de «Sin
  evento», con el chip «🔒 Grupo privado», la nota *«No sale en los reportes de
  eventos: ocupa lugar en el salón, pero no es un evento.»*, los tres números,
  el muro y la asistencia. Sin «Pauta en Meta», sin «La cuenta de la noche» y sin
  link a Por evento: su link es «Ver en el calendario» (ahí se cambia el
  tilde). Los totales de la noche la cuentan. Un grupo privado sin nadie (ni en
  pie ni caído) no se dibuja. «Sin evento» se promueve a protagonista solo si
  no hubo ni eventos ni grupos privados. La planilla del día lo rotula
  `Pizza libre (grupo privado)` con las columnas de pauta vacías.
- **Por evento**: un grupo privado no es una edición (`aggregateEditions` lo
  descarta; `TemplateReport.privateEditions` lo cuenta). Debajo de los dos
  cuadros, una nota: *«No cuentan 14 fechas de grupo privado: ocupan lugar en el
  salón, pero no son eventos. Se ven en «Por día».»* (las dos planillas la
  repiten al final). El selector no ofrece un formato con todas sus fechas
  privadas, ni uno «Se usa para grupos privados» sin fechas; por link directo
  dice *«Todas las fechas de Merienda Libre son de grupos privados»*.
- **Pauta**: no suma, no se pide en pendientes y no va a la planilla
  (`getMonthMarketingReport` devuelve los privados aparte, en `privateGroups`).
  Al pie: *«No cuentan 4 fechas de grupo privado: Pizza libre 17/09 · … ·
  Merienda Libre 30/09. Ocupan lugar en el salón, pero no son eventos: se ven en
  «Por día».»* En los pendientes, una fecha sin fila de pauta ofrece un tercer
  botón **«🔒 Grupo privado»** (dueño; optimista con Deshacer 6 s, como «No tuvo
  pauta»): la fecha sale del recuadro, de los totales y de la lista, y pasa al
  pie. Una fecha con pauta no lo ofrece (y la base lo rebota igual).
- **Cumpleaños**: los cumples de un grupo privado cuentan como cualquiera, pero
  ya no «dentro de un evento» (septiembre: 73 cumples, «15 fueron dentro de un
  evento», antes 18).
- **Calendario**: el tilde está en el editor de la fecha y en el diálogo de
  programar (arranca como diga el formato; en la edición viene de la fecha), y
  la columna «Grupos privados» en Formatos. Los chips del mes y de la agenda
  llevan un candado y el lector oye «(grupo privado)».

`upsertScheduledEvent` aplica el default del formato en un alta que no trae el
tilde y no lo toca en una edición que no lo trae (un cliente viejo no puede
destildar sin querer). `setEventPrivateGroup` (owner) es un SET idempotente, con
audit `scheduled_event.private_group_set`. Los códigos de los triggers se
traducen en `privateGroupErrorMessage` (`lib/salon/private-groups.ts`).

### C2 — «La cuenta de la noche», siempre (regla 13 nueva)

Una caja propia (`night-account-box.tsx`), **debajo de toda la sección «Pauta en
Meta»**, con la misma anatomía en todas las fechas: título, estado, lo que haya y
un botón. El estado lo decide `nightAccountView` y nada más:

| Estado | Cuándo | Indicador (pasada / hoy-futura) | Botón |
|---|---|---|---|
| `sin-cargar` | ningún dato de la noche (sin fila, o fila sin ingreso, costo, bebida ni facturación) | «Sin cargar» en ámbar / — | Cargar la cuenta |
| `incompleta` | algo cargado y el resultado no cierra | «Incompleta» / «Por ahora» | Completar la cuenta |
| `completa` | el resultado cierra | — / «Por ahora» | Editar la cuenta |
| `sin-gente` | ya pasó y no hubo nadie con quien multiplicar | — | ninguno |

- Sin nada cargado, la frase nombra TODO lo que falta: *«Faltan la pauta, el
  ingreso y el costo por persona para saber si la noche dejó plata.»* (sin
  fila) · *«Faltan el ingreso y el costo por persona, y el dólar del día, …»*
  (pauta sin dólar: el 2x1 del 22/09) · *«Faltan el ingreso y el costo por
  persona …»*. Hoy o a futuro: *«Todavía no se cargó. El ingreso y el costo por
  persona se pueden cargar antes: el cubierto se sabe de antemano.»*
- `hasNightAccount` = algún dato por persona o la facturación real, **con o sin
  pauta** (el dólar solo no cuenta). La planilla y la vista previa preguntan lo
  mismo: con facturación sola salen «Personas del cálculo» e «Ingreso ARS» y lo
  que falta va vacío.
- Los tres botones abren el MISMO formulario con «la plata de la noche»
  desplegada; el foco cae en «Gastado» si está vacío (se necesita, aunque sea
  0) y si no en el primer campo de plata vacío. Al cerrar, el foco vuelve al
  botón que lo abrió.
- «¿Cómo se calcula?» se parte en dos: el de la pauta (`howItsCalculated`, vacío
  sin pauta) y el de la cuenta (`nightHowItsCalculated`).
- Se va el «+ Sumar la plata de la noche» de las fechas «No tuvo pauta»: lo
  reemplaza el botón de la caja.

### C3 — Por evento sin «Última fecha»

Arriba van directo el selector y los dos cuadros. La oración de estado queda
solo cuando no hay ninguna fecha terminada con reservas. La leyenda del muro ya
no aparece en Por evento (no hay muro).

### C4 — Rentabilidad y Conversión (pantalla = CSV)

- **Rentabilidad** (`event-consolidated.ts`): *«Cuánto dejó cada fecha: el
  ingreso, menos el costo y la pauta.»* Su planilla
  (`eventProfitabilityToCsv`): `Fecha;Personas de la cuenta;Ingreso por persona
  ARS;Ingreso de bebida por persona ARS;Costo por persona ARS;Costo de bebida por
  persona ARS;Ingreso ARS;Costo ARS;Margen ARS;Pauta USD;Dólar;Pauta ARS;Resultado
  ARS;¿Dejó plata?`. Las filas son las del cuadro, en su orden; la fila de total
  solo si el cuadro la muestra; después un renglón vacío y sus notas.
- **Conversión** (`event-conversion.ts`, `buildEventConversion` arma la tira y
  su planilla): *«Cuánta gente trajo cada fecha y cuánto costó traerla.»* Al
  lado del título, «9 fechas» (sin los privados). Planilla: `Fecha;Estado;Personas;
  Reservas;Personas por reserva;Diferencia con la anterior;Fecha anterior;Pauta
  USD;Mensajes;Costo por mensaje USD;% de cierre;Costo por reserva USD;Estado de
  la pauta`, primero las fechas de la tira, después las vacías, y abajo el total
  con mensajes cargados, la mejor y el promedio. La segunda línea de cada fecha
  suma el costo por mensaje (`54 mensajes a US$ 1,44`). Los tres cocientes van
  en la planilla solo si la línea los dice: sin los mensajes, con 0 o sin
  ninguna reserva en pie, la línea lo dice en palabras y esas celdas van vacías
  (las dos deciden con `pastEditionQuotients`).
- Ruta: `GET /api/como-nos-fue/export?slug&vista=evento&evento=<uuid>&cuadro=
  rentabilidad|conversion`. Sin `cuadro` → 400 `invalid_cuadro`. Archivos:
  `como-nos-fue-hub-2x1-burger-martes-rentabilidad.csv` / `…-conversion.csv`.
- El «Exportar» general no se dibuja en Por evento; cada cuadro lleva el suyo
  (nombre accesible `Exportar Rentabilidad de 2x1 Burger Martes`).

### C5/C6 — La dona «Cómo se repartió el ingreso»

`lib/salon/money-share.ts` (puro) y `money-share-donut.tsx` (SVG a mano: un
`<circle>` por porción con `stroke-dasharray`, sin recharts y sin animación).
Así la dona sale entera en el HTML del server: con recharts el server mandaba
solo el riel gris hasta hidratar, que es el dibujo de «quedó abajo». Tokens
propios `--viz-pauta`, `--viz-costo`, `--viz-resultado` (claro, oscuro y
`.force-light`), validados para contraste y daltonismo. Solo el dibujo va
`aria-hidden`: el lector oye el centro (el ingreso, que en Por evento no está
escrito en otro lado), la leyenda y la oración.

- El todo es el INGRESO: pauta + costo + resultado, siempre en ese orden. % con
  un decimal que suman 100,0. Se llama «Resultado», no «ganancia» (regla 11), y
  lleva el disclaimer.
- **Por evento**: debajo de Rentabilidad, sobre las fechas juzgadas (✓ / ✗ / $ 0);
  con 2 o más, los mismos montos que la fila de total de su planilla.
- **Pauta**: después de las fichas, sobre la cuenta del mes (fechas CON pauta,
  con ingreso, costo y dólar). Las noches sin pauta no entran y una nota lo
  dice.
- **Pérdida**: una torta no tiene porciones negativas. El aro queda vacío, el
  centro dice `$ 73.600 / abajo` en ámbar y la oración lo cuenta: *«La pauta y el
  costo ($ 423.600) se llevaron más que todo el ingreso ($ 350.000): faltaron
  $ 73.600.»*
- **Sin la cuenta cerrada** no hay dona (faltante no es cero). **Sin pauta**, la
  pauta dice «sin pauta · 0 %».

### C7 — Rentabilidad de los cumpleaños

No se hace ahora. Al 02/10 no hay en la base ningún gasto de mesa atado a una
reserva (`salon_reservations` solo tiene la seña; `table_sessions`/`tickets` son
el piloto de mayo-junio sin vínculo a reservas; `visits` es por cliente). Plan y
decisiones pendientes en el BACKLOG.

### Piezas

| Qué | Dónde |
|---|---|
| Migración (columnas, ensure, triggers) | `supabase/migrations/20261002120000_private_group_events.sql`, `types/database.ts`, `lib/salon/types.ts` |
| Palabras y notas de grupos privados, errores de los triggers | `lib/salon/private-groups.ts` |
| Franja privada del día, ediciones sin privados, planilla del día | `lib/salon/events-report.ts` |
| Queries (día, evento, mes, selector) | `lib/salon/queries.ts` |
| Cumpleaños sin privados «dentro de un evento» | `lib/salon/birthday-queries.ts`, `lib/salon/birthdays-report.ts` |
| Rentabilidad y su planilla | `lib/salon/event-consolidated.ts` |
| Conversión y su planilla | `lib/salon/event-conversion.ts` |
| Los dos cuadros y su «Exportar» | `lib/salon/event-cuadros.ts`, `app/api/como-nos-fue/export/route.ts` |
| Regla 13 nueva, `nightAccountView`, «¿Cómo se calcula?» en dos | `lib/salon/event-marketing.ts`, `lib/salon/event-marketing-draft.ts` |
| La dona | `lib/salon/money-share.ts`, `_components/money-share-donut.tsx`, `app/globals.css` |
| UI | `_components/night-account-box.tsx`, `event-marketing-section.tsx`, `marketing-report.tsx`, `marketing-form.tsx`, `como-nos-fue-dashboard.tsx`, `event-consolidated.tsx`, `editions-strip.tsx`, `cuadro-export-button.tsx`, `night-card.tsx`, `marketing-month-view.tsx` |
| Tilde en el calendario y Formatos | `eventos/programados/_components/scheduled-event-form.tsx`, `template-drop-dialog.tsx`, `scheduled-events-month.tsx`, `[id]/page.tsx`, `eventos/templates/_components/templates-editor.tsx` |
| Acciones | `lib/salon/actions.ts` (`upsertScheduledEvent`, `upsertScheduledTemplate`), `lib/salon/event-marketing-actions.ts` (`setEventPrivateGroup`), `lib/salon/schemas.ts`, `lib/salon/humanize.ts` |

### Tests

- Nuevos: `salon-private-groups.test.ts`, `salon-event-cuadros.test.ts`,
  `salon-night-account.test.ts`, `salon-money-share.test.ts` (datos reales del
  02/10 sin PII en `salon-como-nos-fue-fixtures.ts`, con ids sintéticos),
  `salon-private-group-schemas.test.ts` (el tilde: `'false'` no es `true`, y sin
  el campo no se pisa) y `tests/rls/private-group-events.test.ts` (corre en el
  job `rls`).
- Actualizados por las decisiones: la regla 13 vieja (`salon-event-marketing*`),
  el título y las notas del consolidado, la planilla mezclada (reemplazada por
  las de los dos cuadros) y dos fixtures con `private_group: false`.

### Smoke manual

> Números del 02/10/2026 ~15:30 con el paso de datos aplicado. La base está
> viva: contrastar con SQL del día. Lo que tiene que cerrar siempre es pantalla =
> CSV.

1. **Por día 22/09** → las dos fichas tienen «LA CUENTA DE LA NOCHE». 2x1 Burger
   Martes: «Sin cargar» en ámbar, *«Faltan el ingreso y el costo por persona, y
   el dólar del día, para saber si la noche dejó plata.»* y «Cargar la cuenta»;
   tocarlo abre el formulario con la plata desplegada y el foco en «Ingreso por
   persona»; Esc devuelve el foco al botón. Ratatuille: *«La noche dejó
   $ 925.600.»* y «Editar la cuenta».
2. **Por día 18/09** → Sushi en pasos (60 / 24), después la franja **Pizza libre
   · 🔒 Grupo privado** (69 / 2, sin pauta ni cuenta, «Ver en el calendario»),
   después Sin evento (2 / 1). Exportar el día: `Pizza libre (grupo privado)`
   con las columnas de pauta vacías.
3. **Por evento → 2x1 Burger Martes** → sin «Última fecha». Rentabilidad (total
   `$ 476.894`) con la dona debajo: `$ 1.971.000 de ingreso · 24,1 % / 51,7 % /
   24,2 %` y *«De cada $ 100 que entraron, $ 24 se fueron en pauta, $ 52 en costo
   y quedaron $ 24.»* Conversión «9 fechas», con `54 mensajes a US$ 1,44` en la
   del 29/09. Sin «Exportar» arriba. A 1280 con la barra abierta van apilados;
   plegada, lado a lado. A 360, sin scroll horizontal.
4. **Exportar Rentabilidad** → `como-nos-fue-hub-2x1-burger-martes-rentabilidad.csv`:
   las 5 fechas del cuadro, `Total con la cuenta cerrada (3 fechas);152;12230;;;;
   1971000;1019700;951300;301,48;;474406;476894;2 de 3` y las notas. **Exportar
   Conversión** → `…-conversion.csv`: las 5 de la tira, las 4 vacías y
   `Total con mensajes cargados (5 fechas);;;63;;;;427,04;376;1,14;16,8;6,78;`.
   Un link viejo sin `cuadro` → 400.
5. **Por evento → Pizza libre** → «2 fechas · 166 personas» en el selector,
   dona `$ 2.736.000 · 18,4 % / 44,8 % / 36,8 %` y, debajo de los cuadros, *«No
   cuentan 14 fechas de grupo privado: …»*. Merienda Libre no aparece en el
   selector.
6. **Pauta, septiembre** → invertido `US$ 3.428,68` en 21 fechas, resultado
   `$ 7.077.362`, la dona `$ 20.483.000 · 22,2 % / 43,3 % / 34,5 %` con la nota de
   las noches sin pauta, «Sin pauta: Fernet Libre + Lomo 03/09 · Ratatuille 14/09
   (dejó $ 936.000) · Ratatuille 22/09 (dejó $ 925.600)» y al pie los 4 grupos
   privados. En pendientes, Noche de tacos 30/09 con «Cargar», «No tuvo pauta» y
   «🔒 Grupo privado».
7. **«Grupo privado» en un pendiente** → la fila sale del recuadro y la fecha va
   al pie; «Deshacer» la devuelve. En el calendario, esa fecha lleva el candado
   y el tilde prendido. **Deshacerlo de verdad** antes de seguir (no es un grupo
   privado).
8. **Calendario como anfitrión** → tildar «Grupo privado» en Pizza libre 21/09
   (tiene pauta) → *«Esta fecha tiene pauta o la plata de la noche cargada en
   «Cómo nos fue»: no puede ser un grupo privado. Un dueño tiene que borrarla
   primero.»* Una fecha nueva de Merienda Libre nace tildada.
9. **Reserva especial pidiendo un formato** en un día sin programar → la fecha
   ad-hoc nace privada (candado en el calendario, franja en Por día).
10. **Cumpleaños, septiembre** → 73 cumples, 1.221 personas, «15 fueron dentro de
    un evento».
11. **Como cajero o host** → «Cómo nos fue» no se sirve; el host sí ve y cambia
    el tilde en el calendario.

## Addendum 2026-10-11 — Instagram de quien reserva

Con el WhatsApp de reservas bloqueado por Meta, las reservas se cierran por
Instagram y muchas veces sin teléfono. La reserva guarda el usuario de Instagram
como contacto. El teléfono ya era opcional: no cambia.

**Qué cambió**

- **Alta y edición** (bloque Cliente): campo «Instagram (opcional)», debajo del
  teléfono. Acepta `@usuario`, `usuario` o el link del perfil pegado; se guarda
  limpio (`juan.perez`, sin arroba y en minúsculas).
- **Dónde se ve**: lista de reservas (debajo del nombre), popup de la reserva y
  ficha (botón «Instagram» al lado de «Contactar»), reservas de un evento
  programado (botón con la arroba), tablero operativo (dato «Instagram») y la
  planilla exportada (columna «Instagram», al lado de «Teléfono»). Siempre abre
  el perfil en otra pestaña.
- **Buscar**: el buscador de la lista, el del calendario y el del tablero
  operativo encuentran por el usuario, con o sin arroba.

**Decisiones**

- Es un dato de la **reserva**, no de la ficha del cliente: una reserva solo con
  Instagram queda «libre» (la ficha se sigue creando por teléfono).
- En las ediciones, ausente ≠ vacío: una pantalla que cambia otra cosa (hora,
  personas, mesa) no borra el Instagram. Se borra solo vaciando el campo.

**Base de datos**: `20261011120000_reservation_guest_instagram.sql` —
`salon_reservations.guest_instagram text` con check `^[a-z0-9._]{1,30}$`. Sin
políticas ni GRANTs nuevos (columna en una tabla que ya los tiene).

**Smoke manual**

1. Reservas › Nueva: nombre + Instagram `@Juan.Perez`, sin teléfono → guarda; en
   la lista aparece `@juan.perez` debajo del nombre y abre el perfil.
2. Pegar `https://www.instagram.com/juan.perez/?igsh=abc` → al salir del campo
   queda `juan.perez`.
3. `juan perez` (con espacio) → no guarda y marca «Instagram».
4. Buscar `@juan.perez` en la lista → la encuentra.
5. Cambiar las personas desde el popup → el Instagram sigue ahí.
6. Editar y vaciar el campo → se borra.
7. Exportar → columna «Instagram» con `@juan.perez`.

## Addendum 2026-11-23 — Con qué se pagó la seña

Pedido de los socios (22/11/2026): «dar la posibilidad de seleccionar el medio de pago a las señas».

**Qué cambió**

- **Alta y edición** (bloque Extras): al escribir una seña aparece «¿Con qué la pagó?», un desplegable con
  los medios del punto de venta (Transferencia, Efectivo, QR, Débito, Crédito, Otro) y «Sin anotar». Sin
  seña no se pregunta.
- **Dónde se ve**: lista de reservas (debajo del monto), ficha («Seña y nota»), popup de la reserva,
  tablero operativo y la planilla exportada (columna «Seña: medio», al lado de «Seña ($)»).
- **Señas** (Estadísticas): debajo de las tarjetas, «Con qué se cobraron» suma la plata por medio. Aparece
  recién cuando alguna seña del período lo dice; las de antes caen en «Sin anotar».
- **Tex**: `sena_medio` al crear o cambiar una reserva («seña de 10 mil por transferencia»), y el resumen de
  señas trae `por_medio`.
- **La cuenta del punto de venta**: el renglón de la seña dice «pagada con transferencia» (lo trae
  `pos_bill` en `reservation.deposit_method`). Con «Otro» o sin anotar no dice nada.

**Decisiones**

- Opcional: vacío quiere decir «no se anotó». Las señas de una compra online quedan vacías (el medio se
  sabe por la compra).
- Sin seña no hay medio: si la seña vuelve a cero, el medio se limpia (`depositMethodForSave`).
- En las ediciones, ausente ≠ vacío: una pantalla que cambia otra cosa (hora, personas, mesa) no borra el
  medio; `fullUpdatePayload` y la vista rápida lo copian tal cual.
- Los medios y sus nombres son los del punto de venta (`lib/pos/cash/types.ts`); solo cambia el orden
  (transferencia primero, que es como llega casi siempre una seña).

**Base de datos**: `pos_revisiones_socios` — `salon_reservations.deposit_method text` con check (`cash`,
`transfer`, `qr`, `debit`, `credit`, `other`). Sin políticas ni GRANTs nuevos. El código tolera la base sin
la columna (no la escribe si no hay nada que decir, y el reporte de señas vuelve a leer sin ella).

**Piezas**: `lib/salon/deposit-method.ts` (puro), `depositMethodField` en `lib/salon/schemas.ts` (los dos
esquemas), `lib/salon/actions.ts`, `lib/salon/update-payload.ts`, `by_method` en `lib/salon/deposits.ts`.

**Smoke manual**

1. Reservas › Nueva con seña $ 10.000 → aparece «¿Con qué la pagó?»; elegir Transferencia → guarda; en la
   lista, debajo de `$ 10.000`, dice «Transferencia».
2. Editar y cambiar solo las personas desde el popup → el medio sigue ahí.
3. Editar, elegir «Sin anotar» → se borra el medio; la seña queda.
4. Editar y poner la seña en 0 → desaparece la pregunta y el medio se limpia.
5. Estadísticas › Señas, mes actual → «Con qué se cobraron: Transferencia $ 10.000 · 1 reserva».
6. Exportar reservas → columna «Seña: medio».
7. Marcar «Llegó», abrir su mesa en el punto de venta, mandar algo y pedir la cuenta → «Seña · Nombre ·
   pagada con transferencia».

Recorrido el 23/11/2026 en el bar de ejemplo (pasos 1 a 5 y 7), en compu y celular.

## Addendum 2026-11-30 — El sector del plano (el Cerro)

Pedido de Nacho (30/11/2026): «que en la sección de reservas que cargan las reservistas aparezca para seleccionar
los sectores del Cerro; en Alta Córdoba podés seleccionar abajo o arriba, acá en el Cerro no se puede. Esto debe estar
todo conectado: los sectores del Cerro son los que están cargados». Antes, en el Cerro la reserva iba «al salón» sin
lugar, y las reservistas escribían «TERRAZA» en el comentario.

**Qué cambió**

- **Alta y edición** (en una sucursal sin plantas): «Dónde se sienta» pregunta dos cosas por separado. «¿Es para un
  evento?» (solo si ese día hay alguno: «Reserva común» o el evento) y «¿En qué sector?»: los sectores del plano de la
  sucursal, en el orden de sus pestañas, y «A definir». Cada sector dice cuánta gente ya tiene en ESE servicio contra
  sus lugares («12 de 20») con una barra; en el elegido se suma esta reserva, más clara. Ámbar al 90 %, rojo pasado
  («4 de más»): avisa y guarda igual, como el cupo del servicio. Arranca en «A definir» (nunca en un sector por
  default). Cambiar de sucursal lo vacía (los sectores son del plano de cada una).
- **Dónde se ve**: la lista («Terraza», «Noche de jazz · Terraza», «Sin ubicar»), con la barra de cada servicio
  partida por sector y un filtro «Sector» (`?sector=<id>` o `?sector=sin`, también en «Exportar»); el popup de la
  reserva, que deja cambiar el sector con un toque (cada opción con sus números); el operativo («En la cena: Patio
  34 · Terraza 20 · Sin ubicar 6») y sus tarjetas; el panel de mozos; la planilla (columna Zona); Tex (`lugar`).
- **El mapa del salón**: al tocar una mesa libre, «¿Son ellos?» ofrece primero las reservas sin mesa de ESE sector
  («reservó este sector»); las de otro sector siguen ofreciéndose más abajo, con su sector.
- **El plano**: en los ajustes de cada sector, «Se puede reservar» (solo en sucursales sin plantas). Apagado, el
  sector no se ofrece al cargar una reserva; las que ya lo tienen lo conservan.

**Decisiones (mías, cambiables)**

- Los sectores SON los del plano (`floor_plan_areas`), no una lista aparte: renombrar un sector en el plano lo
  renombra en las reservas; borrarlo deja sus reservas «Sin ubicar».
- Alta Córdoba no cambia: sigue con Planta Alta / Planta Baja (`zone`). La regla de quién tiene plantas es la de
  siempre (`branchHasFloors`: la principal).
- El sector es opcional (como la planta dentro de un evento): sin elegir queda «Sin ubicar», que se ve en la lista,
  el operativo y el popup, y se asigna después. Tex y las pantallas viejas no lo mandan: no lo tocan.
- Los lugares de un sector son las sillas de las mesas prendidas dibujadas en él: orientan, no frenan.
- «Sin ubicar» reemplaza a «Salón» para una reserva sin lugar en una sucursal sin plantas: en el Cerro «Salón» es un
  sector.

**Base de datos**: `reservas_sector` — `salon_reservations.area_id uuid` con UNA relación compuesta
`salon_reservations_area_fkey (area_id, branch_id) → floor_plan_areas (id, branch_id) on delete set null (area_id)`
(la base exige que el sector sea de la sucursal de la reserva; borrar un sector vacía solo esa columna), índice
parcial `salon_reservations_area_idx`, `floor_plan_areas_id_branch_key unique (id, branch_id)` y
`floor_plan_areas.reservable boolean not null default true`. `pos_floor_snapshot` suma `area_id` a cada reserva del
día (parche de un renglón). Sin políticas ni GRANTs nuevos (columnas de tablas que ya los tienen). Ensayada contra
la base con vuelta atrás: una sola relación nueva entre las dos tablas (sin ambigüedad para los embebidos), la
lectura del mapa con los mismos permisos, y la FK rechaza un sector de otra sucursal.

**Piezas**: `lib/salon/sectors.ts` (puro: qué se ofrece, gente contra lugares, el desglose, el filtro),
`lib/salon/sector-queries.ts` (los sectores con sus lugares), `fetchBranchSectors` (`segment-actions.ts`, para el
popup), `byArea` en `lib/salon/segments.ts`, `bySector` en `lib/salon/services.ts`, `sectorForBranchWrite` en
`lib/salon/actions.ts`, `area_id` en los dos esquemas (tri-estado, como la torta), `SectorPicker`
(`reservas/_components/sector-picker.tsx`), `lib/pos/floor/arrivals.ts` (el orden de «¿Son ellos?»),
`setAreaReservableAction` (`lib/floor-plan/actions.ts`).

**Smoke manual**

1. Cerro › Reservas › Nueva: «¿En qué sector?» con los sectores del plano y sus lugares; elegir Terraza → la barra
   suma la reserva («18 de 20»); guardar → la lista dice «Terraza» y la barra de la cena tiene su tramo.
2. Ese día con un evento: «¿Es para un evento?» → el evento; el sector sigue elegido; guardar → «Evento · Terraza».
3. Abrir el popup de la reserva → chip del sector → elegir Patio → se guarda solo; la lista dice «Patio».
4. Filtro «Sector» → Terraza / Sin ubicar; «Exportar» baja solo eso y la columna Zona dice el sector.
5. Operativo del Cerro: «En la cena: Patio 6 · …».
6. Plano del Cerro › Ajustes de Lateral → apagar «Se puede reservar» → en la reserva nueva ya no aparece.
7. Mapa del salón: tocar una mesa libre de la Terraza → «¿Son ellos?» muestra primero la de la Terraza.
8. Alta Córdoba: todo igual que antes (Planta Alta / Planta Baja).

## Addendum 2026-12-10 — Precio del cine: el de quien ya vino a una función

Audios de un socio (10/12/2026): «a las personas que efectivamente fueron a una función se les ofrece un descuento de
10.000 pesos para su próxima película, en efectivo. Cuando cargan manualmente una de cine, que puedan seleccionar el
precio de 35.000 en vez de 45, para que ya se sepa que esa reserva tiene eso». Y: «solamente en los eventos de cine,
cualquiera que sea: Chihiro, Ratatouille, Shrek, Coraline, el mismo concepto».

**Qué cambió**

- **Entradas › Precios** (cada película): campo nuevo «Descuento para quien vuelve», en pesos. Vacío = no hay. El texto
  de abajo dice cuánto paga quien ya vino («paga $ 35.000 por persona, en efectivo»). No toca la venta online: lo ofrece
  solo la reserva cargada a mano. Una película nueva lo copia de la última que se tocó, como los otros precios.
- **Alta y edición de una reserva**: al elegir una función cuya película tiene descuento aparece «Precio por persona»
  con dos opciones, «$ 45.000 · El de siempre» (elegido de entrada) y «$ 35.000 · Ya vino a una función · en efectivo»,
  y abajo cuánto es para todos y, con seña, cuánto queda para cobrar. Sin evento, o con un evento sin descuento, no
  aparece nada. Lo puede elegir cualquiera que cargue reservas (dueño, encargado, mozo, reservista).
- **Dónde se ve el precio pactado** (solo el de quien vuelve; el de siempre no se marca): chip «$ 35.000 c/u · ya vino»
  en el Operativo y en la tarjeta del salón de los mozos, «Precio» en el panel del Operativo y en el popup, debajo del
  lugar en la lista de reservas, «Precio por persona» en la ficha, y en la mesa del punto de venta, junto al evento:
  «$ 35.000 c/u · ya vino, en efectivo».
- **El cobro** (desde la tarde del 10/12, ver abajo «El cobro sale solo»): la mesa se cobra con «E-Cine y degustación»
  como siempre y la rebaja de quien vuelve la pone sola la promo «E-Cine y degustación-Ya vino». Antes de eso el cajero
  bajaba $ 10.000 por persona a mano.

**Decisiones**

- El descuento es de la película (`event_experiences.return_discount_cents`) y no un número fijo en el código: cada
  bar pone el suyo, y lo puede cambiar sin pedirlo.
- La reserva guarda el precio por persona pactado (`salon_reservations.guest_price_cents`), no «tiene descuento»: si
  la película sube de precio después, a quien ya reservó no se le cambia. `null` = el de siempre.
- El servidor no confía en lo que manda el formulario (`resolveGuestPrice`): el de quien vuelve tiene que ser el de la
  película de ESA función, o el que la reserva ya tenía en la misma función. Si la reserva se pasa a otra función sin
  mandar el precio (la vista rápida), vuelve al de siempre; en el formulario, pasar de una película a otra con el mismo
  precio mantiene la elección (quien ya vino sigue siéndolo).
- Ausente ≠ vacío, como el medio de la seña: una edición que no lo manda no lo toca.
- Quien carga reservas ahora LEE las películas (política `event_experiences_reservations_select`, solo lectura); escribirlas
  sigue siendo del dueño. Nada de esa tabla es reservado: lo publicado ya está en la cartelera.

**Base de datos**: `cine_precio_en_la_reserva` — `event_experiences.return_discount_cents bigint` (null, o > 0 y menor
que el precio), `salon_reservations.guest_price_cents bigint` (null, o entre 0 y $ 1.000.000), la política de lectura, y
`pos_session_detail` (parche de un fragmento) devuelve `reservation.guest_price_cents` para la mesa del punto de venta.
Sin GRANTs nuevos (los de la tabla alcanzan). La migración va ANTES del deploy: la lectura de las películas pide la columna.

**Piezas**: `lib/salon/guest-price.ts` (puro: opciones, validación del servidor y lo que manda el formulario),
`lib/salon/guest-price-queries.ts` (`withEventPricing`, `getEventPriceOption`), `guestPriceField` en
`lib/salon/schemas.ts`, `lib/salon/actions.ts` (alta y edición), `components/reservations/guest-price-chip.tsx`,
`returnDiscountField` en `lib/ticketing/schemas.ts` y el campo del editor de Entradas. Pruebas:
`tests/lib/salon-guest-price.test.ts` y `tests/rls/ticketing.test.ts` (el encargado y la anfitriona leen la película con
su descuento y no la cambian; el descuento tiene que dejar algo para cobrar).

**Smoke manual**

1. Entradas › una película › Precios: «Descuento para quien vuelve» 10.000 → el texto dice «paga $ 35.000 por persona»;
   guardar. Con 45.000 → «El descuento tiene que ser menor que el precio».
2. Reservas › Nueva, el día de una función de esa película, elegir la función → aparece «Precio por persona» con
   $ 45.000 elegido; tocar $ 35.000 → «2 personas: $ 70.000»; con seña de $ 40.000, «quedan $ 30.000». Guardar.
3. En la lista, debajo del lugar: «$ 35.000 c/u · ya vino». En la ficha, «Precio por persona $ 35.000».
4. Editar y pasar a «Reserva común» (o a un evento sin película) → desaparece el bloque y al guardar se limpia.
5. Operativo y salón de los mozos: el chip en la tarjeta.
6. Marcar «Llegó», abrir su mesa en el punto de venta → junto al evento, «$ 35.000 c/u · ya vino, en efectivo».
7. Con un usuario mozo (permiso de reservas) cargar la misma reserva → ve las dos opciones.
8. Una película sin descuento (campo vacío) → la reserva no muestra nada nuevo.

### El cobro sale solo (10/12/2026, a la tarde)

Audio del mismo socio: «cuando tengan que cobrar, ¿ellos tienen que bajarle manualmente los 10 mil pesos, o ya el sistema
va a registrar que, porque es la mesa de 35, ya le corresponde?». Ahora le corresponde solo.

- **Carta › Promos**: una rebaja que se aplica sola (2x1, porcentaje o precio especial) puede entrar **«Sola, a quien ya
  vino»** (`promos.returning_only`): corre como cualquier otra, pero solo en la mesa de una reserva con el precio de quien
  vuelve (`salon_reservations.guest_price_cents` no vacío). Detalle en `docs/features/promos.md` › «Sola, a quien ya vino».
- **HUB**: «E-Cine y degustación-Ya vino», precio especial de $ 35.000 sobre «E-Cine y degustación», solo en efectivo. Con
  otro medio, la carta ($ 45.000), como las «E-…-Efectivo».
- **El mozo no hace nada distinto**: sienta la reserva («Llegó»), carga «E-Cine y degustación» × personas, y la cuenta ya
  dice $ 35.000 cada uno en efectivo. Si la reserva se marca «ya vino» con la mesa abierta (o se le saca), o la cuenta pasa a
  otra reserva, la mesa se pone al día sola.
- **Con un cobro hecho, la marca ya no mueve la cuenta**: si alguien ya pagó algo en esa mesa, marcar o desmarcar «ya
  vino» deja la rebaja como estaba (si no, un débito cobrado antes quedaba pagando el precio en efectivo, o la mesa quedaba
  pagada de más y no cerraba). En ese caso se hace a mano.
- **Lo que no hace**: vale para todo el cine de esa mesa, aunque se sienten más de los que reservaron (se quita como
  cualquier promo, desde la cuenta). Si se juntan dos mesas, la cuenta junta se queda con la reserva de la que queda, o con
  la de la otra si la que queda no tenía, y la rebaja vale para todo el cine junto. La cuenta tiene que nacer de la reserva
  («Llegó» abriendo la mesa): si el mozo abrió la mesa antes, la reserva no queda atada y no hay rebaja. El precio de la
  promo y el descuento de la película son dos números: si cambia uno, hay que cambiar el otro. Si el cajero sigue bajando
  $ 10.000 a mano como descuento a toda la mesa, se suma a la promo: ya no hace falta.

**Smoke manual**

1. Reserva de una función con «$ 35.000 · Ya vino», «Llegó» en una mesa del salón.
2. En la mesa, cargar «E-Cine y degustación» × 2 → «Cargar a la cuenta». La cuenta: $ 90.000, «E-Cine y degustación-Ya
   vino −$ 20.000 en efectivo», paga $ 70.000.
3. Otra mesa sin reserva, lo mismo → $ 90.000, sin rebaja.
4. Editar la reserva a «$ 45.000 · El de siempre» con la mesa abierta → la cuenta vuelve a $ 90.000; y al revés.
5. Cobrar con débito → la pantalla pide $ 90.000 (la carta).
6. Con un cobro ya hecho en la mesa, cambiar la marca de la reserva → la cuenta no cambia.


## Addendum 2026-12-15 — El menú de cada comensal (Navidad y Año Nuevo)

Pedido de Nacho (14/12/2026): «Para Navidad y Año Nuevo vamos a tener menús que incluyen entrada y plato principal; postre y
mesa dulce son iguales para todos. Cuando se toma la reserva, que pida el menú que va a consumir cada comensal. El tema es que
un comensal puede elegir la entrada del menú 1 y el principal del menú 2». Y un socio, por audio: «elegís el menú de Navidad,
ponés 5 y tenés que elegir 5 entradas, 5 platos principales… así queda todo ahí y podés sacar el total».

**Qué cambió**

- **El menú es del formato** (Calendario › el evento, o la pestaña Formatos): «Armar menú a elegir» abre una hoja con los pasos
  que se eligen (Entrada, Principal: cada uno con sus platos numerados, nombre y «qué lleva») y lo que va «Para todos» (Postre,
  Mesa dulce). Vale para todas las fechas de ese formato, en todas las sucursales: «Cena de Navidad» sirve para Alta Córdoba y el
  Cerro. Lo arma quien edita formatos (permiso `event_formats`: dueño y reservista de fábrica).
- **Al reservar** dentro de un evento con menú aparece «Qué come cada uno», pegado a «Cantidad de personas». Cada paso reparte a
  la gente de la reserva entre sus platos: tocar un plato suma una persona, «−» la saca y «Los 5» pone a todos. Con el paso
  completo, tocar otro plato le saca el lugar al grueso (el que hace más que nadie tocaron): «Los 5» en Vitel y dos toques en
  tofu = 3 y 2. Arriba de cada paso, un punto por comensal, del color de su plato. Así se mezcla la entrada de un menú con el
  principal de otro sin cargar a cada uno por separado. La tarjeta del evento lleva un cubierto: tiene menú a elegir.
- **No se guarda a medias sin decirlo:** si falta alguno hay que elegirlo o prender «Lo eligen más adelante» (queda en ámbar
  hasta que lo completen). Más platos que personas (la mesa bajó de gente) no se guarda. Editar otra cosa de una reserva que
  quedó a medias no obliga a completarla (el interruptor arranca prendido).
- **Dónde se lee:** lista de reservas, popup, ficha («Qué come cada uno»), Operativo (tarjeta y panel), salón de los mozos,
  calendario (vista del día y reservas del evento), la planilla exportada (columna «Menú»), Tex (`menu`) y la mesa del punto de
  venta (un renglón por paso). Lo que falta, en ámbar; lo que sobra, en rojo.
- **«Lo que hay que preparar»** (ficha del evento): el total de la noche plato por plato, lo que falta saber, lo que va para todos
  (una vez por persona) y las reservas para completar, con «Completar». «Imprimir para la cocina» abre la hoja A4
  (`/print/menu-evento/[slug]/[evento]`): totales arriba y mesa por mesa (hora, nombre, personas, mesa, qué come cada paso).

**Decisiones (mías, cambiables)**

- Se reparte paso por paso (cuántos de cada plato), no persona por persona: es lo que dicta el cliente («tres Vitel y dos
  tofu»), lo que cocina la cocina y lo que pidió el audio. El reparto de cada paso tiene que sumar la gente de la reserva.
- El menú es del formato y no de cada fecha: una sola carga para las dos sucursales. Renombrar un plato se puede siempre;
  sacar uno (o un paso) que alguien ya eligió en una fecha que viene, no (la cocina se quedaría sin saber qué hacer con esa gente).
- La reserva guarda el nombre del paso y del plato de cuando se guardó: las pantallas la leen sin el menú (el Realtime del salón
  no trae los joins) y lo viejo se sigue leyendo aunque el menú cambie.
- La cuenta de la cocina usa la gente reservada (`estimated_guests`): el menú se pidió para esa cantidad.
- Postre y mesa dulce no se eligen: la cocina los cuenta una vez por persona.

**HUB:** el 15/12 se cargaron por soporte (con auditoría) los menús de las páginas de Marketing (`/p/navidad2026`,
`/p/new-year-2027`). Navidad: Entrada (Vitel toné / Pincho de tofu y vegetales), Principal (Arrollado de pollo / Bife de chorizo /
Zucchini relleno); Año Nuevo: Entrada (Brochette de langostinos / Hongos y vegetales marinados al limón), Principal (Matambre
arrollado / Berenjena crispy); en los dos, Postre y «Mesa dulce y brindis» para todos. Las 10 reservas que ya estaban cargadas
quedan «Falta elegir el menú» (las reservistas lo venían anotando en el comentario: «Clásicas», «Un menú veggie»).

**Base de datos**: `reservas_menu_a_elegir` — `scheduled_event_templates.menu jsonb` (null = sin menú) y
`salon_reservations.menu_choices jsonb` (`[{course_id, option_id, qty, course, dish}]`, null = sin elegir), con checks de forma y
tamaño; `pos_session_detail` devuelve `menu_choices` (parche de un fragmento). Sin políticas ni GRANTs nuevos. La valida la Server
Action contra el menú del evento (`resolveMenuChoices`): ausente ≠ vacío, como el precio del cine; si la reserva pasa a un evento
de otro formato (o a ninguno), lo elegido se vacía.

**Piezas**: `lib/salon/event-menu.ts` (puro: esquemas, reparto, lo que falta, lo que valida el servidor, la lectura y el total de
la cocina), `lib/salon/event-menu-queries.ts`, `saveTemplateMenu` y el menú en el alta y la edición (`lib/salon/actions.ts`),
`components/reservations/{menu-choice-picker,menu-chip,event-menu-editor,dish-tone}`,
`eventos/programados/_components/{event-menu-section,event-menu-edit-button}.tsx`, `app/print/menu-evento/…`. Pruebas:
`tests/lib/salon-event-menu.test.ts` (29) y la columna nueva en `tests/lib/salon-export.test.ts`.

**Smoke manual** (recorrido el 15/12/2026 en el bar de ejemplo, compu 1190 × 660 y celular 390 × 844)

1. Calendario › Cena de Navidad › «Armar menú a elegir»: Entrada (2 platos), Principal (3), Postre y Mesa dulce → «Menú guardado»
   y aparece «Lo que hay que preparar» en 0.
2. «Nueva reserva» desde el evento, 5 personas: «Qué come cada uno» con «Los 5» en cada plato. «Crear reserva» sin elegir →
   «Menú: Faltan 5 entradas y 5 principales. Elegilos o marcá «Lo eligen más adelante»».
3. «Los 5» en Vitel + 2 toques en tofu → 3 y 2 («5 de 5»); «Los 5» en Arrollado + 2 en Bife + 1 en Zucchini → 2, 2 y 1. «Listo: 5
   entradas y 5 principales». Guardar → la base guarda los cinco renglones con sus nombres.
4. Otra de 4 con 2 Vitel y 1 Bife + «Lo eligen más adelante» → guarda; en ámbar «Faltan 2 entradas y 3 principales».
5. Ficha del evento: Vitel 5, tofu 2, sin elegir 2; Arrollado 2, Bife 3, Zucchini 1, sin elegir 3; Postre 9, Mesa dulce 9; la
   reserva a medias con «Completar». «Imprimir para la cocina» → la hoja con los mismos números y mesa por mesa.
6. Lista de reservas del 24/12 y Operativo: el chip con los dos pasos (la de 4 en ámbar con «faltan 2 / faltan 3»).
7. Edición en el celular: el reparto vuelve como se guardó y la pantalla no se ensancha.
8. Sin probar en la pantalla: el salón de los mozos (el mozo de prueba es del Cerro), la mesa del punto de venta y el botón de la
   pestaña Formatos (mismo componente que la ficha del evento).
