# Entradas online — cartelera, película y pago con Mercado Pago (`/entradas/[bar]`)

> Pedido de los socios (23/10/2026): Cine y degustación se agota y la gente igual
> manda señas por WhatsApp para fechas que ya no tienen lugar. Luz las recibe, las
> carga a mano y después hay que devolver plata. Ahora el mensaje es uno solo:
> «acá podés ver todo lo que hay y reservar». La persona elige película y fecha
> (las llenas dicen «Agotado»), paga ahí mismo con Mercado Pago (seña por persona o
> el total) y **la reserva se crea sola** cuando el pago se aprueba.

## Qué hay

| Ruta | Quién entra | Qué es |
|---|---|---|
| `/entradas/[bar]` | **cualquiera, sin sesión** | La cartelera: todas las películas publicadas con sus fechas como talones. Vista «Películas» o «Por fecha», y filtros por disponibilidad, mes y película (`?ver=disponibles&mes=2026-11&pelicula=shrek-2`). |
| `/entradas/[bar]/[película]?fecha=` | **cualquiera** (el dueño ve también las no publicadas, como vista previa) | La película contada en actos (la función, el menú paso a paso, escenas, fotos reales) y «Tu entrada», donde se compra. |
| `/entradas/[bar]/mi-entrada/[pedido]` | quien tenga el link | La entrada: adonde vuelve desde Mercado Pago. Confirma el pago sola y muestra la entrada con su QR y el comprobante (guardar como imagen, agendar, compartir, cómo llegar). |
| `/entradas/[bar]/muestra` | quien tenga el link | Una entrada de muestra para ver y filmar la animación sin pagar. No toca la base. Muestra la función entera: el sello, el QR que se genera y el comprobante que se imprime, con la página bajando sola (`ticket-show.ts`). `?video=1` saca los botones y sigue solo hasta cortar el talón; `?ver=puerta` muestra lo que ve quien recibe; `?pelicula=`, `?nombre=` y `?personas=` la ajustan. |
| `/e/[código]` | cualquiera | Adonde lleva el QR si lo abre la cámara del teléfono: quien recibe en ese bar va a la puerta; cualquier otra persona, a la entrada. |
| `/[bar]/salon/puerta` | `owner`, `cashier`, `waiter`, `host` | La puerta: escanear las entradas y dejar pasar. El escáner de «Sumar puntos» también las reconoce. |
| `/api/webhooks/mercadopago?t=[tenant_id]` | Mercado Pago | Avisos de pago. |
| `/[bar]/entradas` | `owner` | Panel: la cartelera (link para mandar), la cuenta de Mercado Pago, las películas y la configuración. |
| `/[bar]/entradas/[id]` | `owner` | El editor de la página de una película. |
| `/[bar]/ventas-online?hasta=` | `owner`, `host` | Las compras, día por día, con «Confirmar transferencia». Devolver y anular, solo el dueño. |
| `/[bar]/ventas-online/funciones` | `owner`, `host` | Funciones y cupos: cada función que viene con su cupo y el interruptor de su venta online. |

Entra por **Marketing** en el sidebar (pestaña `Entradas`). Las ventas tienen su propia entrada, **Ventas online**, debajo de Calendario.

### Ventas online (06/11/2026)

Pedido de Nacho por audio: que Luz (la anfitriona) vea las ventas sin entrar a Marketing y confirme
las transferencias («Chicos, ¿les entró este pago?» → «Sí» → confirma), y que se puedan ver todos
los días, no solo los últimos. Antes la lista eran las últimas 60 compras: en HUB llegaba al 04/11.

- **Por día de compra**, en el reloj del bar (no el de la función: es lo que se cruza con la cuenta).
  Cada día es una tarjeta con lo cobrado y cuántas quedaron sin pagar (`lib/ticketing/sales-days.ts`).
- **Una semana por página** (`?hasta=AAAA-MM-DD`, la semana que termina ese día). «Ver días
  anteriores» salta a la semana de la venta anterior más nueva, así que nunca abre una página
  vacía. Una semana entra en una consulta (la API corta en 1.000 filas).
- **Quién puede qué** (permiso `online_sales`, ver `roles-y-permisos.md`): de fábrica, el dueño y la anfitriona ven todo y confirman
  transferencias; «Devolver» y «Anular» siguen siendo del dueño, igual que la cartelera, Mercado
  Pago y la configuración. Ella lee con su sesión (policy `ticket_orders_host_select`, migración
  `20261106190000`); el «¿hay alias?» se lee con service_role porque la configuración es del dueño
  y el alias igual es público. Los «Deshacer» de la puerta los ve solo el dueño (`audit_log`).

### «Por confirmar», el buscador y «Ya pagó» (30/11/2026)

Pedido de Nacho Badra (video del 27/11): en Ventas online se le juntaban compras «Sin pagar» con
«Confirmar transferencia» de gente que después pagó en otra compra («Agos Benavidez intentó
transferir y después se ve que pagó directamente […] no quiero que me salga más esto»). Pidió un
filtro con todas las que están por confirmar, un botón «Ya pagó» y un buscador por nombre. El 30/11,
en HUB, 50 de las 75 compras sin pagar de funciones por venir ya estaban resueltas por otro lado.

- **Se resuelven solas** (`lib/ticketing/sales-triage.ts`, `resolveOrder`, sin tocar la base): una
  compra sin pagar deja de pedir confirmación si el mismo WhatsApp
  1. pagó la MISMA función en otra compra, para al menos esas personas → «Pagó en otra compra»;
  2. ya tiene una reserva en pie para esa función (cargada a mano) → «Ya tiene reserva», con link;
  3. pagó OTRA fecha de la misma película dentro de las 48 h → «Compró otra fecha». Más tarde ya
     es otra salida y esa transferencia sí hay que mirarla.
  Si pagó para menos personas, no se resuelve (el resto puede transferir). Los datos los trae
  `loadTriageFacts` (compras pagas de esos WhatsApp y reservas de esas funciones); si no se pueden
  leer, nada se resuelve: mejor una de más en la lista que esconder una transferencia.
- **«Ya pagó» / «No pagó»** debajo de «Confirmar transferencia», para lo que el sistema no ve
  (pagó en efectivo, con otro número) y para las que nunca llegaron. Sin diálogo: no mueven plata ni
  tocan la reserva, solo la sacan de «Por confirmar», y el aviso trae «Deshacer» (la fila también).
  Se marca recién con el lugar vencido (mientras paga, Mercado Pago la puede aprobar). Columnas
  `ticket_orders.dismissed_reason` (`paid_elsewhere` | `not_paid`), `dismissed_at`, `dismissed_by`
  (migración `20261130141651_ticketing_orders_ya_pago`); la acción `markTicketOrder` (dueño y
  anfitriona, service_role después de validar el rol, `audit_log` `ticket_order.marked_*` y
  `ticket_order.mark_undone`). «Confirmar transferencia» no confirma una marcada: primero «Deshacer».
  Si Mercado Pago la aprueba igual, manda el pago y la marca no se mira.
