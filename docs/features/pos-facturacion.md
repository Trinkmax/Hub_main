# Factura electrónica del salón con ARCA (28/11/2026)

Pedido de Nacho (28/11/2026): «conectemos el punto de venta de ARCA con el sistema para que se pueda facturar
de manera automática. Es necesario que sea muy sencilla la integración de todo lo referido a ARCA, bien claro,
simple […] quiero que luego la factura se pueda imprimir desde la comandera 2 que está en la barra, en conjunto
con la cuenta».

## Qué hace

- Cada cobro **«con factura»** de una sucursal que factura sola sale con **CAE de ARCA** sin que quien cobra
  haga nada: Factura B a consumidor final. «¿Factura A?» abre «¿A nombre de quién?»: con la CUIT, ARCA completa
  nombre y condición (si no contesta, se elige la condición tocando); también hay «Con DNI» (B identificada).
- La factura **sale sola por la comandera de la barra** (la misma de la cuenta), con el detalle de lo cobrado,
  el CAE y el QR de ARCA: una sola hoja, la factura con la cuenta adentro.
- Si se corrige un cobro facturado en Caja (sacarle «con factura», cambiar el recargo) o se anula, se hace sola
  la **nota de crédito** (y la factura nueva, si corresponde). Las notas de crédito no se imprimen solas.
- Si ARCA no contesta, la factura queda en la fila y **se reintenta sola** (15 s, 30 s, 1 min… hasta cada
  10 min); el cobro ya está guardado. Si ARCA la rechaza, la cuenta dice por qué, con el código, y ofrece
  «Reintentar» o «Cambiar datos».
- Si a los 25 segundos no salió por la comandera, la cuenta dice «No salió por la comandera de la barra.
  ¿Está prendido HUB Impresoras?» y ofrece **«Imprimir acá»**. «Reimprimir» la vuelve a mandar a la barra.

Lo que ve quien cobra, en la tarjeta de la cuenta: «Haciendo la Factura B…» → «Factura B 0003-00000045 ·
Saliendo por la comandera de la barra…» → «Salió por Barra.»

## Cómo se prende (un socio, una vez)

1. **Conectar el bar con ARCA:** Administración › Ajustes › ARCA, la guía de siempre (unos 40 minutos con la
   clave fiscal de la SAS): certificado, autorizar la factura electrónica y el padrón, y crear **un punto de
   venta por sucursal** («RECE para aplicativo y web services», con la dirección del local).
2. **Los datos que van impresos:** razón social, CUIT, Ingresos Brutos e inicio de actividades
   (Administración › Ajustes) y la dirección de cada sucursal (Sucursales).
3. **Sucursales › Ajustes › «Factura electrónica con ARCA»:** «Buscar en ARCA», tocar el punto de venta de
   cada sucursal (o escribirlo) y prender «Factura sola». La primera vez pide confirmar «¿Facturar de verdad
   con ARCA?» y prende la emisión de producción de la conexión.
4. **Bajar de nuevo HUB Impresoras** en la compu de la barra (la versión del 28/11 es la que imprime facturas).

Los tres pasos se marcan solos cuando están. «Ver cómo sale» muestra el tique de ejemplo con los datos del bar
antes de prender nada. Si la CUIT de los datos fiscales no es la conectada con ARCA, el paso 2 lo avisa (la
factura sale con la de ARCA).

## Cómo funciona (para quien programa)

- **Base** (`supabase/migrations/20261128220311_pos_facturacion.sql`): `pos_invoicing` (una fila por
  sucursal: prendida, ambiente, punto de venta, si imprime sola), `pos_invoices` (cada factura o nota de
  crédito de un cobro, con su estado `pending → emitting → authorized | checking | failed | cancelled`) y
  `pos_invoice_receivers` (a quién va la A, guardado antes de cobrar con la clave del cobro, para que no haya
  carrera). Lectura con RLS para el salón; las escrituras solo por funciones.
- **El disparador** de `pos_payments` (`private.pos_payments_invoice_tg` → `private.pos_invoice_reconcile`)
  crea la factura pendiente en la misma transacción del cobro y avisa por `pg_net` a
  `/api/cron/pos-invoices` con su id. Nunca frena un cobro: si algo falla, queda para la barrida. Un
  `pg_cron` (`hub-pos-invoices`, cada minuto) barre lo que quedó y solo llama al servidor si hay algo.
- **El servidor** (`lib/pos/invoice/worker.ts`, con la clave de servicio: excepción documentada, como los
  cron) toma las facturas (`pos_invoice_claim`, `SKIP LOCKED`), arma el pedido (`posCaeRequest`) y usa la
  **misma saga de Administración** (`runEmission` de `lib/arca/emit.ts`): reserva el comprobante atado a la
  factura del salón, pide el número, el CAE una sola vez y, si no se sabe qué pasó, consulta antes de volver a
  pedir. Nunca dos CAE para el mismo cobro.
- Las funciones de ARCA de Administración aceptan la clave de servicio solo para esto
  (`private.acc_arca_assert_caller`); `acc_arca_voucher_reserve` le exige `pos_invoice_id` y que coincidan
  ambiente, punto de venta, tipo y monto. Al autorizar, `acc_arca_voucher_update` marca la factura del salón
  en la misma transacción. Los comprobantes del salón llevan `origin = 'pos'` y Administración no los muestra
  en sus pendientes.
- **El tique** (`lib/pos/invoice/ticket.ts`) se guarda en `print_doc` y se manda al canal de la sucursal
  (evento `print`, `kind: 'invoice'`). HUB Impresoras lo imprime en la impresora de la barra y avisa con
  `pos_invoice_mark_printed`; también lee su fila (`pos_invoice_print_queue`) por si el aviso no llegó o
  estaba apagado. El QR va como dibujo (`GS v 0`, `lib/pos/print/qr.ts`), igual en todas las marcas.
