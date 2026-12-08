# Proveedores, gastos fijos y cierre del día (pedidos de los socios, 09/10/2026)

Las correcciones que mandaron los socios de HUB después de recorrer el bar demo. Todo vive en
Administración.

## Qué cambió

**Proveedores** (`compras/proveedores/[id]`, pestaña Datos):
- La ficha suma **contactos** (hasta 10: nombre, qué hace, teléfono, email), **días de entrega**
  (lunes a domingo), **anticipación del pedido** (días) y **observaciones**.
- «Plazo de pago» pasa a llamarse **«Días de cuenta corriente»**: es lo que calcula el vencimiento de
  cada boleta (ya lo hacía).
- **Eliminar** y **desactivar**: solo con la cuenta corriente en cero (deuda y saldo a favor). Eliminar
  es para el que nunca tuvo movimientos; el que ya tiene comprobantes se desactiva (la base lo frena
  con `party_has_history`). La regla vive en la base: `private.acc_party_open_cents` usa las mismas
  cuentas que `acc_report_party_balances`.
- **Editar** queda libre aun con saldo: si se trabara, no se podría completar el CUIT de un proveedor
  cargado rápido al que ya se le debe. Es fácil de cambiar si lo piden.
- **Cargar una lista** (pestaña Proveedores): se pega un nombre por renglón y se cargan todos
  (`acc_create_parties_bulk`). Los que ya están no se repiten.

**Gastos fijos** (`compras?tab=gastos-fijos`):
- **En cuotas**: «¿Termina? · Sí, es en cuotas · Faltan N». Se guarda el último vencimiento
  (`ends_on`); cuando el próximo pasa ese mes, el trigger `acc_recurring_expenses_auto_end` lo apaga y
  la lista dice «Terminó».
- **Detalle** (pensado para los sueldos): renglones de empleado, concepto (aporte, contribución, pago
  en blanco, pago en negro o sin detallar) y monto. El monto del gasto fijo es la suma.
- **Eliminar**: si nunca se cargó, se borra; si ya tiene comprobantes, se archiva (`archived_at`): sale
  de la lista y los comprobantes quedan. El nombre se puede volver a usar.
- **Cargar una lista**: se pegan los nombres, se revisa la cuenta de cada uno (la propone por el
  nombre) y se cargan con el mismo día de vencimiento, con monto variable.

**Nuevo gasto**: «¿En qué?» trae también los gastos fijos activos (los pendientes del mes como chips;
todos en el buscador). Al elegir uno precarga monto, cuenta, proveedor, comprobante y caja, y al
guardar queda «Cargado» y avanza su vencimiento.

**Ventas › cierre del día**: «Completar con Mercado Pago» lee el reporte (Liquidaciones o Todas las
transacciones) en el navegador y completa QR y Transferencia de ese día. No se sube nada.

**Importar › Compras desde ARCA**: el aviso de «otra CUIT» muestra las dos CUIT y lleva a Ajustes ›
Datos de la SAS.

## Base de datos

- `20261009120000_acc_proveedores_gastos_fijos.sql`: columnas, trigger de cuotas,
  `acc_party_open_cents` y `acc_party_save` (misma firma).
- `20261009120010_acc_proveedores_gastos_fijos_rpc.sql`: `acc_save_recurring_expense` (misma firma),
  `acc_delete_party`, `acc_create_parties_bulk`, `acc_create_recurring_bulk`,
  `acc_delete_recurring_expense`.
- Aplicadas en producción el 09/10/2026 con el «sí» de Nacho; md5 verificado; detectores en 0.

## Para tener en cuenta

- **Sueldos**: la cuenta «Sueldos y jornales» no se puede elegir para un gasto fijo ni para «Nuevo
  gasto» (es de sistema). Los sueldos se registran con el asiento de sueldos; el gasto fijo «Sueldos
  personal» sirve de recordatorio y de detalle.
- HUB todavía no tiene Administración configurada: las listas de proveedores y gastos fijos se cargan
  con «Cargar una lista» cuando termine el Configurar.

## Smoke manual

1. Proveedores › Cargar una lista: pegar 3 nombres (uno repetido y uno que ya existe) → «se cargaron 1»
   y avisa los otros.
2. Ficha de un proveedor sin movimientos → Editar datos: contactos, días y anticipación → se ven en
   Datos. Eliminar → vuelve a la lista sin él.