- **«Todas | Por confirmar N»** (`?ver=por-confirmar`): las que faltan, de todos los días, agrupadas
  por día de compra con cuántas y cuánta plata. Abajo dice cuántas no están (resueltas o marcadas) y
  dónde verlas. El título de cada día dice «N por confirmar» (ya no «N sin pagar») y es un link al
  filtro.
- **Buscador** (`?q=`, por nombre o WhatsApp, en todos los días): el mismo criterio que Clientes
  (`parseCustomerQuery` + `namePattern`: «benavidez» encuentra «Benavídez»), hasta 100 compras. En
  la compu va en la misma fila de las pestañas; en el celular, debajo.
- **Tex** conoce el filtro y la búsqueda (`ventas.lista` con `tab: por-confirmar` y `q`), y su
  `ver_ventas_entradas` dice «Ya pagó» / «No pagó» en las marcadas.

### Frenar la venta de una fecha (26/11/2026)

Pedido de Nacho Badra (audio y video): la gente reservaba para fechas lejanas y la próxima quedaba
a medio llenar. «Tengo tres de Coraline, tengo que llenar la próxima, entonces freno las otras dos
[…] después le activo otra y así».

- **Dónde.** Ventas online › Funciones y cupos: cada función tiene su interruptor «Venta», al lado
  del cupo. Lo usan el dueño y la anfitriona (`setFunctionSales`, con su sesión: la policy
  `sev_staff_write` del calendario, la misma del cupo). Queda en `audit_log` como
  `scheduled_event.sales_paused` / `sales_resumed`.
- **Qué ve la gente: «Agotado»** (desde el 30/11/2026). Al principio la frenada decía «PRONTO»
  (sello dorado) y «Próximamente», pero Nacho lo probó y pidió «Agotado» directamente: «Pronto» daba
  la sensación de que la fecha estaba vacía y en breve se vendía, y la idea es que parezca que hay
  pocos lugares. Ahora una frenada es una agotada más en todos lados: el sello rojo, «Por fecha»,
  el filtro «Agotadas», «Se agotaron todas las fechas» y «Avisame si se libera un lugar». La
  traducción se hace en un solo lugar, al armar lo público (`publicFunctionView` en
  `lib/ticketing/availability.ts`, desde `toPublicFunctions`): a la página le llega `sold_out` con
  `left: 0`, así que ni lo que viaja al navegador dice que está frenada ni cuánto le queda. Por las
  dudas, los helpers públicos (`availabilityLabel`, `saleStatus`, `allSoldOut`, el filtro de la
  cartelera y el talón) también leen una frenada como agotada.
- **Para el bar sigue siendo «Frenada»**: Funciones y cupos (con «en la cartelera dice «Agotado»»),
  Entradas y Tex. Un «Avisame» de una fecha frenada llega al WhatsApp del bar como el de una llena:
  sirve de lista de interesados para cuando la prendan.
- **La base también la frena** (`scheduled_events.online_sales_paused`, migración
  `20261127004826_ticketing_sales_pause`): `ticketing_create_order` la rechaza con
  `ticketing_event_paused`, por si alguien tenía la página abierta; la entrada le dice lo mismo que
  a una agotada («Se acaban de agotar los lugares de esta fecha. Probá con otra.»), la marca agotada
  y pasa a la próxima. Una compra que ya se estaba pagando
  termina igual, y un pago rechazado con el lugar vencido no ofrece transferir para una fecha frenada
  (`orderHasRoom`).
- **Lo que no cambia.** Las reservas que se cargan a mano, el cupo y la cuenta de lugares. Una fecha
  sin lugar sigue diciendo «Agotado» esté frenada o no.
- **El estado** es `'paused'` en `FunctionState` (`lib/ticketing/availability.ts`), pero solo lo
  usan el panel y Tex: `isOpen` dice si se puede comprar y `saleStatus` cómo viene la venta de una
  película entera (`open`, `sold_out` o `none`; el `soon` de «Muy pronto, a la venta» se fue).

### «Avisar cuántos quedan» con número X configurable y botón de urgencia (30/11/2026)

Pedido de Nacho Badra (30/11): agregar en la tarjeta de la cartelera y en la página de la película un
botón de urgencia «¡Quedan X lugares! Reservá antes que se agoten!!» donde el número `X` sea
configurable por función desde **Ventas online › Funciones y cupos**, vaya restando a medida que se
venden entradas y, si se venden esos `X` lugares mientras todavía queda cupo real en el salón, siga
vendiendo hasta llenar el cupo real quedando en un mínimo fijo de 2 lugares:

- **«Avisar»** en Ventas online › Funciones y cupos abre un popover (igual que `Cupo`) donde el dueño
  o la anfitriona eligen cuántos lugares `X` quieren que muestre (o apagan el aviso con «Dejar de
  avisar»).
- Al guardar `X`, la base guarda `online_show_left = true` y `online_show_left_cap = ocupados + X`
  (migración `20261130221242_ticketing_show_left_cap`). Con cada nueva venta (`ocupados = taken + held`
  sube), `online_show_left_cap - ocupados` baja solo sin frenar la venta antes del cupo real del
  salón, manteniéndose en un piso mínimo de 2 lugares (`SHOW_LEFT_FLOOR`) hasta que el cupo real se
  llena.
- Cuando una función está en estado `'last'` (porque tiene «Avisar» prendido o porque entró en los
  últimos lugares reales), aparece el botón `¡Quedan X lugares! Reservá antes que se agoten!!` tanto
  en la tarjeta de la película en la cartelera (`FilmCard`) como debajo de las fechas en la página de
  la película (`FunctionPicker`), llevando directo a `#entrada`.

### Cuándo se cargó cada reserva (26/11/2026)

Pedido de Nacho Badra: saber cuántas reservas se sumaron desde que arrancó la pauta de Coraline. Tex
le había contestado que el sistema no lo guardaba. Sí lo guarda: cada reserva tiene `created_at`
desde siempre, sin que nadie lo cargue (la ficha lo muestra en «Recorrido › Se cargó»). Lo que faltaba
era que Tex lo leyera:

- `ver_carga_reservas` parte las reservas en pie de cada evento por el día en que se cargaron, en el
  reloj del bar: antes de un día de corte y de ese día en adelante, con personas, totales y cuántas
  entraron por la web. Busca por el nombre del evento, del formato o de la película (en HUB el
  formato se llama «Caroline») y puede quedarse con los próximos N.
- La ficha de una reserva (`ver_reserva`) dice `cargada_el` y las reservas de un evento
  (`ver_evento`), el día en que se cargó cada una.

### Sucursales (18/11/2026)

La película (`event_experiences`) y su formato son del bar; cada función (`scheduled_events.branch_id`)
es de una sucursal, y la compra copia la de su función (`ticket_orders.branch_id`, por disparador: la
compra pública nunca la manda). Ver `docs/features/sucursales.md` y `lib/ticketing/branches.ts`.

