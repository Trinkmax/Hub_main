# Promos

> Pedido de Nacho (03/12/2026): «Lomito + fernet libre, 27.000 pesos en efectivo y QR», que la carguen los mozos y los
> encargados; «que haya una sección para los socios de crear promos, para que se pueda jugar con promos, precios y medios de
> pago», el dos por uno y demás. Y: «si piden dos hamburguesas distintas, el precio que pagan es el de la más alta; todo eso
> también debe poder configurarse».

Hasta el 02/12 una promo era un descuento que alguien ponía a mano al cobrar (`pos.md` › Descuento a productos y a grupos):
el mozo tenía que acordarse, y la cuenta no sabía con qué medio valía.

## Dónde

**Carta › Promos** (`/[bar]/menu/promos`), con el permiso `promos` (de fábrica, solo los dueños; se lo puede dar a otro rol en
Configuración › Equipo › Roles). Necesita el punto de venta (`pos`).

- Cada promo es un **vale**: cuánto, qué hace, con qué se paga, cuándo corre y cómo viene en 30 días (mesas, lo vendido,
  cuántos fernets por promo, lo que se dejó de cobrar). Se prende y se apaga de un toque, y vale en el momento: la comanda
  abierta de cada mozo se entera sola.
- **El armador** pregunta en el orden en que un dueño la cuenta: qué trae o en qué va, a cuánto, qué se paga si piden
  distintas, con qué se paga, cuándo corre, en qué sucursal y quién la ve. Al lado, **cómo la ve el mozo** y **cómo queda una
  cuenta** con productos de la carta y con cada medio («Otro ejemplo» prueba con otros). El nombre se propone solo.
- El orden de la lista importa solo si dos rebajas van a lo mismo: gana la de arriba, y la otra lo dice.

## Las cuatro clases

| | Ejemplo | Cómo entra en la mesa |
|---|---|---|
| **Varias cosas a un precio** (`combo`) | Lomito + fernet libre a $ 27.000 | La carga quien atiende, como un producto |
| **2x1, 3x2, la segunda al 50 %** (`nxm`) | 2x1 en hamburguesas | Se aplica sola, o desde Promociones |
| **Un porcentaje menos** (`percent`) | 20 % pagando en efectivo | Se aplica sola, o desde Promociones |
| **Un precio especial** (`price`) | Happy hour: tragos a $ 5.000 de 19 a 21 | Se aplica sola, o desde Promociones |

- **Combo.** Cada parte es un renglón de verdad: el lomito sale a la plancha y el fernet a la barra, y las ventas por producto
  dicen la verdad (el precio se reparte según lo que vale cada cosa en la carta). Una parte puede ser **libre**: después de la
  primera, cada vuelta se sirve con un toque, sin cargo y contada; con límite por promo, si se quiere. Lo libre sigue valiendo
  para esa mesa aunque la promo ya no corra.
- **En la comanda se cargan todas las unidades.** El 2x1 se aplica solo en la cuenta, pero la cocina hace lo que dice el
  pedido. La primera noche (03/12/2026) los mozos tocaban una vez la hamburguesa con el cartelito «2x1» creyendo que cargaban
  las dos: una mesa de seis pidió tres promos y la plancha recibió tres. Desde entonces, al cargar una que deja el 2x1 incompleto
  se abre «Falta 1 para el 2x1»: dos iguales, completarlo con otra, o dejarlo así, siempre con el número que va a leer la
  cocina. Si se cierra sin contestar, se vuelve a preguntar al enviar. `lib/promos/pairs.ts`, `components/pos/order/pair-sheet.tsx`.
  - Solo en las que regalan una (2x1, 3x2). En «la segunda al 50 %» la segunda se paga: pedir una sola está bien.
  - En cocina va el número de unidades, sin «2x1» adelante: «2x1» al lado de un 2 se puede leer como cuatro.
- **Si piden distintas** en un 2x1 (`pays`): se paga la más cara (así viene), la más barata, o vale solo con iguales.
- **Tiene que venir con algo** (`needs`): «la Coca de litro y cuarto a $ 7.000, una por cada 2 hamburguesas».
- **A qué va** (`scope`): toda la carta, grupos enteros (lo nuevo que se cargue ahí entra solo), productos sueltos, menos los
  que se saquen.
- **Cuándo**: días, horas y fechas. Los días son de servicio: la noche llega hasta las 5. Un combo se puede cargar hasta media
  hora después de que termina (lo que pidieron antes vale, aunque la tanda salga después o el celular se haya quedado sin señal).