3. Proveedor con deuda → Desactivar / Eliminar → explica que tiene saldo y no deja.
4. Gastos fijos › Nuevo: «Sí, es en cuotas · Faltan 3» → «quedan 3 cuotas» en la lista. Detallar el
   monto con dos empleados → el monto es la suma.
5. Nuevo gasto → «¿En qué?» → elegir un gasto fijo pendiente → guardar → en la lista queda «Cargado».
6. Ventas › Cierre del día → Completar con Mercado Pago con un reporte de Liquidaciones.

## Addendum 12/10/2026 — Puesta en marcha de HUB

Los socios configuraron Administración en HUB y pasaron tres cosas.

**Un Enter cerró la puesta en marcha a medias.** En el paso «Cajas», cargando las comisiones, un Enter
en un campo envió el formulario: la configuración quedó guardada con lo que había (sin CUIT, sin banco,
sin puntos de venta) y la pantalla pasó sola a los saldos iniciales. No se perdió nada y todo se
completa en Ajustes, pero no tenía que pasar.

- En el último paso del asistente y en los saldos iniciales, Enter en un campo ya no guarda: se guarda
  con el botón (`isImplicitSubmit`, en `configurar/_lib/wizard.ts`). El primer paso sigue igual (Enter
  pasa al siguiente y no guarda nada).

**Saldos iniciales con todos los proveedores.** En «Deudas con proveedores» hay un «Cargar una lista»:
se pega desde la planilla el proveedor y lo que se le debía (y, si están, el vencimiento y el
comprobante) y quedan como renglones del formulario, para revisarlos antes de guardar.

- La primera columna es el proveedor; de las demás, el primer número es el monto, la fecha es el
  vencimiento y el primer texto es el comprobante. Sin columnas, el monto es lo último del renglón.
- Se saltean el encabezado, los totales y los saldos en cero. Se avisan los que no tienen un monto que
  se entienda y los que vienen con saldo a favor.
- El proveedor se busca por nombre (o nombre de fantasía), sin mirar mayúsculas ni tildes. Los que no
  están se crean (`ensureSuppliers`, sobre `acc_create_parties_bulk`). El tope sigue siendo 200 deudas.
- Nada de base de datos nuevo.

**Comisiones y retenciones: qué se carga y sobre qué.** Dos confusiones de los socios, aclaradas en
Ajustes › Plataformas y organismos y en el asistente:

- Cada porcentaje (comisión, retenciones) se calcula **sobre lo cobrado**. El IVA de la comisión (21 %)
  lo calcula el sistema y no va en «Retención de IVA». Una percepción de IVA sobre la comisión se carga
  al registrar cada liquidación («Percepción de IVA de la comisión»), con el monto que diga.
- El QR de Mercado Pago tiene una comisión distinta según cómo paga el cliente (dinero en cuenta,
  débito, crédito). El porcentaje de Ajustes es solo un estimado para precargar: la comisión real de
  cada cobro sale del reporte de Mercado Pago (`MP_FEE_AMOUNT`) o del arqueo de la billetera.

### Smoke manual

1. Configurar › paso «Cajas»: escribir una comisión y apretar Enter → no pasa nada; «Guardar y seguir»
   guarda.
2. Saldos iniciales › Cargar una lista: pegar tres renglones (un proveedor cargado, uno nuevo, uno en
   cero) → «2 deudas por $ …», avisa el que se crea y el que está en cero; al cargar quedan dos
   renglones con su proveedor y su monto.
3. En un monto de los saldos, Enter → no guarda.

## Addendum 12/11/2026 — Pagar un gasto fijo con factura desde la planilla

Reclamo de HUB: «No me deja cargar este gasto como pago cuando pongo factura A». «Thinkion» tiene
Factura A como papel habitual pero no tiene proveedor (ninguno de los 49 gastos fijos de HUB lo tenía).
La tira de la planilla decía «Una factura pide proveedor y número» y no tenía dónde ponerlos: solo
quedaba «Más opciones».

**Qué cambió** (`gastos-fijos/_components/pay-strip.tsx`, lo puro en `_lib/planilla-words.ts`):

- Con «Factura A» o «Factura B o C», la tira pide **N.º de la factura** (punto de venta – número).
- Si el gasto fijo no tiene proveedor, también pide **Proveedor**:
  - Puede ser uno de la lista (primero los que se parecen al nombre del gasto fijo) o uno nuevo con
    «Crear proveedor «…»».
  - El nuevo pide **CUIT**: con factura es obligatorio, y si ya es de otro proveedor activo, avisa.
  - Con «Factura B o C», el nuevo pide también la **letra**: C es monotributo y B es responsable
    inscripto. La Factura A siempre es de un responsable inscripto.