- **Panel.** Entradas, el editor de la película, Ventas online y Funciones y cupos muestran lo de la
  sucursal que se mira; en «Todas», cada función o compra lleva su etiqueta. El cupo es de cada sala:
  nunca se suma entre sucursales. Devolver, anular, confirmar una transferencia y cambiar un cupo
  verifican que sea de una sucursal que la persona ve (la anfitriona, las suyas; un dueño, todas).
  Mirando una sucursal, «Tu cartelera» da el link de esa (`?sucursal=`).
- **Puerta.** Es un lugar: la sucursal del equipo. El cartel cuenta las funciones de hoy de esa
  sucursal y una entrada de otra no pasa: «Esta entrada es para Shrek 2 de hoy a las 21:00 hs en
  Cerro». Lo compara la acción con la sucursal de la reserva, antes de llamar a `ticket_door_admit`
  (la base no la mira).
- **Cartelera.** Con funciones en más de una sucursal, cada talón dice dónde es y arriba se elige la
  sucursal (`?sucursal=cerro`, filtra lo ya cargado). La película arranca con la función de la
  sucursal pedida (la misma película puede ir la misma noche en las dos). La dirección de la portada,
  la entrada, el comprobante, «Cómo llegar» y el agendar es la de la sucursal de la función
  (`branches.address`), y la del bar (`ticketing_settings.venue_address`) si la sucursal no cargó
  una. De las sucursales, lo público solo ve nombre, nombre corto, dirección y color, por su `slug`.

---

### La cartelera la ordena el bar, y lo que se vende sin estar en ella (04/12/2026)

Reunión con Nacho Badra del 02/12/2026.

- **El orden.** «Que yo lo vaya moviendo a mi criterio, cuál sale más arriba y cuál no»: en Entradas las películas se
  arrastran de la manija, igual que en la Carta (`components/sortable/sortable.tsx`), y la flecha manda una derecho al
  primer lugar. El número de cada una es el lugar en el que la ve la gente: una apagada ocupa su lugar en la lista, no en la
  cartelera. Se guarda con la sesión del dueño (`ticketing_reorder_experiences`) y no cuenta como editarla: «la última que se
  tocó» es de donde una película nueva copia precios y condiciones.
- **«Otro evento».** Al agregar se elige «Una película» o «Otro evento» (`event_experiences.listed`). El segundo se vende con
  la misma venta online (seña, cupo, puerta, transferencias), pero con su link: no está en la cartelera, en «También en
  cartelera» ni en el abanico de afiches. Su historia la cuenta su página de marketing, así que el editor no le pide menú,
  fotos, video ni sinopsis. Se puede pasar de un tipo al otro («¿Dónde se vende?»).
- **La compra directa** (`/entradas/[bar]/[slug]/comprar`): solo la entrada, con «¿Qué día?» o «¿Qué noche?» según la hora. Es
  el link de los botones de las páginas (`?desde=<página>`, ver `paginas-html.md` › Vender) y sirve también para una película.
  La flecha vuelve a la página de la que vino, si es una página publicada de ese bar; la marca no lleva a la cartelera, para
  no sacar de la compra a quien está por pagar. El link sin `/comprar` de un evento que no está en la cartelera redirige acá.
- **«Sin fechas a la venta».** Mirando el Cerro decía eso de todas las películas, que tenían sus fechas en Alta Córdoba.
  Ahora el aviso (`components/branches/elsewhere-note.tsx`) dice qué sucursal se está mirando y cuántas fechas hay en las
  otras, y se cambia con un toque. Está en Entradas, en el editor y en Funciones y cupos vacío; cuenta solo las sucursales que
  esa persona ve.
- **Sin «Consultas».** «El que llega a la página no me interesa que después vaya al WhatsApp»: salieron el botón de arriba y
  «¿Dudas? Escribinos» del pie. Una película agotada ofrece «Ver las que tienen lugar» si hay alguna; si no, avisar por
  WhatsApp como antes. El número sigue donde hace falta: para el comprobante de una transferencia y si algo falla al pagar.
- **Los afiches se veían cortados.** El transformador de imágenes, pidiéndole solo el ancho, deja el alto original y recorta
  los costados: «RATATOUILLE» se leía «TATOUI». Ahora se pide `resize=contain` (`lib/images/supabase-loader.ts`, para toda la
  app). HUB había subido los afiches con un marco transparente para compensarlo: al subir una imagen vertical, ese marco se
  saca solo (`lib/images/trim.ts`).

### Descuento para quien vuelve (10/12/2026)

En Precios, «Descuento para quien vuelve» (`event_experiences.return_discount_cents`, vacío = no hay): cuánto menos por
persona paga quien ya vino a una función, en efectivo (HUB: $ 10.000, o sea $ 35.000 en vez de $ 45.000). La venta online
NO lo ofrece: aparece al cargar una reserva a mano de esa función, como segundo precio. Ver `docs/reservas.md` ›
«Precio del cine». En el salón lo cobra una promo «Sola, a quien ya vino» (`docs/features/promos.md`): su precio es aparte
del descuento de la película, así que si cambia uno hay que cambiar el otro.

### El píxel de Meta: cuánto cuesta cada compra (04/12/2026)

«Que entre, ponga comprar y efectivamente compre, y yo poder ver cuánto me cuesta la compra.» El dueño carga el número del
píxel en Marketing › Píxel (hasta el 11/12/2026, en Entradas) y, si quiere, el token de la API de conversiones
(`ticketing_settings.meta_*`; el token va cifrado, lo escribe y lo lee solo el servidor, y se prueba contra Meta antes de
guardarlo). HUB tiene el suyo desde el 11/12 (`1860087098360890`). Lo que mide se ve en la misma pantalla: `pixel.md`.

| Evento | Cuándo | Desde dónde |
|---|---|---|
| `PageView` | cada pantalla de `/entradas` y cada página de marketing que se mide | navegador |
| `ViewContent` | una película, una compra directa, una página que vende algo | navegador |
| `InitiateCheckout` | pasó a poner sus datos | navegador |
| `Purchase` | el pago se aprobó, también una transferencia confirmada a mano | navegador **y** servidor |

- La compra lleva el mismo id en los dos avisos y Meta cuenta una. Ese id sale del pedido (`purchaseEventId`) pero no es el
  pedido, que es la llave de la entrada: abre el nombre y el QR que vale en la puerta. Por lo mismo, en la pantalla de la
  entrada no se carga el programa de Meta, que manda siempre la dirección entera: la compra se avisa con una imagen, con la
  dirección de la película (`sendPurchase`), y al salir de ahí la dirección no viaja (`referrer`).
- El servidor la manda después de contestar (`after` en `settle.ts`) y lo que no sale lo reintenta la conciliación de cada 15 minutos
  (`retryMetaPurchases`, dos días). El navegador la manda una vez, solo desde donde se compró y hasta 40 horas después: Meta
  junta los dos avisos si llegan con menos de 48.
