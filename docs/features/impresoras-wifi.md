# Comanderas por WiFi: «HUB Impresoras»

Pedido de Nacho (27/11/2026): «va a haber 3 comanderas, una para cocina para identificar de qué mesa es,
debe tener el ticket impreso el logo de HUB y ser bien vistosa la info, solo lo necesario porque es para
que el mozo identifique a qué mesa pertenece el pedido. Las otras 2 van una en barra y otra en pizza.
Hacé la integración para que se pueda conectar a las printers térmicas lo más rápido posible». Las tres
están **conectadas por WiFi**.

## Desde el 30/11/2026: la app de Windows «HUB Impresoras»

Pedido de Nacho (30/11): «quiero que hagas lo que prende la comandera hoy en día que se tira en el cmd de
la compu… que sea un ejecutable con una UI bonita, que se puedan gestionar y agregar las comanderas desde
ahí». El programa de la ventana negra pasó a ser una **app de Windows con ventana** (`desktop/hub-impresoras`,
README ahí): mismo motor y mismo tique, más:

- **Se instala con doble clic** (`HUB-Impresoras-Setup.exe`, sin Node ni la ventana negra), queda al lado
  del reloj, arranca sola al prender la compu y no deja que la compu se duerma mientras imprime.
- **Las comanderas se agregan y se cambian desde la ventana**: busca en la red, «Imprimir su número» para
  saber cuál es cuál, qué estaciones imprime cada una (con los íconos y colores de la carta), un tique por
  estación, rollo de 80 o 58, copias, la dirección si cambió, y cuál saca las cuentas y las facturas.
- **Cada comandera dibujada con el último tique saliendo por la ranura** (el mismo dibujo del papel) y una
  luz: lista, imprimiendo o «no responde» (pregunta cada minuto si contesta). Arriba, si está todo bien y
  cuántos tiques salieron hoy (el día empieza a las 5).
- **Lo último que salió**, con «Ver» y «Reimprimir» (sale marcado «Reimpresión»), por si se cortó el papel.
- **Se actualiza sola**: cada versión nueva se publica en la descarga de GitHub (etiqueta fija
  `hub-impresoras`) y la app la instala a la mañana, sin pedidos. Ya no hay que bajar el programa de nuevo
  en cada compu cuando cambia el tique (pero sí hay que **publicar la versión nueva**: README).
- **Se pasa sola del programa de antes**: si está abierto, la app no imprime (cada tique saldría dos veces)
  y ofrece «Cerrarlo y pasar todo a esta app», que cierra la ventana negra, trae su configuración, su sesión
  y lo ya impreso, y saca su acceso de «Inicio».
- La sesión de la cuenta de la cocina queda **cifrada con la cuenta de Windows**; la contraseña no se guarda.
- Avisos de Windows si una comandera deja de contestar más de un minuto o si la cuenta se desconecta.

Probado el 30/11 en la Mac con impresoras de mentira y pedidos de práctica del bar de ejemplo (la comanda de
la mesa 5 salió partida en Cocina y Plancha, la pizza en su comandera, la prueba en las tres), y el paso
desde el programa de antes con el programa de antes abierto. **No se probó en una compu con Windows de
verdad ni con las impresoras reales**: lo primero a mirar al instalarla.

**Si dejan de salir todas las comandas a la vez** (viernes 04/12/2026, de 18:01 a la noche): lo más probable es que se le haya
cerrado la sesión. La ventana dice «Hay que entrar de nuevo» con el botón **Entrar de nuevo**; al entrar sale lo pendiente de
las últimas 3 horas, y las comanderas configuradas no se tocan aunque entre otra persona. Se ve desde afuera en los logs de la
base: `pos_kitchen_queue` contesta 401. Ese día el programa estaba con la cuenta de una encargada: a las 17:14 le cambiaron la
contraseña y a las 17:23 eligió la suya, y **cambiar una contraseña cierra esa cuenta en los demás equipos**. Se cayó recién a
las 18:01, al vencerse el permiso que tenía. Por eso conviene que entre siempre con **la cuenta de la cocina** y no con la de una
persona.

Al revisarlo apareció otro camino al mismo problema: «Cerrar sesión» en la app también cerraba la cuenta en todos los equipos.
Ahora cierra solo ese (`components/shell/sign-out-action.ts`).