- **Quién**: los clientes la ven en la carta del QR solo si se marca; un combo lo cargan todos los que atienden, o solo quien
  tiene la caja.

## Los eventos, que se cobran por persona (04/12/2026)

Pedido de Nacho: que «E-Pizza libre», «E-Ramen» o «E-Noche Astral» estén en el sistema, con un precio en efectivo y otro con
los demás medios. Un evento no es un plato: se cobra por persona y lo que comen no se comanda.

- Son productos de un rubro **«Solo para cobrar»** (`menu_categories.pos_only`, migración `rubro_solo_para_cobrar`): se carga como
  cualquier otro («E-Pizza libre» × 15), **no sale en la carta del QR** y **no va a cocina** ni a las comanderas: se anota ya
  entregado (`private.pos_is_charge`, disparador `ticket_items_charge_served`). Vale para el rubro y lo que tenga adentro
  (`lib/menu/pos-only.ts`). Se prende en Carta › Editar categoría.
- Al cargarlo, el botón dice **«Cargar a la cuenta»** en lugar de «Enviar a cocina», sin «Después», y el renglón, «Solo a la
  cuenta: no va a cocina» (`DraftTotals.goes`). Si en la misma tanda hay algo de la carta, dice «Enviar» y a cocina llega solo
  eso. Antes decía siempre «Enviar a cocina» y parecía que iba (Nacho, 04/12/2026).
- El producto lleva el precio con cualquier medio y una promo de **precio especial** con su nombre («E-Pizza libre-Efectivo»)
  lo baja si pagan en efectivo. Nadie elige entre dos versiones: la cuenta dice los dos precios y cobra el que corresponde.
- Sacar uno que se anotó de más no cuenta como comida tirada en «Salió sin venderse».

**Las de HUB** salen de su manual comercial (la página `reservas-trabajo-orden`, sección Promos) y llevan esos nombres. Las de
cada día corren desde las 19; el Happy Hour, todos los días de 18 a 21. Lo que el manual dice en dos renglones, «-Efectivo» y
«-Transfer», acá es uno con dos precios. El 10 % en efectivo, el 20 % en hamburguesas con otros medios y el de las tablas no
estaban en la lista de «cómo figuran en el sistema»: se siguen haciendo a mano.

## Un 2x1 que se carga desde Promociones (09/12/2026)

> Audio de un socio: «es distinta la dinámica para cargar una promoción de 2x1: al que tiene reserva se lo sienta en la mesa y
> automáticamente ya le aplica el descuento, y al que entra de la calle porque vio el cartel hay que comandarlo manualmente,
> entonces la información que le mostramos a cocina es distinta. Lo que tenemos que hacer es que no le aplique el descuento
> automáticamente, que se lo comandemos desde el salón: le comandamos dos hamburguesas desde Promociones, le va a figurar dos
> hamburguesas y se le va a aplicar el descuento».

El martes 08/12 el 2x1 de hamburguesas se puso solo en 12 mesas del Cerro y el encargado sacó 7 a mano: una rebaja que se aplica
sola le toca a cualquiera que pida dos, haya venido o no por la promo.

- **El armador pregunta «¿Cómo entra en la mesa?»** en un 2x1, un porcentaje o un precio especial: **Sola** (como siempre) o
  **Desde Promociones** (`promos.manual`).
- **Desde Promociones** sale en la comanda como un vale, al lado de los combos, y no le pone cartelito a los productos ni abre
  «Falta 1 para el 2x1». Se elige como un combo: una sola parte, lo que abarca, de a tantas como pide la regla (dos en un 2x1,
  con el nombre del grupo si es uno solo: «Hamburguesas»). La hoja dice cuánto sale lo elegido («Agregar · $ 17.500») y debajo
  del nombre, «2x1 en efectivo · la más barata va gratis · con otro medio, a precio de carta».
- **La cocina recibe lo que se eligió** (dos hamburguesas), cada una a su estación, igual que si se pidieran sueltas.
- **La cuenta** es la de cualquier rebaja: cada cosa a su precio de carta y el descuento aparte, con su medio de pago. Vale
  solo para lo que entró por la promo: lo pedido suelto en la misma mesa va a precio de carta. Si se cargan dos por separado,
  se emparejan todas de la más cara a la más barata (como el 2x1 que se aplica solo). Si se da de baja una parte, lo que quedó
  vale lo de la carta y no se empareja con otra (como un combo partido).