- El valor es el de la compra entera (precio por persona × personas), no la seña de ese día.
- Desde el 15/12/2026 la compra lleva lo mismo desde los dos lados (`ticketContent`): la película (`content_ids`, `content_name`),
  su serie (`content_category`), el valor y cuántas. La dirección es la de la película, sin parámetros (`pageOf`): con eso se arma
  en Meta una conversión por película («URL contiene /entradas/hub/coraline»). Una compra con el navegador solo (sin IP ni
  cookies) no se manda: Meta la da por inválida. Al conectar el token salen ya las de las últimas 48 horas. «Probar» manda una
  compra de prueba de una película a «Eventos de prueba». Todo en `pixel.md` › «Una conversión por película».
- A Meta le llega qué se compró, cuánto vale, la IP, el navegador y las dos cookies del propio píxel. Ni el nombre ni el
  teléfono. Esos datos se guardan en el pedido solo si el bar tiene píxel.
- El píxel va sin la configuración automática (no manda qué botones se tocan ni lo que dice la página). En Meta conviene dejar
  apagadas las coincidencias avanzadas automáticas: prendidas, el píxel lee el nombre y el teléfono de los formularios.
- No se cuenta a quien tiene sesión en el sistema (`viewerIsTeam`), ni lo que mira ni lo que compra: el equipo está en estas
  páginas todo el día. Para probar, una ventana de incógnito.
- Si Meta rechaza un aviso, la tarjeta dice por qué en castellano y hasta que se arregle cuenta el navegador.
- Cada pantalla manda su `PageView`: como las cuenta la cartelera (`disablePushState`), hace falta
  `fbq.allowDuplicatePageViews = true`; sin eso la librería de Meta tira todos menos el primero de la carga (medido el 11/12).
- Cada paso se cuenta también acá, en el mismo momento (`markStep`), para Marketing › Píxel: ver `pixel.md`.

### La pauta de cada fecha y el extra de quien reserva (04/12/2026)

Cómo lo contó Nacho Badra: si la película se llena sola, sin publicidad, no hay extra; si el 65 % o más compró directo, tampoco;
hay extra ($ 200 por persona gestionada) cuando se gastó en pauta y quien reserva llenó más de lo que se vendió solo.

- **Las condiciones son del bar** (Configuración › Comisiones › Función llena): que haya tenido pauta, que menos de N % haya
  comprado sola, y desde qué función valen (`commission_bonus_rules.online_*`). Sin fecha no valen, y el extra sigue siendo
  solo por llenarse.
- **La pauta** es un interruptor en Funciones y cupos (`scheduled_events.advertised`). La marca quien ve «Cómo nos fue»
  (`event_results`), nunca quien cobra el extra: lo controla la base (`tg_event_advertised_guard`). Cargar el gasto en «Cómo
  nos fue» la marca sola, y con gasto cargado no se puede decir que no hubo. Lo que alguien marcó con el botón no se pisa de
  costado: guardar otra cosa de la noche no lo toca, cargar el costo con gasto 0 vale como «no» solo si nadie había dicho nada,
  y deshacer «No tuvo pauta» vuelve a lo que decía antes (`scheduled_event_marketing.advertised_before`).
- **Una sola respuesta:** `private.event_extra` decide si corresponde y por qué; la usan la liquidación y las pantallas
  (`public.event_extras`). Se llena cuando quedan menos lugares que el mínimo por compra, y cuenta a quien no vino, porque la
  seña no se devuelve. «Compró sola» es lo que entró por la web y quedó a nombre de la venta online: si alguien del equipo la
  tomó como suya, es gestionada. Cambiar en Entradas a nombre de quién quedan las compras no toca las de antes
  (`ticketing_settings.past_online_manager_ids`): si no, todo lo que la gente compró sola pasaba a ser «gestionado».
- **Es de la función entera:** si cambia la respuesta (se marcó la pauta, entró una compra, se canceló o se mudó una reserva,
  alguien tomó como suya una venta de la web, cambió el cupo, el mínimo por compra o el monto, o se corrigió la película), cambia
  en todas las comisiones impagas de esa noche. Lo empareja la base con disparadores, entre por donde entre el cambio. Lo pagado no
  se toca. Un problema al emparejar no frena una compra: se avisa en el log.
- **Vale para todo lo que se vende online,** no solo el cine: un evento que se reservaba a mano y se empieza a vender con su link
  pasa a tener las condiciones desde ese momento, también en las comisiones sin pagar de sus fechas.
- **Los candados van siempre en el mismo orden** (la reserva, la función o las funciones, los renglones). Quien toca varias las toma
  todas antes de escribir (`private.lock_event_extras`); pagar comisiones también.
- **El cupo también cuenta:** «llena» es contra el cupo que la función tiene en ese momento, y lo cambia quien lleva Funciones y
  cupos, que puede ser quien cobra. Cada cambio queda en el historial (`scheduled_event.capacity_changed`, `scheduled_event.updated`).
- **En HUB valen desde las funciones del 01/12/2026:** con pauta y menos del 65 % de compra directa.
- **Lo ven las dos partes** igual, condición por condición: Mis números y el detalle del gestor
  (`components/commissions/extra-functions.tsx`), y una línea en cada función. La comisión estimada al cargar o editar una
  reserva usa los números de la base con esa reserva adentro (`extraWithReservation`, en paridad con `private.event_extra`).

## 1. El modelo

Cada **formato del calendario** (Shrek, Ratatouille, Pizza libre…) puede tener **una**
página de venta (`event_experiences`, 1:1 con `scheduled_event_templates`). Las fechas
que se venden son los `scheduled_events` de ese formato, desde hoy en adelante, sin
grupos privados y hasta la hora de inicio. Programar una fecha nueva en el Calendario
alcanza para que aparezca en la cartelera.

| Tabla | Qué guarda | Quién la escribe |
|---|---|---|
| `event_experiences` | textos, las tres imágenes (previsualización `card_image_url`, vertical de cine `poster_url`, portada `hero_url`), el video de YouTube (`video_url`), color, menú (`steps`), fotos (`gallery`: `scene` = de la película, `venue` = reales del bar), precio y seña **por persona**, mínimo y máximo por compra, la aclaración del precio (`price_note`), condiciones | el dueño (RLS owner) |
| `ticketing_settings` | la cuenta de Mercado Pago **cifrada**, el gestor de las reservas online, minutos que se guarda el lugar, textos de la cartelera, dirección, WhatsApp de consultas | el dueño (GRANT por columna) y el server para la cuenta de MP |
| `ticket_orders` | cada intento de compra, con la foto de lo comprado (película, fecha, precio) | solo el server (service_role) |

Las tres tablas tienen GRANT **explícito** a `service_role` (además de `authenticated`):
desde el 30/10/2026 Supabase deja de darlos solos en los proyectos existentes. La
configuración se guarda con update + insert (no upsert): el GRANT de UPDATE por columna
no incluye `tenant_id` y PostgREST lo pondría en el `SET` del upsert (42501).

Migraciones: `20261026120000_reservation_origin_web`, `20261026120100_ticketing_tables`,
`20261026120200_ticketing_functions`, `20261027150000_ticketing_min_party_price_note`,
`20261027190000_ticketing_cash_price`, `20261101170000_ticketing_single_price`,
`20261102170000_ticketing_card_image_video`.

### La plata