- La categoría es siempre la del gasto fijo, no la habitual del proveedor.
- La **foto del QR** de ARCA completa el papel, el número, el monto y el proveedor por su CUIT: el que ya
  existe o uno nuevo con ese CUIT y el nombre del gasto fijo. Lo elegido de la lista no se toca.
- Enter en el número o el CUIT paga, igual que el botón.
- **El proveedor queda guardado en el gasto fijo** después de pagar (`rememberRecurringSupplier` en
  `lib/accounting/actions/master.ts`):
  - Lee el proveedor de la compra recién cargada y lo guarda con `acc_save_recurring_expense` (con
    `{ id, party_id }` y queda auditado).
  - Solo lo hace si el comprobante es de ese gasto fijo y el gasto fijo no tenía proveedor.
  - La tira lo avisa antes de pagar: «X queda como proveedor de «…»: el mes que viene ya viene elegido».
  - El mes siguiente, la tira arranca en Factura A con ese proveedor y solo pide el número.
- Tex (`pagar_gasto_fijo`): con un gasto fijo sin proveedor no carga una factura y explica que se
  carga desde la planilla.
- No hubo cambios en la base de datos.

### Smoke manual (bar demo, 12/11/2026)

Los gastos fijos de prueba fueron «Thinkion QA», «Hosting QA» y «Mantenimiento QA».

1. «Thinkion QA», sin proveedor, con Factura A y $ 242.000:
   - Al tildarlo y elegir Factura A aparecen Proveedor y N.º, y «Cargar pago» queda esperando.
   - Se eligió «Crear proveedor «Thinkion QA»»: pidió el CUIT y el foco quedó ahí.
   - Un CUIT con el último número mal avisó «no es válido».
   - Con 30-71876543-5 y el número 3–1290, «Cargar pago» se habilitó.
   - Resultado: compra Factura A 0003-00001290, con el pago y el proveedor nuevo como responsable
     inscripto. El gasto fijo quedó con ese proveedor y con el vencimiento del 10/12.
2. «Hosting QA», sin proveedor: la foto de un QR de ARCA completó Factura A, 0004-00001234 y
   «Sistemas Gastronómicos del Sur SA», que ya existía y se encontró por su CUIT.
   - No pidió CUIT y la foto quedó adjunta.
   - Resultado: la compra quedó pagada y el gasto fijo quedó con ese proveedor.
3. Con «Factura B o C» y un proveedor nuevo, la tira pide la letra y arranca en C.
4. «Mantenimiento QA», con proveedor: arranca en Factura A, no pide proveedor y Enter en el número paga.
5. En el celular (390 px, con el dedo), los campos van uno debajo del otro y nada se sale de la pantalla.

## Addendum 16/11/2026 — La tira ya no traba: el proveedor viene elegido y el número es opcional

Reclamo de los socios: «Cuando voy a gastos fijos desde el listado no me deja pagarlo; en el desplegable,
por ejemplo, Thinkeon no está». Es el mismo «Thinkion» del 12/11: ninguno de los 49 gastos fijos de HUB
tiene proveedor y «Thinkion» no figura entre sus 58 proveedores. Con Factura A la tira pedía proveedor
(de una lista que mostraba seis, sin relación con el nombre), su CUIT y el número: sin los tres no dejaba
pagar. Junto con «que el número de factura no sea obligatorio» (ver `administracion-simple.md`).

**Qué cambió** (`pay-strip.tsx`, lo puro en `planilla-words.ts`):

- **El proveedor viene elegido** (`defaultStripSupplier`): el que se llama igual que el gasto fijo (por
  nombre o nombre de fantasía, sin mirar mayúsculas ni acentos) o, si no hay ninguno, uno nuevo con ese
  nombre («Thinkion · nuevo»). Se puede cambiar. Parecido no alcanza para elegir a uno que ya existe.
- **El desplegable muestra todos los proveedores**, no seis: arriba «"…" como proveedor nuevo», después
  los parecidos al nombre y atrás el resto. Escribiendo se busca, como siempre.
- **El número es opcional.** Sin número la factura se guarda igual y no entra al Libro IVA (la tira lo
  dice). La mitad de un número se avisa.
- **El CUIT de un proveedor nuevo es opcional mientras no haya número.** Con número la factura entra al
  Libro IVA y el libro lo pide: ahí sí avisa.