- **Base** (migración `promo_rebaja_que_se_carga`, por parches): `promos.manual`; `pos_running_promos` no anota las manuales en
  lo pedido suelto; `pos_order_promo` carga una rebaja manual con su parte (`promo_id` y `promo_use` en el renglón, a precio de
  carta; `ticket_items_promo_chk` no deja anotarle además `promo_ids`); `pos_refresh_promos` le pone la rebaja a lo que entró
  por ahí mientras no esté partida; `save_promo` guarda `manual` (solo en una rebaja; si el pedido no lo trae, no lo toca) y
  `promos_stats` lo cuenta como rebaja, no como combo.
- **App**: `loadsFromPromos` y `Promo.manual` (`lib/promos/types.ts`), `promoParts` y `manualPriceCents` (`combo.ts`),
  `runningPromos`, el precio del borrador (`priceDraft`), la hoja del mozo (`promo-sheet.tsx`), el armador y su vista previa.
- **Ensayo**: clon del esquema de producción (las 14 funciones con la misma huella), casos en `scratchpad` de la sesión: suelto
  sin 2x1, desde Promociones −$ 15.500, dos cargadas, partida, con débito a precio de carta, baja entera, y el 2x1 que se
  aplica solo y los combos iguales que antes (`p1.sql` del 03/12 da lo mismo con y sin la migración). Con usuarios de verdad:
  `tests/rls/pos-promos.test.ts` › «un 2x1 Desde Promociones…».

## Sola, a quien ya vino (10/12/2026)

> Audio de un socio, sobre el precio del cine para quien ya fue a una función (`docs/reservas.md` › «Precio del cine»):
> «¿ellos tienen que bajarle manualmente los 10 mil pesos, o ya el sistema va a registrar que, porque es la mesa de 35, ya le
> corresponde?».

- **El armador** tiene una tercera respuesta en «¿Cómo entra en la mesa?»: **Sola, a quien ya vino**
  (`promos.returning_only`). Solo en un 2x1, un porcentaje o un precio especial que se aplica solo; nunca en un combo ni en una
  rebaja desde Promociones (la base lo exige: `promos_returning_only_auto`).
- **Corre como cualquier rebaja que se aplica sola** (se anota en lo pedido, `pos_running_promos` no cambia), pero
  `pos_refresh_promos` la pone solo si la reserva de la mesa (`table_sessions.reservation_id`) tiene el precio de quien
  vuelve (`salon_reservations.guest_price_cents`). Si no, la saca, como a una promo que dejó de valer.
- **Se pone al día sola**: si cambia el precio de la reserva con la mesa abierta, o la cuenta pasa a otra reserva, los
  disparadores `salon_reservations_returning_promos` (toma la mesa `for update`, como un pedido) y
  `table_sessions_returning_promos` rehacen las rebajas de esa mesa y avisan a las pantallas.
- **Salvo que la mesa ya tenga un cobro**: entonces queda como estaba (puesta o no). Lo perdido por pagar con otro medio se
  calcula en cada cobro y no se vuelve a mirar: una rebaja en efectivo que entra después de un débito lo dejaría pagando el
  precio en efectivo (−$ 10.000), y una que sale después de un cobro podría dejar la mesa pagada de más (`bill_overpaid`). Lo
  encontró la revisión independiente antes de publicar.
- `returning_only` se lee de la promo en cada repaso, no de la foto de la regla: si el dueño la pasa de «Sola» a «a quien ya
  vino» (o al revés), las mesas abiertas sin cobros se acomodan en el próximo pedido.
- La carta del QR no la muestra aunque tenga «Los clientes, en la carta» (se leería como una promo para todos).
- **En la comanda** el cartelito («Precio especial») sale solo en esas mesas: `runningPromos(…, returning)` con
  `reservation.guest_price_cents` de la mesa. El mostrador no tiene reserva: ahí no corre.
- La lista de Carta › Promos lee todo lo que tiene una promo (`PROMO_COLUMNS`, con prueba): hasta el 10/12 no leía `manual`, y
  abrir el 2x1 «Desde Promociones» y guardarlo lo volvía a aplicar solo.
- **Migración** `cine_rebaja_quien_vuelve` (parches de `promo_json`, `pos_refresh_promos` y `save_promo`; `save_promo` sin el
  dato no lo toca). Ensayada en producción con la transacción deshecha: la mesa de la reserva $ 70.000, la de al lado
  $ 90.000, y sacar y poner la marca o la reserva mueve la cuenta. Con usuarios de verdad:
  `tests/rls/pos-promos.test.ts` › «el cine para quien ya vino…».