**Si dice «Conectando con HUB» y no sale nada** (miércoles 30/12/2026, el Cerro, de la mañana a las 19:30: 14 comandas
sin papel, y «Imprimir una prueba» contestaba «Esa comandera ya no está»): el programa está abierto con el motor apagado.
Pasa si la compu prende antes que internet: la sesión de la noche está vencida, no se puede renovar en el primer minuto y el
programa creía que no había cuenta; cuando internet volvía, la cuenta aparecía sola pero nadie arrancaba el motor. (Reproducido
con el programa de verdad; el registro de esa compu no se miró.) Desde afuera se ve en los logs de la base: esa compu renueva
la sesión cada 58 minutos (`/auth/v1/token`) y no lee nunca la cocina (`pos_kitchen_queue`). Se arregla saliendo del todo
(engranaje › **Salir de HUB Impresoras**; la X solo la esconde) y abriéndola de nuevo.

Desde la **1.0.2** no pasa más: sin internet sigue con la cuenta guardada (dice «Sin internet» y sale todo apenas vuelve), y
cada 5 segundos mira que el motor esté prendido. También insiste con el aviso en vivo si no pudo unirse (por ahí llegan las
cuentas) y busca versiones nuevas a los 10 minutos si al prender no pudo.

El programa de la ventana negra (lo que sigue abajo) queda para Mac o Linux.

## Por qué un programa aparte

Una página web no puede abrir conexiones a la red local: el navegador no le puede mandar un tique a
una impresora por su IP. Así que las comanderas por WiFi (o por cable de red) las maneja un programa
chico, **HUB Impresoras**, que corre en una compu del bar conectada al mismo WiFi (la de la caja sirve).
Las que van enchufadas por USB a una compu siguen pudiendo imprimir por el navegador, como antes
(«La comandera» en `pos.md`).

Con el programa, además, imprime **aunque no haya ninguna pantalla abierta**.

## Instalarlo (10 minutos)

Los pasos están también en la app: botón de la impresora (arriba en el mapa, la caja o la cocina) ›
«Comanderas por WiFi».

1. En la compu, instalar **Node.js** desde nodejs.org (la versión «LTS»).
2. Bajar el programa: `https://<la app>/impresoras/hub-impresoras.js` (un solo archivo) y guardarlo en
   una carpeta.
3. En esa carpeta, abrir una terminal (en Windows: escribir `cmd` en la barra de dirección) y correr
   `node hub-impresoras.js`.
4. Pide el mail y la contraseña de la **cuenta de la cocina** del bar, el bar y la sucursal.
5. **Busca solo las impresoras** en la red (todo lo que atiende en el puerto 9100) e imprime en cada una
   un tique con un número grande («IMPRESORA 1») y su IP, para saber cuál es cuál.
6. Pregunta qué estaciones imprime cada una (por número: «1,4» = Cocina y Plancha) y si van en tiques
   separados. Lo que no se elige no se usa.
7. Imprime un tique de prueba en cada una y pregunta si se ven bien las tildes; si no, imprime sin tildes.
8. Para que arranque solo al prender la compu: `node hub-impresoras.js instalar` (en Windows deja un
   acceso en «Inicio» que además lo vuelve a levantar si se cierra; en Mac, un servicio de launchd).

Otros comandos: `configurar` (volver a elegir todo), `buscar` (buscar e imprimir el número en cada una),
`probar` (un tique de prueba en cada impresora configurada).

**IP fija:** conviene que cada impresora tenga siempre la misma dirección (en el router o en la propia
impresora). Si cambia, alcanza con `configurar` de nuevo.

## Cómo trabaja

- Entra con la cuenta de la cocina (`pos_kitchen_queue` la deja leer: cocina, caja, mozo y dueño) y
  guarda la sesión en `hub-impresoras.json`, al lado del programa. La contraseña no se guarda.
- Se entera de cada pedido por el canal en vivo de la sucursal (`pos:<sucursal>`, el mismo de las
  pantallas) y, por las dudas, mira la cocina cada 15 segundos (cada 4 si el canal se cortó).
- Arma cada tique con el mismo código que la app (`lib/pos/print/station.ts` y `comanda.ts`) y lo manda
  en el idioma de las térmicas (ESC/POS, `lib/pos/print/escpos.ts`) al puerto 9100 de cada impresora.
- **No repite ni saltea:** anota lo impreso en `hub-impresoras-impresos.json` antes de mandarlo; si la
  impresora no contesta, lo desanota y lo reintenta solo (avisa en la ventana una vez por minuto). Al
  volver de un apagón imprime lo que entró mientras tanto, salvo lo de hace más de 3 horas.
- Una impresora que imprime dos estaciones (la cocina: Cocina y Plancha) puede sacar **un tique por
  estación**, para darle a cada sector el suyo.

## De a un tique por vez (27/11, la comandera se trababa)