- **La foto** lee el QR y, si no aparece, la lee la IA: completa lo que encuentre (papel, número, monto y
  proveedor por CUIT o por nombre) y no pisa lo que no leyó.
- Tex sigue sin elegir proveedores: manda a la planilla, donde ahora viene elegido.

### Smoke manual (bar demo, 16/11/2026)

«Alquiler del local» (vencido, sin proveedor, $ 850.000): al tildarlo y elegir Factura A, Proveedor
arranca en «Alquiler del local · nuevo», CUIT y N.º figuran como opcionales, y «Cargar pago · $ 850.000»
queda habilitado sin escribir nada. Debajo dice «Sin el número, la factura no entra al Libro IVA ni se
toma su IVA…» y «Alquiler del local queda como proveedor…». El desplegable trae los 14 proveedores del
bar de ejemplo, con «"Alquiler del local" como proveedor nuevo» primero.

## Addendum 02/12/2026 — Lo pagado esta semana, y «Listo» también si se pagó de más

> Pedido de Tomás: una columna «Pagado esta semana» y que «Esta semana» diga «Vence esta semana». Y en el plan, «si yo pagué
> más de lo presupuestado, que me lo ponga listo también»; si pagó menos, lo que falta.

**Proveedores** (Compras y pagos). «Esta semana» pasó a llamarse **«Vence esta semana»** y hay una columna nueva,
**«Pagado esta semana»**: lo pagado a cada uno de lunes a domingo, con los pagos y lo que se pagó en el momento de comprar.
Es la misma cuenta que «Pagó» en el Plan de la semana (`lib/accounting/queries/paid-week.ts`), de la sucursal que se mira, y
la ve también quien tiene solo compras y pagos (el Encargado). En el celular va abajo del nombre.

**Plan de la semana.** Cada fila dice **«Listo»** si se pagó lo presupuestado o más (con cuánto fue de más, si fue), y si no,
**cuánto falta**. Una diferencia de centavos no cuenta: la planilla muestra pesos enteros (San José: presupuesto $ 915.574,
pagado $ 915.575,29, decía «Te pasaste $ 1»). «Falta pagar» es la suma de esa columna: lo pagado de más a uno no tapa lo que
le falta a otro. Mirando «Todas», un proveedor con presupuesto en las dos sucursales salía repetido: ahora es una fila.

Pruebas: `tests/lib/administracion-plan-semana.test.ts` y `tests/lib/administracion-libreta.test.ts`.

## Addendum 07/12/2026 — Gastos fijos que se pagan en partes (adelantos)

> Audio de los socios: «nosotros nuestros sueldos los cargamos como gasto fijo y ahí les hice un pago de 112.500. Yo
> necesito que figure como un adelanto, únicamente esos conceptos» (los seis «Sueldo …» de los socios, $ 2.200.000 cada
> uno, que vencen el 20).

Hasta acá cualquier pago de un gasto fijo daba por cargado su vencimiento: $ 112.500 contra un sueldo de $ 2.200.000
dejaba el mes «pagado» y la planilla preguntaba «Calculabas $ 2.200.000. ¿Era eso?». Ahora cada gasto fijo puede
**pagarse en partes** (apagado de fábrica). Con eso prendido:

- **Un pago que no llega al monto es un adelanto.** El vencimiento sigue pendiente: «Adelanto $ 112.500 · falta
  $ 2.087.500», con el casillero a medias. Pasada la fecha, «Lo debés · venció hace N días · adelantaste …, falta …».
  Con varios, «Adelantos $ X» (lo que suman). El «⋯» trae «Ver el adelanto» (el último).
- **El que completa el monto lo da por cargado**, como siempre: el renglón queda «Pagado» y su comprobante es el último;
  los importes del vencimiento son la suma de todo lo que lo cubrió.
- **La tira pregunta «¿Cuánto pagás?»**, con lo que falta de entrada y seleccionado (Enter paga lo que falta). La celda
  Monto sigue siendo el monto de siempre y no se toca; lo que lee la foto va a la tira. Debajo dice «Queda como adelanto:
  después faltan $ X», «Con esto completás los $ Y» o «Son $ Z más de lo que falta».
- Con un adelanto, «Este mes no se paga» no se ofrece.
- **«¿Era eso?» tiene otra respuesta: «No, fue un adelanto».** Prende la opción y la base convierte ese pago en un adelanto:
  el vencimiento vuelve a quedar pendiente por lo que falta. Solo si ese pago es el del último vencimiento y no pasó nada
  después (y su mes está abierto). No tiene «Deshacer»: apagar la opción no vuelve a dar el mes por pagado.
