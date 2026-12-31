# BACKLOG

Hallazgos fuera del scope de la tarea en curso, anotados para retomar
(ver CLAUDE.md §14.7). No bloquean el merge de la feature donde se detectaron.

- **El tablero de tareas: lo que quedó afuera (31/12/2026; docs/features/marketing-tareas-y-link-publico.md).**
  1. Lo borrado no se vacía: tareas, grupos, mensajes y archivos quedan marcados con `deleted_at` (por eso se deshace). Una
     limpieza de lo de más de 30 días, con sus objetos del bucket, va en el cron de todas las noches.
  2. Los avisos de la campanita se ven adentro de Tareas. Llevarlos al celular (como los del pase) o por mail es otra entrega.
  3. Con la pantalla nueva ya publicada, una migración de limpieza saca lo que usaba la de noviembre: `marketing_reorder_tasks`,
     las columnas del tablero de septiembre y el DELETE sobre tareas, grupos y mensajes. La pantalla ya no borra así, pero por
     la API quien creó una tarea todavía la puede eliminar del todo, con lo que escribieron otros adentro.
- **HUB en Claude: lo que quedó afuera (30/12/2026; docs/features/claude.md).**
  1. La contadora no lo puede conectar: su rol no lleva permisos y este es uno. Si Silvia lo pide, hay que decidir si se le
     da por acceso a Administración, como Tex.
  2. Tex no sabe las ventas en vivo del salón; en Claude las da «Hoy en el bar» (`lib/mcp/today-tool.ts`). Pasarla a Tex es
     sumarla a su área de Administración o Negocio, sin la tarjeta.
  3. Quien entra por primera vez con la contraseña que le dieron, si llegó desde «Conectar» en Claude, elige la suya y termina
     en el panel: tiene que volver a tocar «Conectar». Llevar el destino por `/auth/update-password` lo arregla.
  4. Los avisos en vivo (Realtime) no pasan por la puerta de las apps conectadas: con el token suelto se podrían escuchar los
     de esa persona hasta que venza, una hora como mucho. Cerrarlo es una regla en `realtime.messages`.
- **[ALTA] Un botón puede quedar en «Guardando…» para siempre, aunque ya guardó (visto el 30/12/2026).** Es un error de React
  que viene adentro de Next 16.2 (HUB usa la 16.2.4): si el aviso de que llegó la página nueva cae mientras React está
  dibujando, se pierde. Pasa de a ratos y solo en la versión compilada, con una acción que hace `revalidatePath` adentro de
  `startTransition`, `useActionState` o un `<form action>`. Medido: 1 de cada 4 veces en Enlaces › «Guardar encabezado»; hay 104
  archivos con ese patrón. Se destraba al tocar otra cosa o recargar. Next 16.3 ya trae la corrección (`pingSuspendedRoot`,
  leída en su código): actualizarlo es otra tarea, con prueba de lo que cobra. Mientras tanto,
  `components/claude/use-server-call.ts` lo esquiva en una pantalla. Más gente con lo mismo:
  https://github.com/vercel/next.js/discussions/88767
- **⌘K no pone primero lo que se escribió (visto el 30/12/2026).** «tutoriales» muestra «Impuestos» arriba de «Tutoriales»;
  con «mensajeria» pasa lo mismo. `value` junta el nombre con las palabras clave en un solo texto y cmdk puntúa letras
  salteadas. Separarlas (`keywords`) y un `filter` propio que prefiera el nombre que empieza igual lo arregla.
- **En el celular, el selector de sucursal tapa el título chico de la barra (visto el 30/12/2026).** Al correr la página, el
  título va centrado en la pantalla y «Todo el bar» arranca justo ahí: «Clientes» y «Estadísticas» quedan cortados a la mitad.
  Con selector, alinearlo a la izquierda, donde estaba la marca (`.app-topbar-title` en `components/shell/mobile/mobile.css`).
- **Dos tablas de Costos dejan escribir por la API (visto el 30/12/2026, bajo).** En producción `authenticated` tiene INSERT,
  UPDATE y DELETE en `cst_item_costs` y `cst_price_changes`, que las migraciones dejan de solo lectura. La RLS no tiene
  políticas de escritura, así que hoy no pasa nada; sacar el permiso en la próxima migración de Costos.
- **Costos: tres cosas que aparecieron al cargar las bebidas (21/12/2026).** (1) En Ganancia, el atajo «Copiar «…»» de
  un producto sin ficha elige por parecido del nombre y a veces propone cualquier cosa («Clasica SIMPLE» → «Clásica
  tortilla rústica»): debería preferir una ficha del mismo rubro de la carta. (2) En Precios, los insumos de barra
  caen todos en «Sin proveedor» (más de 80 filas juntas): agruparlos por rubro o marca, o cargarles el proveedor cuando
  el bar sume a Compras los de bebidas. (3) En Compras, un insumo activo sin proveedor suma un «falta el proveedor» a
  los «datos para corregir» aunque sea eventual: por eso la barra entró desactivada (`usableItems`). Si algún día la
  barra pide por Compras, hay que activarlos y cargarles proveedor y presentación.
- **Costos: lo que quedó afuera de la primera entrega (21/12/2026; docs/features/costos.md › Pendiente).** Las fichas para la
  cocina sin plata (vista de solo lectura en el salón), tomar el precio al recibir un pedido de Compras o leyendo la factura,
  una planilla de Excel para los precios, traer una receta de Compras a una ficha de evento desde la pantalla, guardar el
  costo de cada día, Tex, precio de compra por sucursal y el costo con modificadores. Y de los datos de HUB: las bebidas se
  cargaron ese mismo día (68 insumos de barra, desactivados en Compras, y 94 fichas: docs/features/costos.md › Las
  bebidas); faltan las fichas de cafetería, las hamburguesas «Simple» y «Triple», «Pizza libre» y
  «Merienda libre», ocho lotes que el documento nombra y no trae, el precio de la carne de las hamburguesas y confirmar los
  177 precios de la planilla vieja. `cst_sales_by_day` filtra `tickets` por bar y fecha sin índice propio: alcanza por años
  al volumen de hoy; si se nota, sumar `tickets (tenant_id, submitted_at)`.
- **[ALTA] El mail del cierre de caja a los socios nunca salió (visto el 18/12/2026).** 44 de 44 trabajos `pos_shift_summary`
  fallaron desde el 25/11 («no salió ningún mail»). El remitente es `invitaciones@studiossystem.com` y la cuenta de Resend de la
  clave no tiene ese dominio cargado. Se arregla sin código: verificar el dominio en la cuenta de Resend cuya clave usa Vercel
  (`RESEND_API_KEY`) o cambiar la clave por la de la cuenta que lo tiene. Mientras tanto la app ya no promete el mail.
- **Administración sin contabilidad: lo que quedó (18/12/2026; docs/features/administracion-sin-contabilidad.md).**
  1. «Plata hoy» en HUB no dice nada: Mercado Pago da −$ 105,6 millones porque se cargan los pagos que salen y no lo que acredita.
     Traer las acreditaciones solas (la API de Mercado Pago ya está conectada para las entradas) o dejar de mostrar ese saldo.
  2. Los movimientos viejos de cada caja dicen «Asiento de apertura» (texto guardado en la base): mostrarlo «Saldo inicial».
  3. Los carteles raros de ARCA («emitida en ARCA, pero falta en los libros») siguen nombrando los libros.
- **El menú de cada comensal: lo que quedó afuera (15/12/2026; docs/reservas.md › «El menú de cada comensal»).**
  1. Tex lee qué come la mesa (`menu` en la fila) pero no lo carga: una reserva de Navidad que arme Tex queda «Falta elegir el
     menú» hasta que alguien la complete en el formulario. Sumar `menu` a los borradores de `lib/tex/tools/agenda/_drafts.ts`.
  2. La venta online (Entradas) no pregunta el menú. Hoy Navidad y Año Nuevo se reservan por WhatsApp; si algún día se venden
     online, el paso de «¿cuántos van?» tendría que repartir los platos como el formulario.
  3. El punto de venta muestra el reparto en la mesa (renglones de la reserva), pero no lo marcha solo a la cocina: la cocina
     trabaja con la hoja «Imprimir para la cocina». Si quieren que «Llegó» mande las entradas a la comandera, es otra tanda.
  4. El menú es del formato (vale para las dos sucursales). Si una sucursal tuviera otro menú la misma noche, hoy hay que hacer
     otro formato (p. ej. «Cena de Navidad Cerro»).

- **Por producto, el segundo que paga no puede marcar dos cosas de corrido (12/12/2026).** Después de un cobro por producto la
  pantalla vuelve sola a elegir, pero con el primer toque salta a «¿Cómo paga?» (`resetStub` deja `step = 'method'`): para sumar
  otro producto hay que tocar «Cambiar». Con uno solo ahorra un toque; con varios molesta. Preguntar antes de cambiarlo.
- **Un `pos_charge` armado a mano puede esquivar la regla de las promos por medio (12/12/2026, bajo).** Marcando un solo
  producto y mandando toda la plata que falta, `private.pos_promo_loss` la recorta a lo que vale ese producto y no pide la promo
  perdida. Desde la pantalla no se llega (la plata nunca supera lo marcado) y hace falta una sesión del bar. Arreglo: topear en
  `greatest(plata del cobro, lo que valen los marcados)` ahí y en `lib/promos/methods.ts`.
- **Cerrar una mesa con seña de sobra (mesa 62 del Cerro, 11/12/2026).** La cerraron «sin cobrar» a las 21:50 porque la seña
  ($ 258.000) cubría lo cargado ($ 205.700), la recargaron entera en otra cuenta y la seña quedó en la vieja. Tres cosas:
  1. `SettledState` (`components/pos/pay/pay-states.tsx`) dice la seña usada y no que sobran $ 52.300; el botón grande es «Cerrar
     la mesa sin cobrar». Debería avisar cuánta seña se pierde y ofrecer «La mesa sigue».
  2. «Reabrir mesa» del Operativo reabre la reserva, no la cuenta. No hay forma de reabrir una cuenta cerrada por error.
  3. `pos_floor_snapshot` solo ofrece reservas `pending` y `arrived`: una «Sentada» sin cuenta abierta no aparece al abrir la mesa,
     y la cuenta nueva nace sin la seña.