## Corregir una promo con el salón lleno (31/12/2026)

La noche de Año Nuevo, «E - Año Nuevo» se armó a $ 70.000, lo mismo que en la carta: no bajaba nada. Cuando la corrigieron las
mesas ya estaban sentadas, y apagarla y prenderla no cambió ninguna.

- **El armador avisa si un precio especial no baja nada.** Al lado del precio dice cuánto sale en la carta lo elegido y cuánto
  menos es; si no es menos, lo dice ahí mismo, en la cuenta de ejemplo y en la lista, y al guardar pregunta. No lo prohíbe: una
  opción que se cobra aparte sale más que la carta, y ahí sí baja.
- **Una mesa abierta sigue con la promo como estaba cuando pidió.** Es a propósito: no se le cambia lo que ya se le dijo. Pero al
  guardar o prender una promo, si hay mesas que pidieron antes y cambiarían, se pregunta: «¿También en las 42 mesas que ya
  pidieron?», con cuánto baja entre todas y en cuáles hay que mirar algo (ya pidieron la cuenta, tienen un descuento a mano).
  Después se puede desde «⋯» › «Llevar a las mesas abiertas».
- **Las que ya tienen un cobro no se tocan**, ni una promo que alguien quitó de esa mesa, ni un producto con un descuento a mano.
  Un combo tampoco: su precio es el de los renglones que se cargaron.

Lo hace `promo_open_tables(bar, promo, aplicar)`: deja cada mesa como si la promo hubiera estado así desde que pidió, cada
producto con su hora. Sin `aplicar` hace la cuenta de verdad y la deshace, mesa por mesa, así que lo que se pregunta es lo que
pasa. Se ensayó con 2.000 mesas al azar: queda igual que una mesa que pidió con la promo ya corregida. Queda en la auditoría
(`promo.refreshed`), con las mesas y cuánto cambió cada una.

## Con qué se paga

Una promo puede valer con cualquier medio o solo con algunos. Quien paga con otro **paga su parte a precio normal**, y la
cuenta lo calcula: cada tecla de «¿Cómo paga?» dice cuánto sale así, el papel dice los dos precios y, si se anula ese cobro, la
promo vuelve sola. La regla:

1. Lo que no es de una promo se puede pagar con cualquier medio, así que primero se usa eso. «27.000 en efectivo y el resto con
   débito» no pierde nada: el efectivo cubrió el lomito.
2. Si hace falta tocar las promos, se pierde lo menos posible y de todas en proporción: pagar la mitad de la mesa con débito
   cuesta la mitad a precio de carta, no más.
3. **Por producto**: pierde la promo quien paga lo de la promo, no el que pagó otra cosa.
4. **En partes iguales**, cada parte lleva la misma porción de todo: «13.250 en efectivo o 21.000 con débito cada uno» vale para
   todos, en cualquier orden.

Un combo con medios tiene dos precios: el de la promo y el de «con otro medio» (si no se escribe, lo que suma la carta con lo
que eligieron). Sus renglones se anotan al segundo, y la diferencia es un descuento que vale solo con los medios de la promo.

- **La seña y los descuentos a la mesa** los comparten todos por igual, también cuando alguien paga con otro medio.
- **Corregir el medio de un cobro** no se puede con la mesa abierta si cambia una promo: se anula y se cobra de nuevo.
- **Lo que no hace:** lo perdido se mira al cobrar. Si alguien paga su hamburguesa con débito y recién después piden la segunda,
  el par se arma igual y el 2x1 entra entero. Y lo que se pide sin señal a última hora entra sin la rebaja si la tanda sale
  después de que terminó (los combos sí tienen media hora).

## Cómo está hecho

Migración `promos`.

- **`promos`**: se lee con `floor`, `cash`, `menu`, `menu_availability` o `promos`; se escribe solo por `save_promo`,
  `set_promo_active`, `archive_promo` y `order_promos`, que miran el permiso, confirman que cada producto sea del bar, dejan el
  renglón en la auditoría y avisan a las comandas. Borrar es archivar: las mesas que la usaron la siguen teniendo.