- **La ficha** tiene el interruptor «Se paga en partes» (encima de «En pausa»). Prenderlo hace la misma conversión.
- **Tex** propone pagar lo que falta y su tique dice «Ya adelantaste» y si queda como adelanto; `ver_gastos_fijos` dice
  `adelantado` y `se_paga_en_partes`.
- El Resumen, el totalizador de la hoja, «Plata que viene», «Gastos fijos por cargar» y el cierre del mes cuentan lo
  adelantado como pagado y muestran lo que falta.

**Base** (migración `20261207203506_acc_gastos_fijos_adelantos`, por parches sobre el texto de producción):

- `acc_recurring_expenses.allows_advances` y `acc_documents.recurring_due` (qué vencimiento cubre cada comprobante; vacío
  en los de antes). Los comprobantes siguen inmutables: `recurring_due` solo cambia bajo la marca `acc.recurring_due` de la
  transacción (como `acc.branch_move`).
- `private.acc_write_document`: el comprobante de un gasto fijo cubre el vencimiento pendiente; si el gasto fijo se paga en
  partes y lo cargado para ese vencimiento (la suma de los totales vigentes) no llega al monto, no mueve nada (adelanto).
  **Un cambio para todos:** corregir un comprobante de un vencimiento que ya pasó (no el último) ya no corre el próximo
  vencimiento (antes lo corría otra vez).
- `private.acc_recurring_parts`, después de guardar o saltear un gasto fijo: los adelantos siguen al vencimiento pendiente
  si se movió (otro día, «Saltear», «Volver a dejarlo pendiente»; los de un mes cerrado quedan donde estaban), al prender
  la opción convierte el pago de menos del último vencimiento, y si los adelantos ya llegan al monto (bajó el monto) da el
  vencimiento por cargado.
- `acc_report_recurring_status` (se borró y se creó de nuevo: columnas nuevas al final): `advance_cents`, `advance_count`,
  `advance_document_id`, `advance_date`; los importes del vencimiento cargado suman lo que lo cubrió.
- `acc_report_cash_projection`, `acc_report_summary` y `acc_report_close_checklist` descuentan lo adelantado.

**Lo que no hace:** con el monto variable (sin monto) no hay adelantos: el primer pago carga el mes. Un adelanto con
factura en cuenta corriente cuenta su total para llegar al monto. Subir el monto de un mes ya cargado no lo vuelve a dejar
pendiente (sigue «¿Era eso?»). En el celular el renglón muestra «Adelanto $ X» sin el «falta» (como «Pagaste $ X»).

**HUB:** el 07/12 quedó prendido en los seis sueldos de los socios; el pago #354 de Ezequiel Fuica pasó a ser el adelanto
del 20/12 (falta $ 2.087.500).

Pruebas: `tests/lib/administracion-gastos-fijos-adelantos.test.ts`, `…-adelantos-lectura.test.ts` y
`tests/rls/acc-gastos-fijos-adelantos.test.ts` (corre en CI).

### Smoke manual (bar de ejemplo, 07/12/2026, con la base aplicada)

1. «Sueldo QA Socio A» ($ 2.200.000, vence el 20/12, se paga en partes): tildar → la tira trae «¿Cuánto pagás?» con
   2.200.000 seleccionado; escribir 112.500 → «Queda como adelanto: después faltan $ 2.087.500» →
   Cargar pago (aceptar «Caja quedaría en −$ …» y «Ya cargaste algo igual») → el renglón dice «Adelanto $ 112.500 · falta
   $ 2.087.500» y el casillero queda a medias. El «⋯» ofrece «Ver el adelanto» y no «Este mes no se paga».
2. Tildar otra vez → la tira trae 2.087.500 y «Con esto completás los $ 2.200.000» → Cargar pago → «Pagado el 07/12».
3. «Sueldo QA Socio B» (sin la opción) con un pago de $ 112.500 → «Pagaste $ 112.500 · Calculabas $ 2.200.000. ¿Era
   eso?»; el «⋯» trae «Sí, dejar $ 112.500» y «No, fue un adelanto» → tocar la segunda → «Listo: quedó como adelanto. De
   «Sueldo QA Socio B» faltan $ 2.087.500.» y el renglón pasa a «Adelanto $ 112.500 · falta $ 2.087.500». Su ficha muestra
   «Se paga en partes» prendido.
4. En el celular (390 × 844), la tira pone «¿Cuánto pagás?» arriba de todo, a lo ancho.