- **«¿Olvidaste tu contraseña?» manda a `localhost:3000` (01/12/2026).** Lo vio Malena (encargada de Alta
  Córdoba): el link del mail abre «No se puede acceder a este sitio». Pasa con todos (Tomás Burgos esa mañana
  también). Nacho: «no importa ahora, si alguno pierde la contraseña la regeneramos nosotros» (Equipo; con
  Administración prendida, a un encargado solo se la cambia quien «da accesos»). Son tres cosas:
  1. La app arma la vuelta con `NEXT_PUBLIC_APP_URL` (`lib/auth/actions.ts`), que en producción no está, y cae
     en `http://localhost:3000`. El mail de credenciales de Equipo (`configuracion/equipo/actions.ts`), igual.
     Hay `getAppUrl()` (`lib/app-url.ts`), que usa el dominio del pedido.
  2. **Hecho a medias el 30/12/2026:** Supabase Auth tenía `http://localhost:3000` como *Site URL*; ahora tiene
     `https://www.hubbar.com.ar`, así que el link ya abre HUB (en la portada). Cuando se haga lo de 1 y 3 falta sumar
     `https://www.hubbar.com.ar/**` y `https://hubbar.com.ar/**` a las direcciones permitidas, que están vacías.
  3. Aun llegando, la pantalla pediría la contraseña vieja: el callback marca «viene de recuperar» solo con
     `type=recovery` en la dirección, y con PKCE Supabase vuelve solo con `?code=`. Además PKCE pide abrir el mail
     en el mismo navegador (la app instalada en el iPhone y Safari no comparten cookies): la salida es la
     plantilla con `{{ .TokenHash }}` + `verifyOtp` que recomienda Supabase, y el mail en castellano.
  Había un arreglo armado (vuelta con `getAppUrl()` + `type=recovery`, callback con `token_hash`, aviso de link
  vencido, `safeNext` sin `\`, pruebas); se sacó de la entrega del 01/12 por pedido de Nacho.

- **Una visita mal cargada no se puede corregir desde el panel (06/11/2026).**
  Si la caja pone $129 por $129.000, hoy lo arregla soporte por SQL (8 casos en
  HUB entre el 26/10 y el 05/11, ver `docs/sistema-puntos.md`, addendum 2026-11).
  Falta «Corregir monto» en la ficha del cliente (visitas): cambiar el monto,
  recalcular los puntos de esa visita y dejarlo en `audit_log`, solo dueños.
- **Fichas duplicadas por el 9 del celular (06/11/2026).** Las reservas
  guardaban «+543…» y el club, las entradas y WhatsApp «+5493…»: 40 personas de
  HUB con dos fichas. El código ya guarda con el 9 y busca de las dos formas
  (`canonicalPhone`, `findCustomerIdByPhone`). La unión de las 40 y el trigger
  (`20261106160000_customers_celular_con_el_9.sql`) se aplicaron el 06/11: 0
  fichas dobles y 0 celulares sin el 9. Queda abierto: las funciones SQL que
  buscan por teléfono (club, captura, `ticketing_settle_order`) comparan exacto.
  Hoy alcanza porque todo se guarda con el 9; si algún día entra otro formato,
  conviene que busquen con y sin el 9 como `phoneVariants`.

- **Factura electrónica del salón: lo que quedó (28/11/2026).** Ver `docs/features/pos-facturacion.md`.
  Precargar el «¿Qué facturaste?» del cierre con las facturas del salón; rearmar el tique de una factura
  autorizada que se quedó sin `print_doc`; no ofrecer «¿Factura A?» si la conexión no tiene habilitada la A
  (`acc_arca_connections.allowed_classes`); que HUB Impresoras se actualice solo; una reimpresión podría
  decir «COPIA». La tarjeta de la factura sigue en verde cuando no salió por la comandera (podría pasar a
  «esperando»). En el bar de ejemplo quedaron 9 comprobantes de homologación de la prueba (punto de venta 1,
  origen `pos`): la base no deja borrarlos; para probar contra el ARCA de prueba de verdad, usar otro punto.
- **No hay `error.tsx` en el workspace del manager.** Solo existen en `/salon` y
  en `/mensajeria`. Cualquier excepción no atrapada en `(manager)` se lleva
  puesto el layout entero y muestra la pantalla de error por defecto de Next. Es
  lo que convirtió un 416 de paginación en una caída total; se parchó el caso
  puntual, pero falta el boundary.

## Salón después de la primera noche completa (28/11/2026) — lo que sigue

Pedido de Nacho (siete puntos). En producción el 28/11: 1 (cualquier mozo atiende cualquier mesa), 3 (un solo
descuento por mesa), 4 («Liberar» a la vista), el plano del Cerro de 102 mesas con números fijos por sector y
la caja editando el plano desde el salón. Falta:

- **2. Marca y medida en la carta para comandar.** Que cada bebida se elija por marca y medida y que el
  producto no sea la línea («Coca, Sprite, Coca Zero», «Agua o Soda», «Sprite o Coca-Cola 1,25 Lts»): que se
  pueda comandar una Fanta. Hace falta saber las medidas y si cada marca existe en cada medida.
- **5. Mostrador: hecho el 04/12** (`docs/features/pos.md`, «El mostrador»). Queda: publicar una versión nueva de HUB
  Impresoras para que el número salga enorme, con «MOSTRADOR» arriba (la instalada imprime «MOSTRADOR 205 · MARTÍN» más
  chico, porque titula por el nombre lo que no tiene mesa); que se pueda vender sin señal, como en una mesa; y **anular una
  venta ya cobrada** (devolver la plata, la nota de crédito, los puntos, y que la cocina no la haga): hoy no se puede, ni en el
  mostrador ni en una mesa (`table_already_closed`). Al 04/12, en 306 cobros hubo una sola anulación. Dos casos raros que se
  vieron al revisarlo: dos pestañas del mismo usuario en la misma compu comparten la venta que se arma (la base no deja cobrar
  dos veces, pero la segunda abre con lo de la primera); y, en cualquier cuenta, apretar «atrás» del navegador con un cobro
  parcial viajando deja volver a cobrar esa parte (nunca más que el total).
- **6. Editar → Confirmar para la caja.** Hoy la caja edita con el mismo editor del dueño y se guarda al
  instante. Nacho pidió un botón «Editar» y tener que confirmar: borrador local y un solo guardado.
- **7. Números fijos como regla del editor.** El rango de cada sector va del `number_start` al siguiente;
  el editor tendría que sugerir solo dentro del rango, avisar si un número se repite o cae en otro sector, y
  mostrar el rango en la pestaña. En Alta Córdoba hay números repetidos (dos «3» en Planta Baja, dos «106» y
  un «1» en Planta Alta, y un sector «Test» con otra «1»).
- **Mesas del Cerro de la inauguración:** quedaron apagadas (ids nuevos del 27/11). Se pueden borrar con
  `fp_delete_table` si no tienen historial que importe (tienen las cuentas cobradas de esa noche).

## Mobile del calendario de eventos — lo que queda (03/09/2026)

- **`DialogContent` no tiene alto máximo.** `components/ui/dialog.tsx` centra con
  `translate-y-[-50%]` y sin `max-h`: cualquier diálogo más alto que la pantalla
  desborda arriba y abajo, y se pierden el título y la X sin scroll para
  recuperarlos. Se parchó el del día (`day-reservations-dialog.tsx`), pero el
  problema es de la primitiva y lo tienen TODOS los diálogos de la app. El fix
  correcto es `max-h-[85dvh] overflow-y-auto` en el componente base, revisando
  los que ya traen su propio `ScrollArea` para no anidar dos scrolls.
- **La fila del diálogo del día mete 5 datos en una línea sin wrap**: con un
  nombre largo, el cliente se comprime y el estado queda cortado.
- **Desde el celular no se puede MOVER un evento de fecha.** En desktop se
  arrastra; en mobile no hay reemplazo — hay que entrar al evento y editar la
  fecha. Sería un ítem en el menú del evento.
- **El tour de eventos enseña gestos que en el celular no existen** (arrastrar
  al calendario, arrastrar para mover). Se auto-abre para el anfitrión, que es
  justo quien trabaja desde el teléfono.
- **El editor de Formatos en mobile** colapsa su grilla de 7 columnas a una sola
  y queda un formulario largo con etiquetas de 11px. Ahora que Luz lo usa desde
  el celular, conviene revisarlo. (02/10: ya son 8 columnas. Justo arriba de
  `sm`, entre 640 y ~700 px, Nombre y Slug quedan en 50 y 31 px, y a 640 la
  tarjeta todavía se pasa 10 px. Antes del 02/10 era peor: ahí el «Guardar» se
  salía de la pantalla.)

## Comisiones — deuda que sigue abierta (03/09/2026)

- **Una comisión ya PAGADA sobrevive a la cancelación de la reserva.** El recalc
  borra solo las impagas antes del early return, así que cancelar una reserva ya
  liquidada deja la plata pagada y la reserva en `cancelled`. Es coherente con
  "lo pagado es inmutable", pero el reporte no muestra esas filas por ningún
  lado: nadie se entera de que pagó una reserva que después se cayó.
- **`commission_ledger.calculation_version` está clavado en 1.** Cada fila es un
  sello del momento en que se calculó y solo se refresca si alguien toca esa
  reserva, así que el reporte puede sumar filas calculadas con reglas distintas
  sin forma de distinguirlas. Hoy no hay daño (las 40 entries coinciden con la
  regla vigente), pero el día que cambien las tarifas hace falta bumpear la
  versión y tener un "recalcular el período" para las impagas.

## Comisiones y asistencia — deuda encontrada al hacer "Pasar lista" (03/09/2026)

Todo esto es PRE-EXISTENTE y toca plata. Salió de auditar el registro de
asistencia real; ninguno lo introdujo la feature, pero varios se vuelven más
visibles ahora que registrar la asistencia va a ser algo que pase todos los días.

- **RESUELTOS** (`20260903124825` + `20260903130251`): el bonus de "evento lleno"
  ya no depende de por dónde entró el número; el escalón de tarifa dejó de
  castigar el faltante; y una comisión ya PAGADA ya no rompe el recálculo (ahora
  se saltea a ese gestor en vez de chocar contra el UNIQUE). Quedan los dos de
  abajo.
- **`recalc_reservation_commission` y `recalc_event_commissions` no validan
  tenant ni rol.** Son SECURITY DEFINER y reescriben `commission_ledger`. Con una
  sesión válida de cualquier bar se puede tocar el ledger de otro. Es el hallazgo
  más serio de seguridad de la auditoría.
- **Los errores del recálculo se tragan** en `updateSalonReservation` y
  `cancelSalonReservation` (`lib/salon/actions.ts`): la reserva queda en 18 y el
  ledger sigue cobrando 20, sin ningún error visible.
- **`/mis-numeros` podría mostrar la asistencia real como dato.** Ya no hay
  riesgo de que la comisión baje sola (se paga por lo reservado), pero a la
  gestora le sirve ver cuántos de los que trajo efectivamente vinieron. Es
  información, no liquidación.

## Avisos de servicio — deuda y riesgos (02/09/2026)

- **`z.coerce.boolean().default(false)` sigue en otros schemas.** `lib/customers/schemas.ts`
  (`opt_in_marketing`, `is_blocked`) y `lib/punch-cards/schemas.ts` (`show_when_locked`,
  `active`). El string `'false'` de un FormData es truthy, así que un checkbox
  que mande `value="false"` explícito quedaría en `true`. Hoy no pasa porque
  esos forms usan `=== 'on'` o Checkbox de shadcn, pero es una trampa armada.
  El helper correcto está en `lib/salon/schemas.ts` (`checkboxField`).
- **Los avisos permanentes no se pueden filtrar ni segmentar.** `service_alerts`
  quedó FUERA de `CONDITION_FIELDS` (`lib/audiences/schemas.ts`) a propósito: es
  dato de salud y una audiencia "celíacos" habilitaría mandarles una difusión.
  Si el dueño lo pide alguna vez, es una decisión de producto + legal, no un
  campo más en el builder. Sí podría tener sentido un filtro de solo lectura en
  la agenda ("ver las reservas con aviso de este sábado").
- **Un aviso mal cargado en una reserva se puede sacar de la reserva, pero de la
  ficha solo desde `/clientes/[id]`.** Es deliberado (desmarcar en una reserva no
  puede dejar sin aviso a las otras veinte), pero implica que el cajero que se
  equivocó tiene que ir a la ficha. La ficha hoy la editan `owner` y `cashier`
  (`lib/customers/actions.ts:173`): `host` NO puede corregir un aviso que él
  mismo cargó. Revisar con el dueño si Luz debería poder.
- **La tarjeta del mozo esconde el ícono de nota cuando hay torta o champagne**
  (`reservation-card.tsx`, condición `reservation.comments && !extras`). El
  comentario DESTACADO ahora se muestra siempre, así que el caso grave está
  cubierto, pero una nota común sigue desapareciendo detrás de la torta.
- **Realtime sigue sin traer los joins en un INSERT.** `mergeRow` ahora hace
  merge en el UPDATE (conserva cliente/gestor/evento), pero una reserva que
  entra nueva a la vista por Realtime se pinta sin joins hasta el próximo fetch:
  sin nombre de gestor, sin color de evento y sin los avisos de la ficha. Lo
  correcto sería refetchear esa fila puntual al recibir un INSERT.

## Cubiertos y reservas — inconsistencias vecinas (auditoría 31/08/2026)

Detectadas mientras se arreglaba el contador de Cubiertos (que ahora suma salón
+ eventos en todas las superficies). Ninguna es el bug que reportó el dueño, pero
todas son "la misma pregunta contestada con dos números en la misma pantalla".

- **Detalle del evento: "0 personas" arriba y "Reservas asociadas (2)" abajo.**
  `app/(manager)/[tenantSlug]/eventos/programados/[id]/page.tsx` — el contador de
  personas excluye `cancelled`/`no_show` (correcto) pero el listado y su título
  las incluyen. En HUB hay eventos (27/08, 28/08) con 2 reservas, todas muertas:
  el dueño lee "0/40 personas reservadas" arriba de dos nombres. Fix: filtrar el
  listado con el mismo criterio, o rotularlo "Reservas asociadas (2, 0 activas)".
- **`timeline-view` del panel de mozos: el "N pax" por franja suma los no-show.**
  `app/(salon)/[tenantSlug]/salon/reservas-operativo/_components/timeline-view.tsx`
  — la tira de ocupación de arriba sí los excluye, así que en una noche con
  no-shows los dos números de la misma pantalla no cierran.
- **`/operativo`: el badge "Reservas de hoy" cuenta no-shows que el tile
  "Reservas" descarta.** Dos veces la misma palabra en la misma pantalla con dos
  números (`app/(manager)/[tenantSlug]/operativo/page.tsx`).
- **El header de `/reservas` cuenta canceladas y no-show; ningún contador de
  cubiertos lo hace.** `page.tsx` — el `total` sale de `listSalonReservations`,
  que no filtra estado (correcto: es la cantidad de filas que muestra la lista).
  En modo rango eso convive con la barra de período, que sí las excluye. Se
  mitigó rotulando la barra como "N reservas activas", pero el header sigue
  diciendo "42 reservas" un día que tiene 38 vivas. El fix de fondo es que el
  header muestre las dos cifras, o que el filtro de estado tenga un default
  visible.
- **`getEventsRanking` (`lib/stats/queries.ts`) usa un tercer criterio.** Para el
  mismo Sushi Libre el dueño puede leer 8 en el ranking, 10 en "Reservas
  asociadas" y 22 personas en el header del evento.
- **`coversOf()` del subheader por día de la tabla de reservas solo ve la página
  cargada.** `reservations-table.tsx` — en modo rango con más de 100 reservas el
  "12/09 · 8 reservas · 30 cubiertos" puede quedar corto. Necesita que el total
  por día venga del server, no de las filas paginadas.
- **"Cubiertos" en `/mis-numeros` y "Personas" en Comisiones miden otra cosa**
  (lo facturado a cada gestor, con la reserva compartida contada en los dos).
  Está bien que difieran del aforo, pero comparten etiqueta con el contador del
  salón y nadie lo aclara en la UI. Falta un tooltip, no un cambio de número.
- **Un bar nuevo sin `settings.salon_capacities` tiene tope 0** y el contador de
  cubiertos le queda en rojo permanente desde el primer día. Debería resolverse
  en el onboarding o con un fallback razonable.

## Rediseño del panel de mozos (salón)

- **`award_points_by_amount` no tiene clave de idempotencia.** La RPC inserta una
  `visits` sintética + su `points_transactions` en cada llamada, sin ninguna
  restricción: un reintento de red, un doble tap o dos mozos escaneando el mismo
  QR acreditan dos veces e inflan `total_visits`/`total_spent_cents` del cliente
  vía `visits_apply_stats`. Se agregó un guard en `awardPointsByAmount`
  (`lib/points/actions.ts`): rechaza mismo `customer_id` + mismo `amount_cents`
  dentro de 3 minutos. **No es a prueba de carreras** — dos requests simultáneas
  pasan las dos. El fix real es un índice único parcial sobre
  `points_transactions (tenant_id, customer_id, reason, (payload->>'amount_cents'))`
  acotado por ventana de tiempo, o un `p_idempotency_key` en la RPC.
- **Revertir `arrived` → `pending` deja la entry de comisión colgada.** Desde la
  migración `20260826150000` la comisión se liquida al marcar "Llegó", pero
  `transition_reservation_status` no llama a `recalc_reservation_commission` al
  volver a `pending`, así que la fila de `commission_ledger` sobrevive. Es el
  mismo comportamiento que ya tenía `closed` → `seated`, no una regresión nueva.
  Limpiarlo implica que `recalc_reservation_commission` trate `pending` como
  "sin servicio efectivo" (hoy sólo lo hace con `cancelled`/`no_show`), y eso
  **borraría entries impagas ya existentes** de reservas en `pending` (al escribir
  esto: 5 filas, $2.250 en HUB). Decidir con el dueño antes de tocarlo.
- **Sintaxis Tailwind v4 rota en el resto de la app: `bg-[--var]` es no-op.** En
  v4.2 la forma correcta de leer una CSS var en una utilidad es `bg-(--var)`, o
  el token registrado en `@theme inline` (`bg-cream-tint`). Se corrigieron las
  primitivas que usa el salón (`button`, `badge`, `empty-state`, `data-table`) —
  ojo que eso **devuelve el hover a los botones `ghost`/`outline` en TODA la
  app**, que estaba silenciosamente muerto. Quedan ~30 usos del patrón viejo en
  `app/(manager)/**`, `components/shell/sidebar-nav.tsx`, `app/m/**` y
  `app/onboarding/**`. Barrido global pendiente.
- **Navegación client-side manager → salón saldría en oscuro.** El tema del salón
  se decide en el `<html>` del root layout con el header `x-hub-workspace` que
  pone el proxy. En una navegación client-side el `<html>` no se re-renderiza.
  Hoy no pasa: los únicos links manager → salón (`nav-config.ts`) son
  `newTab: true` y están detrás de `table_service`/`kitchen` (OFF en HUB). Si se
  agrega un `<Link>` normal, hace falta un client component en el layout del
  salón que setee/limpie `documentElement.dataset.forceLight`.
- **`salon/mesas`, `salon/cocina` y `salon/mi-turno` siguen con el diseño viejo.**
  El rediseño cubrió las 3 pantallas vivas de HUB (escanear, QR del club,
  reservas). Esas tres están detrás de `table_service`/`kitchen` — apagadas en
  HUB, vivas para otros tenants — y todavía tienen `PageHeader` duplicando el
  título del topbar y una barra de acción `fixed bottom-0` que colisiona con la
  tab bar (`mesas/[sessionId]/_components/session-detail.tsx:500`). Alinearlas al
  contrato de scroll del shell cuando se prenda alguno de esos flags.
- **`components/shell/salon/swipe-action.tsx` es código muerto.** Nadie lo
  importa. O se conecta a un gesto real (swipe → "No vino" en la card de
  reserva) o se borra.

## Carta del comensal + captura (rama `feat/carta-comensal-captura`)

- **Imágenes de menú huérfanas en Storage (ítems).** `deleteMenuImageByUrl`
  (`lib/menu/upload-image.ts`) ya se usa al reemplazar/limpiar la foto de una
  **categoría** (`category-edit-dialog.tsx`), pero el flujo de **ítems**
  (alta/edición) nunca borra la imagen previa al reemplazarla o quitarla → deja
  archivos huérfanos en el bucket `menu-images`. Aplicar el mismo patrón en el
  editor de ítems, o centralizar el borrado dentro de `MenuImageUploader` cuando
  cambia `value`.
- **`next/image unoptimized` en toda la carta del comensal.** Todas las imágenes
  de `/m/[qrToken]` usan `unoptimized` (convención preexistente: item-detail,
  closing-screen, mesa-screen, y las nuevas item-row/category-card/recommended).
  `next.config.ts` ya whitelistea `*.supabase.co/storage`, así que se podría
  habilitar la optimización de Next (responsive + WebP/AVIF + lazy) quitando
  `unoptimized`. Evaluar el tradeoff de costo de Image Optimization en Vercel
  vs. performance, y aplicarlo de forma consistente (no solo en los componentes
  nuevos) si se decide adoptar.
- **Carrusel "Recomendados": scroll por teclado.** El contenedor
  `overflow-x-auto` (`recommended-carousel.tsx`) no es operable con flechas del
  teclado (los botones internos sí son alcanzables por Tab). Coincide con el
  patrón del viejo `menu-list.tsx` (no es regresión). Mejora a11y: `role="region"`
  + manejo de Left/Right, o patrón WAI-ARIA de carrusel.
- **`OrderConfirmation`: focus-trap completo.** Se agregaron `role="dialog"`,
  `aria-modal`, `aria-labelledby` y foco al montar. Falta trap real (Tab no
  debería salir del overlay) y restaurar foco al cerrar. Evaluar migrar a shadcn
  `Dialog` para heredar estos comportamientos.
- **`CategoryCard` fallback sin imagen: acento dorado.** El spec (§4.1) pedía un
  "detalle dorado (acento)" en el contador cuando la categoría no tiene foto;
  hoy usa `text-primary-foreground/80`. Cosmético — definir el token de acento
  (¿`--forest-glow`/`--warning`?) y aplicarlo manteniendo contraste AA.

## Floor plan de mesas (rama `feat/floor-plan-mesas`)

Hallazgos Minor del code-review de la Migración A (`20260605000100_floor_plan_editor.sql`,
ya aplicada al remoto vía MCP — **no editar**; corregir en una migración follow-up
cuando aterrice el editor v1):

- **`floor_plan_elements.rotation` sin CHECK.** La columna es "siempre 0 en v1" pero no lo
  enforcea el DB. Agregar en follow-up `check (rotation between 0 and 359)` (forward-compat
  con v2) o `check (rotation = 0)` (invariante estricta v1).
- **`floor_plan_areas.position` y `floor_plan_elements.z_index` sin cota superior.** El resto
  de las columnas numéricas (width/height/x/y/number_start) tienen rango; estas no. Agregar
  `check (… between 0 and 9999)` en follow-up para frenar basura de un bug de cliente.
- **Estilo de `revoke` divergente.** `fp_elements_integrity` revoca en dos statements
  (`from anon` + `from public`) y omite `authenticated`; funcionalmente equivalente, pero el
  resto del repo usa `revoke execute … from public, anon, authenticated;` en un solo statement.
  Consolidar en la próxima migración que toque la función.
- **`types/database.ts`: aliases `FloorElementKind`/`FloorElementShape` fuera de orden alfabético**
  (apendizados al final en vez de tras `EventStatus`). Nit cosmético en la sección hand-maintained.
- **`reorderAreasAction` no es atómico.** Hace N `update` secuenciales de `position`; un fallo
  parcial deja el orden inconsistente (no hay rollback). Bajo riesgo (un solo owner edita, y un
  retry restaura el orden). Mejorar con un único statement/RPC transaccional (p. ej. update con
  CASE o un `fp_reorder_areas(p_ids uuid[])`).
- **`splitTableAction` no re-chequea que el elemento fuente siga existiendo** entre la lectura y el
  RPC. Benigno (crea la mesa igual en el área correcta); informativo.
- **Re-colocar una mesa pierde la forma `circle`.** `placeTableAction` (y el drop/“Colocar” de la
  bandeja) hardcodean `shape: ELEMENT_DEFAULTS.table.shape` (`'rect'`). Una mesa creada redonda,
  al quitarla del plano y volver a colocarla desde la bandeja, vuelve como rectángulo (la forma no
  se guarda en `physical_tables`). Aceptable v1; para arreglarlo habría que persistir la última
  forma (columna nueva o en el último element antes de quitarla).
- **`useGeometryQueue.flushNow` se expone pero el editor no lo llama.** Superficie muerta en el tipo
  de retorno del hook; el flush por `beforeunload` es interno y alcanza. Quitar `flushNow` del API
  o usarlo (p. ej. flush al cambiar de área).

## Arreglo drag + estilo del floor plan v2.1 (2026-06-07)

- **Migrar el resize al mismo patrón rAF + transform del move.** Hoy `resize-handles.tsx`
  usa `setLiveSize` (estado), que re-renderiza el elemento activo por frame durante el
  gesto; funciona y commitea al soltar, pero por consistencia/perf convendría pintar el
  resize con `transform`/dimensiones imperativas como hace ahora el move.
- **Feedback de "agarrado" en el drag.** Pulido visual no incluido: al `pointerdown` de
  una mesa, subir sombra + `scale(1.02)` + `cursor:grabbing`. Aplicarlo al `<button>`
  (no al wrapper, que recibe el `translate3d` del drag) para no pisar el transform.
- **Nudge por teclado en el canvas.** Mover elementos con flechas (con/ sin snap) — sigue
  fuera de alcance; la lista accesible es el camino canónico por teclado.

## Rediseño del floor plan v2 (rama `feat/floor-plan-rediseno`)

- **Falta unit test de la derivación JS de `getLiveFloor`.** El plan listaba
  `tests/lib/floor-plan-live.test.ts` para la lógica pura (estado→color, cocina ready>preparing>none,
  bill flag); no se creó. El test RLS cubre aislamiento/área/join de sesión, pero la derivación de
  cocina/estado no tiene cobertura automatizada. Extraer esa lógica a un helper puro y testearla.
- **`bill_requested` en la vista en vivo tarda hasta 30s.** `table_session_events` **no tiene
  `tenant_id`**, así que no se puede filtrar una suscripción realtime por tenant; el flag de
  "cuenta pedida" se actualiza solo en el tick del safety-net (≤30s). Para hacerlo instantáneo:
  agregar `tenant_id` a `table_session_events` y sumar la suscripción (mirror de salon-view).
- **`getLiveFloor`: `total_cents ?? 0` es dead code** (`table_sessions.total_cents` es `NOT NULL
  DEFAULT 0`). Cosmético; quitar el fallback.
- **Doc/commits dicen `react-zoom-pan-pinch` v4 pero se instaló v3.7.0** (v4 no existe en npm; v3.7
  es el `latest` estable y API-compatible). Nit de naming en el plan/commits; el código es correcto.

## Rediseño floor plan v3 (SevenRooms) — lows diferidos del review adversarial

Anotados del review (2026-06-08); no bloquean. Confirmados pero de bajo impacto:

- **Marquee/box-select en el editor.** La multi-selección hoy es shift/cmd-click + grupo.
  Falta arrastrar un rectángulo sobre el fondo para seleccionar varios. (rzpp usa el
  drag de fondo para panear; haría falta un modo o Shift+drag-bg.)
- **Re-seed del editor sólo guardado por `draggingRef`** (lo setean el body-drag y
  drag-from-palette, NO el resize/rotate). Un `router.refresh` concurrente a mitad de un
  resize/rotate podría pisar el estado optimista. Muy estrecho. Fix: que ResizeHandles/
  RotateHandle también marquen el ref de gesto activo.
- **`router.refresh` tras create/duplicate/delete no flushea la cola de geometría** (sí lo
  hace `onChanged`). Un move sin flushear (<600ms) seguido de una op estructural se revierte
  visualmente hasta el próximo flush+refresh. Fix: `await queue.flushNow()` en esos paths.
- **Fit-to-content ignora la rotación** al calcular el bbox (puede recortar levemente una
  mesa muy rotada). Fix: expandir cada elemento a su AABB rotado.
- **Bulk-create: dedup de labels best-effort** (snapshot único; dos bulk concurrentes en la
  misma área podrían repetir números). No hay unicidad DB en `(tenant_id, label)`.
- **`saveGeometryAction` / `reorderAreasAction` son loops por fila no atómicos** (patrón
  preexistente). Un fallo a mitad deja layout parcial. Fix: RPC transaccional `fp_save_geometry(jsonb)`.
- **LiveFloor ignora cambios de `initial` tras `router.refresh`** (depende de Realtime +
  safety-net 30s). No se hizo re-seed naive por el estado interno de área (causaría salto de
  área). Fix correcto: re-seed sólo del área activa.
- **Nudge de teclado por flechas en el canvas** ya existe; falta documentarlo en la ayuda.

## Carta — categorías anidadas (rama `feat/carta-nested-categories`)

Diferidas del review final (ninguna bloquea; la feature es correcta y testeada):

- **Hardening DB del invariante intra-tenant de `parent_id`.** Hoy lo garantizan RLS
  + validación en `move_category`/`createCategory`. Vía PostgREST directo, un owner
  podría setear `parent_id` a una categoría de otro tenant (tendría que adivinar el
  UUID, RLS le oculta los ids ajenos). Agregar un trigger que valide que el `tenant_id`
  del padre == el de la fila para hacerlo garantía de DB.
- **Audit actor en `createCategory`/`moveCategory`/`createMenuItem`.** Registran
  `userId: null`; `deleteCategory`/`toggleFeatured` ya capturan el actor con
  `auth.getUser()`. Unificar para tener el "quién" en todos los eventos.
- **`lib/item-tags/queries.ts` (gestión de tags).** No filtra `active` ni `category_id`,
  así que tras un borrado en cascada los ítems archivados aparecen con `category_name = null`
  (no crashea). Agregar `.not('category_id','is',null)` si molesta.
- **`get_session_state`: `order by category->>'position'` es lexicográfico** (preexistente):
  con 10+ categorías de primer nivel el orden sale "1,10,2…". Castear: `order by (category->>'position')::int`.
- **Consistencia de validación.** `lib/menu/schemas.ts` usa `z.guid()` para
  `parent_id`/`moveCategorySchema`/`reorderCategoriesSchema`; el resto del repo usa
  `z.string().uuid()`. Estandarizar (con fixtures de UUID v4 válidos en tests).
- **Paridad de pausado padre→hijo (cliente).** Al pausar una categoría padre, sus
  subcategorías activas se promueven a raíz en la carta (decisión aceptada). Para paridad
  estricta, filtrar subtrees con ancestro inactivo en `get_session_state`.
- **Mozo `items-step`: tabs planas con ruta** en vez de drill-down (decisión explícita del
  usuario sobre la UI del staff). El texto del spec quedó desactualizado respecto a esa decisión.
- **`new-per-item-form` (puntos)** usa `<Select>` con labels de ruta en vez del
  `CategoryTreePicker`. Cumple el requisito (muestra la ruta); opcional unificar componente.
- **Perf menor:** en `menu-hub.tsx`, `levelNodes`/`subcatCount` recomputan `hasContent`
  por render. Memoizar si aparecen árboles muy grandes (no relevante a escala de un bar).
- **Datos cíclicos de categorías.** `buildCategoryTree`/`buildForest` excluyen nodos en
  ciclo (no crashean; nunca quedan como raíz) → esas categorías se vuelven invisibles. Un
  ciclo solo es alcanzable por escritura raw/seed (la app lo previene en `move_category`). Aceptable.
- **Unicidad de nombres entre hermanos** no se enforce (`unique(tenant_id, parent_id, name)`).
  Opcional con warning suave en UI.

## Bugs pre-existentes detectados (fuera del scope del sistema de puntos, jul 2026)

Hallados al documentar el rediseño de puntos; **no** los introduce ese trabajo y no
bloquean su merge. Tocan la operativa de mesa (hoy oculta por feature-flag).

- **Las punch cards item/category/tag no avanzan al cobrar una sesión.** La versión
  vigente de `mark_session_paid(uuid, jsonb)`
  (`supabase/migrations/20260529120100_mark_session_paid_with_redemptions.sql`) **ya no
  llama** a `_advance_punch_cards_for_visit` — sí lo hacía la versión anterior
  (`20260506130200_plan4_punch_cards_in_mark_paid.sql`, con 3 invocaciones). Resultado:
  al cerrar/cobrar una mesa, las punch cards de tipo `item` / `category` / `tag` **no
  suman sello**. Solo avanza el `visit_window`, y solo por la vía manual
  `register_lunch_visit`. Rehabilitar el avance de punch cards dentro de
  `mark_session_paid` (reintroducir la llamada) o mover esa lógica a un lugar que el
  cobro sí ejecute.

- **`register_lunch_visit` inserta `points_transactions` con `delta = 0`.** En
  `supabase/migrations/20260511000100_phase9b_punch_window_and_rpcs.sql`, tras marcar el
  sello del `visit_window`, la función inserta una `points_transactions` con `delta = 0`
  y `reason = 'lunch_visit'`, lo que **viola el CHECK `delta <> 0`**
  (`20260504030000_phase3_consumption_loyalty.sql`, línea 116) → la transacción
  abortaría. Es un bug **latente** (no hay datos/flujos que hoy ejerciten esa rama del
  RPC), pero explota si alguien registra un almuerzo por esa vía. Arreglar: no insertar
  la fila de puntos cuando `delta = 0` (registrar el sello sin ledger), o usar otra tabla
  de auditoría para el evento `lunch_visit`.

## Mensajería — deuda backend (auditoría jul 2026, rama `fix/mensajeria-deuda-backend`)

Detectada en la auditoría del sistema de mensajería (2026-07) y verificada contra
prod el 2026-07-08. El fix de `refresh-mv-stats` se resolvió en esta rama
(`20260708012237_schedule_refresh_mv_stats.sql`); el resto queda acá priorizado.
**No tocar `lib/cron/dispatch.ts` a las apuradas: corre en prod cada minuto y maneja
TODO el trabajo de fondo — un bug ahí frena difusiones, flows y jobs.**

- **[ALTA] Auditar drift de migraciones prod ↔ repo.** La migración
  `20260520203834_enable_pg_cron_and_schedule_refresh_stats` está **aplicada en prod
  pero su archivo no existe en el repo** (se perdió) — por eso `refresh-mv-stats` no se
  reproducía en `db:reset`. Si se perdió esa, pueden faltar otras → el repo no reproduce
  el schema de prod y los tests RLS (que corren contra local) no reflejan producción.
  Comparar `select version, name from supabase_migrations.schema_migrations` (prod, vía
  MCP) contra `ls supabase/migrations/` y reconciliar las que falten.
- **[MEDIA] Endpoints de cron legacy huérfanos + drift acotado.** El dispatcher
  (`lib/cron/dispatch.ts`) es la fuente de verdad; los endpoints `process-broadcasts`,
  `process-flows`, `process-jobs`, `evaluate-time-flows`, `sync-templates`,
  `refresh-meta-tokens` (y `refresh-stats`/`refresh-category-points`/`grant-tier-benefits`,
  cuyos pg_cron llaman la función SQL directa) **no los agenda nadie** (`vercel.json` solo
  tiene `auto-abandon-stale` + `expire-punch-cards`). No son "lógica duplicada peligrosa":
  la mayoría son thin wrappers de funciones de `lib/` compartidas (`processScheduledBroadcasts`,
  `messagingJobHandler`). El único **drift real** es que `tickDueFlows` y
  `syncAllConnectedTemplates` están **copiadas inline en `dispatch.ts`** (`dispatch.ts:62,98`)
  en vez de vivir en `lib/` y ser compartidas con los endpoints. Fix limpio: extraer esas 2 a
  `lib/flows/` y `lib/meta/` y que dispatcher + endpoints las reusen (preserva el disparo
  manual para debug, sin borrar). Opción alternativa: borrar los huérfanos. Requiere tests +
  cuidado por tocar el dispatcher.
- **[MEDIA] `recomputeBroadcastStats` + `maybeFinalizeBroadcast` corren por-recipient**
  (`lib/broadcasts/engine.ts:292-374`): ~7 count queries exactas × N destinatarios +
  contención de escritura sobre la fila `broadcasts`. A volumen (difusiones grandes) es
  O(N×7). Batchear el recompute (cada K recipients o al final) en vez de tras cada envío.
  Relevante ahora que WhatsApp real se va a usar.
- **[MEDIA] Throttle de difusiones fijo, no consciente del tier del WABA.**
  `DEFAULT_BROADCAST_RATE_PER_SEC=10` (`lib/broadcasts/throttle.ts`) es una tasa fija; no
  lee el tier de mensajería del WABA ni hace backoff ante `429`/`#131056`. A volumen real
  puede chocar con el rate limit de Meta. Hacerlo adaptativo (leer tier + backoff exponencial).
- **[MEDIA] Webhooks sin DLQ.** Ante caída sostenida de DB, `app/api/webhooks/whatsapp` (e
  `instagram`) devuelven 200 y **pierden el evento en silencio** (catch + log, correcto para
  no gatillar redelivery de Meta, pero sin cola de reintento). Agregar una dead-letter
  (tabla `webhook_dead_letters` + reprocesamiento) para no perder estados/mensajes.
- **[BAJA] Runtime de flows dual (lineal legacy + grafo).** `lib/flows/runtime.ts:97-108`
  mantiene `tickLinear` (legacy) además del runtime de grafo; el dispatch elige por
  `nodeList.length`. Sin ruta de migración legacy→grafo. Consolidar a solo-grafo y retirar
  el lineal cuando no queden flows lineales vivos.
- **[BAJA] `service_role` en Server Actions de mensajería.** `lib/broadcasts/actions.ts`,
  `lib/meta/actions.ts`, `lib/meta/contact.ts` usan `createServiceClient` (más amplio que la
  letra de CLAUDE.md §4.4 "solo webhooks/cron/admin"). **Mitigado**: todos con
  `requireTenantAccess` + `requireRole` + `.eq('tenant_id', …)`; sin fuga cross-tenant hallada.
  Es el patrón establecido del repo, no un bug — documentarlo como desviación consciente
  (comentario en cada uso + nota en CLAUDE.md §4.4) o migrar a RLS-scoped client donde se pueda.
- **[BAJA] Refresh de token Meta no corre si `token_expires_at` es null.**
  `lib/meta/token-refresh.ts:88-93` solo procesa canales con `token_expires_at` no-null dentro
  de 7 días. Un canal conectado sin setear expiración (como el de HUB hoy, token permanente)
  nunca entra al refresh — correcto si es permanente, pero si en realidad expira, expira en
  silencio. Confirmar semántica del token de Usuario del sistema; si puede expirar, setear
  `token_expires_at` al conectar.

## 2026-07-16 — hallazgos del rediseño UX (nav/roles/carta/reservas)

- **Flujo de invitaciones huérfano.** `invitations` (tabla + RPCs `accept_invitation`/
  `get_invitation_preview`) y la UI `/accept-invite/[token]` existen completos, pero nada
  crea invitaciones: el alta real de equipo es `createMemberWithPassword` (service role)
  en Configuración → Equipo. Decidir: revivir invitaciones por email o retirar el flujo.
- **RPC `reservation_day_lock_key` sin call sites.** Existe en la DB (y endurecida en
  security_hardening) pero ni el código TS ni otras funciones SQL la llaman. Candidata
  a retirar en una migración futura.
- **CHECK de `tenants.slug` desalineado con `RESERVED_SLUGS`.** El constraint de DB no
  incluye `m`, `print`, `salon`, `c`, `carta`, `r` que el proxy sí reserva — un tenant
  podría registrarse con slug `carta` y quedar inaccesible. Alinear en una migración.
- **`npm run db:types` apunta a `--local`** pero el proyecto trabaja contra el remoto
  (sin stack local). Regenerar via MCP o cambiar el script a `--project-id`.
- **Dos sistemas de progreso de setup conviven**: el wizard `/onboarding` (6 pasos,
  flag en `tenants.settings.onboarding`) y el checklist del dashboard (5 pasos mundo
  reservas). Unificar criterios o al menos compartir estado.
- **Resumen (home del manager) muestra KPIs de facturación a cualquier membership.**
  El proxy hoy rebota a editor/host antes de llegar, pero como defensa en
  profundidad la página debería gatear los KPIs (getKpis/revenue) a owner.
- **Media entrante por Realtime aparece como placeholder hasta el próximo refresh.**
  El payload de `postgres_changes` trae la fila cruda de `messages` sin la signed
  URL derivada (solo la genera `listMessages`). En el manager se mitiga solo
  (la lista hace `router.refresh()` ante cambios de `conversations`), pero en el
  salón no hay realtime de lista: evaluar un fetch puntual del mensaje al recibir
  INSERT con media.
- **RLS de `conversations`/`messages` es membership-only: `kitchen` podría leer
  chats vía API directa.** Las pages del salón ahora gatean con `requireRole`
  (owner/cashier/waiter) igual que las actions, pero como defensa en profundidad
  las policies deberían excluir roles sin permiso de mensajería.
- **Lista de chats del salón sin realtime ni paginación** (limit 30 fijo): traer
  el patrón de la lista del manager (suscripción a `conversations` + "ver más").
- **`[isMetaConfigured] decryptToken failed` en dev local.** El token del canal
  en la DB remota está cifrado con una `META_TOKEN_KEY` distinta a la del
  `.env` local: en dev el estado del canal puede leerse mal. Alinear la clave
  local con la de producción o tolerar el fallo con un estado "no verificable".

## Carta — RPCs de orden/movimiento siguen owner-only (post rediseño roles)

- ✅ **RESUELTO** (mig `20260723130000_menu_reorder_rpcs_editor`): `reorder_menu_items`,
  `reorder_menu_categories` y `move_category` pasaron de owner-only a `owner|editor`,
  alineados con las policies de tabla, `MENU_EDIT_ROLES` y el RPC `move_menu_items`.
  Síntoma original: la diseñadora (rol `editor`) recibía "No pudimos reordenar." /
  "No pudimos mover la categoría." al arrastrar. Verificado contra la DB: editor
  reordena OK.

## Tanda de 16 correcciones del dueño (jul 2026)

Hallazgos y deudas que quedaron fuera del alcance de esa tanda:

- **Review gating a Google sigue PRENDIDO por decisión del dueño.** Hoy sólo las
  reseñas de 5★ ven el botón para publicar en Google (`tenants.review_gating_enabled
  = true`, lógica en `lib/reviews/gating.ts`). Se le señaló que esto contradice las
  políticas de Google Business Profile sobre *review gating* y que puede penalizar
  la ficha del local; ratificó el flujo ("5★ → Google, el resto → WhatsApp de
  feedback"). Queda anotado como riesgo asumido, no como bug. Si en algún momento
  Google marca la ficha, el interruptor para mandar todas ya existe.
- **Google no permite prellenar el texto de una reseña por URL.** El pedido era
  "que te lleve a Google Maps con el comentario listo para publicarse". No hay API
  ni parámetro para eso: se implementó lo máximo posible (copiar el comentario al
  portapapeles + abrir la ficha), pero la reseña la tiene que pegar el cliente.
- **La sesión del socio sigue siendo el `qr_token` en cookie.** Al agregar login con
  contraseña se mantuvo la cookie `hub_wallet_<tenantId>` con el `qr_token` (180
  días) para no romper `/c/[token]`, `/print/c-qr` ni el escaneo del staff. El
  problema conceptual persiste: es la MISMA credencial que el mostrador escanea
  para acreditar y canjear, y no se puede revocar sin rotar el QR físico del
  cliente (`rotate_customer_qr_token`). Migrar a una tabla `customer_sessions`
  (token propio, expiración, revocación) cuando haya margen.
- **Plantilla de WhatsApp para el código de recuperación: no existe todavía.** El
  flujo de "olvidé mi contraseña" manda texto libre si el socio está dentro de la
  ventana de 24 h, y plantilla si está fuera. El tenant hub NO tiene ninguna
  plantilla apta cargada (`hello_world`, `test_difusiones` y las demo
  `jaspers_market_*`), así que fuera de ventana el envío falla hasta que el dueño
  cree y Meta apruebe una UTILITY con dos variables (nombre del bar + código).
  Pendiente confirmar además si el número conectado es productivo o el número de
  prueba de Meta (allowed-list) — si es el de prueba, no le llega a nadie real.
- **21 reservas históricas tienen `customer_id` null.** Son anteriores al
  auto-vínculo por teléfono (Matias Burgos, Melisa Puentes, Luciana Viola, etc.):
  esa gente existe como reserva pero no tiene ficha en el CRM y no va a aparecer
  en ninguna vista de Personas. El backfill de `acquisition_channel` no las cubre
  (no hay a quién marcarle el canal). Definir si se crean clientes a partir de
  `guest_phone` — ojo con los teléfonos mal normalizados: ya hay un duplicado
  real de "Franco Delucchi" (`+54 351 327 5110` con espacios vs `+5493513275110`).
- **Stock de recompensas: no se reserva al generar el QR de canje.** Se valida al
  pedir y se vuelve a validar al entregar. Con dos clientes peleando la última
  unidad, el segundo se entera en el mostrador. Es el trade-off elegido para no
  necesitar un proceso de devolución de reservas vencidas; a este volumen no pasa.
- **Canjes pendientes vencidos no se limpian.** `reward_redemptions.token_expires_at`
  vencido deja la fila en `pending` con un token muerto (inofensivo: `deliver`
  rechaza vencidos). Si molesta en el historial, sumar un barrido al cron.
- **`punch_card_stamps` no tiene tope de tamaño ni archivado.** Un sello por
  consumo; a volumen de bar tarda años en importar, pero es una tabla que sólo
  crece.
- **El login del club distingue "socio sin contraseña" de "no es socio".** Cuando
  alguien intenta entrar con el teléfono de un socio que todavía no creó
  contraseña, la respuesta es distinta a la genérica ("Todavía no tenés
  contraseña…"), así que la pantalla se puede usar para averiguar si un teléfono
  es socio de HUB. Se dejó a propósito: los ~11 socios previos al rediseño no
  tienen contraseña y sin ese cartel quedan encerrados afuera. Lo que sí se cerró
  es el envío automático de WhatsApp en ese caso (era un cañón de spam contra el
  teléfono de cualquier socio y contra la cuota del WABA): ahora el código lo pide
  el usuario con un tap y ese pedido sí pasa por el rate limit por teléfono.
  Cuando todos los socios tengan contraseña, unificar el mensaje.
- **`resolveEarnRate` quedó sin llamadores.** Al sacar la tasa de puntos de la
  billetera (item 3) el helper dejó de usarse, pero sigue exportado y testeado en
  `lib/points/earn-rate.ts`. Borrarlo o darle uso en el panel del dueño.
- **La billetera se actualiza por pulso, no por Realtime.** `/c/[token]` (y la
  billetera embebida en la carta) consultan `wallet_pulse` cada 3 s con el QR de
  canje en pantalla y cada 20 s el resto del tiempo, y sólo refrescan cuando el
  hash cambió. No es `postgres_changes` porque no puede serlo: la pantalla es
  anónima (la identidad es el `qr_token`, no una sesión de Supabase) y los claims
  de una suscripción se fijan al hacer JOIN — con claims `anon` la RLS filtra
  todos los eventos. Para que Realtime entregara habría que abrir policies de
  lectura sobre `customers` y `reward_redemptions` para `anon`. Si en algún
  momento el socio pasa a tener sesión propia (ver la nota de `customer_sessions`
  más arriba), ahí sí conviene migrar a Realtime y borrar el poller.

## Registros de ejecución de automatizaciones (ago 2026)

- **`flow_execution_events`: definir purga > 180 días.** La tabla es append-only
  y crece con cada paso de cada flow por cada cliente (un flow de 5 pasos sobre
  una difusión de 1.000 socios = 5.000 filas por corrida). No se agregó purga
  automática para no perder historial antes de que el dueño lo use; definir la
  retención (¿180 días?) y un job de `pg_cron` que borre lo viejo, o un archivado
  a resumen mensual.
- **El nodo `trigger` no deja registro.** En `executeGraphNode` el caso
  `'trigger'` es defensivo (normalmente nunca es el nodo actual) y se dejó sin
  loguear para no meter ruido: la entrada al flow ya queda como evento
  `enrolled`, que escribe el RPC `start_flow_for_customer`. Si algún día el
  trigger pasa a ser un paso real, agregarle su evento.
- **El registro no cubre las difusiones.** `broadcast_recipients` ya tiene su
  propio estado por destinatario; si el dueño pide la misma pantalla para
  difusiones, conviene unificar la vista y no duplicar la tabla de eventos.

## Punch cards por categoría (ago 2026)

- **`register_lunch_visit` no filtra por categoría, sólo la rechaza.** A diferencia
  del cobro de mesa (`_advance_punch_cards_for_visit`, que saltea en silencio las
  tarjetas de otra categoría), el almuerzo apunta a UN template explícito: si no
  corresponde, el trigger tira `punch_tier_locked` y la action lo traduce. Está
  bien así, pero la UI de almuerzo podría ocultar el botón de entrada en vez de
  dejar que el mozo lo toque y falle.
- **Sin auditoría del cambio de niveles de una tarjeta.** `syncTemplateTiers`
  borra e inserta sin escribir en `audit_log`. Volver exclusiva una tarjeta que
  la gente ya estaba llenando es una decisión con impacto y hoy no queda rastro
  de quién la tomó (CLAUDE.md §4 punto 8).

## Deuda transversal detectada de paso

- **[MEDIA] Fechas sin timezone explícita en 11 archivos.** Varias pantallas usan
  `format(new Date(...))` de date-fns pelado, que renderiza en la TZ del sistema:
  en Vercel (UTC) eso corre las fechas 3 horas contra `America/Argentina/Cordoba`.
  Convive con 7 archivos que sí usan `formatInTimeZone`. Los más visibles son la
  ficha del cliente (`clientes/[id]/_components/visits-tab.tsx` y el bloque
  Insights de `page.tsx`). Amerita un barrido propio, no parches sueltos:
  arreglar sólo algunos deja la app inconsistente consigo misma.

- **[BAJA] Cinco `optionalNumber` más con el orden de union frágil.** El bug del
  stock (vacío → 0 porque `z.coerce.number()` come `''` y `null`, y la union se
  queda con la primera rama que pasa) está arreglado en `lib/points/schemas.ts` y
  en `points_override` de `lib/menu/schemas.ts`. Quedan con el schema numérico
  adelante: `lib/punch-cards/schemas.ts:29`, `lib/tables/schemas.ts:6`,
  `lib/salon/schemas.ts:210` y `:266`, y `lib/admin/tenant-config.ts:19` y `:22`.
  Hoy no rompen, pero **por accidente**: todos validan `.min(1)`, así que el 0 que
  sale de la coerción no pasa y cae a la rama del vacío. El día que alguno acepte
  0 como valor legítimo, vuelve el mismo bug silencioso. Barrido mecánico: mover
  `z.literal('')`, `z.null()` y `z.undefined()` delante del schema numérico.


## Optimización de performance (auditoría 27/08/2026)

Contexto y cambios aplicados en `docs/optimizacion-2026-08.md`. Lo que quedó
afuera a propósito:

- **65 `multiple_permissive_policies` (advisor).** Patrón `X_member_read`
  (SELECT) + `X_owner_write` (`for all`, que también cubre SELECT) en
  broadcasts/flows/channels/templates/audiences/quick_messages/etc. Postgres
  evalúa las dos por fila. Hoy es irrelevante (tablas de decenas de filas); el
  fix es mecánico pero toca ~40 policies: reemplazar cada `for all` por tres
  policies `insert/update/delete`. Hacerlo en una migración propia con test de
  RLS que verifique que owner sigue escribiendo y member sigue leyendo.
- **`user_role_in_tenant(tenant_id)` en policies de escritura** se evalúa por
  fila (depende del `tenant_id` de la fila, no es initplan). Alternativa
  initplan-able: `tenant_id in (select tenant_id from memberships where
  user_id = (select auth.uid()) and role in (...))`. Mismo veredicto: sin
  impacto hoy, refactor cuando alguna tabla pase de ~10k filas.
- **Realtime `postgres_changes` → Broadcast.** `realtime.list_changes` es la
  query con más llamadas de toda la DB (280k) porque Realtime pollea el WAL
  mientras haya UN suscriptor, y evalúa RLS por cada cambio × suscriptor.
  Supabase recomienda `realtime.broadcast_changes()` desde triggers para
  escalar. Afecta inbox, difusiones en vivo, mesas/cocina y la billetera.
- **Compute de Supabase.** El proyecto corre en el plan Free (`t4g.nano`, 60
  conexiones, CPU compartida, RAM 58 % en reposo). Los picos de 60–157 s en
  `/auth/v1/user` y `/rest/v1/*` NO fueron queries lentas (la DB responde en
  <1 ms) sino el API gateway saturado. Para operar un bar en vivo, subir a
  **Small** (2 vCPU dedicadas, 2 GB) es la única palanca que queda del lado de
  infraestructura (requiere plan Pro US$ 25/mes + Small US$ 15/mes). Decisión
  del dueño.
- **`refresh_stats()` cada 10 min hace `REFRESH MATERIALIZED VIEW CONCURRENTLY`
  de 3 MVs** → 379 GB de temp files acumulados desde abril (work_mem de 2 MB).
  Con el volumen actual es tolerable; cuando crezca, pasar a refresh
  incremental por trigger o bajar la cadencia a 30 min.
- **`getUser()` sigue en ~40 Server Actions** (customers, menu, item-tags,
  tickets, tables, sessions-waiter…). Es UN hop por acción y da revocación
  inmediata; aceptable. Si alguna acción de alta frecuencia del salón se
  siente lenta, cambiarla a `getCurrentUser()` (claims).
- **Regiones.** Supabase está en `us-west-2` (Oregon, `t4g.nano`); Vercel
  Hobby corría en `iad1` (Virginia) → `vercel.json` fija `regions: ["pdx1"]`.
  Si se migra Supabase de región, mover `pdx1` con él. El dueño ve +150 ms por
  hop desde Córdoba en cualquier caso — es el costo del datacenter en EE.UU.;
  mover Supabase a `sa-east-1` (São Paulo) requeriría un proyecto nuevo y
  migrar datos (decisión aparte).
- **Revisión adversarial del fast-path — lows aceptados:** (a) el gate SQL de
  `hub-dispatch` y `gatedTasksDue()` en Node deciden por separado con sus
  propios relojes; si pg_cron arranca >55 s tarde en el minuto %15 el SQL
  dispara pero Node no ve la tarea gated (se recupera en el próximo slot; el
  único de un solo slot es el refresh de tokens Meta a las 04:20 UTC). Fix
  limpio: mandar la decisión en el body del POST. (b) Un superadmin sin
  membership recibe `null` de `get_tenant_access` (igual que antes); si se
  quiere que abra cualquier bar, `left join` desde tenants + rol `owner`
  virtual cuando `is_platform_admin()`. (c) `getCurrentUser()` ya no detecta
  revocación inmediata de sesión (ban / sign-out global) hasta `jwt_expiry`;
  documentado en `docs/optimizacion-2026-08.md` §6.

- **Carta cacheable en CDN.** `/carta/[slug]` es `force-dynamic` porque lee la
  cookie de la billetera; cada visita = render + Fast Origin Transfer en Vercel.
  Alternativa: página estática con `s-maxage` + la billetera montada desde el
  cliente (`/api/wallet`). Vale la pena cuando el tráfico de comensales crezca.
- **Fotos full > 1 MB de antes del pipeline** (máx. 4,8 MB en `menu-images`):
  recomprimir a 1600 px webp cambia la URL → repuntar `image_url`. Backfill
  aparte; hoy la carta ya no las baja en tarjetas (variante `_m`).

## Marketing — tareas + link público (03/09/2026)

- **El link público no mide nada.** No hay contador de clicks por botón, así que
  el dueño no sabe si la gente entra a la carta o al delivery. Requiere un
  endpoint público de redirección (`/l/[slug]/[id]` → registra y redirige) o un
  beacon; se dejó afuera para no sumar una tabla de eventos y un endpoint
  anónimo escribible en la primera versión.
- **El orden de los botones se guarda con N updates.** `reorderPublicLinks` hace
  un update por fila. Con 6 botones es irrelevante; si alguna vez son 40, va un
  RPC que reciba el array y haga un solo `update … from (values …)`.
- **Reordenar es con flechas, no arrastrando.** `@dnd-kit` ya está instalado
  (lo usa el plano y la carta), pero en una lista de 5 ítems que se edita desde
  el celular las flechas son más confiables. Revisar si la lista crece.
- **El link público no tiene QR imprimible.** `lib/qr.ts` y `/print/*` ya
  resuelven el patrón; sería una hoja más si alguna vez quieren pegarlo en el
  local.
- **`marketing_tasks` no tiene hilo de comentarios.** El campo `notes` es un
  textarea que pisa el anterior: no queda quién escribió qué ni cuándo. Si el
  tablero se usa de verdad para discutir, hace falta una tabla hija.
- **Sin realtime.** Si dos socios tienen el tablero abierto, cada uno ve los
  cambios del otro al recargar (o al volver a la pestaña, por `RefreshOnReturn`).
  `supabase.channel()` sobre `marketing_tasks` sería directo; se dejó afuera
  porque el uso real es asincrónico.

## Servicios, cumpleaños y tortas (04/09/2026)

- **La pantalla de cocina no ve la torta.** `app/(salon)/[tenantSlug]/salon/cocina/`
  no referencia reservas en ningún archivo: trabaja sobre comandas de mesa
  (`tickets`), no sobre la agenda. La torta elegida hoy se ve en la agenda del
  manager, en el panel operativo y en la tarjeta del mozo — que es quien la saca
  — pero no en la pantalla de cocina. Si el bar quiere que cocina la vea ahí,
  hace falta una tira "Tortas de hoy" que lea `salon_reservations` del día con
  `cake_count > 0`; es una query y un componente, pero cruza dos dominios que
  hoy no se tocan.
- **Una sola opción de torta por reserva.** `cake_count` llega a 2 (2 reservas
  históricas lo usan) y `cake_option_id` es una sola columna: si las dos tortas
  fueran de sabores distintos, la segunda va en el comentario. Pasar a una tabla
  puente `salon_reservation_cakes` después es una migración de datos, así que la
  decisión está tomada a conciencia: el caso es raro y el join gratis en el
  `select *` que ya hacen todas las pantallas vale más.
- **`cake_count` no distingue "ausente" de "cero".** `updateSalonReservationSchema`
  le pone `.default(0)`, así que un caller que omita el campo lo pone en 0 — y
  desde ahora eso además limpia `cake_option_id`. Los dos callers actuales (el
  form y `panelPayload` del quick-view) lo mandan siempre, así que no explota;
  el próximo caller parcial tiene que mandarlo o hay que darle a `cake_count` el
  mismo tratamiento "ausente ≠ vacío" que ya tienen `service_alerts`,
  `reservation_end_time_local` y `cake_option_id`.
- **No hay aviso prospectivo de tortas.** La agenda en modo rango ya suma
  "N tortas" en el período y en la fila de cada día, pero nadie te avisa: si el
  dueño no abre Reservas, no se entera. Un recordatorio (flow o mail semanal con
  los festejos de los próximos 7 días) cerraría el círculo de "enterarse antes".
- **El corte por servicio no llega al panel del mozo.** `reservas-operativo` es
  deliberadamente cronológico (decisión documentada en `timeline-view.tsx`: el
  mozo mira el día entero). Se le sumó el chip de torta en la tarjeta, pero no
  el agrupado. Revisar solo si el bar empieza a tener meriendas y cenas grandes
  el mismo día.
- **`hub_event` sigue siendo un `meal_type`.** Son 17 filas legacy y el form ya
  no lo ofrece, pero el corte por servicio lo muestra como un servicio más
  ("Evento HUB") cuando un día tiene alguna. No se puede sacar sin perder esos
  cubiertos; la salida limpia es migrar esas 17 filas a `dinner` y sacar el
  valor del enum.

## Páginas HTML (`/p/[slug]`) — septiembre 2026

- **Dominio aparte para las landings.** Hoy el HTML del bar se sirve desde
  `hubbar.com.ar` con `CSP: sandbox`, que tapa el robo de sesión pero no dos
  cosas: (a) `history.pushState` puede reescribir la barra de direcciones a
  `hubbar.com.ar/login` desde adentro de la landing (phishing con URL legítima),
  y (b) la reputación del dominio es compartida — una landing marcada por Safe
  Browsing se llevaría puesto el login del panel. La salida industrial es servir
  el contenido de usuarios en otro dominio (lo que hacen `vercel.app`,
  `github.io`, `notion.site`, todos además en la Public Suffix List). Mientras la
  sección sea owner-only y cada publicación quede en `audit_log`, el riesgo es
  aceptable; revisar el día que se le dé acceso a un rol de marketing o a bares
  que no conocemos.
- **Sin QA en Safari iOS.** Todo el testeo empírico del sandbox se hizo en
  Chrome. La spec dice lo mismo y MDN lo marca Baseline desde 2016, pero el
  tráfico real de las landings entra por Instagram → Safari iOS. Falta abrir una
  publicada desde un iPhone y confirmar que renderiza, que el JS corre, que un
  `wa.me` con `target="_blank"` abre bien y que un embed de YouTube reproduce.
- **El bucket `tenant-logos` NO existe en el proyecto remoto** aunque
  `lib/tenant/logo-actions.ts` lo use y su migración
  (`20260508090000_tenant_logos_bucket.sql`) esté en el repo: esa migración nunca
  se aplicó allá (tampoco `20260504040001`, `20260511000000`, `20260615010200`,
  `20260716120100`). Hallazgo lateral mientras se armaba `landing-media`. Subir
  un logo hoy tiene que estar fallando en producción — verificar y aplicar.
- **Las versiones se podan de a 20 por página, sin tope global.** Un bar con 50
  landings puede acumular 1000 documentos de hasta 512 KB. A la escala actual no
  molesta; si algún día pesa, un `pg_cron` que borre versiones de más de 90 días
  lo resuelve.
- **El contador de visitas no distingue personas.** Cuenta requests con
  `Cache-Control: no-store`, así que un F5 suma. Alcanza para comparar dos
  promos entre sí, no para reportar audiencia real. Si hiciera falta, lo próximo
  es hashear IP+día (sin guardar la IP, por la regla de PII).
- **El editor no se entera si otro dispositivo guardó la misma página**
  (21/09/2026, al agregar "Descargar"). El buffer sale de `useState(page.html)`
  y `router.refresh()` no lo re-sincroniza, y `saveLandingHtml` pisa sin
  comparar contra lo que el editor cargó. Con una pestaña abierta desde ayer y
  alguien de marketing guardando hoy desde su compu: *Guardar* en la pestaña
  vieja borra el trabajo del otro sin aviso (queda sólo en el historial), y
  *Descargar* baja la versión vieja. El fix: mandar el `updated_at` cargado en
  el save y rebotar si cambió, y al volver el foco a la pestaña mostrar "Esta
  página cambió desde otro lado · Recargar".

## Tablero operativo (2026-09-05)

- **El anfitrión (`host`) no puede sumar puntos.** `award_points_by_amount` y
  `REDEMPTION_STAFF_ROLES` admiten owner/cashier/waiter a propósito; el tablero
  le muestra el club en lectura. Si el dueño quiere que la anfitriona cargue
  consumos, hay que ampliar la RPC (`20260511000100`), `add_punch_stamp`,
  `authorizeAnyStaff` y el set de roles en una migración aparte (cambio de
  seguridad, pedir autorización).
- **Swipe en las tarjetas** (derecha = Llegó) quedó fuera de v1: choca con el
  gesto de "volver" de Android y con el scroll; evaluar después del smoke con
  el celular real.
- **Día de servicio (5 AM) solo en `/operativo`.** `/salon/reservas-operativo`
  y `/reservas` siguen con el día calendario: a la 1:00 el mozo ve el domingo
  vacío. Llevar `serviceDayInCordoba` al salón cuando se valide en servicio.
- **`table_label` es texto libre.** Cuando se active el plano de mesas
  (feature-flag), sumar una FK opcional a `physical_tables` al lado y un
  selector desde el plano, sin tocar la etiqueta.
- **`arrived → pending` deja la entry impaga del ledger** (cabo suelto ya
  anotado en `20260826150000`): el tablero ahora lo ofrece más seguido
  (Deshacer del "Llegó"). Verificar con el reporte de comisiones que no infle
  nada; si molesta, hacer que `recalc_reservation_commission` trate `pending`
  como "sin servicio".
- **Sin foto de smoke en este PR.** El navegador automatizado no estaba
  conectado a una sesión: el smoke manual documentado en `docs/reservas.md`
  (addendum del tablero) queda pendiente de correr en producción con el
  celular.
- **El tab "Eventos" de `/estadisticas` contradice a "Cómo nos fue".**
  `getEventsRanking` (`lib/stats/queries.ts:144`) cuenta RESERVAS, no personas,
  su columna "Reservas" incluye las no-show, y el denominador de `no_show_rate`
  deja afuera las `pending` —que en el HUB son mayoría—. Del mismo Ramen del 7/9
  dice "Reservas 24 · Asistieron 3", mientras la pantalla nueva dice
  "53 personas · 21 reservas · 14 contadas en 3 mesas". Son dos verdades
  distintas sobre el mismo evento conviviendo en la misma sección: evaluar con
  el dueño si se borra ese tab o se renombran sus columnas.
- **`salon_reservations.scheduled_event_id` es `ON DELETE SET NULL`.**
  Borrar una edición desde el calendario no borra sus reservas: las convierte en
  "Sin evento" en silencio. Con el reporte nuevo eso se ve —el Ramen del 7/9
  pasaría a 0 y el bloque Sin evento saltaría de 12 a 65 personas— sin ningún
  error ni log. Evaluar bloquear el borrado de eventos que tienen reservas.
- **El ternario del nombre de evento sigue duplicado en 14 lugares.**
  `lib/salon/events-report.ts` estrenó `eventTitle()`, que además normaliza los
  espacios de más ("Tapeo  y Malbec"). Los otros 14 sitios
  (`day-highlights.ts:118`, `stats/queries.ts:174`, `audiences/queries.ts:84`,
  `wallet/queries.ts:757`, y 10 componentes) siguen con su copia a mano.
- **HSTS se manda también en dev y rompe `localhost` en Chrome.**
  `next.config.ts` agrega `Strict-Transport-Security: max-age=63072000;
  includeSubDomains; preload` a todas las respuestas, sin distinguir entorno.
  Chrome se lo guarda para `localhost` y a partir de ahí fuerza https en
  `http://localhost:3000`, que no existe: el dev server queda inaccesible por
  ese host (hay que entrar por `127.0.0.1` o limpiar la entrada en
  `chrome://net-internals/#hsts`). Guardar el header detrás de
  `process.env.NODE_ENV === 'production'`.
- **Gráfico de señas por semana/mes en rangos largos.** `/estadisticas/senas` con
  "Todo el histórico" dibuja una barra por día. Con los ~162 días del HUB se lee
  como una franja de densidad y el hover da el día exacto, pero pasados dos años
  cada barra queda en menos de un píxel. Cuando el histórico crezca, agrupar las
  barras por semana (o por mes) y dejar el detalle diario en la tabla y el CSV,
  que es donde el dueño lo busca igual.
- **Índice por `created_at` en `salon_reservations`.** El reporte de señas
  (`/estadisticas/senas`) con criterio "Día de carga" filtra por `created_at` y
  no hay índice: hoy son 267 filas y da igual, pero si el corte por fecha de
  carga se usa en serio conviene `(tenant_id, created_at desc)`.
- **Filas de prueba con señas absurdas.** Quedaron cargadas el 2026-09-08 y
  aparecen en el reporte de señas: `$4,00` (id `b4616c6a…`, cancelada — alguien
  tipeó "4"), `$3.987` (`9adbb1cf…`) y `$7.975` (`119da21f…`). El zod de
  `lib/salon/schemas.ts:182` valida `min(0)` sin tope: evaluar un máximo
  razonable o una confirmación cuando la seña supera cierto monto.
- **La seña no guarda cuándo se cobró ni si se devolvió.** `deposit_cents` es la
  única columna de plata de seña del schema. El reporte tiene que elegir entre
  fecha de reserva y fecha de carga, y no puede distinguir una seña de reserva
  cancelada que se devolvió de una que el bar se quedó. Si el dueño lo necesita:
  `deposit_paid_on date` + `deposit_refunded_at timestamptz`.

## Pauta en «Cómo nos fue» (2026-09-15)

- **Qué dólar se carga.** El campo pide "el que usaste para pagar Meta (el de la
  tarjeta)". Entre oficial, tarjeta y blue el retorno y el "% de lo facturado"
  se mueven 30–60 %. Confirmar con los socios y, si cambia, decirlo en el hint
  — nunca mezclar criterios entre fechas.
- **«Mensajes» = «Conversaciones con mensajes iniciadas».** Si marketing copia
  otra columna de Meta (clics al enlace, mensajes totales) las fechas dejan de
  ser comparables. Confirmar con Nacho que siempre es esa columna.
- **Campañas que cubren varias fechas y pauta general del bar.**
  `scheduled_event_marketing` es una fila por edición: una campaña compartida
  se reparte a mano y se explica en la nota, y la pauta que no es de un evento
  (marca, happy hour) no entra en ningún lado. Si pesa, una tabla
  `marketing_campaigns` con reparto por edición.
- **Atribución real de reservas.** El % de cierre y el costo por reserva usan
  TODAS las reservas en pie de la fecha (techo y piso, y la pantalla lo dice),
  porque `salon_reservations.origin` defaultea a `whatsapp` (202 de 227 reservas
  de evento). Para atribuir de verdad hace falta capturar el origen al cargar la
  reserva ("vino por el anuncio") o el `referral` de click-to-WhatsApp.
- **Guard de fórmulas en `csvEscape` para TODAS las planillas.** La nota de la
  pauta ya se exporta con `'` delante de `= + - @`, pero el resto de los CSV
  (reservas, señas, clientes) sigue sin guard y lleva texto libre.
- **"Copiar resumen" para el grupo de WhatsApp de los socios** y **delta mes
  contra mes** en la pestaña Pauta: quedaron afuera hasta tener el visto bueno
  del texto y dos meses de datos.
- **Rol acotado de marketing.** Nacho entra como `owner` y ve todo. Un rol
  `marketing` necesita enum + RLS de esta tabla, tareas, páginas y enlaces +
  prefijos en `MANAGER_SCOPED_PREFIXES`.
- **Borrar una fecha con pauta cargada falla a propósito** (FK compuesta sin
  cascade): también una marcada "No tuvo pauta". Si la anfitriona necesita
  borrar fechas así, un dueño primero borra la pauta.
- **`shiftYM`/`formatYM` siguen duplicados** (calendario de eventos
  programados, señas y la pestaña Pauta), más el `monthRange` local de
  `estadisticas/senas/page.tsx`. Comisiones ya no cuenta: pasó al rango libre de
  `lib/commissions/period.ts` (2026-09-18). Extraer los que quedan a
  `lib/salon/date-presets.ts` con test.
- **`RATIO_COLUMNS` está duplicado.** `lib/salon/event-marketing.ts` no lo
  exporta y `events-report.ts` mantiene su copia `LIVE_EDITION_BLANK_HEADERS`
  para dejar vacías las columnas de ratio de fechas que no pasaron. Exportarlo
  y borrar la copia.
- **Las comisiones se leen de a 1000 filas y avisan, pero no paginan.** Con el
  rango libre (hasta 400 días) un período largo toca `COMMISSION_MAX_ROWS` y las
  tres pantallas muestran "elegí un rango más corto". Alcanza para el HUB (~250
  reservas/mes), pero la solución real es agregar en SQL (una RPC que sume por
  gestor) en vez de traer el ledger entero al server. Lo mismo vale para
  `DEPOSITS_MAX_ROWS` y el reporte de "Cómo nos fue".
- **El detalle del gestor (`/estadisticas/comisiones/[managerId]`) no tiene
  filtro de rango propio**: el período le llega por URL desde la liquidación. Si
  el dueño se guarda ese link y después quiere otro rango, tiene que volver
  atrás o editar la URL. Se arregla poniendo el mismo `<CommissionPeriodFilter/>`.
- **`shiftPeriod` (`lib/commissions/period.ts`) está testeada y sin consumidor.**
  Corre el rango su propio largo sin huecos; quedó para cuando alguien pida
  "período anterior / siguiente" en la liquidación. Si en un mes nadie lo pide,
  borrarla con su test.
- **No hay precarga de los valores por persona de la fecha anterior.** El dólar
  tiene su chip `Usar $ 1.450 (último, 07/09)` (`getLastUsdArsRate`), pero el
  ingreso y el costo por persona hay que volver a tipearlos en cada noche de
  ramen, aunque sean siempre los mismos 27.000 y 15.000. Un
  `getLastPerGuestValues` calcado del del dólar lo resuelve — **nunca
  precargando solo**: un cubierto viejo guardado sin que nadie lo mire es un
  resultado de la noche inventado. Esperar a que el dueño lo pida. Desde el
  30/09 son cuatro: si se hace, que sugiera cubierto **y** bebida (ingreso y
  costo de bebida por persona) de un solo toque, con el mismo criterio.
- **¿Las noches orgánicas suman en el resultado del mes?** (22/09/2026) Hoy
  no: la pestaña Pauta suma solo fechas CON pauta y la noche sin pauta muestra
  lo que dejó en su renglón de «Sin pauta». Si el dueño quiere «cuánto dejaron
  todas las noches del mes», hace falta un conjunto aparte (no meterlas en `S`:
  su base dice «de N fechas con pauta» y el nombre del total del CSV también) y
  decidir si la pestaña deja de ser solo de pauta. Preguntar antes de tocarlo.
- **La gente del cálculo no se puede auditar desde la pantalla.** El resultado
  de la noche multiplica por `billableGuests` y la ficha lo explica en una
  línea, pero no hay manera de ver QUÉ mesas quedaron sin cerrar sin ir al
  muro. Si el dueño desconfía de un resultado, hoy la respuesta es "mirá el
  muro y contá".
- **Pregunta al dueño (no bloquea, 30/09/2026): los costos por persona que ya
  cargaste, ¿incluyen la bebida?** Hasta el 30/09 la ayuda del formulario decía
  «comida y bebida». Si la incluyen, cuando sumes la bebida en esas fechas poné
  0 en «Costo de bebida por persona» (o bajá el costo por persona); si no, la
  bebida se cuenta dos veces. El sistema no lo puede saber por dato: la ayuda
  nueva lo avisa (`Si ya está en «Costo por persona», poné 0.`).
- **Consolidado por evento: lo que quedó afuera (30/09/2026).** Ordenar por
  resultado (hoy va cronológico, alineado con la tira de al lado; la casa ya
  descartó los rankings porque invitan a sobreleer), resaltado cruzado fila ↔
  tira y editar la plata desde la fila (hoy se carga desde la ficha, con «Ver la
  noche»). Esperar a que el dueño lo pida.
- **Dos totales de pauta lado a lado (30/09/2026).** La tira dice «Pauta en 4
  fechas: US$ 349,30» (las fechas con mensajes) y el total del consolidado,
  «US$ 301,48» (las 3 juzgadas). Cada uno nombra su base, pero juntos invitan a
  compararlos. Si el dueño pregunta, alinear los conjuntos o decirlo en una nota.
- **«Pauta y nadie sentado» no se juzga (30/09/2026).** Una fecha con pauta
  gastada y 0 personas sale «sin juzgar» (`ninguna reserva` / `sin gente`),
  igual que la ficha, que sin gente no tiene cuenta. Si el dueño la quiere ✗ (la
  pauta se perdió entera), se cambia en el motor (`nightGap` y
  `editionVerdict`), no en el consolidado. Hoy no hay ninguna fila así en la DB.
- **El placeholder «0» de «Ingreso por persona» y «Costo por persona»** choca con
  «faltante no es cero»: un 0 gris se lee como un valor cargado. Los dos campos
  de bebida van sin placeholder justamente por eso (ahí un «0» se leería
  «incluida»). Unificar sacándolo también de esos dos.
- **La ficha y la planilla por fecha no cierran por un peso (30/09/2026).** Cada
  número se redondea por su lado, así que en las fechas con la pauta en medio
  peso margen − pauta da un peso menos que el resultado: Noche Astral 09/09
  (`margen $ 513.000 · pauta $ 271.669 → quedan $ 241.332`), 2x1 08/09 (`margen
  $ 277.300 · pauta $ 82.786 → quedan $ 194.515`), Ramen 07/09 y Sushi en pasos
  18/09. Pasa desde el 19/09 en la ficha, en la planilla por fecha y en la fila
  de total del mes. La fila de total del consolidado ya cierra (la pauta sale
  por diferencia). Arreglarlo en la ficha cambia textos de fechas viejas: **decide
  el dueño**. Desde el 02/10 también se ve en la planilla de «Rentabilidad»
  (2x1 08/09: `277300 − 82786 = 194514` contra `194515`), y la regla 13 vieja
  ya no lo traba (se reemplazó por «la cuenta siempre»).
- **La tabla de la pestaña Pauta tiene la envoltura sin `relative`
  (30/09/2026).** `marketing-month-view.tsx` usa `hidden overflow-x-auto
  md:block`, el mismo patrón que tenía el consolidado: si esa tabla se desborda,
  sus `sr-only` (el motivo de cada «—» de `CellText` y el «Editar» de cada
  fila) quedan fuera del recorte y le pueden dar scroll horizontal a la página
  (en el consolidado eran 24 px, medido en Chrome). Medirlo con montos anchos y
  sumar `relative` si pasa.

## Cupo por servicio y calendario como puerta única (2026-09-21)

Lo que quedó afuera a propósito del cambio «cupo por almuerzo / merienda /
cena» y del retiro de la lista `/reservas` (ver `docs/reservas.md` → «Cupo por
servicio»). El 22/09 la lista volvió al menú con el contador por servicio
(«Dos puertas: la lista y el calendario»): se sacaron las entradas que eso
resolvió (queries y componentes «muertos» de la lista, sus filtros perdidos y el
`revalidatePath` de `/reservas`).

- **SEGURIDAD (preexistente, prioridad alta).** `recalc_reservation_commission`
  y `recalc_event_commissions` son SECURITY DEFINER sin chequeo de auth y con
  EXECUTE para anon (`proacl` anon=X): anon puede ejecutarlas con un uuid y
  borran y reinsertan el ledger no pagado. Revocar EXECUTE a anon/public como
  hace `20260613030000_lock_internal_functions.sql`, y revisar
  `evaluate_day_capacity` (se defiende con el `forbidden`, pero también tiene
  anon=X).
- **Retirar `evaluate_day_capacity`, `getDayCapacitySnapshot`,
  `fetchDayCapacity` y los buckets `zone:*`** cuando nadie más los lea. Hoy solo
  quedan los `event:*` del operativo y del salón, que pueden sacar el usado por
  evento de los segmentos (`SegmentEventLoad`). `fetchDayCapacity` ya no tiene
  consumidores.
- **Dropear `salon_zone_capacity_overrides`.** Quedó sin UI (su reemplazo es el
  cupo especial por servicio) y con 0 filas en HUB. Con la tabla se van
  `listZoneOverrides` (sin lectores), `upsertZoneOverride`,
  `removeZoneOverride` y `zoneCapacityOverrideSchema`.
- **Realtime en el calendario** (mes y vista del día): dos personas cargando a
  la vez ven el mes viejo hasta refrescar. Lo mitiga el chequeo fresco
  (`fetchDaySegments`) al apretar Guardar, pero entre ese chequeo y el insert
  queda una ventana de segundos (D3 no bloquea, así que es aceptado).
- **«Cómo nos fue»: el bloque «Sin evento» suma el día entero** (almuerzo +
  merienda + cena). El 10/09 da 98 contra las 46 normales de la cena. Cortarlo
  por servicio con `segmentOfReservation` (`REPORT_ROW_SELECT` tiene que sumar
  `meal_type`).
- **Migrar las 14–17 reservas `hub_event` a `dinner` y sacar `hub_event` del
  enum `meal_type`** (también de los selects de evento, formatos y
  quick-template). El cálculo ya lo trata como cena, pero `groupByService` del
  operativo todavía lo muestra como un servicio aparte («Evento HUB»).
- **`default_meal_type` incoherente en los formatos**: Merienda Libre = dinner,
  Merienda y Arte = lunch, Ramen = lunch (todas sus fechas a las 21:00). Además
  la hora por defecto de la merienda en `TemplateDropDialog` es 17:00 contra las
  15:30 de las reservas.
- **Cortes horarios configurables por bar.** Hoy son constantes
  (`SEGMENT_CUTS` en `lib/salon/segments.ts`), sacadas de los datos del HUB.
- **Calendario de feriados.** Hoy se resuelve con el cupo especial por fecha
  (p. ej. lunes 12/10, que ya tiene un cumple de 25 al mediodía).
- **Regla por zona y servicio** («lun–vie al mediodía solo Planta Baja») como
  aviso en el form. El cupo de 70 ya la cubre en números; el viernes 25/09 hay
  un cumple de 25 al mediodía en Planta Alta que no avisa nada.
- **Aviso prospectivo de tortas.** Deuda existente: la lista muestra las tortas
  del día (hitos) y las del período (barra de rango), pero si nadie abre ese
  día o ese rango, nadie se entera de qué tortas hay que hacer.
- **Dos «usados» distintos para el mismo evento.** El bonus «evento lleno» usa
  `sum(estimated_guests)` y el calendario usa `actual ?? estimated`: Sushi libre
  del 10/09 da 72 para el bonus y 73 en el calendario.
- **Onboarding: `capacitiesReady` debería mirar los cupos por servicio** además
  de PA/PB.
- **Calendario dnd:** falta `KeyboardSensor` para arrastrar con teclado, el id
  de las celdas de relleno usa `Math.random()` (cambia en cada render) y queda el
  anti-patrón `useMemo(setEvents)`.
- **Salón: el link «Cargar una reserva» está muerto para el cajero** (el proxy
  lo rebota del manager). En HUB no hay cajeros, pero la guía dice que crean
  reservas.
- **`consume_special_reservations` se edita en la UI pero ningún cálculo lo
  lee** (ni el TS ni el SQL): toda reserva con `scheduled_event_id` cuenta para
  el evento.
- **`tenants.settings` tiene 3 escritores read-modify-write sin lock**
  (`setZoneCapacityDefaults`, capture-prompt, `markOnboardingCompleted`): el
  último que guarda pisa a los otros. Por eso los cupos por servicio viven en
  tablas propias.
- **Meriendas que se estiran sobre la cena.** 9 reservas `tea_time` activas
  tienen fin 20:30, y casi ningún evento tiene `ends_at_local`: hoy cuentan solo
  en la merienda.
- **La lista corta por `meal_type` y el contador por servicio.** (22/09) Los
  chips `?servicio=` y los encabezados de la tabla de `/reservas` agrupan con
  `groupByService` (el `meal_type` guardado, 4–5 valores con desayuno y el
  `hub_event` legacy), y el contador de arriba con `segmentOfReservation` (la
  hora del evento manda, 3 servicios). Una reserva `hub_event` o colgada de un
  evento con la hora de otro servicio cae en una fila distinta de la que la
  cuenta. Unificar la tabla y los chips sobre los segmentos cuando se migre
  `hub_event` (entrada de arriba); el filtro `?servicio=` pasaría a los 3
  servicios.
- **Planta en el alta desde un día filtrado.** (22/09) Con el calendario en
  «Planta alta», «Nueva reserva» y «Reservar en {evento}» no preeligen la
  planta: `newReservationParamsSchema` no tiene `zone`. Sumar `?zona=` al alta
  (normal → la card de esa planta; evento → «¿Dónde se sientan?» en esa planta).
- **El filtro de planta se pierde al guardar.** (22/09) A propósito: al volver
  del alta o la ficha (`reservationSavedHref`) y al abrir un resultado del
  buscador el calendario vuelve a «Todo», para que la reserva siempre se vea
  aunque esté en otra planta. Si el dueño prefiere conservarlo, llevar
  `planta` por `?volver` y resaltar igual la fila aunque quede fuera del filtro.
- **Chips de evento del mes por planta.** (22/09) Con una planta elegida el chip
  del evento en el mes sigue diciendo el total del evento (usado/cupo); el
  desglose por planta está solo en la vista del día (`SegmentEventLoad.byZone`).
- **La ficha del evento no dice dónde se sienta cada reserva.** (22/09)
  `event-reservations-list.tsx` (`/eventos/programados/[id]`) lista las reservas
  del evento sin la planta; con la planta opcional adentro del evento es la
  lista donde más sirve («Sin ubicar» / Planta Alta / Planta Baja, con
  `floorLabel`).
- **La vista rápida de `/reservas` se cierra de golpe al cambiar la planta con
  el filtro de zona puesto.** (22/09) El popup de la lista no es controlado
  (`reservations-table.tsx`) y `?zone` filtra en el server: con «Sin ubicar» (o
  PA/PB en una normal), elegir otra planta revalida, la fila sale de la lista y
  el popup se desmonta sin aviso. En la vista del día del calendario ya se
  resolvió (la fila abierta se queda hasta cerrar el popup); en la lista haría
  falta levantar el `open` a la tabla y conservar la fila abierta, o un toast
  «Pasó a Planta Baja».

## Mesa del mozo y tamaños de mesa (2026-09-23)

- **`types/database.ts` sin `set_reservation_table_label`.** La RPC nueva se
  llama por el cast `SBAny`, así que un typo en el nombre o en un parámetro
  revienta recién en runtime. No se regeneró el archivo porque lo estaba
  editando otro trabajo en paralelo (cumpleaños). Regenerar por MCP y
  re-apendear los exports manuales del final (ver memoria `supabase-env-remote`).
- **`transition_reservation_status` sigue con EXECUTE para `anon`.** Es
  inofensivo (corta con `unauthenticated`), pero contradice el criterio de
  `20260613030000_lock_internal_functions` y el de la RPC nueva de la mesa.
  Revocar cuando se toque esa función. Junto con eso está pendiente lo ya
  anotado de `recalc_reservation_commission` / `recalc_event_commissions`.
- **`transition_reservation_status` no recibe el tenant del slug.** Autoriza
  contra el tenant DE LA FILA, igual que hacía la mesa antes de sumarle
  `p_tenant_id`: un usuario con membresía en dos bares podría operar el bar B
  entrando por el slug de A (hoy no es explotable: hay un solo bar y nadie con
  dos membresías). Mismo arreglo: parámetro `p_tenant_id` + chequeo.
- **El chip "Todas" de Personas por mesa** cuenta mesas que se arman (sin
  canceladas ni ausentes), así que puede no coincidir con el "N reservas" del
  encabezado de /reservas. Se aclara en el título del chip; si molesta, unificar
  el criterio del encabezado.

## «Cómo nos fue» — comentarios de los socios (2026-10-02)

- **Rentabilidad de los cumpleaños (C7).** Pedido: *«linkear el gasto de la
  mesa, para ver la rentabilidad de los cumpleaños también»*. Hoy no se puede:
  al 02/10 ningún dato de la base ata lo que gastó una mesa a una reserva.
  `salon_reservations` solo tiene la seña (`deposit_cents`, que no es consumo) y
  `actual_guests`; `table_sessions` (9), `tickets` (8) y `ticket_items` (10) son
  el piloto del 21/05 al 10/06, apagado por feature flag y sin vínculo a
  reservas (la mesa física contra un `table_label` de texto libre); `visits` (10)
  es por CLIENTE y ninguna coincide con un cumple el mismo día; y
  `birthday_marketing` no tiene dólar, así que su pauta no se puede restar en
  pesos. Plan, en orden:
  1. **El dato**: `salon_reservations.check_total_cents bigint null check (>= 0)`
     (centavos en la DB, pesos en la UI; null = sin cargar), opcional en «Cerrar
     mesa» (Operativo y Salón), en el mismo paso que hoy pide la gente que vino:
     «¿Cuánto salió la cuenta? Lo que cobraste en la mesa, sin propina». El mozo
     cierra por RPC y la RLS de UPDATE no lo deja: sumar el parámetro a
     `transition_reservation_status` o una RPC SECURITY DEFINER como
     `set_reservation_table_label`, con audit. Antes de construirlo, **preguntar
     qué POS usa el bar**: si exporta tickets por mesa, conviene integrarlo.
  2. **El costo** (decide el dueño): un % de costo del mes o un costo por
     persona del cumple por mes en `birthday_marketing`.
  3. **`birthday_marketing.usd_ars_rate`**, con las reglas de la pauta de
     eventos: hace falta para el resultado, no para guardar.
  4. **«La cuenta de los cumpleaños»** en la pestaña, con la cobertura dicha
     («Cargaste la cuenta en 12 de 58 cumples»), faltante no es cero, cocientes
     de sumas, negativo en palabras, «no es la ganancia del bar» y la misma dona
     (`buildMoneyShare`). A decidir: la pauta se mide contra los cumples
     RESERVADOS en el mes y la cuenta es del día del FESTEJO; y los cumples
     dentro de un evento ya entran estimados en la cuenta de la noche (no
     contarlos dos veces).
- **La wallet pública lista grupos privados como «próximos eventos».**
  `lib/wallet/queries.ts` (los próximos 5 eventos) no filtra `private_group`: hoy
  mostraría, por ejemplo, la Pizza libre ad-hoc del 03/10 22:00 (4 cumples) como
  un evento abierto. El arreglo es `.eq('private_group', false)`; confirmar con
  el dueño antes (cambia lo que ven los clientes).
- **Otros listados de eventos que incluyen grupos privados**: el ranking de
  eventos (`lib/stats/queries.ts`, `getEventsRanking`), el flow «evento que
  arranca en X horas» (`lib/flows/triggers.ts`), el combo de eventos de
  audiencias (`lib/audiences/queries.ts`) y el selector de eventos de una
  difusión nueva (`mensajeria/difusiones/nueva`). Decidir caso por caso.
- **Bonus de «evento lleno» en grupos privados.** Una fecha creada desde el
  calendario nace con `full_bonus_active = true` (el diálogo de arrastrar lo
  manda fijo), también si es privada; las ad-hoc de `ensure` nacen en false. El
  18/09 (Pizza libre privada) fueron 69 en cupo 64. Preguntar si un grupo
  privado tiene que pagar ese bonus.
- **Borrar una fecha privada con una «No tuvo pauta» pelada.** La marca queda
  guardada pero la franja privada no muestra pauta, así que el 23503 («tiene
  pauta cargada en «Cómo nos fue»») no tiene dónde destrabarse: hay que
  destildar, borrar la marca en Por día y recién ahí borrar. Solo pasa con
  fechas sin reservas activas (Pizza libre 19/09). Si molesta: que el trigger
  de la marca borre la «No tuvo pauta» pelada al tildar, o que borrar la fecha
  la lleve si está pelada.
- **«Contarlo como evento» desde la franja de Por día.** Hoy la franja lleva a
  la fecha del calendario (donde está el tilde). `setEventPrivateGroup` ya
  existe: si el dueño quiere destildar desde el reporte, es un botón con
  Deshacer.
- **La vista del DÍA del calendario no muestra el candado** (sí los chips del
  mes y la agenda).
- **Merienda y Arte 31/07** también la creó una reserva especial (1 reserva de 5
  personas) y hoy cae en «Antes del 12/09 no se cargó la plata». El paso de
  datos del 02/10 no la tocó (no es Pizza libre ni Merienda Libre): marcarla si
  el dueño dice que fue un grupo.
- **La dona compara valores parecidos** (2x1: pauta 24,1 % contra resultado
  24,2 %) y una torta es mala para eso; la leyenda con % y montos lo compensa.
  Validar con los socios, igual que el aro vacío en una pérdida (hoy ningún
  total real da pérdida) y la palabra «Resultado» (ellos dijeron «ganancia»).
- **`TemplateReport.latest` ya no se dibuja**: solo decide si va la oración «Todavía
  no terminó ninguna fecha…». Si esa oración se va, sacarlo del tipo.

## CI: el job de RLS volvió a correr y hay 9 tests rojos preexistentes (2026-09-23)

Hasta hoy los dos jobs de CI morían antes de ejecutar nada, así que nadie veía
estos resultados:

- `npm ci` abortaba con EUSAGE porque el lock no tenía `@emnapi/runtime` (la pide
  `@img/sharp-wasm32`, opcional de Next). En macOS npm poda esa rama al generar
  el lock y en el runner de Linux la exige. Arreglado agregando la entrada al
  lock; **ojo: un `npm install` desde una Mac puede volver a podarla** y romper
  CI de nuevo (revisar que `node_modules/@emnapi/runtime` siga en el lock).
- El job de RLS ni arrancaba: dos migraciones compartían el prefijo
  `20260624120000` y `supabase db reset` moría con `schema_migrations_pkey`.
  Arreglado renombrando `platform_meta_config` a `20260624130000`.

**05/11/2026: CI en verde entero.** Los 9 rojos de `tests/rls` eran pruebas viejas frente a cambios hechos a propósito
(QR fijo, alta que no pisa una ficha, clave canónica del chat, niveles por categoría, mesa que abre el personal) y una
variable que CI no le pasaba a la app (`NEXT_PUBLIC_SUPABASE_URL`). Se actualizaron; el CLI de Supabase quedó fijado en la
versión del proyecto.

## Administración — lo que quedó fuera del Sprint 1 (07/10/2026)

- **`/favicon.ico` cae en la ruta `/[tenantSlug]`.** La app no tiene favicon, así
  que cada pedido del ícono que hace el navegador termina en
  `TenantNotFoundError` o `UnauthenticatedError` en el log. Es ruido que tapa
  errores reales. Hay que agregar el ícono o sacar `favicon.ico` de la ruta del
  tenant.
- **⌘K de la contadora.** Su Resumen tiene el botón «Ajustes», pero la entrada
  «Ajustes de Administración» del ⌘K es solo para dueños con permiso de
  escritura, así que ella no la encuentra. Decidir si la ve en solo lectura.
- **«Sumar a la contadora» no preselecciona el rol.** Accesos lleva a
  `/configuracion/equipo?rol=accountant`, pero esa página no lee `rol`: hay que
  elegir «Contabilidad» a mano (la tarjeta ya lo dice).
- **El plan de cuentas estándar nombra a HUB y a Thinkeon** en la descripción de
  «Software y suscripciones» (seed de la #16 y su espejo en
  `lib/accounting/chart.ts`). Para otros bares conviene un ejemplo genérico;
  cambiarlo pide una migración del seed.

### ARCA e importadores — lo que quedó de la fase 3 (08/10/2026)

**Base de datos.** Cada uno de estos pide una migración nueva con el OK del dueño.

- **Anular una factura que ya está en ARCA solo está bloqueado en la pantalla.**
  `comprobantes/[id]` esconde «Anular», «Anular con fecha de hoy» y el asiento de
  ajuste; desde el 08/10 también esconde «Anular» en el cobro del mismo envío, que
  anulaba la factura con `withBundle`. Falta el freno en
  `acc_void_document`/`acc_reverse_document` para las de producción `authorized`
  o `posted`.
- **`acc_guide_mark` usa `on conflict do nothing`.** Volver a marcar un paso no
  actualiza `done_at`. La pantalla lo esquiva desmarcando y marcando. Cambiarlo a
  `do update`.
- **Alias por defecto `hubplataforma`/`hubpruebas`.** Lo pone
  `private.acc_arca_conn_new` (migración `20261008120100`) para todos los bares.
  Si no se cambia antes de aplicarla, pasarlo a `plataforma`/`pruebas`.
- **`acc_report_onboarding.arca_vouchers_attention` cuenta las de homologación.**
  Esas quedan `authorized` para siempre. Hoy no se muestra en ninguna pantalla;
  el Resumen ya filtra producción en `integrations.ts`. Sumar
  `environment = 'produccion'`.

**Pantallas.**

- **Ventas no verifica sola las facturas de ARCA pendientes.** Solo lo hace Ventas ›
  Factura de venta, que es a donde llevan hoy los avisos. Montar
  `ArcaVoucherAttention` también en `/ventas`.
- **La ficha del cliente no dice «Verificado en ARCA el …».** La del proveedor
  sí. Mover `compras/proveedores/[id]/_components/arca-verification.tsx` a
  `components/administracion` y usarlo en `ventas/clientes/[id]`.
- **«Cargarla a mano» desde la revisión precarga solo el proveedor.** El
  formulario de compra no lee tipo, número, fecha ni importes por la URL. Sumar
  `?pv=&numero=&fecha=&total=`.
- **Nueva compra no tiene «Es la factura mensual de comisiones de Mercado Pago».**
  Siempre manda `settlesCommissions: false`. Esa rutina de «Cómo arrancar» solo se
  cumple importando de ARCA.
- **Importar de Mercado Pago queda bloqueado sin el partícipe de sistema «Mercado
  Pago».** La pantalla no deja elegir otro.
- **Re-subir un extracto del banco eligiendo otra cuenta retoma el lote viejo.**
  El servidor lo rechaza con «no coincide con su clave», un texto que no explica
  qué pasó.
- **Cada tanda de 15 que se carga revalida toda la revisión.** Con miles de
  comprobantes se va a poner lenta.
- **`components/ui/progress.tsx` no le pasa `value` a Radix.** Todos los Progress
  de la app salen indeterminados, sin `aria-valuenow`. Las pantallas nuevas ponen
  el número en `aria-label`.
- **`IIBB_REGIME_LABELS` dice «Local (Córdoba)» para todos los bares**
  (`ajustes/_lib/labels.ts`).
- **«Factura M» en el aviso `voucher_m`.** Aparece en `lib/accounting/errors.ts` y
  en `purchase-form.tsx`, pero el código 51 ahora se llama «Factura A sujeta a
  retención».
- **Las server actions van de a una por pestaña.** Mientras ARCA contesta (hasta
  50 s), las otras acciones de esa pestaña esperan.

**Tests y documentación.**

- **Los topes por minuto de ARCA viven en memoria de cada instancia.**
- **`tests/rls` no cubre las RPC de emisión** (`acc_arca_voucher_*`) **ni el
  camino anular → volver a cargar → cargar** de una importación.
- **`.env.example` y CLAUDE.md §15 tienen que decir que ARCA reusa
  `META_TOKEN_KEY`**, y que la clave tiene que ser la misma en local, en las
  previews y en producción. CLAUDE.md pide el OK del dueño.

**Lo que encontró la pasada con datos reales en el bar demo (08/10/2026).**

- **En modo oscuro, una casilla tildada se ve sin tildar** (`components/ui/checkbox.tsx`).
  `dark:bg-input/30` le gana a `data-[state=checked]:bg-primary`. Shadcn v4 lo arregla
  con `dark:data-[state=checked]:bg-primary`. Afecta a toda la app. Regenerar el
  componente con la CLI de shadcn: no se edita a mano.
- **Mercado Pago: lo cargado a mano se reconoce por día.** Un «Ajuste de saldo»
  semanal cargado a mano bloquea solo su fecha. Un reporte que abarque los otros días
  de esa semana crea cobros sin partidas y duplica la plata de la billetera. Hay dos
  salidas: una fecha de corte al pasar de la carga a mano a la importación, o
  reconocer rangos (`lib/imports/server/stage.ts`, `loadManualMpDays`).
- **Banco: solo se reconocen como ya cargados las transferencias (±3 días) y los
  gastos bancarios del mismo día.** Pagos a proveedores, cobros y acreditaciones de
  tarjeta cargados a mano se vuelven a proponer, y la única salida es «No es
  nuestro». Sumar esas coincidencias en `lib/imports/server/proposals/bank.ts`.
- **`/favicon.ico` se rutea como si fuera un bar.** Cada carga de página deja
  `TenantNotFoundError: Bar no encontrado` en el log y tarda entre 0,6 y 1,4 s. Hay
  que revisar el `proxy` o la ruta raíz.
- **El servidor de desarrollo de Next 16 loguea los argumentos de las server
  actions,** entre ellos la CUIT personal del pedido de ARCA y el certificado subido.
  Pasa solo en desarrollo, pero es PII en texto plano (CLAUDE.md §9).
- **La hoja «Nuevo gasto» no tiene descripción** (`components/administracion/acciones`).
  Radix avisa `Missing Description or aria-describedby`.
- **`components/ui/copy-button.tsx`:** el aviso de error dice «Copialo a mano desde la
  barra» aunque lo que se copia sea el alias o el pedido.
- **La conexión de pruebas (homologación) del bar demo tiene un certificado
  descartable** (de una AC local, no de ARCA) y una espera manual del WSAA. Antes del
  smoke con un certificado real de WSASS: «Desconectar» en Pruebas.

## Pestañas de sección — lo que quedó afuera (07/10/2026)

- **Configuración en el celular no llega a Comisiones ni a Reseñas.** El nav
  lateral de Configuración es `lg:block`; en el teléfono la única forma de
  moverse son las cards del índice, y no hay card para «Comisiones» ni para
  «Reseñas › Google y WhatsApp» (Documentación ya tiene la suya). A Reseñas se
  llega por el botón «Configurar» de /reviews y a Comisiones solo de rebote
  (un aviso del alta de reserva o de «Mis números»), no desde Configuración.
- **`docs/guia-uso.pdf` desactualizado.** Se corrigió en `guia-uso.md` el camino
  a la liquidación de comisiones (Estadísticas → pestaña Comisiones), los
  caminos `Agenda → Reservas` / `Agenda → Calendario` (el menú ya no muestra
  títulos de grupo) y el del panel operativo de los mozos (`Reservas` → «Panel
  operativo»); falta regenerar el PDF.
- **`components/shell/messaging-nav.ts` no lo usa nadie.** `MESSAGING_NAV` y
  `visibleMessagingNav` solo los importa su test desde que Mensajería pasó a su
  propio riel. Borrarlo (con su test) libera 6 íconos de `NAV_ICONS` (Inbox,
  Megaphone, Workflow, UsersRound, MessageSquareText, Tag).
- **La Documentación del panel nombra grupos que no existen.**
  `docs/_components/docs-content.tsx` dice «Local → Plano» y «Local →
  Auto-aceptación» (el bloque se llama Salón y no tiene título visible).
- **Comentario viejo en `lib/platform/features.ts`.** `table_qr` dice cubrir
  `/local/captura`, pero esa página (QR del club) no mira el flag: es del dueño
  siempre.
- **Administración, quedó de la reunión del 12/10/2026** (`docs/features/administracion-reunion-12-10.md`):
  - Compra por producto con precio promedio hacia la ficha técnica: necesita Stock y Fichas técnicas.
  - «A nombre de quién se factura» cada gasto (la planilla de los socios lo lleva): no se pidió todavía.
  - Anular o deshacer el comprobante de un gasto fijo no devuelve el vencimiento (lo hace el motor): hoy
    se corrige a mano editando «Próximo vencimiento».
  - Al «Corregir» un comprobante, sus fotos quedan en el anulado. Pueden quedar archivos sueltos en el
    bucket `acc-comprobantes` si se corta entre subir y registrar.
  - `private.acc_reset_tenant` no borra `acc_sales_targets` ni los archivos del bucket.
  - La lista de proveedores perdió la columna «Última compra» en el ancho máximo del panel (entró
    «Cuenta»).
  - Los esqueletos de carga de Gastos fijos y de Cajas no tienen las tarjetas ni el gráfico nuevos.
  - `MonthStepper` no avanza al futuro: la proyección agregó un chip «Mes que viene» (solo un mes).
- **Administración, hojas de carga: quedó del pulido del 13/10/2026** (todo fuera de los archivos de las hojas):
  - `components/ui/checkbox.tsx`: en oscuro, `dark:bg-input/30` le gana al relleno de
    `data-[state=checked]:bg-primary` y un tilde marcado queda como un cuadradito con borde y un tilde que
    casi no se ve. Las seis hojas lo corrigen por fuera (`accounting-provider.tsx`); en el resto del panel
    sigue pasando.
  - `compras/_components/expense-target-picker.tsx` (solo lo usa «Nuevo gasto»): el `m-0` de su
    `fieldset`, el `truncate` del nombre y los 44 px de «Elegir otro» hoy se corrigen por fuera desde
    `gasto-sheet.tsx` (`TARGET_BLOCK`): conviene pasarlos adentro. (Los textos ya quedaron en el cierre
    del pulido: «Elegir otro», «Cambiar categoría» y «Categoría»; también el `relative` del `<label>` de
    `AddAttachmentButton`.)
  - `kit/choice-card.tsx`: en oscuro la tarjeta elegida casi no se distingue (su `bg-accent/50` se mezcla
    con el fondo). «Nuevo gasto» la tiñe por fuera (`PAPER_CARD_DARK`); la pieza debería traerlo.
  - `treasury-select.tsx` muestra los saldos con centavos («$ 41.863.427,70») y los chips de «Nuevo gasto»
    sin centavos («$ 41.863.428»): unificar.
- **Administración, el bar recién arrancado: quedó del pulido del 13/10/2026** (fuera de los archivos del
  Resumen, el Cierre y la Guía; se vio dibujando las pantallas con el estado real de HUB):
  - Dos cuentas distintas para «lo mismo»: el Resumen dice «Puesta en marcha · 3 de 16» (`buildSetup`) y
    «Ver todo» lleva a «Cómo arrancar», que en la portada de la Guía dice «3 de 19 listos»
    (`onboardingState`, que además cuenta las rutinas y da por hecho «Cerrar el mes» si los libros
    arrancaron este mes). Unificar la cuenta o cambiar uno de los dos rótulos.
  - `lib/accounting/onboarding.ts`, ítem `treasuries`: sin NINGÚN banco cargado dice «Falta el CBU del
    banco.» (HUB tiene solo caja y Mercado Pago). Debería pedir el banco, o no pedirlo.
  - El formulario del cierre del día no avisa al salir con importes cargados (ni guarda un borrador):
    cualquier link de la pantalla los borra. El de «Cargar mis puntos de venta» ahora abre en otra
    pestaña; falta el aviso general.
  - Con los saldos iniciales pendientes, el Resumen ahora aclara que «Le debés a proveedores» es solo lo
    cargado desde el arranque. Falta mirar si Compras y pagos y Cajas necesitan la misma aclaración.
- **Administración, cierre del pulido del 13/10/2026: lo que quedó a medio renombrar o fuera de alcance**:
  - «Ajustar saldo» ya es «Contar la caja» en toda la sección. Siguen con la palabra vieja el mensaje de
    zod «Hay diferencia: registrala con «Ajustar saldo».» (`lib/accounting/schemas.ts`, fijado por su
    test; el zod no se toca) y las descripciones del plan de cuentas en `lib/accounting/chart.ts`
    («Mercado Pago a acreditar», «Débito / Crédito a acreditar», «(«Ajustar saldo» de Mercado Pago)»),
    que tiene que validar la contadora.
  - `components/shell` (fuera de la sección): a 768 px la barra de arriba deja 1 px de ancho de más (el
    botón de la derecha termina en 768,9).
- **Administración, rediseño completo de la experiencia: lo que quedó (14/10/2026)**
  (`docs/features/administracion-experiencia.md`):
  - **Necesita migración o lógica nueva** (se construyó la versión sin migración): vincular un gasto fijo
    a un comprobante DESPUÉS de guardado, y que anular o deshacer el pago devuelva el vencimiento; el
    historial por mes de cada gasto fijo y la marca de monto «estimado»; cambiar el vencimiento de una
    compra ya cargada (arreglaría las dos de HUB); abrir «Pagar» con UN papel ya tildado; que el cierre
    guarde el conteo de efectivo aunque coincida (y el tipo de medio, para no deducir la cuenta corriente
    de la leyenda del motor); lo facturado por noche; todas las partidas por cobrar en una lectura;
    cerrar de verdad un archivo importado sin pendientes; «es este comprobante» (unir a mano al
    importar); «ya se lo mandé a la contadora» y el paquete del mes en .zip; correr la fecha de arranque
    hacia atrás desde Ajustes mientras no haya meses cerrados ni saldos iniciales asentados; reabrir los
    saldos iniciales después de «Arrancar en cero»; comisión distinta para QR y transferencia.
  - **Espera al dueño**: los rótulos de ⌘K «Otro ingreso o egreso», «Clientes y plataformas» y «Cierres
    de mes» (`components/command-palette/command-config.ts`); «Pago en blanco / Pago en negro» del detalle
    de sueldos (`lib/accounting/party-profile.ts`, propuesta «Con recibo de sueldo / Sin recibo»); los dos
    valores por defecto de la compra (sin plazo vence el mismo día; sin saber cómo factura se propone
    «Tique»): la alternativa está apagada en `ASK_WHEN_UNKNOWN` (`compras/_lib/purchase-paper.ts`).
  - **Textos viejos en archivos sin dueño**: `lib/accounting/aging.ts` («Se acredita hoy» / «Se acredita
    en N días» → «Llega…»); `components/administracion/guias/onboarding/guides-index.tsx` («Importar de
    ARCA / Mercado Pago / del banco» → «Subir…»); `lib/imports/ui/upload.ts` y `lib/imports/server/types.ts`
    (vocabulario viejo de errores de subida); `importar/review/use-row-actions.ts` («Lo sacamos de la
    importación.»).
  - `libros/_components/chip-link.tsx` quedó sin uso: borrarlo.
  - En la ficha de un comprobante y de un asiento la barra de la sección no marca ninguna píldora (ya
    pasaba en producción).
  - A validar con la contadora: «Gastos pagados por adelantado» y «Gastos de organización» caen en el
    grupo «Equipos y muebles» (por ser cuentas de activo).
  - Sin ver en pantalla antes de producción: la vista de la contadora con su usuario, Safari de
    escritorio e iOS, y lo que pasa después de apretar un botón que guarda.
  - Git: el commit `16c9ad5` («Add tests for administration navigation and summary rendering») entró con
    un mensaje fuera de convención y con `preguntas-pos.m4a` (28 bytes, roto); el archivo se sacó del repo
    en el commit siguiente.
- **Deuda ajena vista durante el rediseño de Administración (14/10/2026)**:
  - `/favicon.ico` cae en la ruta `[tenantSlug]`: cada pedido tira `TenantNotFoundError: Bar no encontrado`
    (`lib/tenant/access.ts`) y gasta 600–700 ms. Falta un `app/icon` o un `public/favicon.ico`.
  - Si falla el acceso al tenant (por ejemplo un corte de red con Supabase), se ve la pantalla genérica de
    Next en inglés («This page couldn't load»), sin estilo.
  - Diálogos de Radix sin `Description`: aviso «Missing Description» en la consola.
  - `acc_report_summary` es lenta y dio un timeout real (el Resumen lo aguanta con su bloque de error).
  - `components/ui/checkbox.tsx` en oscuro: el tilde marcado casi no se ve (Administración lo corrige por
    fuera en sus hojas).

## Administración — pulido de la tanda 2 (14/10/2026)

Lo que no estaba anotado arriba. Contexto y decisiones en `docs/features/administracion-experiencia.md`.

- **Necesita migración o lógica nueva** (se suma a la lista del 14/10; se construyó la versión sin migración):
  - Gastos fijos: con qué papel se pagó cada mes (`acc_report_recurring_status` devuelve el último
    comprobante pero no su papel); guardar varios renglones en un viaje (hoy «Completar la planilla» hace un
    guardado y una revalidación por renglón); una categoría de sueldos elegible para pagarlos desde la planilla.
  - Compras: los vencimientos por día de todos los proveedores (un almanaque de vencimientos); el clip
    «sin foto» en la lista de comprobantes.
  - Ventas y Cajas: la racha y los billetes del conteo de efectivo; la proyección con lo que se espera vender;
    abrir los movimientos de una categoría desde «En qué se va la plata».
  - Importar: buscar adentro de un archivo.
  - Libros: «ese día no abrimos» (para que un día sin cierre no cuente como falta); saber si los sueldos del
    mes se cargaron; notas para la contadora; que la contadora vea los avisos del mes.
  - Ajustes: el borrador de la puesta en marcha en la base (hoy vive en el navegador); reordenar los medios
    de cobro en un solo guardado; un interruptor único para una app de delivery; poder decir «no facturamos».
  - Ya no hace falta: «abrir «Pagar» con UN papel ya tildado» (lista del 14/10) quedó resuelto sin migración:
    con `?partida=` la hoja tilda solo esa partida.
- **Git.** El commit `16c9ad5` (mensaje fuera de Conventional Commits) ya está en `main` por el merge
  `ea1b9a6`: rehacerlo pide reescribir `main` con force push, y no se hizo. Decidir si se deja como está.
  `preguntas-pos.m4a` (28 bytes, roto) quedó fuera del repo; la copia suelta en el árbol de trabajo se
  puede borrar.
- **Pendientes chicos de la sección** (vistos en el cierre técnico, sin arreglar):
  - `CA/charts/split-bar.tsx` (`ChartLegend`): la leyenda tiene su propio ancho máximo y no sigue el de la
    barra; Gastos fijos lo tapa con `max-w-[34rem]`.
  - El flotante «＋ Cargar» del celular tapa lo que queda abajo a la derecha (el % de la leyenda en Gastos fijos).
  - `ViewPills` podría marcar la píldora tocada mientras navega (`useLinkStatus`).
  - `BalanceArea` en el celular: la etiqueta «Más bajo · $ …» pisa la línea del saldo (ficha de una caja).
  - Una variante compacta de `LedgerRow` bajaría cada partida de ~99 px a ~64 px en el celular (Ventas).
  - `NavDialog` no tiene tamaño `xl` («Armar el objetivo» entra en 50rem sin scroll a 1440 y a 1280).
  - `TreasuryPicker` muestra «$ 0» en cada caja mientras faltan los saldos iniciales: para ocultarlo,
    el catálogo de cajas tendría que traer el estado de los saldos iniciales y la fecha del último movimiento.
  - La barra de la sección no marca ninguna píldora en `/configurar` (además de comprobantes y asientos).
  - Importar: a 1280 px la pila de hojitas de un archivo de ARCA corta en dos filas desparejas; `LedgerRail`
    dibuja el mes y el día de la semana a 10 px en todas las listas con margen.
  - Libros: el subdiario de ventas (diez columnas) no entra entero a 1440 px (se desliza).
  - Comprobante: el foco de teclado dentro de la ficha está sin confirmar; en el celular el título del
    diálogo «Separar» corta entre «Factura» y «A».
  - «useAccounting: falta <AccountingProvider>» apareció dos veces después de una recarga en caliente:
    mirarlo en un build de producción.
  - Un timeout `57014` en `acc_report_open_items` en una captura de Plata por cobrar: si se repite, revisar el RPC.
  - Gastos fijos: en la ficha de un vencido, «Los próximos» lista primero el vencimiento atrasado. Al llegar a
    `/gastos-fijos` desde una página larga, Next conserva el scroll mientras muestra el esqueleto (la guía lo
    evita en sus botones; los otros links no se revisaron).
  - Compras: en el celular, «Quitar» baja solo a su renglón en «Editar datos».
  - Resumen en la compu: con tres gastos fijos por vencer, la columna de pagos termina ~160 px más abajo que
    el panel de ventas.

## Entradas online (26/10/2026)

Lo que quedó afuera de la primera versión (ver `docs/features/entradas-online.md`):

- **Conectar Mercado Pago por OAuth** («Conectar con Mercado Pago») en vez de pegar el Access Token: necesita
  una aplicación de la plataforma con redirect URI y refresh del token (vence a los 180 días). Hoy cada bar
  pega su token de producción.
- **Confirmación por WhatsApp** al cliente cuando paga (plantilla aprobada): hoy la confirmación es la página
  de la entrada. El WhatsApp de reservas de HUB estaba bloqueado por Meta (11/10).
- **Precio por fecha**: el precio y la seña son de la película; si una edición cambia de precio se cambia en
  la película (los pedidos guardan su precio). Si hace falta precio distinto por función, sumar columnas
  opcionales en `scheduled_events` o una tabla aparte.
- **Lista de espera** propia para las fechas agotadas (hoy: «Avisame» por WhatsApp si el bar cargó el número).
- **Limpieza de pedidos vencidos**: los `pending` vencidos quedan en la tabla (no cuentan para el cupo). Un cron
  que los archive o borre después de N días.
- **Zona horaria del bar en el panel**: `getAdminOverview` / `getAdminExperience` usan Córdoba fijo; las
  públicas ya usan la del bar.
- **Comisión de las reservas online**: el gestor por defecto es «Venta online» sin comisión. Si los socios
  quieren otra cosa, se cambia en la configuración de Entradas (no hay que tocar código).
- **Smoke con credenciales de prueba**: el circuito real ya anduvo el 27/10 (compra con seña aprobada → reserva
  creada sola → devuelta con «Devolver» del panel). Falta ver si `sandbox_init_point` anda con las credenciales
  de prueba nuevas (empiezan con `APP_USR-`, ya no `TEST-`).

## La puerta — lo que queda (03/11/2026)

- **«Falta cobrar» es el total del grupo y no sigue a «¿Cuántos pasan?».** Dice «$100.000,
  los 4» aunque pasen 2, y lo mismo al segundo escaneo. No hay registro de lo cobrado: hay
  que confirmar con los socios si el resto se cobra en la puerta o en la mesa.
- **Las reservas de antes no dicen quién las movió.** Desde el 03/11 `lib/salon/actions.ts`
  guarda el usuario en `audit_log`; lo anterior quedó sin usuario.
- **`types/database.ts` sigue desfasado** (le faltan `acc_*` y las tablas de entradas): el
  código de entradas usa `SBAny` + zod.
- **El job `rls` de CI no llega a correr.** `supabase/setup-cli@v1` usa `version: latest` y el
  CLI nuevo rechaza `[inbucket]` de `supabase/config.toml` («no longer supported. Use
  [local_smtp]»): muere en `supabase start`, antes del primer test. Los tests de la puerta en
  `tests/rls/ticketing.test.ts` todavía no corrieron en CI (se ensayaron contra la base con
  rollback y con una compra real en el bar demo). Cambiar a `[local_smtp]` o fijar la versión.
- **«Confirmar transferencia» no mira la cuenta.** Lo confirma un dueño o la anfitriona (desde el
  06/11, después de preguntarles a los socios), y por el monto completo. No se cruza con los
  movimientos de Mercado Pago ni admite un pago parcial.
- **La función de la entrada solo está en la muestra.** Para la compra real falta: pasarle
  `show` desde `OrderView`, celebrar también al volver de Mercado Pago con el pago ya aprobado
  (hoy `firstStatus` aprobado no anima), un resguardo para que el QR no quede oculto si fallan
  los scripts, y sacar las reglas viejas de `[data-celebrate]`. Espera el «sí» de los dueños.

## Administración simple — la compra y la foto por QR (04/11/2026)

- **En oscuro, un `Checkbox` tildado parece destildado, en todo el sistema.** En
  `components/ui/checkbox.tsx`, `dark:bg-input/30` le gana a `data-[state=checked]:bg-primary` y el
  tilde queda oscuro sobre oscuro. Falta `dark:data-[state=checked]:bg-primary`. No se tocó porque
  `components/ui/*` está fuera de la tanda; en la carga de la compra se resuelve desde el formulario.

## Administración simple — lo que queda (04/11/2026)

- **A confirmar con Silvia y los socios:**
  - Comercio e Industria: en la reunión se dijo «0,007»; quedó 0,7 %, sobre lo facturado sin IVA. Se cambia en Ajustes › Impuestos.
  - «Ingresos brutos / Comercio e industria Piojo y Porte - RRII» (4 gastos fijos de HUB) tienen la cuenta del bar: tildarlos abre
    el Pago a Rentas o Municipalidad. Si son impuestos personales de los socios, hay que cambiarles la cuenta (Editar) a «Otros
    impuestos y tasas» o a la cuenta particular del socio.
  - Si el modelo de Sueldos le sirve: adelanto y pago contra Sueldos a pagar, y «Devengar» a fin de mes.
- **Falta una muestra de `collection-20261029001539-137f.csv`** (la tiene Tomi): hoy se reconoce por nombre y por títulos
  inferidos, y se pide Liquidaciones. Con la muestra se puede leer directo.
- **Leer una factura sin QR** necesitaría una clave de Anthropic: hoy se tipea.
- **`tests/rls/acc-simple.test.ts`** no corrió nunca: el job `rls` de CI está roto (ver «La puerta») y acá no hay Docker. Se
  ensayó en la base con rollback.
- **`types/database.ts`** sigue sin las tablas `acc_*`. `lib/accounting` no lo usa (`callRpc`).
- **Movimientos de sueldos en Caja** dicen «Personal (sueldos) · Otra salida»: podrían decir «Adelanto de Ana».
- **Sin uso desde el rediseño:** funciones de `lib/accounting/home.ts` (franja del IVA, almanaque, «Hoy te toca») y
  `TreasuryBalance`, `CheckedStatus`, `TreasuryIcon`, `cardBalanceText` de `cajas-ventas/treasury-display.tsx`.
- **Ficha del comprobante:** sigue con su ticket y «Con qué está unido»; se dejó como estaba. Para Silvia el camino es el
  panel lateral del Mayor. Se puede simplificar si no la usan.
- **`/favicon.ico` cae en `[tenantSlug]`** y loguea `TenantNotFoundError` en cada carga: falta el ícono en `app/` o excluirlo del matcher.
- **[MEDIA] Corregir el saldo inicial de UN proveedor** (09/12/2026): hoy la única forma es anular el asiento de apertura
  entero y volver a cargar los de todos. El 09/12 Tomás quiso sacar el de Marketing y se borraron los 28 (restaurado
  por soporte, ver `docs/features/administracion-simple.md` › «Anular el asiento de apertura…»). Ya avisa antes de
  anular; falta un «Corregir este saldo» que haga el ajuste de un solo proveedor (o que la pantalla de Saldos iniciales
  arranque con los renglones del asiento anulado, para cambiar uno y guardar).
- **[BAJA] Los importadores imputan lo que quedó a favor de hasta 20 proveedores por archivo** (`settleSupplierCredits`,
  `MAX_PARTIES`): los demás se imputan con su próximo comprobante. Los saldos iniciales ya recorren a todos.

## Gastos fijos: pagar con factura desde la planilla (12/11/2026)

- **Tex no elige ni crea el proveedor** de la factura de un gasto fijo que no tiene: dice que se cargue desde la planilla.
- **La tira usa la fecha de hoy** aunque el QR traiga la de la factura: la compra va al Libro IVA del mes en que se paga.
  «Más opciones» deja cambiar la fecha. A confirmar con Silvia si hace falta usar la de la factura.
- **Los otros 48 gastos fijos de HUB siguen sin proveedor**: cada uno lo toma la primera vez que se paga con factura (o
  desde su ficha).
- **Leer el QR guarda el total como monto del gasto fijo** aunque sea el mismo: queda un `acc_recurring.saved` sin campos.

## Tex (05/11/2026)

- Mirar el consumo: cada charla guarda sus tokens en `acc_tex_threads`; todavía no hay pantalla que lo muestre.
- Marcar en la ficha del comprobante que lo cargó Tex (`acc_tex_actions.document_id` ya lo permite).
- Los límites de pedidos (`lib/rate-limit.ts`) son por instancia de Vercel: en serio habría que llevarlos a Upstash.
- Dictado por voz: quedó afuera a propósito. El teclado del celular ya dicta, y en la compu haría falta abrir
  `microphone=(self)` en `Permissions-Policy`.
- Un empleado de baja sin movimientos en el mes no aparece en `acc_report_payroll`: Tex no lo encuentra para reactivarlo y un alta nueva lo duplicaría. Falta una lectura de todos los empleados.
- `ver_mayor` hace un `select` directo a `acc_document_lines` porque `acc_report_ledger` no devuelve el id de línea: conviene pasarlo a `lib/accounting/queries`.
- `lib/tex/tools/actions/gastos.ts` repite la traducción de `AccActionState` y `UNDO_WINDOW_MS` de `document-action.ts`; `_contabilidad-values.ts` copia el esquema de `saveTaxSettings`, porque un archivo `'use server'` no lo puede exportar.
- Un posible duplicado puede pedir dos confirmaciones (en el tique y cuando contesta la base): no se probó esa doble vuelta.

## Tex en la Carta y en Estadísticas: lo que se vio de paso (05/11/2026)

- **«Top clientes del mes»** de la portada suma toda la historia de cada cliente (`getTopCustomersBySpent`): el título
  promete otra cosa.
- **Estadísticas › Comunicación:** cada destinatario tiene un solo estado, así que «delivery rate» (entregados ÷ enviados) y
  «open» (leídos ÷ enviados) no miden eso y pueden pasar de 100 %. Tex da solo los conteos.
- **Carta pública:** pausar una categoría madre hace que sus subcategorías activas suban al primer nivel
  (`buildCategoryTree` las deja de raíz si el padre no está). Tex lo avisa en el tique; falta decidir si es lo que se quiere.
- **Buscador de la Carta en el panel:** dice «Buscar ítems o categorías», pero solo busca categorías (`menu-board.tsx`).
- **`updateMenuItem` y `updateCategory` no escriben en `audit_log`**, aunque cambiar un precio cambia lo que se le cobra al
  cliente. Por Tex queda el tique; por la pantalla, nada.

## Tex en Reservas, Calendario y Entradas: lo que se vio de paso (05/11/2026)

- **No se puede borrar un evento con reservas caídas sin planta.** `salon_reservations.scheduled_event_id` es `on delete set null`
  y `salon_reservations_event_floating_requires_event` pide evento si la zona es `event_floating`. Con una cancelada o un «no vino»
  sin planta, `deleteScheduledEvent` choca con ese check y la persona lee «Algún campo tiene un valor fuera de rango». La acción solo
  mira las activas. Tex lo dice antes de armar el tique; en la pantalla sigue igual. Se vio leyendo el esquema, sin probarlo en la base.
- **El formulario del evento mueve la fecha sin mirar las reservas.** `moveScheduledEvent` (arrastrar) frena si hay activas;
  `upsertScheduledEvent` (la ficha) no, y no hay nada que lleve las reservas a la fecha nueva. Tex pasa por `moveScheduledEvent`.
- **`scheduled-event-form` toma `event_date` por defecto de `new Date().toISOString()`:** entre las 21 y las 24 de Córdoba abre en el día siguiente.

## Tex en Clientes y Club: lo que se vio de paso (05/11/2026)

- **`phoneField` no normaliza lo que arranca con `+`** (`lib/customers/schemas.ts`): si es válido lo deja tal cual, con espacios
  y guiones, y así se guardaría sin matchear con nadie. El formulario manda E.164 y no se nota; Tex lo normaliza antes.
- **Canje con nivel insuficiente:** `redeem_reward` tira `tier_locked` y `humanizeRpcError` no lo conoce, así que el cajero lee
  «No pudimos completar la acción». Tex lo frena antes en el tique.
- **Ficha › Puntos muestra códigos:** `describeReason` deja pasar `qr_award`, `welcome_bonus` y `event_attendance` tal cual.
- **El filtro por etiqueta de `listCustomers` corre después de paginar:** en una base grande da páginas cortas con un total que no
  cierra. (El buscador ya encuentra «Juan Pérez» y «Perez»: `lib/customers/search-query.ts`.)
- **Dos reglas por monto activas se tratan distinto:** Cerrar mesa suma las dos (`calculatePoints`) y Acreditar usa una sola, la de
  mayor prioridad. Nada frena crear la segunda desde Club. Tex pausa la anterior en el mismo tique.

## Tex en Mensajería y Marketing: lo que se vio de paso (05/11/2026)

- **Difusiones › Resultados:** cada destinatario está en un solo casillero, así que «Enviados» baja cuando el mensaje se
  entrega o se lee: los casilleros no son un embudo. Tex da los acumulados y dice por qué no coinciden con la pantalla.
- **`sendTextMessage` no mira la ventana de 24 horas ni «No contactar»:** los mira solo la pantalla (`composer.tsx`). Tex los
  replica antes de llamarla, pero la regla debería vivir en la acción.
- **`sendTemplateMessage` no mira opt-in, «No contactar» ni si la plantilla está aprobada:** el diálogo solo ofrece las
  aprobadas. Tex lo replica.
- **`cancelBroadcast` y `sendBroadcastNow` contestan bien aunque ya no hayan podido hacer nada** (filtran por estado y no miran
  cuántas filas tocaron): en la pantalla, una difusión que ya empezó a salir parece cancelada. Tex lo confirma leyendo.
- **`toggleFlowActive` no tiene pantalla, no valida nada y no escribe en `audit_log`:** la pantalla prende y apaga guardando
  todo el grafo. Tex la usa después de pasarle las reglas del editor, y `tex.action.done` deja el rastro.
- **Automatizaciones › Pasos muestra 0 en las de grafo:** `listFlows` cuenta `flow_steps`, y sus pasos están en `flow_nodes`.
- **No hay borradores de difusión:** el estado `draft` existe y la pantalla lo contempla, pero nadie lo crea.
- **Tex no puede abrir un chat puntual:** la bandeja lo elige con `?c=` y `TexScreenParam` no lo tiene; lleva a la bandeja y
  señala el nombre. Hace falta sumar el parámetro en `lib/tex/screen-types.ts` y `screens.ts`.
- **El tique en revisión no cambia su botón:** `applyDecisions` actualiza los avisos pero no `confirmLabel` ni `total`. Si la
  lista cambió mientras esperaba, el aviso trae el número nuevo y el botón sigue con el viejo.
- **Confirmar un tique no es atómico** (`applyDecisions` lee `pending`, ejecuta y recién después marca): dos pedidos al mismo
  instante correrían dos veces. Una respuesta o una difusión tienen su control de duplicados en el ejecutor, que no cierra
  esa ventana: hace falta tomar el tique con un `update … where status = 'pending'`.

## Compras — lo que queda (06/11/2026)

- **Recetas de Coraline y de El viaje de Chihiro:** están en los PDF «Pedido – Menú» (33 y 32 productos para 60, con
  margen del 5 %), no en el Catálogo de eventos. Hay que pasarlas a Compras › Recetas: varias vienen en gramos o en
  maples y hay que unirlas a los insumos de la lista.
- **Tex ya arma y manda pedidos (07/11):** ver `docs/features/compras.md` › Con Tex. Falta probar en un iPhone de
  verdad, con WhatsApp instalado, ir y volver de la app con la charla abierta (en el emulador anda). Tex todavía no
  toca insumos, recetas, la variante ni las personas de un evento: lleva a la pantalla. El panel no tiene un botón
  «Nuevo pedido»: un pedido a mano a un proveedor sin borrador solo lo arma Tex (`createDraft`).
- **La app de Google que se usaba antes deja ver el PIN de la vista de Tomás** en el código de la página, a cualquiera
  con el link (`config.pin` llega al navegador con `getInicio`). Con Compras andando conviene dar de baja esa
  implementación o cambiarla a «solo yo».
- **Los proveedores de HUB y sus datos (11/11):** desde la migración `20261111222154` los días de entrega, la
  anticipación y el WhatsApp son los mismos en Compras y en Administración (24 unidos). Quedan 9 sin unir (Mercado,
  Mercado Libre, Perikos…) y los que no tienen nada cargado en ninguno de los dos lados.
- **El pedido no pasa a Administración:** `pur_supplier_parties` une los proveedores con sus razones sociales, pero
  recibir no arma la compra ni espera la factura (ni dice con qué razón social factura cada parte).
- **Plazos de los eventos (11/11, hecho):** ver `docs/features/compras.md` › Plazos de los eventos. Lo que podría
  seguir: que Tex pueda «Sumar al pedido» lo de un evento (hoy solo el panel: con `preparar_pedido` los renglones no
  llevan el nombre del evento y el panel sigue diciendo «Pedilo aparte»); un aviso fuera del panel (hoy se ve al
  entrar a Compras o preguntándole a Tex); confirmar con Tomás si el conteo del domingo también cuenta la carta (se
  dejó igual que el del miércoles) y si los eventos de martes y viernes se piden aparte o conviene que el domingo
  cubra hasta el viernes y el miércoles hasta el martes (con proveedores de un día, así nada queda afuera).
- **`pur_suppliers.acc_party_id` quedó vacía y sin uso (11/11):** se borra en una migración más adelante (`drop
  column`, pide confirmación en la terminal). La anticipación de Compras llega hasta 14 días y la de Administración
  hasta 30: un 14 de Compras no pisa uno mayor de allá, pero Compras calcula con 14.
- **Planilla de insumos (09/11, hecha):** Compras › Insumos › Planilla baja y sube la lista en Excel
  (`docs/features/compras.md` › Planilla de insumos). Lo que podría seguir: que HUB lea directo una planilla de Google
  compartida por link (hoy es bajar → cambiar → subir), lo mismo para Proveedores (WhatsApp y días de los 33), y
  probarla con Excel y Google Sheets de verdad (se validó con openpyxl y la vista rápida de macOS). En el bar de
  ejemplo quedó desactivado el insumo «Prueba planilla QA» de la prueba.
- **Punto de venta (13/11), fuera del alcance de lo que se estaba haciendo:**
  - `ticket_items` no tiene `tenant_id` (cuelga de `tickets`). Es de antes del punto de venta; la regla del
    proyecto pide `tenant_id` en toda tabla de negocio. Agregarla es una migración con relleno.
  - Las funciones viejas del servicio de mesa (`mark_session_paid`, `cancel_ticket_item`, `merge_sessions`,
    `mark_session_abandoned` y el cierre automático de las 2 de la mañana) no conocen los cobros del punto de
    venta: hay que ajustarlas antes de usarlo con plata de verdad (ver `docs/features/pos.md`).
  - El asistente (Tex) queda debajo de los avisos de abajo a la derecha en el panel, y tapa filas en el celular
    en listas largas (se vio en Carta › Precios). En el editor del plano ya se corre.
  - La carta de HUB tiene dos categorías raíz que se llaman «Bebidas» (2 y 67 productos): en «Aumentar
    precios» aparecen dos pastillas con el mismo nombre.
  - ~~Un aumento de precios en bloque no es una sola transacción~~ Hecho el 13/11: `menu_apply_price_changes`
    lo aplica entero o no lo aplica, y lo marca como una tanda (`pos.price_batch`).
  - `types/database.ts` no conoce `branches`, `menu_item_branches`, `menu_price_changes`, `kitchen_stations`, los
    `menu_modifier_*` ni las `pos_*`: `lib/pos`, `lib/floor-plan` y `lib/menu/prices` usan clientes sin tipar.
  - «Cambiar de mesa» del servicio de mesa de siempre (`components/floor-plan/move-table-sheet.tsx`,
    `loadMoveTargetsAction`) lista las mesas libres de TODAS las sucursales y las agrupa por nombre de sector:
    con dos sucursales que tienen un sector «Salón» los grupos se repiten (y React avisa de claves repetidas).
    Hoy no molesta (las sucursales llegaron con el punto de venta, que mueve las mesas de otra manera), pero
    si un bar sin punto de venta suma una sucursal hay que filtrar por la sucursal de la mesa. Se vio el 13/11
    al probar «En vivo» del editor en ese modo.


## Del pedido del 16/11/2026 (correcciones de los socios), lo que quedó anotado

- **Facturas sin número, a la vista de la contadora.** Una compra sin número se guarda y no entra al
  Libro IVA. Falta un aviso en el cierre del mes («Hay N facturas sin número: no entran al Libro IVA»),
  como el de los tiques sin comercio (`tickets_without_vendor`, que sale de la base), y un filtro en
  Comprobantes para completarlas.
- ~~«Nuevo gasto» adjunta la foto pero no la lee.~~ Hecho el 16/11: botón «Leer la foto» en el encabezado
  de la hoja (`components/administracion/acciones/gasto-lectura.ts`). Lo que se adjunta desde el bloque de
  abajo («Foto del comprobante») sigue sin leerse: es para sumar un papel a algo ya escrito.
- **La comanda impresa no dice quién la mandó.** `pos_kitchen_queue` no trae el nombre del mozo: sumarlo
  es tocar esa función (tanda de base).
- **Dos compus imprimiendo la misma estación imprimen las dos.** Hoy lo impreso se anota en cada
  dispositivo. Si hace falta que solo una imprima (una de respaldo), la marca tiene que ir a la base.
- **Cierre de caja en papel: falta el formato de los dueños.** Hoy imprime el resumen del turno
  (`lib/pos/print/shift.ts`); cuando lo pasen se adapta ahí.
- **Cuotas con tarjeta: lo que no hace.** Es el dato de en cuántas cuotas se pagó (`acc_card_installments`); la
  deuda con la tarjeta entra entera el día de la compra. No reparte la deuda por mes ni dice cuánto cae en cada
  resumen: si lo piden, es una vista nueva (cuota × mes) sobre esa tabla. Tex todavía no pregunta por las cuotas
  cuando carga un gasto o un pago con tarjeta. Y la ficha de un PAGO hecho con tarjeta dice arriba «Salieron de
  Visa» (el gasto dice «Lo pagaste con Visa»): unificar el texto.
- **HUB no tiene ninguna tarjeta cargada como cuenta** (al 16/11: una caja y una billetera). Para usar las cuotas
  hay que sumarla en Administración › Ajustes › Cajas como «Tarjeta de crédito».
- **«Salió sin venderse»: lo que quedó para después** (ver `docs/features/pos.md`). (1) `pos_sales_days` y el
  arqueo (`pos_shift_summary`) cuentan una mesa que no se cobró entre las mesas y las personas: el per cápita de
  la tira de 14 días y del cierre de caja baja un poco con cada mesa de socios; arreglarlo es tocar esas dos
  funciones. (2) Falta un resumen por semana o por mes (hoy es día por día). (3) Las bajas no dicen quién las dio
  en «Hoy en vivo» (`ticket_items.cancelled_by` es un id; el nombre lo arma la base y hoy solo sale en el arqueo).
  (4) El «ya estaba hecho» viaja en el texto del motivo: si algún día hace falta consultarlo en la base, pasa a una
  columna. (5) Descontar insumos de verdad: recetas por producto de la carta (hoy `pur_recipes` es solo de
  formatos de evento) y movimientos de stock.

## Tareas estilo Monday — lo que queda (15/11/2026)

- **Borrar las columnas viejas de `marketing_tasks`.** La migración
  `20261115230118_marketing_tasks_board_v2.sql` expandió sin borrar (`category`,
  `kind`, `specifications`, `file_url`, `responsible_user_id`,
  `involved_user_id`, `ideal_date`, `defined_date`) para que el código anterior
  siguiera andando entre la migración y el deploy. Ya nada las lee ni las
  escribe: cuando el tablero nuevo esté andando, una migración de limpieza las
  saca (con el «sí» de Nacho: tiene `drop`). Antes, re-correr el backfill de
  personas por si alguien cargó algo con el tablero viejo en la ventana.
- **Avisos.** Monday avisa cuando te asignan una tarea o te escriben una
  actualización; acá todavía no (ni WhatsApp, ni mail, ni campanita). Lo más
  barato: una marca de «nuevo» en «Mis tareas» con lo que cambió desde la última
  vez que entraste.
- **Pestaña «Actividad».** Monday muestra quién cambió qué (estado, personas,
  vencimiento). Hoy queda en `audit_log` solo el alta, el borrado y el
  «Terminado».
- **Menciones con @ en las actualizaciones** (dependen de los avisos).
- **Terminadas viejas.** El tablero trae las últimas 300 terminadas; el total sí
  es el real. Si algún bar junta muchas más, falta «ver más» contra el server o
  un archivo por mes.
- **Barrido del bucket `marketing-files`.** El navegador borra lo que subió si no lo
  pudo registrar, pero si se corta justo entre subir y registrar queda un archivo sin
  fila. Falta un cron (`/api/cron`, service_role) que borre por la API de Storage los
  objetos sin fila con más de 24 h (por SQL no se puede: Storage lo bloquea).
- **Tex para Contenido y la anfitriona.** Las herramientas de tareas ya piden
  `MARKETING_TASK_ROLES`, pero viven en el área de Mensajería de Tex, que solo ve el
  dueño (`lib/tex/areas/mensajeria.ts`). Abrirla es una línea, pero también les
  mostraría el resumen y el manual de WhatsApp: decisión de Nacho.
- **Huecos del detector de la contadora que no son de esta tarea.** Al ensayar
  la migración, `acc_isolation_gaps()` listó 15 tablas sin su RESTRICTIVE
  `_no_accountant`: las `pur_*` de Compras, `ticketing_settings`,
  `ticket_orders` y `event_experiences`. Hoy no exponen nada (sus políticas no
  incluyen a la contadora), pero el test de CI de aislamiento las marca.


## Limpieza de pantallas — lo que queda (18/11/2026)

Del pedido de Nacho del 18/11 («eliminá todo lo duplicado y lo redundante»). Se
retiró el servicio de mesa anterior, se juntaron pantallas y se rehicieron el
Resumen, Estadísticas y el estado de la reserva. Esto es lo que se vio y no se
tocó:

- **La base del servicio de mesa anterior NO se limpió, y no es mecánico.** El
  punto de venta nuevo está montado sobre las mismas tablas: `table_sessions`,
  `tickets`, `ticket_items`, `physical_tables` y `kitchen_stations` las lee el
  código de `lib/pos`, y las funciones `pos_*` escriben en
  `table_session_events` y `menu_stockouts`. Lo que sí quedó sin ningún llamador
  desde la app son las funciones del flujo viejo (`join_session_as_guest`,
  `submit_ticket`, `request_bill`, `add_staff_ticket`, `cancel_pending_ticket`,
  `split_session`, `get_session_state`, `register_customer_for_session`,
  `mark_session_paid`…) y la tabla `session_guests` (14 filas). Antes de borrar
  algo: revisar función por función qué comparte con `pos_*` y hacerlo con la
  sesión del punto de venta.
- **El cron `auto-abandon-stale` se dejó.** Llama a `auto_abandon_stale_sessions`,
  que trabaja sobre `table_sessions`: las mismas sesiones que abre el punto de
  venta. Confirmar con quien lleva el POS si le sirve, le estorba o hay que
  reemplazarlo.
- **`invitations` (1 fila) y sus funciones `accept_invitation` y
  `get_invitation_preview`** quedaron sin pantalla: el equipo se da de alta con
  usuario y contraseña desde Configuración › Equipo. `accept-invite` sigue como
  slug reservado para que nadie lo use de nombre de bar.
- **Interruptores viejos en `tenants.feature_flags`.** Las claves `table_service`,
  `kitchen`, `table_qr`, `auto_accept` y `floor_plan` ya no existen en
  `lib/platform/features.ts`; si algún bar las tiene guardadas en el JSON, no
  hacen nada. Se pueden borrar del JSON cuando haya una tanda de base.
- **Estados «sentada» y «cerrada» de la reserva.** La pantalla ya no ofrece
  «Sentar»: se marca «Llegó» y listo (la comisión y los puntos del evento se dan
  ahí). «Cerrar mesa» quedó como acción chica. En `lib/salon/actions.ts` quedan
  `markSeated` y `markClosed` sin llamadores (no se tocó `lib/salon` porque lo
  está trabajando la tanda de sucursales) y el Operativo conserva la pestaña
  «Terminadas». Decidir si «cerrada» se sigue usando o si el modelo se achica a
  por llegar / llegó / no vino / cancelada.
- **«Hoy en vivo» (`/local/hoy`) dejó de estar en el menú** y se entra desde la
  ficha «Hoy» del Resumen (columna «Vendido en el salón»), solo en bares con
  punto de venta. Si Nacho la quiere fuera del todo, es borrar la carpeta y el
  link de `today-salon-overview.tsx`.
- **Formulario de reserva: la barra fija de «Guardar cambios» ocupa casi un
  cuarto de la ventana de notebook** (1190 × 660) y tapa campos mientras se baja.
  Achicarla a una sola línea.
- **Estadísticas › «Cargado por día»** une con una curva los días que tienen
  consumos y no dibuja los días en cero (con pocos datos parece una subida
  continua). El gráfico de gente, al lado, sí muestra todos los días.
- **Las direcciones viejas ahora viven en `lib/tenant/legacy-redirects.ts`**, con
  pruebas (`tests/lib/legacy-redirects.test.ts`): cada destino tiene que ser una
  pantalla que existe, ninguna regla puede tapar una pantalla de hoy y ninguna
  agarra rutas públicas. Antes estaban sueltas en `next.config.ts`, varias
  apuntaban a páginas borradas y `/:slug/marketing` agarraba también una landing
  `/p/marketing`. Al retirar una pantalla: sumar su regla ahí, no una página que
  redirige.
- **Sin auditar todavía:** la navegación interna de Mensajería (rail + pestañas)
  y el armado de flows por pasos.
- **Piezas de Administración que hoy solo usan las pruebas** (`aging-bar`,
  `treasury-display`, `close-strip`, `target-race`, `section-nav`,
  `lib/accounting/numbering`, `lib/csv/index`, `lib/fiscal/comprobante`): se
  dejaron porque parecen trabajo en curso de esa sección. Confirmar y borrar o
  enchufar.
- **Configuración › Equipo, alta de miembro:** los roles todavía se describen
  como «Cajero — cierra mesas» y «Cocina — pantalla KDS» (texto del sistema
  anterior). Lo corrige la tanda de sucursales cuando pase por ese formulario.
- **`docs/guia-uso.md` y su PDF (mayo 2026)** describen el sistema de entonces
  (bottom sheet con «Llegó → Sentar → Cerrar mesa», pestañas Mesas / Cocina /
  Bandeja). Rehacerla con las pantallas de hoy o retirarla: hoy confunde.
- **Regla que salió del incidente del 18/11** (reservas caídas ~10 minutos): si
  una migración agrega una segunda llave foránea entre dos tablas que el código
  embebe con PostgREST sin nombrar la relación, toda esa consulta pasa a
  contestar `PGRST201`. Ningún test local lo ve. Antes de aplicar una llave
  nueva, buscar los embebidos entre ese par de tablas (`tabla(`, `tabla!inner(`)
  y nombrar la relación (`tabla!nombre_de_la_fk(`). Las cuatro consultas entre
  `salon_reservations` y `scheduled_events` ya la nombran.


## Revisiones de los socios del 22/11/2026 (punto de venta, sueldos y accesos)

Lo que quedó fuera de esa tanda (el detalle de lo hecho está en `docs/features/pos.md`,
`docs/features/carta-horarios-y-sale-primero.md`, `docs/features/administracion-simple.md` y
`docs/features/accesos-administracion.md`):

- **[MEDIA] Reporte de BBVA.** Los socios pidieron «cargar el reporte de BBVA, solo está el de
  Mercado Pago» y quedaron en revisar si el banco les da uno. Falta un archivo de ejemplo para
  escribir el lector (el de Mercado Pago vive en el cierre del día de Administración).
- **[MEDIA] Borrar una categoría de la carta.** En HUB hay una categoría «Postres › Eliminar, no
  me deja»: alguien no pudo borrarla. Reproducir (probablemente tiene pedidos viejos colgando de
  sus productos) y dar un mensaje que diga qué hacer («pausala» o «mové sus productos»).
- **[BAJA] El retiro anulado después de pasado a los libros.** Si en la caja del salón se anula un
  retiro que ya tiene su comprobante en Administración, el comprobante queda. Hoy hay que
  anularlo a mano; convendría avisarlo en la ficha del comprobante.
- **[BAJA] «Sale primero» y horarios suben la versión de la carta.** Cambiar `kitchen_first` (como
  ya pasaba con `station_id`) hace que los teléfonos muestren «Carta actualizada» sin que cambie
  nada visible. Arreglarlo es tocar los disparadores de `menu_revisions`.
- **[BAJA] Nivel «solo compras y pagos»: lo que no hace.** No se le agrega el impuesto al cheque
  automático al pagar desde el banco, no anula ni deshace, y la foto por QR desde el celular
  depende de que el archivo quede a nombre de quien creó el link (verificar con un celular de
  verdad; si no aparece, apagarla para ese nivel en `foto-panel.tsx`). Tex no tiene nada de
  Administración para ese nivel.
- **[BAJA] La contadora y «en negro».** La pantalla no le muestra la parte en negro del sueldo ni
  la marca de los pagos, pero la base se lo devuelve igual (lee las mismas tablas). Si no tiene
  que llegarle ni por la base, hace falta una vista sin esas columnas.
- **[BAJA] La cola de trabajos ignora `{ fatal: true }`.** `isRecoverable` reintenta igual un
  trabajo que el manejador marcó como fatal (visto con `pos_shift_closed` antes de desplegar su
  manejador). Inofensivo, pero gasta los 4 intentos.
- **[BAJA] La foto del retiro.** `pos_cash_move` acepta `p_photo_path`, pero la hoja «Sacar plata»
  no tiene dónde sacarla. Sumarla si los socios piden el comprobante del proveedor en la caja.
- **[BAJA] Tex no sabe de horarios de la carta ni de «sale primero».**

## El pase, mozos y avisos — lo que queda (26/11/2026)

Del rediseño de la comandera por estación (`docs/features/pos.md`, «La pantalla de cocina: el pase» y
«Avisos al mozo»). Nada de esto frena el uso.

- **[MEDIA] Combos que cruzan dos estaciones.** «Infusión + torta» sale entero en Cocina (así lo pidió
  Nacho): la barra no ve que hay un café. Haría falta que un producto se parta en dos renglones, uno por
  estación, o que una estación «también avise» a otra.
- **[MEDIA] El bloqueo de la mesa de otro mozo es de pantalla, no de la base.** El mapa y las páginas de
  la mesa no dejan operar la de otro, pero `pos_send_order`, `pos_request_bill` y compañía no lo
  rechazan. Si los socios lo quieren duro, el chequeo va en esas funciones (con excepción para el
  encargado).
- **[MEDIA] La comanda en papel no dice el mozo ni los vasos.** La cola ya los trae (`waiter`,
  `party_size`, `kind` de la estación): falta sumarlos en `lib/pos/print/comanda.ts`.
- **[BAJA] Si falla la llamada de la base a `/api/cron/pos-push`, ese aviso no sale como notificación**
  (por la app sí). No hay barrido periódico: un cron de un minuto que haga el `GET` (ya barre lo de los
  últimos 3 minutos) lo cubriría.
- **[BAJA] `pos_notices` se limpia de paso, 1 de cada 40 envíos.** Un bar donde nadie prendió las
  notificaciones junta filas (chicas) sin que nada las borre: sumar la limpieza a un cron que ya exista.
- **[BAJA] Más de 200 avisos en un solo movimiento:** se mandan 50 y el resto no sale como notificación.
- **[BAJA] «Mandar siempre acá» al pasar un renglón de estación.** Hoy vale para ese pedido; el cambio
  definitivo se hace en Carta › Cocina y aclaraciones.
- **[MEDIA] Pasar de una todas las mesas de un mozo a otro** (cambio de turno, alguien que se va antes):
  hoy se pasan de a una, desde la ficha de cada mesa.
- **[BAJA] La botonera de cuatro flechas no avanza comandas:** las flechas mueven el marco y Enter avanza,
  pero la botonera no tiene Enter. Con el teclado numérico alcanza; si la quieren usar igual, hay que
  decidir qué flecha avanza.
- **[BAJA] Un usuario de cocina puede mirar y mover cualquier estación.** Si hiciera falta, atar cada
  usuario a su estación.
- **[BAJA] El aviso en vivo llega a todos los de la sucursal y cada app muestra solo los suyos.** Lleva
  mesa, estación y productos (nada sensible); si se quisiera privado, un canal por persona.
- **[BAJA] El número pendiente en el ícono de la app** (`navigator.setAppBadge`) para el mozo.
- **[BAJA] Tex no sabe de quién es cada mesa ni de los avisos.**
- **[BAJA] No hay un usuario de prueba con rol cocina** en el bar de ejemplo: la pantalla se probó como
  dueño y como encargado.
- **[MEDIA] iPhone: confirmar con un teléfono de verdad** que la notificación suena y vibra con la app
  adelante y con el celular bloqueado, y que el mapa ya no se corre (se corrigió a ciegas el 26/11: no
  hay forma de simular la app instalada de iOS desde la compu). El iPhone no deja vibrar a una app web
  abierta: lo único que vibra es la notificación.
- **[BAJA] Otras pantallas con `min-h-screen`/`100vh`** (quedan 15 usos fuera del salón): en un iPhone con
  la app instalada miden la pantalla entera, 54 puntos más que lo visible. El `<body>` ya usa `min-h-dvh`.
- **[BAJA] El reparto de HUB en estaciones se hizo por base** (26/11, con el sí de Nacho, y quedó en
  auditoría como `kitchen_routing.bulk_assigned`): Cocina 67, Barra 117, Pizzeros 18, Plancha 36, con
  la división que marcó («tablas, milanesas y pastas en una sección; lomitos, hamburguesas y papas en
  otra»). Los cuatro tostados del brunch fueron a Plancha por ser el mismo producto que los del rubro
  «Lomitos y tostados»: lo decidí yo, falta que lo confirme.

## Las dos cartas — lo que queda (26/11/2026)

Del rediseño de la carta pública (`docs/features/carta-rediseno.md`). La que ven los clientes es la de
siempre (`/carta/<bar>`, ahora con sponsors); la nueva está en `/carta/<bar>/nueva` hasta que haya
mejores fotos.

- **Pasar HUB a la carta nueva** cuando estén las fotos: prender «Carta nueva» en `/admin`. Antes,
  conviene que tengan foto las secciones que hoy casi no tienen (Vinos 4 de 28, Bebidas calientes 6
  de 16, Sin TACC 1 de 5) y marcar algunos **recomendados** (hoy HUB no tiene ninguno: la tira «Los
  elegidos de la casa» no aparece).
- **Retirar la carta de siempre** cuando todos los bares estén en la nueva (los pasos están en el doc).
  Mientras tanto hay dos `wallet-drawer.tsx` casi iguales (el de la nueva no tiene el borde verde y se
  abre desde la barra).
- **Los sponsors se cargan por soporte.** No hay pantalla para que el dueño los sume, saque u ordene:
  hoy es `scripts/carta-sponsors.ts`. Falta una sección en `/[slug]/menu` (solo dueños) que suba el
  logo, arme el sello en el navegador (lo mismo que hace el script con `sharp`: forma en un canal,
  recorte, una tinta), deje editar las palabras que lo vinculan con productos y guarde en
  `tenants.settings.carta_sponsors` con `audit_log`.
- **El buscador de la carta de siempre sigue siendo el viejo**: «hamburguesa» no trae ninguna
  hamburguesa (compara contra el nombre y la descripción, no contra la sección). El nuevo
  (`lib/menu/search.ts`) ya está en el repo y se le podría poner sin cambiarle el aspecto.
- **Una subcategoría vacía que no se pudo borrar.** En HUB, adentro de Postres, hay una subcategoría
  activa sin productos llamada «Eliminar, no me deja»: alguien quiso borrarla desde el editor y no
  pudo. Las cartas no la muestran (no tiene nada adentro), pero hay que ver por qué el editor no dejó.
- **Nombres para revisar en la carta de HUB**: «Chesse burger» (cheese), «1/2 Muzarella» al lado de
  «Muzzarella», «Clasica» sin tilde, y un rubro y una sección que se llaman igual («Bebidas» adentro
  de «Bebidas»).
- **Probar la nueva en un iPhone de verdad** lo que solo se pudo probar en Chrome: el teclado que sale
  al tocar la lupa (el foco entra en el mismo toque), bajar la ficha con el dedo, el «tic» al pasar de
  plato y el viaje del nombre del rubro (iOS 18 o más).
- **`components/shell/dock`**: la barra de vidrio elige al LEVANTAR el dedo, y el navegador manda
  después el `click` de ese mismo toque. Si lo que se abre pone algo clicable debajo del dedo (el fondo
  de la billetera), ese click lo cierra en el acto. En la carta nueva se resolvió en el cajón
  (`nueva/_components/wallet-drawer.tsx`, ignora el toque pegado a la apertura); si otra hoja abierta
  desde la barra hiciera lo mismo, conviene resolverlo en la barra.

### Revisión independiente de la carta nueva (26/11/2026)

Una segunda revisión (Chrome sin interfaz a 390 × 844 con toques, sobre la versión compilada) encontró
siete cosas. Se arreglaron tres antes de subir: la ficha que quedaba colgada si se pasaba al plato de
al lado mientras se cerraba (`item-stage.tsx`, `go`), la barra que no volvía después de cerrar sesión
(`carta-experience.tsx`, `hidden`), y `--prune-orphans`, que no miraba las fotos de los beneficios del
club ni paginaba (`scripts/backfill-menu-media.ts`). Quedan, todas en la carta nueva:

- **Un rubro de nombre largo no vuelve de su propia dirección** (latente: el más largo de producción
  tiene 21 letras). `slugify` corta en 48 y puede dejar un guion al final, y `parseCartaHash` lo vuelve a
  pasar por `slugify`. Arreglo: sacar los guiones finales después del corte y no volver a cortar al leer.
- **`wallet-drawer.tsx` de la nueva**: el `style` del panel sale de la prop `initialOpen`; si cambiara en
  un re-render, React pisaría lo que puso el JS. Guardarla en un `useState` al montar.

## Ingreso del equipo: primera contraseña y PIN — lo que queda (26/11/2026)

Detalle en `docs/features/ingreso-del-equipo.md`.

- **[MEDIA] Confirmar en los teléfonos de los chicos** que entran con la contraseña de arranque, eligen
  la suya y el PIN les anda. Se probó de punta a punta con las cuentas de prueba (también en producción)
  y en un Android modesto simulado (procesador 6× más lento, 4G lenta: 2,6 s desde el último número hasta
  el salón), pero no en un teléfono de verdad.
- **[MEDIA] Tope de verificaciones del servicio de autenticación.** Cada ingreso con PIN gasta una, y el
  tope por minuto es compartido por toda la app (las llamadas salen del servidor). Si un día entran
  muchos a la vez, la pantalla lo dice y queda la contraseña. Mirar el tope configurado en Supabase.
- **[BAJA] «Olvidar este equipo»** desde la pantalla de ingreso, y una lista de equipos con PIN para el
  dueño (para quitárselo a un teléfono perdido sin cambiar la contraseña).
- **[BAJA] El PIN en el panel del dueño:** hoy se ofrece en el salón (Tu cuenta) y después de elegir la
  primera contraseña; en el panel hay que entrar a mano a `/auth/pin`.
- **[BAJA] Si a alguien se le bloqueó el PIN**, después de entrar con la contraseña no se lo lleva solo a
  elegir uno nuevo: lo hace desde Tu cuenta.
- **[BAJA] La primera carga de la pantalla de ingreso pesa unos 600 KB de JavaScript** (lo compartido de
  la app). En un equipo que ya entró alguna vez sale de la copia local en medio segundo; la primera vez,
  con 4G lenta, son varios segundos.
- **[BAJA] La base llama a la app también por los avisos «en preparación»**, que ya no mandan
  notificación: se podría filtrar en el disparador y ahorrar esas llamadas.

## Comanderas por WiFi («HUB Impresoras») — lo que queda (27/11/2026)

Detalle en `docs/features/impresoras-wifi.md`.

- **[ALTA] Probar con las impresoras de verdad del bar.** Se probó con impresoras de mentira: los bytes
  son ESC/POS estándar, pero cada marca tiene sus mañas (página de códigos, cortador, ancho real).
- **[MEDIA] Dos compus con el programa imprimen dos veces.** Correrlo en una sola. Si hace falta tener
  uno de respaldo, sumar un candado en la base.
- **[MEDIA] No se sabe si la impresora se quedó sin papel:** el programa sabe que mandó el tique, no que
  salió. Algunas impresoras contestan su estado (`DLE EOT`): se podría avisar en la pantalla de cocina.
- **[BAJA] El archivo del programa se arma a mano** (`node scripts/hub-impresoras/build.mjs`) y queda en
  `public/`: si cambia el tique y no se vuelve a armar, el programa imprime el diseño viejo. Se podría
  armar en el `build` de Vercel.
- ~~**[BAJA] Configurar desde el panel** (qué imprime cada impresora) en vez de la terminal~~ (30/11: se
  configura desde la ventana de la app de Windows). Falta **ver desde el panel** si la app está andando.
- **[BAJA] El logo tiene que ser PNG.** Si el bar sube un JPG o un SVG, los tiques salen sin logo.
- **[MEDIA] La cuenta por la comandera no confirma que salió** (27/11): la pantalla dice «mandada a la
  comandera» aunque el programa esté apagado. Con una política de envío en `realtime.messages` (migración) el
  programa podría contestar «impresa», y la app usaría la impresora de la compu si nadie contesta.
- **[MEDIA] Dos impresiones a mano siguen yendo a la impresora de la compu** (03/12, al arreglar el cierre de caja):
  **«Reimprimir»** una tanda en la comanda del mozo y **«Imprimir tique»** de un cobro en la cuenta. En una compu
  sin impresora enchufada abren el cuadro de imprimir y no sale nada. El tique del cobro puede ir como la cuenta
  (`sendDocToComandera`); la tanda tiene que ir a la comandera de SU estación, así que pide un mensaje nuevo en el
  programa (y publicar versión). Mientras tanto se reimprime desde la ventana de HUB Impresoras.
- ~~**[MEDIA] El programa de las comanderas no se actualiza solo**~~ (30/11: la app de Windows se actualiza
  sola desde la descarga de GitHub; hay que publicar cada versión, ver `desktop/hub-impresoras/README.md`).

### App de Windows «HUB Impresoras» (30/11/2026)

- **[ALTA] Que el salón se entere si las comandas no están saliendo en papel (30/12/2026).** Ese día el programa del Cerro
  quedó abierto sin leer la cocina desde las 9 (arreglado en la 1.0.2, ver `docs/features/impresoras-wifi.md`) y nadie lo supo
  hasta las 19:30: la única señal estaba en la ventana de esa compu. Falta que el programa deje anotado cuándo leyó por última
  vez y que la caja y la pantalla de cocina avisen si pasaron unos minutos con comandas sin imprimir.
- **[ALTA] Probarla en una compu con Windows de verdad.** Se armó desde la Mac y se probó ahí (impresoras
  de mentira, pedidos de práctica, el paso desde el programa de antes). En Windows quedan sin probar: el
  instalador, el ícono al lado del reloj, arrancar con la compu, cerrar la ventana negra (PowerShell) y la
  actualización sola.
- **[MEDIA] Firmarla** (certificado de firma de código): sin firma, Windows avisa «Windows protegió tu PC»
  al instalar y algún antivirus puede desconfiar.
- **[MEDIA] Armar y publicar cada versión desde GitHub Actions** (hoy a mano desde la Mac con
  `npm run dist:win` y `gh release upload`): si cambia el tique y nadie publica, el bar sigue con el viejo.
- **[BAJA] Mostrar la configuración del programa de antes antes de cerrarlo** (hoy, si no está en
  Documentos, Descargas o el Escritorio, la encuentra recién al cerrarlo, por la carpeta desde donde corría).
- **[BAJA] «Sin papel» en la comandera** (`DLE EOT 4`): la app sabe que mandó el tique, no que salió.
- **[BAJA] Retirar el programa de la ventana negra** (`scripts/hub-impresoras/main.ts`) cuando ninguna compu
  lo use: hoy son dos motores parecidos (el de la app está en `desktop/hub-impresoras/src/engine`).

## Pase: «Preparar pizza» y «Preparar café» (28/11/2026)

- Interruptor «Espera el aviso de cocina» en Carta › Cocina y aclaraciones › Editar estaciones
  (`kitchen_stations.waits_for_kitchen`). Hoy se prende por soporte (HUB: Pizzeros).
- Marcar desde el panel qué rubro o producto espera a la cocina (`waits_for_kitchen` en `menu_categories` y
  `menu_items`), al lado de «Sale primero». Hoy por soporte (HUB: «Bebidas Calientes» y los tés).
- Marcar desde el panel qué producto trae una infusión de otra estación (`menu_items.kitchen_companion_station_id`).
  Hoy por soporte (HUB: los 13 combos → Barra). Un combo nuevo no lo trae hasta que se marque.
- El café del combo no le avisa al mozo cuando está listo (los avisos salen de `ticket_items`).
- «Nombre en cocina» (`menu_items.kitchen_name`): editarlo desde el panel, y que la reimpresión a mano de una
  tanda (sale del detalle de la mesa) también lo use.
- Deshacer un aviso no recupera el papel: la comandera imprime al segundo y «−» da siete. Esperar el plazo de
  deshacer antes de imprimir lo avisado, o imprimir «ANULADO».
- «En vivo» (Resumen) mide la pizzería desde `fired_at`: con «Preparar pizza» la espera a propósito cuenta como
  pizzería lenta. Contar desde `called_at` (leerlo en `lib/pos/today/queries.ts`).
- `pos_kitchen_move` no sabe mover el café de un combo: una pantalla con el código viejo no puede marcarlo. Hoy
  se resuelve recargando las pantallas antes de prenderlo; hacerlo tolerante si vuelve a pasar.
- `menu_items` tiene ahora dos relaciones con `kitchen_stations` (`station_id` y `kitchen_companion_station_id`):
  cualquier embebido entre esas dos tablas tiene que nombrar la relación (PGRST201).

## Roles y permisos, y la planilla de Compras (02/12/2026)

Detalle en `docs/features/roles-y-permisos.md` y `docs/features/compras.md`.

- **«Pagar con puntos» y «Captura de datos»** siguen siendo solo del dueño aunque el rol tenga el Club: se guardan en la
  fila `tenants`, que solo escribe el dueño. Sacarlos a su propia tabla, o una función que escriba solo eso.
- **Los canales de Mensajería, los resultados de los exámenes y los grupos de las tareas** tampoco se delegan: sus tablas
  miran al dueño.
- **Prender y apagar productos desde Tex** («se terminó el pastrami»): hoy el Encargado lo hace en la Carta. Tex lee la carta
  del bar, no la de cada sucursal: primero tiene que saber qué se vende en cada una.
- **En el celular, la etiqueta de la sucursal tapa un título largo** en la barra de arriba («Miércoles 02…» en Compras).
- **[MEDIA] La lectura de clientes, reservas, charlas y Estadísticas no mira permisos en la base** (viene de antes): la RLS
  deja leer a cualquiera del equipo (`customers`, `salon_reservations`, `conversations`, `messages`, las vistas `v_*`) y
  también escribir clientes y mensajes. Apagar «Clientes» o «Estadísticas» en un rol saca la pantalla y sus acciones, no el
  dato. Pasarlas a `my_tenants_with(…)` pide revisar qué lee el salón de cada una.
- **Compras no mira la sucursal de cada persona** al mandar, guardar o descartar un pedido (`approveOrder`, `saveDraft`,
  `skipOrder`, políticas `pur_orders`): importa recién si se le da «Compras» a alguien de una sola sucursal. La planilla sí.
- **Funciones del servicio de mesa retirado** (`accept_ticket`, `activate_table_session`, `merge_sessions`,
  `update_ticket_status`, …): siguen en la base con su lista de roles y ninguna pantalla las llama. Sacarles el permiso.

## Reunión con Nacho Badra del 02/12/2026 — lo que queda (04/12/2026)

Hecho: el orden de la cartelera, los eventos que se venden con su link, «Vender» en las páginas, el píxel de Meta, la pauta y el
extra por función, Tutoriales, el perfil de WhatsApp y la receta de cumpleaños (`docs/features/entradas-online.md`,
`paginas-html.md`, `tutoriales.md`, `whatsapp-perfil-y-cumpleanos.md`). En producción desde el 04/12. En los datos de HUB se prendieron
las condiciones del extra desde el 01/12 (pauta y menos del 65 %, queda en `audit_log` como «soporte») y se cambiaron los seis afiches
que tenían un marco transparente (el de antes está en el historial de cada película). Falta:

- **Que la pauta se marque sola con la API de anuncios de Meta.** Lo hablaron para «a futuro»: con un nombre acordado por anuncio
  («Ratatouille 15/12») se puede traer el gasto por fecha y cargarlo en «Cómo nos fue», que ya marca la pauta. Pide el permiso
  `ads_read` sobre la cuenta publicitaria. Primero, que el píxel junte compras.
- **El club casi no suma puntos en el salón.** El motor anda (19 de 19 mesas cobradas con cliente sumaron desde el 27/11, ningún
  saldo descuadrado), pero en el punto de venta solo suma quien vino con reserva: la cuenta de una mesa no tiene cómo decir «es
  socio». Antes de promocionarlo hace falta un «¿Es del club?» al cobrar (teléfono o QR). Toca el punto de venta.
- **Las difusiones no saben mandar plantillas con foto ni con un dato en el título** (Meta las rechaza persona por persona). Las
  automatizaciones ya lo dicen antes de prender (`templateBlocker`); la difusión, no.
- **El aviso `user_preferences` de WhatsApp.** Cuando alguien frena las promos desde el propio WhatsApp, Meta lo avisa por webhook y
  no se escucha: hoy nos enteramos recién al rechazar el envío (131050). La baja respondiendo «BAJA» sí anda.
- **Quien cumplía mientras la automatización estaba en pausa no entra al prenderla.** Cada día entran los de ese día. Los que ya
  estaban adentro sí esperan (`lib/flows/hold.ts`).
- **Las difusiones pueden repetir un mensaje si Meta no contesta.** El motor de las automatizaciones ya separa «no salió» de «no se
  sabe» (`classifySendFailure`); `lib/broadcasts/engine.ts`, no.
- **`NEXT_PUBLIC_APP_URL` en producción dice `http://localhost:3000`** (visto el 04/12: `paginas.hubbar.com.ar/entradas/hub` rebotaba
  ahí). Los links a la app ya no la usan (`lib/canonical-url.ts`), pero sí el mail de «¿Olvidaste tu contraseña?», el de
  credenciales de Equipo y las vueltas de conexión con Meta (`getMetaConfig`). Ponerle `https://www.hubbar.com.ar` en Vercel.
- **Bajar el cupo también llena una función.** El extra se paga contra el cupo del momento, y lo cambia quien lleva Funciones y cupos.
  Queda en el historial; si molesta, contar el cupo más alto que tuvo.
- **La web de una página con host dedicado no distingue al equipo.** `viewerIsTeam` saca del píxel a quien tiene sesión en
  `/entradas`, pero en `paginas.…` no hay sesión: las visitas del equipo a una landing se cuentan.
- **Meta, ventas viejas.** La API de conversiones cuenta desde que se carga el token; lo anterior no se puede reconstruir (no se
  guardaba el navegador).

## Una conversión por película — lo que queda (15/12/2026)

Hecho: la compra lleva la película y su serie desde el navegador y el servidor, con la dirección de la película sin parámetros;
«Cada película, su conversión» y «Probar» en Marketing › Píxel; sin token, la tarjeta va arriba con el número
(`docs/features/pixel.md`). Falta:

- **El token de HUB.** Sigue sin estar (al 15/12/2026): sin él no sale nada por el servidor ni se puede probar. Lo genera quien
  administra el píxel en Meta (Nacho Badra) y lo pega él mismo en Marketing › Píxel: es dueño.
- **Más precisión con el teléfono.** Meta empareja mucho mejor una compra con el teléfono cifrado (`ph`, SHA-256) o un
  `external_id` estable del cliente. Hoy no se manda nada de la persona (decisión del 04/12). Es una decisión de los dueños (dato
  personal a un tercero, aunque vaya cifrado): si la toman, avisarlo en las condiciones de la compra.
- **Las conversiones, solas.** Crear la conversión de cada película desde acá pide acceso a la cuenta publicitaria
  (`ads_management`), que el token de la API de conversiones no tiene. Va junto con el `ads_read` de abajo.
- **Las devoluciones no se le cuentan a Meta.** Una compra devuelta sigue sumando allá. Meta no tiene un evento de devolución
  estándar; si molesta, restarla con un evento propio o ajustar el valor en el reporte.
- **El aviso del navegador solo sale si vuelve por el mismo camino** (`takeBuying`). Con el token no importa (el servidor manda
  todas); sin token, quien paga en la app de Mercado Pago no cuenta. Abrirlo a cualquier navegador arriesga contar dos veces la
  misma compra: Meta documenta que junta el aviso del navegador con el del servidor, no dos del navegador entre sí.

## Píxel de Meta y Marketing › Píxel — lo que queda (11/12/2026)

Hecho: el número del píxel de HUB cargado, apagado en las 13 páginas internas, cada pantalla llega a Meta, y Marketing › Píxel
con lo que mide la cartelera (`docs/features/pixel.md`). Falta:

- **El token de la API de conversiones de HUB.** Sin él, Meta cuenta la compra solo de quien vuelve a su entrada después de pagar.
  Lo genera quien administra el píxel en Meta y se pega en Marketing › Píxel. Sigue en «Una conversión por película», arriba.
- **El gasto de cada anuncio, solo.** Con el permiso `ads_read` sobre la cuenta publicitaria se puede traer el gasto por campaña y
  anuncio y poner el costo por compra al lado de cada fila de «De dónde vienen» (los nombres ya llegan por `utm_campaign` y
  `utm_content`). Hoy el costo por compra se ve en el Administrador de anuncios.
- **Las visitas a las páginas de marketing por período.** `landing_pages.views` es un total de siempre; lo que mide la pantalla
  empieza en la cartelera. Contar también las visitas a cada página (en `/p/[slug]`, del lado del servidor, sin robots) daría el
  primer paso de la escalera para lo que se vende desde una página.
- **Por sucursal.** Los pasos no guardan sucursal (la cartelera muestra las dos); las compras sí la tienen.
- **Cuánto se guarda.** `ticketing_visit_steps` crece con cada visita (unos pocos pasos por visita). Si pesa, borrar lo de más de
  13 meses con un cron. Los topes del punto público (por conexión y por bar) viven en la memoria de cada instancia: si alguna
  vez hace falta uno compartido, el mismo cambio que pide `lib/rate-limit.ts` (Upstash o similar).
- **`nueva-sucursal` sigue midiéndose con el píxel.** No se sabe si es para clientes o para socios: si es interna, apagarla en
  sus Ajustes.

## Visto al probar los tres cambios del 28/12/2026

- **En el celular, el selector de sucursal tapa el título de la barra de arriba.** En Compras › Comprobantes, al bajar, se lee
  «Comprobant…» debajo de «Cerro». Falta que el título ceda lugar (o se corte antes) cuando está el selector.