- **La CUIT** del tique, del QR y de las notas de crédito es la conectada con ARCA (`emitterCuit`), como en
  Administración: si fuera otra, el QR no encontraría el comprobante.
- **La cuenta** (`components/pos/pay/invoice-bits.tsx`) lee `pos_session_invoices`, se entera por el canal
  en vivo (`poke` `invoice`) y mira cada 3 segundos mientras algo se está haciendo.

### El tique

Logo y nombre del bar, razón social, domicilio, CUIT y condición, Ingresos Brutos e inicio de actividades
(RG 1415); «FACTURA B · Cód. 006 · ORIGINAL», número y fecha; a quién (para la A: CUIT y condición); mesa y
mozo; el detalle (los productos del cobro: en la A, sin IVA, con «Neto gravado 21 %» e «IVA 21 %»); el TOTAL y
con qué pagó; para consumidor final, el «Régimen de Transparencia Fiscal al Consumidor (Ley 27.743)» con el IVA
contenido; el QR de ARCA (RG 4892), CAE y vencimiento. En homologación sale «PRUEBA · SIN VALIDEZ FISCAL».

## Decisiones mías (Nacho las puede cambiar)

- Una sola hoja: la factura lleva el detalle de la cuenta.
- Sale sola por la barra (se apaga por sucursal: «Sale sola por la comandera de la barra»).
- Concepto 1 (productos) y todo al 21 % de IVA.
- La seña y la propina no van en la factura: la factura es lo que ese cobro bajó de la cuenta, más el recargo.
- Un cobro dividido por monto lleva una sola línea «Consumo · Mesa N»; dividido por productos, esos productos.
- Lo configura un socio (acceso completo a Administración); un punto de venta por sucursal.
- Las notas de crédito no se imprimen solas (se pueden imprimir desde la cuenta).

## Lo que falta o hay que confirmar

- **Con Silvia:** el concepto (¿todo «productos»?), el IVA (¿algo al 10,5 %?) y la seña (¿se factura al
  cobrarla?).
- Precargar el «¿Qué facturaste?» del cierre del día con las facturas del salón.
- Mirar en la conexión si la Factura A está habilitada antes de ofrecerla.
- Si una factura autorizada se quedó sin tique (`print_doc`), rearmarlo.
- HUB Impresoras no se actualiza solo.
- **No se probó contra ARCA de verdad** (ni homologación ni producción) ni con la impresora real del bar: la
  conexión desde Vercel a ARCA sale por `node:https` (hay relay, `ARCA_RELAY_URL`, si hiciera falta).

## Probado (28/11/2026)

En el bar de ejemplo (`demo-administracion`, Cerro), contra la base real, con ARCA simulado solo en la compu
de desarrollo (un corredor de prueba que no se subió) y todo lo demás de verdad: el disparador, el servidor que
factura, la saga, HUB Impresoras con una impresora falsa en un puerto local, y la cuenta en Chrome sin
interfaz.

- Sin facturación prendida, la cuenta es la de siempre y un cobro «con factura» no crea nada.
- Prender el Cerro (punto de venta 0001 a mano, porque «Buscar en ARCA» falla con la conexión de prueba).
- Factura B 0001-00000001 ($ 47.400): «Haciendo…» → autorizada → la imprimió el programa → «Salió por Barra».
  El QR de los bytes impresos se leyó con `jsqr` y lleva a la página de ARCA con los datos correctos.
- Factura A 0001-00000001 ($ 68.000): la búsqueda de la CUIT falló y se eligió «Responsable inscripto» a mano;
  el tique salió con neto gravado e IVA y el QR con el receptor.
- Nota de crédito B 0001-00000001: al sacarle «con factura» al cobro desde Caja, con el comprobante asociado
  bien armado; la cuenta pasó a «Factura B 0001-00000001 anulada · Con la Nota de crédito B 0001-00000001».
- ARCA sin contestar («ARCA no contestó · Se reintenta sola»), rechazo («No se pudo hacer la Factura B …
  (código 10015)» con «Reintentar») y, con el programa apagado, «Imprimir acá» a los 25 segundos; al
  prenderlo, la sacó de su fila. «Reimprimir» volvió a salir por la barra.

**Lo que encontró la prueba y se arregló:** la CUIT del QR salía de los datos fiscales y no de la conexión;
textos de espera que decían «ARCA no contestó» cuando el problema era la conexión; y la barrida facturaba
también los cobros «con factura» de las 36 horas anteriores a prender la sucursal (arreglo en la base:
`pos_invoicing.enabled_at`, ver abajo).

Quedan en el bar de ejemplo nueve comprobantes de homologación de esa prueba (`acc_arca_vouchers`, origen
`pos`, punto de venta 1): la base no deja borrar comprobantes. No se ven en Administración. Si algún día se
prueba ahí contra el ARCA de prueba de verdad, usar otro punto de venta.

## Solo se factura lo cobrado desde que se prende

(`supabase/migrations/20261128224956_pos_facturacion_desde_que_se_prende.sql`, aplicada el 28/11 con el «sí»
de Nacho.) `pos_invoicing.enabled_at` guarda cuándo se prendió cada sucursal (apagar y volver a prender la mueve). Un cobro
anterior no se factura solo, ni por el disparador ni por la barrida: esos cobros ya se facturaron por otro lado
(o no se quisieron facturar), y el botón «con factura» viene marcado por defecto. Las correcciones de un cobro
que ya tiene factura (la nota de crédito y la nueva) siguen igual.