Precio y seña son **por persona** (las reservas de cine de noviembre de 2026 tenían
`deposit_cents = 5000 × personas`). `price_cents` es el precio; `cash_price_cents`, un
precio en efectivo opcional (más bajo) que hace que el resto se pague **solo en efectivo**.
Con seña, hoy se paga `seña × personas` y el día de la función `(precio en efectivo −
seña) × personas` (sin precio en efectivo, `precio − seña`). El panel pide pesos; la base
guarda centavos.

**Desde el 01/11/2026 (pedido de los socios del 30/10), en HUB: un solo precio y solo
seña.** $45.000 por persona con cualquier medio de pago, seña de $20.000 por persona y el
resto ($25.000) el día del evento en el local, como quiera pagarlo. Para dos: hoy $40.000
y $50.000 el día del evento. `cash_price_cents` quedó vacío y `allow_full_payment` en
`false`: la entrada no ofrece pagar todo, muestra una tarjeta «Precio por persona» con la
aclaración del precio («Incluye todos los pasos de la película») y lo que se paga hoy y
después. `ticketing_create_order` rechaza el pago total donde está apagado y la columna
`allow_full_payment` exige seña (si no, la película no se podría comprar).

Hasta el 31/10: $35.000 con Mercado Pago o $30.000 en efectivo (seña de $5.000 y $25.000
en efectivo en el bar). Ese esquema sigue andando para cualquier película con precio en
efectivo cargado.

**Si el resto es en efectivo, lo dice la foto del pedido** (`ticket_orders.balance_cash_only`,
true cuando la película tenía precio en efectivo al comprar). Lo leen «Mi entrada» («En el
bar: $X en efectivo» o «El día del evento: $X, en el local») y el comentario de la reserva
para el staff («Resta cobrar $X en efectivo.» o «Resta cobrar $X.»): con un solo precio, el
staff no tiene que rechazar una tarjeta.

**Las condiciones** (`terms`, por película, editables en el panel → Condiciones) se leen
antes de pagar: en el celular, justo antes del botón; en la compu, arriba de los datos del
paso 2 (en el pie tapaban el campo del WhatsApp). En HUB dicen que las señas no tienen
devolución y qué se puede hacer si no se puede ir. Una película nueva copia precios, formas
de pago, aclaración y condiciones de la última cargada.

Con seña, la foto del pedido guarda el precio en efectivo como `full_price_cents`: así el
saldo `(full_price_cents − unit_price_cents) × personas` sale bien en el comentario de la
reserva que lee el staff y en «Mi entrada».

Con precio en efectivo, las dos formas de pago se presentan por **cómo se paga el resto**
(pedido de los socios, 27/10/2026): «¿Pagás en efectivo?» → hoy solo la seña y el resto en
efectivo en el bar; «¿Pagás con Mercado Pago?» → todo junto ahora. Con un solo precio y
pago total permitido: «Reservá con seña» o «Pagá todo ahora».

Nunca se promete «no pagás nada más», y tampoco se habla de las bebidas (pedido del
27/10). La **aclaración del precio** (`price_note`, por película, editable en el panel) va
junto al total, o en la tarjeta del precio cuando se reserva solo con seña, y en «Mi
entrada». En HUB: «Incluye todos los pasos de la película».

**Mínimo por compra** (`min_party_size`, por película, 2 en Cine y degustación): la entrada
arranca en el mínimo y no deja bajar; `startCheckout` lo explica («Se reserva desde 2
personas») y `ticketing_create_order` lo vuelve a controlar. Una función con menos lugares
que el mínimo figura «Agotado» para la venta online. Una película nueva copia mínimo,
máximo y aclaración de la última cargada. La compra ya no ofrece «avisame por WhatsApp
cuando haya nuevas películas» (los socios no contactan por ahí); la columna
`marketing_opt_in` queda en `false`.

La reserva que se crea lleva `deposit_cents` = lo que se pagó online (seña o total),
`origin = 'web'`, `zone = 'event_floating'`, y un comentario destacado que dice qué se
pagó y cuánto resta cobrar, para que lo vea el staff en el operativo.

### Las imágenes y el video

Pedido de Nacho Badra (02/11/2026): tres imágenes, cada una con su medida exacta, para que
la diseñadora las arme a medida.

| Imagen | Dónde se ve | Medida |
| --- | --- | --- |
| **Previsualización** (`card_image_url`) | Afuera de la película: la cartelera, «Por fecha», el abanico de arriba y «También en cartelera». Vacía: la vertical de cine (`previewImage`). | 1000 × 1500 px (2:3) |
| **Vertical de cine** (`poster_url`) | Adentro de la película, al lado del título; también «Mi entrada». | 1000 × 1500 px (2:3) |
| **Portada** (`hero_url`) | De fondo, arriba de la página de la película (y la imagen al compartir el link). | 1920 × 1080 px (16:9) |

Todas se muestran recortadas a su marco (`object-cover`): una imagen de otra proporción se
corta. El panel dice cuánto mide cada una y avisa si no es la proporción pedida («se recorta
como ves arriba») o si es chica («se va a ver borrosa»).

**El video** (`video_url`): un link de YouTube (Short o video) como sale de «Compartir»;
`lib/ticketing/video.ts` saca el id (shorts, watch, youtu.be, embed, live) y el panel no
deja guardar otro tipo de link. En la página va la sección «Mirá cómo es», después de las
fechas y antes del menú, con el video en un celular, y un botón «Mirá cómo es» en la portada.
Hasta que la persona toca play se muestra solo la miniatura de YouTube: el reproductor
(`youtube-nocookie.com`, sin cookies de seguimiento) se carga recién ahí.

### Los filtros de la cartelera

Pedido de los socios (27/10/2026): que quien quiere ver qué queda no tenga que mirar todas
las agotadas. Tres filtros (`lib/ticketing/catalog.ts`, puros y testeados):

- **Disponibilidad**: disponibles o agotadas. Con «Disponibles» desaparece toda película sin
  lugar, y al tocar una fecha la página de la película también esconde las agotadas
  (`?ver=disponibles`, con «Ver todas» para volver).
- **Mes**: los meses que tienen funciones («Octubre», «Noviembre»; con el año si cruza).
- **Película**: las publicadas, en el orden de la cartelera.

Viven en la URL (`replaceState`, sin sumar pasos al Atrás): el bar puede mandar el link ya
filtrado, p. ej. `/entradas/hub?ver=disponibles`. Un filtro que no está entre las opciones
(un mes que ya pasó, una película despublicada) se ignora.

### Los lugares (el «Agotado»)

Una sola cuenta en la base (`ticketing_event_seats`), la misma para la cartelera y para
la compra:

```
ocupados  = Σ coalesce(actual_guests, estimated_guests) de las reservas activas de la función
guardados = Σ party_size de los pedidos pending/rejected con el lugar todavía guardado
quedan    = cupo − ocupados − guardados
```