- **Lo que baja una promo es un `pos_discounts`** como cualquier otro, con de cuál salió (`promo_id`), la regla con la que entró
  (`promo_rule`, una foto: cambiar la promo no cambia una mesa abierta, salvo que se lo pidan; ver «Corregir una promo con el
  salón lleno») y sus medios (`methods`). Así la cuenta, el papel, la
  factura y los informes de siempre ya la entienden.
- **Las rebajas**: al mandar una tanda cada renglón anota qué promos corrían (`ticket_items.promo_ids`) y
  `private.pos_refresh_promos` pone al día los descuentos con todo lo de la mesa a la vista. Cada producto queda en una sola: la
  primera de la lista que le baja algo. No toca un producto con un descuento puesto a mano ni una promo que alguien quitó (se
  puede volver a poner, `pos_restore_promo`).
- **Los combos**: `pos_send_order` entiende dos renglones nuevos, `{ promo_id, quantity, picks }` y `{ promo_use,
  menu_item_id, quantity }` (otra vuelta de lo libre). Los renglones de una promo comparten `promo_use`; `pos_void_promo` la da
  de baja entera, con sus vueltas (si algo ya se empezó o se sirvió, con el OK). **Si se da de baja una parte deja de ser la
  promo** (`private.pos_break_promo`): lo que queda, también las vueltas, vale lo de la carta, y no hay más nada libre.
- **El cobro** es `pos_charge`: lleva cuánto de lo que se cobra es por pagar una promo con otro medio (`p_promo_lost_cents`) y si
  es una de varias partes iguales (`p_even`). La base hace la cuenta de nuevo con `private.pos_promo_loss` y, si no da lo mismo,
  no cobra y la pantalla se pone al día. `pos_pay` quedó para una app abierta con la versión anterior: cobra igual que siempre
  y, si hay una promo que no va con ese medio, avisa.
- **La misma cuenta en la pantalla**: `lib/promos/methods.ts`. Se ensayó con más de mil mesas al azar (180.000 cuentas) contra la base,
  sin una diferencia; 48 quedaron en `tests/fixtures/promo-methods-parity.json`. Tocar una es tocar las dos. Una mesa cobrada
  entera, cobro por cobro, está en `tests/lib/promo-charges.test.ts`.
- `lib/promos/`: `types` (el contrato), `scope`, `schedule`, `rule`, `methods`, `combo`, `running`, `session`, `words` (la misma
  frase en todos lados), `draft` (el armador y su ejemplo), `menu` (la carta del cliente), `queries` y `actions`. Todo lo que no
  toca la base es puro y tiene pruebas (`tests/lib/promo-*.test.ts`); con usuarios de verdad, `tests/rls/pos-promos.test.ts`.

## Los informes

- **El cierre de caja** dice cada promo con su nombre, cuánto bajó y en cuántas mesas, al lado del consumo. Los descuentos que
  puso alguien siguen en «Para mirar».
- **«En vivo»** y lo que salió sin venderse cuentan lo que la promo bajó de verdad: si se pagó con otro medio, no bajó nada.
- **Tex** las cuenta con sus números (`ver_promos`) y las prende o apaga con un tique (`preparar_prender_promo`). Armarlas es en
  la pantalla.

## Smoke

En el bar de ejemplo (`demo-administracion`), nunca en el salón de HUB.

1. Dueño › Carta › Promos › Nueva promo › «Varias cosas a un precio»: elegir los lomitos, el fernet y marcarlo libre, $ 27.000,
   Efectivo y QR. El ejemplo dice $ 27.000 y «con otro medio» lo que suma la carta. Guardar y prender.
2. Mozo › una mesa › Agregar: el vale está arriba. Elegir un lomito, mandar. «Fernet libre» sirve otro sin cargo.
3. Cobrar: las teclas dicen un precio en efectivo y QR y otro en débito. Cobrar la mitad con débito y anular ese cobro: la promo
   vuelve.
4. «2x1 en hamburguesas» con dos distintas: se paga la más cara. Cambiarla a «La más barata» y pedir en otra mesa.
5. Marcar una «Los clientes, en la carta del QR»: aparece en `/carta/<bar>` de esa sucursal; al desmarcarla, la carta queda
   igual que antes.
6. Un precio especial igual al de la carta: avisa al lado del precio y, al guardar, pregunta. Guardarlo igual y pedirlo en una
   mesa: la cuenta no baja. Corregir el precio: pregunta «¿También en la mesa…?»; con «Sí, también» la cuenta baja, y con «No,
   dejarla así» se puede después desde «⋯».