En HUB la comandera de cocina sacaba un tique y se trababa: el programa le mandaba varios tiques pegados en
una misma conexión y el segundo le llegaba mientras cortaba el primero. Las pruebas andaban porque van de a
uno. Desde entonces:

- **un tique por conexión**, empezando de fábrica (`ESC @`) y terminando con el corte;
- entre un tique y el siguiente a la **misma** impresora, una pausa para que lo imprima y lo corte
  (2 s + 0,7 s por KB, unos 5 s; se puede fijar por impresora con `pauseMs` en `hub-impresoras.json`);
- cada impresora tiene su fila: una lenta o apagada no frena a las otras;
- el tique pesa la mitad (~3,8 KB): las rayas van en letras (`─`, `═`) y el logo es más chico;
- **no se puede abrir dos veces** en la misma compu (candado en el puerto local 47913): con dos copias
  cada tique salía dos veces;
- en la ventana de Windows se apaga el «modo de edición rápida»: un clic en la ventana la pausaba y
  dejaba de imprimir;
- cada pedido al servidor tiene 20 s de límite: un pedido colgado no deja al programa esperando;
- `configurar` muestra las impresoras que ya estaban y Enter las deja como estaban (antes, si no se
  volvía a escribir la IP de una, dejaba de imprimir ahí).

## La cuenta por la comandera de la barra (27/11)

Pedido de Nacho: «cuando quiero imprimir la cuenta debe imprimirse en la comandera 2» (la de la barra).
«Imprimir la cuenta» en la pantalla de cobro arma la misma cuenta de siempre y se la manda al programa por
el canal en vivo de la sucursal (evento `print`, `sendBillToComandera` en `lib/pos/actions.ts`); el programa
la imprime en la impresora que tiene la estación de bebida (la barra), en la fila de esa impresora, de a un
tique. Si no se pudo mandar, sale por la impresora de la compu, como antes.

- El canal solo deja escuchar a los teléfonos: manda el servidor con la clave de servicio por la API de
  Realtime (`lib/pos/print/broadcast.ts`). Excepción documentada, como el ingreso con PIN. Una política de
  envío en `realtime.messages` lo resolvería sin la clave (necesita migración).
- El programa lee lo que llega sin confiar en su forma (`parsePrintDoc`) y no imprime dos veces la misma.
- Si el programa no está andando, la cuenta no sale y la pantalla igual dice «mandada»: todavía no hay
  confirmación de vuelta.

## El cierre de caja por la misma comandera (03/12)

Audio desde la cocina del Cerro (03/12): «mandé imprimir de ahí, de la compu de la barra, y no se me imprime el
ticket […] el de cierre de caja». Era lo único de la caja que seguía saliendo por el cuadro de imprimir del
navegador, o sea por una impresora **enchufada a esa compu**, y en el Cerro no hay ninguna: el turno se cerraba y
el comprobante para firmar no salía por ningún lado.

- **«Imprimir comprobante»** (quien cierra a ciegas) va directo a la comandera de las cuentas, desde cualquier
  compu o celular: `sendCloseToComandera` (`lib/pos/cash/actions.ts`) → `sendDocToComandera`, el mismo mensaje
  que la cuenta (`kind: 'bill'`), así que **no hay que actualizar nada en el bar**. Sale por la sucursal del
  turno. Después de mandarlo queda «¿No salió el papel? Probá con otra impresora» (el cuadro de imprimir).
- **Por la comandera va SOLO el ticket del cierre** (lo cobrado por cada medio, lo contado, lo que queda y lo que se
  retira), también cuando lo pide un socio, y lo arma el servidor con lo que dice la base: el navegador manda nada más que
  qué turno. El canal `pos:<sucursal>` lo tienen abierto todas las pantallas del salón, así que por ahí no puede pasar
  cuánto tenía que haber en el cajón ni la diferencia, y tampoco la nota del cierre: es para los socios y, con una
  diferencia grande, cuenta qué pasó. Lo cobrado por medio va desde el 28/12/2026 porque lo pidieron para ese papel (ver
  «El ticket del cierre» en `pos.md`). Quien no es socio imprime solo el turno que cerró.
- El papel sí dice **cuánto quedó de cambio**, que es justo lo que quien abre el turno siguiente tiene que contar sin
  saberlo: va firmado con el retiro, no se deja en la caja.
- **«Imprimir»** (un socio) **pregunta qué**: el comprobante, en la comandera, o el resumen completo, con la impresora
  de ese equipo o en PDF.
- **Desde el 18/12 sale solo al cerrar**, sin tocar «Imprimir» (`printOnClose` en `cash-screen.tsx`): el turno del 17/12 se
  cerró a las 02:05 y nadie se llevó el papel. En práctica no. Si no salió, la pantalla lo dice y el botón sigue ahí.