«Últimos N» aparece desde el 20 % del cupo (techo 10); con «Avisar» prendido, desde antes, como
«Quedan N» (ver «Avisar cuántos quedan»). Una fecha con la venta frenada no
se vende aunque tenga lugar (ver «Frenar la venta de una fecha»). La compra
(`ticketing_create_order`) bloquea la fila del evento (`FOR NO KEY UPDATE`): dos
personas pidiendo los últimos lugares a la vez no pueden pasar las dos. Las reservas
que carga el bar a mano siguen sin bloqueo (como siempre: avisa, no bloquea).

Un rechazo de tarjeta **mantiene** el lugar mientras dura el tiempo: la persona puede
reintentar con otra tarjeta en el mismo Checkout.

Para que nadie vacíe la cartelera con pedidos sin pagar: si el mismo WhatsApp vuelve a
empezar en la misma función, su pedido anterior suelta los lugares; y hay un techo de
lugares guardados a la vez por bar: 3 pedidos por WhatsApp y 4 por IP (holgado para las
IP compartidas de celular). Además, rate limit de 8 intentos cada 10 minutos por IP.

---

## 2. El pago

1. «Pagar» → `startCheckout` (server action pública, rate limit por IP): crea el pedido
   con el lugar guardado y una preferencia de Checkout Pro con `external_reference =
   id del pedido`, la misma fecha de vencimiento que el lugar, `binary_mode` (aprobado
   o rechazado al instante) y **sin efectivo** (Rapipago/Pago Fácil se acreditan días
   después). El navegador va a Mercado Pago (o a su app).
2. El pago se aplica por **tres caminos**, todos a la misma función
   (`ticketing_settle_order`), que bloquea el pedido y crea la reserva una sola vez:
   - el **webhook** (`notification_url` de cada preferencia, con el bar en `?t=`);
   - la **vuelta del cliente** a su entrada (trae `?payment_id=`): no espera al webhook;
   - la entrada **pregunta sola** cada pocos segundos (busca los pagos del pedido en MP).
   - y una **conciliación cada 15 minutos** (tarea `reconcile_ticket_orders` del
     dispatcher, `lib/ticketing/reconcile.ts`) para los pedidos cuyo lugar venció hace
     menos de 90 minutos: atrapa lo que el webhook no aplicó si la persona además no
     volvió a su entrada.
3. Nunca se usa lo que trae el aviso: siempre se le pide el pago a la API de Mercado
   Pago con el token del bar.
4. La entrada no da por perdido un pedido «vencido» mientras pueda estar entrando un
   pago: si vuelve con `?payment_id=` primero confirma, y sigue preguntando 5 minutos
   después del vencimiento (3DS lento, la app de Mercado Pago).
5. Desconectar Mercado Pago no se puede con compras en curso, y el webhook contesta
   503 si el bar no tiene cuenta conectada (Mercado Pago reintenta).

**Devolver desde el panel** (Ventas online → «Devolver», solo en compras pagadas): pide
la devolución total a Mercado Pago (`POST /v1/payments/{id}/refunds`, clave de
idempotencia nueva en cada intento), la aplica por el mismo camino que el webhook
(compra «Devuelto», seña de la reserva en 0) y cancela la reserva si la persona todavía
no llegó (`pending`). Si ya llegó, la reserva queda. Mercado Pago pide **saldo
disponible** en la cuenta por el monto: la plata «a liquidar» no cuenta, y en ese caso
el panel avisa y no toca nada.

Casos que quedan marcados para que los mire una persona (`ticket_orders.attention`,
se ven en el panel): `overbooked` (pagó cuando ya no quedaba lugar: la reserva se crea
igual), `event_missing` (borraron la fecha: no hay reserva, hay que cargarla a mano),
`amount_mismatch`, `duplicate_payment`. Una devolución o contracargo pasa el pedido a
`refunded`, pone la seña de la reserva en 0 y lo anota en el comentario (la reserva
queda: decide el bar).

### El WhatsApp de quien compra (17/11/2026)

El campo va en **formato nacional**: sin un «+54» adentro, con el ejemplo
«351 555 1234» a la vista y la bandera al costado. Se escribe como cada uno lo sabe
(con o sin 0, con o sin 15) y, apenas se lee bien, abajo dice «Te vamos a escribir al
+54 9 351 555 1234» con un tilde que se dibuja. Si falta un número, lo dice al salir
del campo («van 10 números con la característica»), y al pagar se controla antes de ir
al server (`canonicalPhone` + `phoneProblem` de `lib/phone.ts`).

Por qué: el campo traía el «+54» como texto y había quien lo borraba y escribía su
número como siempre. «0351…» quedaba «+0351…» (ningún país: la base lo rechazaba) y
«351…» quedaba «+351…» (Portugal). Ambar no pudo comprar El Grinch del 13/12 con 44
lugares libres, y la página le decía que la función «ya no estaba a la venta».

- **`normalizePhone`** entiende el 0, el 15, el 9 y el 54 repetido en cualquier
  combinación, el «00» del exterior y las marcas invisibles de un número copiado. Si
  algo vino con «+» y otro código pero los dígitos son un número argentino («+351 555
  1234», «+9 351…», «+3834…»), se guarda como argentino: el bar vende en Argentina. Si
  no, tiene que tener el largo de un número de su país. Lo que sale siempre cumple la
  regla de la base (`^\+[1-9]\d{7,14}$`).
- **Errores de la compra** (`lib/ticketing/checkout-errors.ts`): «Esta función ya no
  está a la venta» solo cuando es cierto (`ticketing_event_unavailable` /
  `ticketing_experience_unavailable`). El teléfono o el nombre que la base rechace se
  dicen en su campo. Un error que no conocemos es nuestro: «No pudimos guardar tu
  lugar…» con **«Reservar por WhatsApp»** (película, fecha, hora, personas y nombre
  ya escritos, `checkoutHelpMessage`), y queda en los logs sin datos personales
  (`[ticketing.checkout]`).
- Lo guardado en el celular de una compra anterior se normaliza al leerlo: las compras
  viejas habían guardado «+351…».
- El club de la carta, el registro del QR de mesa y el formulario de reservas del panel
  siguen con el «+54» adentro (mandan el texto del campo, no el número armado), pero
  ya no se puede borrar (`countryCallingCodeEditable={false}`) y no está la opción
  «Internacional».

### La firma del webhook

Igual que el SDK oficial (`mercadopago@3.6.1`): `HMAC-SHA256(clave, "id:<data.id>;request-id:<x-request-id>;ts:<ts>;")`.
Con la clave secreta cargada la firma es **obligatoria** (sin header o distinta → 401).
Sin clave se acepta igual, porque la API es la que manda. La `notification_url` lleva
`source_news=webhooks` para que lleguen solo avisos en formato Webhooks (firmados).

---

## 3. Conectar Mercado Pago (lo hace el dueño, una vez)

En el panel → Entradas → Mercado Pago hay una guía paso a paso. En resumen:

1. Entrar a [Mercado Pago Developers](https://www.mercadopago.com.ar/developers) con la
   cuenta del bar → **Tus integraciones** → **Crear aplicación** (pagos online, Checkout Pro).
2. **Credenciales de producción** → copiar el **Access Token** (`APP_USR-…`). Puede pedir
   activar las credenciales (rubro y sitio web).
3. Opcional pero recomendado: **Webhooks** → URL de producción
   `https://<dominio>/api/webhooks/mercadopago?t=<tenant_id>` (el panel la muestra con
   copiar), evento **Pagos**, guardar y copiar la **clave secreta**.
4. Pegar el token (y la clave) en el panel. Se valida contra Mercado Pago y se guarda
   cifrado; el token no se vuelve a mostrar nunca.

Las reservas online quedan a nombre del gestor **«Venta online»**, que no cobra
comisión (decisión de los dueños del 26/10/2026). Se puede cambiar en la configuración.

---

## 4. Diseño

La página es una noche de cine: sala a oscuras (las fotos reales de HUB son de sala con
luz roja), haz del proyector, grano de película, la cinta de marquesina, talones de
papel con troquel y el sello «Agotado». La película se cuenta en actos y el menú es una
tira de película que se enciende paso a paso al hacer scroll. La compra es un ticket de
papel en dos caras (armar la entrada / a nombre de quién) con el total que rueda.

- Estilos en `app/entradas/entradas.css`, scoped a `.ent` y dentro de
  `@layer components` (las utilidades de Tailwind le ganan cuando se combinan).
- Solo se anima `transform`/`opacity` (y `filter` en entradas cortas); todo lo que se
  mueve solo se apaga con `prefers-reduced-motion`.
- Mobile primero. En la compu la entrada acompaña la lectura en una columna fija
  (`.ent-ticket-col`), **solo si la ventana mide 768 px de alto o más**. Una notebook de
  1440×900 tiene unos 790 px de ventana y ahí entra entera. En una más baja, la entrada
  sigue el scroll de la página y aparece la barra de «Reservar» abajo a la derecha, como
  en el celular.
- En la compu, «Señá ahora / Pagá todo» va debajo de la perforación, de a dos en un
  renglón y al lado del total. Arriba, en el cuerpo con scroll propio, quedaba escondido.
  En el celular las dos tarjetas van en el cuerpo, con la explicación de cada opción.

---

## 5. La entrada con QR y la puerta

Pedido del 03/11/2026: los clientes piden un comprobante al pagar la seña. Al pagar,
la boletería da **dos papeles**: la entrada, para la puerta, y el comprobante, para
quedarse tranquilo. En la puerta se corta el talón, como en el cine.

**Qué ve el cliente** (`mi-entrada/_components/`)

- `ticket-stub.tsx`: el talón con el QR, el número y una roseta de seguridad que sale
  del id del pedido (`guillocheFor`): no hay dos iguales.
- `receipt.tsx`: el comprobante, en papel térmico. Cuánto, cuándo, a nombre de quién
  (primer nombre e inicial), operación de Mercado Pago, cuánto falta y las condiciones.
  Lleva «Documento no válido como factura». Las condiciones son una foto de la compra
  (`ticket_orders.terms`): las compras anteriores al 01/11/2026 no las muestran.
- `paid-stamp.tsx`: el sello de la boletería.
- `lights-off.tsx`: «se apagan las luces», el QR a pantalla completa. No deja que la
  pantalla se apague (`wakeLock`). La noche de la función aparece un botón fijo.
- `lib/ticketing/ticket-image.ts`: la imagen que se guarda. Es un canvas dibujado a mano
  con los mismos trazos: pasar el DOM a imagen falla en Safari con máscaras y SVG. Se
  prepara antes del toque porque Safari no deja compartir un archivo si hay que esperar.

**El teléfono de quien compra** va en `payer.phone` de la preferencia (`mercadoPagoPhone`): es lo único que se le manda además del nombre, para ayudar a su antifraude. Si Mercado Pago responde 400 a una preferencia con teléfono, se vuelve a crear sin él: el pago no depende de ese dato. Casi todos los rechazos son `rejected_high_risk`. La guía de datos por rubro de Mercado Pago también pide `category_descriptor.event_date` en el ítem: todavía no se manda.

**Si Mercado Pago rechaza el pago** (`transfer-slip.tsx`, `RejectedTicket`): la entrada muestra primero cómo transferir, con el alias para copiar, a nombre de quién y cuánto. Se configura en Entradas › Configuración (`transfer_alias`, `transfer_holder`; lo cambia solo el dueño y queda en `audit_log`). Con «WhatsApp para consultas» cargado aparece «Ya transferí: mandar comprobante», con el mensaje armado; sin número, avisa que el bar confirma por WhatsApp al que dejó al comprar. **La transferencia no se detecta sola:** alguien del bar mira la cuenta y toca «Confirmar transferencia» en Ventas online (dueños y, desde el 06/11/2026, la anfitriona; queda en `audit_log` quién fue). La compra se aprueba por `ticketing_settle_order`, el mismo camino que un pago de Mercado Pago, con `mp_payment_type = 'manual_transfer'` (`lib/ticketing/transfer.ts`): se crea la reserva y la entrada pasa a tener el QR y el comprobante, que dice «Transferencia». Si el lugar ya se había liberado y no queda cupo, la reserva se carga igual y queda marcada «Sobrecupo». «Anular» la deshace si se confirmó por error: la entrada deja de valer y se cancela la reserva; la plata la devuelve el bar desde su cuenta. Antes de pagar, la entrada avisa que si Mercado Pago rechaza hay que volver a la página (`last-order.ts` recuerda la compra en ese celular y ofrece el link). Se ve sin pagar en `/entradas/[bar]/muestra?ver=rechazado` (y pasada la hora, en `?ver=rechazado-vencido`).

**La hora del lugar guardado con la cuenta a la vista (06/11/2026).** Con cuenta cargada, la línea del rechazo es el plazo para transferir: «Transferí antes de las 19:23 y el lugar es tuyo» (sin cuenta sigue «Te guardamos el lugar hasta las…», para reintentar). Pasada esa hora la entrada ya no cambia a «Se venció el tiempo para pagar» mientras la función tenga lugar para todo el grupo (`orderHasRoom` en `lib/ticketing/queries.ts`: la misma cuenta que la cartelera, y ante la duda, no): sigue la cuenta con «Si ya transferiste, no hagas nada. Si no, todavía hay lugar» (con WhatsApp, «mandanos el comprobante») y desaparece «Reintentar con Mercado Pago», porque su link vence con el lugar. Lo calculan la página y el polling (`roomLeft` en `PublicOrder` y en `refreshOrder`), así que el cambio de las 19:23 no le saca la cuenta a quien la está mirando. Sin lugar, función pasada o sin cuenta, queda la pantalla de vencido; si el pago fue rechazado y la función no pasó, suma «Si ya transferiste, no hagas nada: cuando nos llegue, te confirmamos» (con WhatsApp, el botón del comprobante). Solo para pagos rechazados: el que cerró Mercado Pago sin pagar ve el vencido de siempre.

**Comprobante obligatorio y el número de reservas (11/11/2026).** Pedido de los socios: «muchos ponen transferir y no mandan nada y no sabemos si es real o no». HUB cargó su número de reservas en «WhatsApp para consultas» (por soporte, auditado), así que la cuenta para transferir muestra el botón del comprobante y, arriba, un sello «Comprobante obligatorio» con el texto que pidieron: «Si transferís, tenés que mandar el comprobante sí o sí a nuestro número de reservas: +54 9 … Si no, la reserva no se efectuará». El número va escrito y no solo en el botón, para quien transfiere desde otro lado. La línea del plazo suma el comprobante: «Transferí antes de las 19:23 y mandanos el comprobante: el lugar es tuyo». Sin número cargado no se exige nada, porque no habría a dónde mandarlo. El mismo número aparece en la entrada, en los errores de pago y en una película agotada cuando no queda otra para comprar. Arriba y abajo de la cartelera ya no: se sacó el 04/12/2026 (§ «La cartelera la ordena el bar»).

**El cupo de cada función (11/11/2026).** Los socios: el cine lleva 54, no 50, «a veces vamos a ir a 100» y lo tiene que poder cambiar Luz. Se cargó 54 en los formatos de las películas de HUB (`default_capacity`, lo que usan el calendario y la importación del Excel) y en las funciones que venían (por soporte, auditado). Ventas online tiene una pestaña «Funciones y cupos» (`/ventas-online/funciones`, dueño y anfitriona): las funciones que vienen, mes por mes, con lo reservado, lo que se está pagando y lo que queda; el cupo se toca y se cambia (menos y más, o se escribe). `setFunctionCapacity` guarda con la sesión de quien toca (la RLS del calendario, `sev_staff_write`), nunca por debajo de lo reservado y solo en funciones de la cartelera que no empezaron, y deja `scheduled_event.capacity_changed` en `audit_log`. La cartelera lee el cupo cada vez que se muestra, así que se actualiza sola. En Entradas, cada película tiene «Cupos», que abre la pestaña filtrada por esa película (`?pelicula=`). En el calendario la cena es 120 menos el cupo del evento: subir una función a 100 deja 20 lugares de cena normal ese día.

**La función** (`ticket-show.ts`, `data-act` en `.ent-counter`): por actos y con cámara, para que nada pase fuera de la pantalla. Sello de goma que golpea, QR renglón por renglón, comprobante que se imprime mientras la página baja y, al final, las acciones. Si la persona toca la pantalla, la cámara se queda quieta y los actos siguen; con «reducir movimiento» no hay función. Por ahora solo la usa la muestra (prop `show` de `ApprovedTicket`): la compra real sigue con la animación corta hasta que los dueños la aprueben.

**El QR** (`lib/ticketing/ticket-qr.ts`) lleva `/e/<id del pedido en base64url>`, 22
caracteres en vez de 36: menos módulos, puntos más grandes. Va con corrección Q.

> **Antes de cambiar el dibujo del QR, repetir la prueba de lectura.** Los ojos con
> agujeritos adentro seguían leyéndose en la cámara del iPhone (Vision), pero ZXing, que
> es lo que usa nuestro escáner en iPhone, dejaba de leerlos. Hay que probar con los dos,
> con la imagen nítida y con borrosa, inclinada, oscura y con reflejo. OpenCV no lee ojos
> redondeados, pero ningún celular lo usa.

**La llegada no se guarda aparte.** Es la de la reserva (`arrived`, `arrived_at`,
`actual_guests`): da igual si la marcaron con el QR o con el botón «Llegó», y el tablero,
la comisión y lo que ve el cliente coinciden. Un grupo que llega de a partes va sumando en
`actual_guests`.

> `actual_guests` baja el cupo calculado mientras falta parte del grupo: una entrada de 4
> con 2 adentro cuenta 2. La venta online corta a la hora de la función, así que la ventana
> en la que eso podría liberar un lugar es chica. Se aceptó a propósito.

**Las funciones** (migración `20261103190000_ticketing_door.sql`): `ticket_orders` solo lo
lee el dueño y en la puerta hay mozos, cajeros y anfitriona, así que van por `SECURITY
DEFINER` con el rol chequeado adentro (`private.ticket_door_authorize`):

| Función | Qué hace |
|---|---|
| `ticket_door_lookup` | Mira una entrada, por id o por el número impreso. No toca nada. Otro bar: `null`. |
| `ticket_door_admit` | Deja pasar a N. Vuelve a validar todo con la fila bloqueada, y compara cuántos había adentro cuando quien recibe miró la pantalla (`p_expected_inside`): dos celulares no cuentan dos veces a los mismos, y un reintento sin señal tampoco. |
| `ticket_door_undo` | Deshace el último «Dejar pasar». |
| `ticket_door_today` | Las funciones de hoy y cuántos entraron: el cartel arriba de la cámara. |

**Deshacer** (decisión del 03/11/2026, por el toque de más: «Dejar pasar a 4» cuando
llegaron 2). Borrar una llegada permite esconder plata o hacer pasar a alguien con la
entrada de otro, así que lleva cuatro candados, todos en la base: como máximo 30 segundos,
solo quien dejó pasar, una vez por entrada, y queda en `audit_log` (las funciones lo
escriben en la misma transacción). Los dueños lo ven en Ventas online: «Deshizo Luz ·
21:05». Pasado eso, se corrige en Reservas, que desde el mismo cambio también guarda quién
hizo cada cosa.

**El veredicto** (`lib/ticketing/door.ts`, puro): `admit`, `used`, `other_day`, `not_paid`,
`refunded`, `cancelled` o `no_reservation`. La pantalla (`components/door/`) dice una sola
cosa y grande: verde pasan, óxido no, dorado es otro día o hay que preguntar. Escanear no
marca nada; dejar pasar es un toque, para ver antes cuánto falta cobrar.

**Quién la ve:** la pestaña «Puerta» del salón sale con el flag `ticket_door` (por defecto
apagado, se prende por bar desde `/admin`: el trigger `guard_feature_flags_write` solo deja a
un superadmin). La página en sí solo pide el rol, así que un QR abierto con la
cámara funciona igual. El panel «Ventas online» muestra quién entró y tiene **Mandar
entrada**: abre el WhatsApp de quien pagó con el link escrito, para los que pagaron antes
del QR o perdieron el link.

## 6. Probar

- Unit: `tests/lib/ticketing-*.test.ts`, `tests/lib/mercadopago-*.test.ts`,
  `tests/lib/entradas-panel-*.test.ts`, `tests/lib/ventas-online-*.test.ts*`.
- Funciones SQL: ensayo con rollback (compra, aprobado, aprobado repetido, segundo pago
  aprobado, rechazo con lugar guardado, devolución, GRANTs) — ver la sesión del 26/10.
- Smoke manual con credenciales de **prueba** de Mercado Pago (usuarios de prueba
  comprador/vendedor): conectar → publicar una película con una fecha futura → comprar
  con tarjeta de prueba aprobada → ver la reserva en Reservas/Calendario/Operativo →
  comprar con tarjeta rechazada → reintentar → dejar vencer un pedido.

Pendientes y mejoras: ver `BACKLOG.md` → «Entradas online».