- Igual que la cuenta, **no mira los ajustes de impresora de esa compu**: primero la red. Si no se pudo mandar (sin
  señal), se abre el cuadro de imprimir, como antes.
- **En qué comandera sale** lo decide el programa: la de la barra, o la elegida ahí para las cuentas. El 03/12 la de
  la barra del Cerro dejó de contestar y las cuentas pasaron a la de la cocina; el cierre va con ellas.

**Para sacar un papel a mano, sin la app** (el de Simón de ese día salió así): una fila en el canal de la sucursal con
`select realtime.send(jsonb_build_object('id', gen_random_uuid()::text, 'kind', 'bill', 'doc', '<PrintDoc>'::jsonb),
'print', 'pos:<id de la sucursal>', true)`. Con el programa andando sale al instante.

## La factura por la comandera de la barra (28/11)

Pedido de Nacho: «que la factura se pueda imprimir desde la comandera 2 que está en la barra, en conjunto con
la cuenta». Cuando ARCA autoriza una factura del salón, el servidor manda el tique (factura con el detalle de la
cuenta, CAE y QR) por el mismo canal, evento `print` con `kind: 'invoice'`; el programa lo pone en la fila de
la impresora de la cuenta (la de la barra) y, cuando salió, **avisa de vuelta** (`pos_invoice_mark_printed`):
la cuenta del salón pasa a «Salió por Barra». Si el aviso en vivo no llegó o el programa estaba apagado, lo
encuentra en su fila (`pos_invoice_print_queue`, cada vez que lee la cocina) y no la imprime dos veces (la
misma clave por los dos caminos). «Reimprimir» manda otra clave. El QR va como dibujo, de 3 puntos por módulo.
Detalle en `docs/features/pos-facturacion.md`. **Hay que bajar de nuevo el programa en la compu de la barra.**

## El tique

Lo justo para que el mozo sepa de qué mesa es (`comandaDoc`, el mismo para WiFi y para el navegador):

- el **logo del bar** (el PNG de Configuración; se pasa a puntos negros: lo de color también sale);
- la **estación** en negativo (COCINA, PLANCHA, BARRA, PIZZEROS);
- **MESA** y el número **gigante** (8 veces la letra: unos 2,5 cm de alto);
- el **sector** de la mesa debajo del número, grande y en mayúsculas (PATIO, TERRAZA, BAJO TERRAZA; en Alta
  Córdoba, PLANTA BAJA o PLANTA ALTA). Es el del plano (`floor_plan_areas`), y no sale en el mostrador ni si la
  mesa se llama igual que su sector;
- **Mozo:** quién la atiende, la hora y la tanda si es la segunda o más;
- los avisos de salud en negativo (celíaco);
- lo pedido: la cantidad y el producto en letra alta, y debajo cada aclaración.

Ya no van: la sucursal, las personas, lo de las otras estaciones ni la cantidad de productos.

**El sector volvió el 09/12/2026** (pedido de Nacho: «el SECTOR (patio, terraza, bajo terraza, etc.), además del
número de mesa»). El tique se arma adentro de la app de Windows: sale con la **versión 1.0.1** de HUB Impresoras
(se instala sola a la mañana o con «Actualizar ahora») y con el programa de Mac y Linux bajado de nuevo.

## Detalles para que ande en cualquier marca

- Letra A (48 columnas en el rollo de 80, 32 en el de 58), tamaños con `GS !`, negrita y negativo.
- Las rayas y el logo como dibujo (`GS v 0`), que sale igual en todas.
- Se apaga el «modo chino» (`FS .`) antes de imprimir: en las comanderas chinas, sin eso, las letras con
  tilde salen como ideogramas. Las tildes van en la página de códigos 850 (`ESC t 2`).
- Corte parcial al final de cada tique (`GS V 66`); las que no tienen cortador lo ignoran.
- El programa es un solo archivo (`public/impresoras/hub-impresoras.js`, ~270 KB) que corre con Node 18
  o más nuevo, sin instalar nada más (en Node 22+ usa el aviso en vivo; en versiones viejas, mira cada
  4 segundos). Se arma con `node scripts/hub-impresoras/build.mjs`; **hay que volver a armarlo y
  publicarlo cada vez que cambia el tique**.

## Probado

El 27/11 con impresoras de mentira (tres puertos en la compu de desarrollo que guardan lo que reciben y
lo dibujan): un pedido de la mesa 7 en el bar de ejemplo salió a los 3 segundos en las tres, con la
cocina partida en Cocina y Plancha. **No se probó con las impresoras de verdad del bar.**
