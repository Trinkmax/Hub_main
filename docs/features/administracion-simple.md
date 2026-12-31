# Administración simple (noviembre de 2026)

Pedido de Nacho del 04/11/2026: aplicar todo lo que se habló en la reunión del 29/10 con Silvia (contadora) y los
socios, y rearmar Administración porque los socios «sienten que está complejo de usar, las cosas muy dispersas». Tiene
que parecerse a un sistema contable tradicional (Silvia usa TimeSuite, de TIME Informática) y simplificarles la
operativa. «A veces menos es más». Y después de ver un primer prototipo: «siento que hay muchas cosas en el nav bar.
Que sea simple, sin perder calidad; arrastrar comprobantes y buenas animaciones se quedan; que se vea como un
tradicional no quiere decir que debe ser feo».

- Transcripción: `~/Downloads/HUB_reunion_2026-10-29_transcripcion.md` (borrador automático).
- Prototipo aprobado («Sí, construilo»): https://claude.ai/artifact/LCu8o9ggD7NqeMrEFbAHLK. Código en
  `/private/tmp/claude-501/-Users-ignaciobaldovino-Hub-main/cf7b1c25-7cf0-4c74-9595-c0ca14adfce3/scratchpad/prototipo/index.html`:
  cada pantalla es una función `V.<nombre>` en vanilla JS (`V.semana`, `V.fijos`, `V.sumas`…) y la pantalla «Lo que
  pidieron» lista los 30 pedidos. Es la referencia de forma y de textos.

> **Desde el 18/12/2026 la sección Contabilidad está apagada** (interruptor `books`) y cargar una compra o un pago pide lo justo.
> Lo de acá que habla de asientos, libros, IVA y «Devengar» vale con ese interruptor prendido. Ver
> [`administracion-sin-contabilidad.md`](administracion-sin-contabilidad.md).

## Decisiones de Nacho (no reabrir)

- Seis palabras arriba: **Resumen · Compras y pagos · Gastos y sueldos · Ventas · Caja · Contabilidad**, engranaje
  (Ajustes) y **+ Cargar**. Lo demás son solapas de su sección.
- **Importar sale del menú**: se arrastra un archivo a cualquier pantalla y se reconoce solo.
- **Silvia reimputa y hace asientos**. No carga compras, pagos ni ventas.
- Nombres de carga, como ya tienen educado al equipo: **Compra** (me llegó y la pago después, va primera), **Compra y
  pago** (la pagué en el momento), **Pago**.

## Decisiones técnicas

- **Un solo libro.** En la reunión se habló de que lo no facturado «no le llegue» a Silvia y de cuentas de terceros
  para no facturar. No se construyen libros que oculten movimientos: la marca con/sin factura filtra listados y ventas;
  diario, mayor y sumas y saldos muestran todo. El Libro IVA solo tiene comprobantes fiscales, como siempre.
- **«Mover plata» sale del frente, no se borra.** Queda en el menú «⋯» de cada cuenta (Transferir a otra cuenta), porque
  un depósito al banco lo necesita para que el saldo cierre.
- **Leer la factura** es, primero, leer su QR de ARCA (exacto y gratis). Si el QR no aparece (reclamo de los socios del
  16/11/2026: «raras veces detecta»; además un tique o una factura de talonario no lo traen), la foto se lee **con IA**
  (`readInvoicePhoto` → `lib/accounting/server/invoice-reader.ts`): la foto viaja achicada, vuelve una PROPUESTA
  (proveedor por CUIT o por nombre, papel, número, fecha y total) y la pantalla pide revisarla; nada se guarda solo. Lo
  que la IA devuelve no se cree tal cual (`readFromAi` descarta un CUIT que no valida, una fecha del futuro, medio
  número). Necesita `ANTHROPIC_API_KEY`: sin la clave sigue leyendo solo el QR. Tope de 30 lecturas cada 10 minutos por
  persona. Está en la compra, en la tira de gastos fijos y en «Nuevo gasto» (botón «Leer la foto» del encabezado:
  `quickExpenseFromRead` propone proveedor, papel, número, fecha y monto sin pisar lo que la persona ya escribió; la
  foto queda adjunta al gasto). El aviso de «esa factura ya está cargada» funciona igual con lo leído.
- **El número de la factura no es obligatorio** (pedido de los socios, 16/11/2026; migración `acc_factura_sin_numero`):
  en una COMPRA van el punto de venta y el número, los dos, o ninguno. Sin número se guarda igual, no entra al Libro
  IVA y no se le toma el IVA (el total va entero a la imputación); lo que solo existe en el libro (IVA por renglón,
  percepciones, la factura de comisiones) sí pide el número. Es la regla que ya tenía el tique desde el 29/10. Lo que
  emite el bar sigue llevando número siempre. El punto de venta que **propone el sistema** (el de la última factura de
  ese proveedor) no cuenta mientras nadie escriba el número (`voucherParts`): antes dejaba el número «a medias» y
  trababa el guardado por algo que la persona no había tipeado. Un punto de venta escrito a mano sin número sí avisa.
- **Cuotas con tarjeta** (pedido de los socios, 16/11/2026: «en medio de pago, cuota como una opción individual»;
  migración `acc_cuotas_tarjeta`). Al pagar con una cuenta de tipo «Tarjeta de crédito» aparece «¿En cuántas cuotas?»
  (`InstallmentsField`: 1 pago, 3, 6, 9, 12 u «Otra», hasta 48) en «Nuevo gasto», en la compra pagada en el momento, en
  «Pagar» y en la tira de gastos fijos. Es un **dato del pago**, no contabilidad: la deuda con la tarjeta entra entera
  el día de la compra, como siempre, y las cuotas dicen cómo se va a pagar. Se anota DESPUÉS de guardar
  (`saveCardInstallments` → `setCardInstallments` → RPC), sobre el comprobante del paquete que movió la tarjeta (el
  gasto, o el pago de una compra); si esa anotación falla, el pago queda y se avisa. Se lee en la ficha del comprobante
  («Quedó en Visa, en 3 cuotas»; en la factura, «La pagaste en el momento, con Pago #N, en 3 cuotas») y en los
  movimientos de la tarjeta («Pago · 3 cuotas»). No reparte la deuda por mes ni proyecta resúmenes.
- **Impuestos automáticos** (`lib/accounting/taxes.ts`, Ajustes › Impuestos): Ingresos Brutos y Comercio e Industria van
  dentro del asiento del cierre del día (`buildSalesClose`), y el impuesto al cheque es un `bank_expense` en el mismo
  bundle del pago (`withBankTax`, marcado con `AUTO_BANK_TAX_NOTE`). Base por defecto: lo facturado sin IVA.
- **Sueldos:** cada adelanto o pago es un `cash_movement` D Sueldos a pagar [Personal] / H la caja. «Devengar el mes» es
  un asiento manual D Sueldos y jornales / H Sueldos a pagar [Personal]. El saldo de la planilla sale del sueldo menos
  lo pagado.
- **Reimputar** cambia la cuenta de un renglón de imputación con el mes abierto, con historia y auditoría
  (`acc_reimpute_line`). No toca importe, proveedor, partidas ni IVA.

## Contrato visual

Todo lo nuevo sale de `components/administracion/planilla/` y de los tokens que ya existen. **No tocar**
`components/ui/*` ni los valores de tokens existentes.

Una pantalla es: `SimplePage` › (`PlanillaBar`) › (`Totalizer`) › `Planilla`.

- **Sin** `AdmHeader` con bajada, `ViewPills`, `HeroPanel`, «¿Cómo se calcula?», tarjetas adentro de tarjetas, ni
  oraciones que expliquen lo que el número ya dice. Las solapas las dibuja `AdmNav`: una página **no** dibuja las suyas.
- El título de la pantalla es la solapa. Cada página igual lleva su `<h1 className="sr-only">`. Las pantallas de tarea
  (cargar algo, el cierre, una ficha) sí llevan `<h1 className="font-serif text-2xl font-semibold tracking-tight">`.
- **Números en la tipografía de los datos** (Inter, `tabular-nums`, ya lo trae `PTable`), nunca en Fraunces. La plata en
  columnas alineada a la derecha con `formatCentsShort`; en los libros, con centavos (`formatCents`).
- La UI **siempre** muestra y pide pesos; la base guarda centavos. La conversión va en el borde del formulario.
- Colores solo por token (`text-destructive` vencido, `text-warning-text` por vencer, `text-success` pagado): tiene que
  verse bien en claro y en oscuro.
- Acciones de fila con `ROW_ACTION` (aparecen al pasar; en táctil, siempre). En filas: `Button size="sm"
  variant="outline"`. Máximo una acción primaria por pantalla.
- Celdas que se escriben: `CELL_INPUT`, con `aria-label`, guardan al salir del campo y Enter pasa a la de abajo.
- **El total lleva la doble raya** (`PTotalRow`).
- Movimiento donde ayuda, y con `prefers-reduced-motion` respetado: `adm-rise` (ya lo trae `SimplePage`), `MoneyTicker`
  (ya lo trae `Totalizer`), `Stamp thud` al pagar, `adm-land` / `adm-scan` / `adm-flash` al llegar una foto. Con `motion`
  (`motion/react`) lo que haga falta. Nada de animaciones en filas al cargar la tabla.
- Mobile: tablas con scroll horizontal adentro de su contenedor (ya lo hace `PTable`), nunca la página. En celular,
  las celdas y botones cómodos para el pulgar.
- Vacío: una oración y un botón, adentro de la misma planilla. El bar real está casi vacío: diseñar primero ese estado.
- Errores: mensaje accionable con reintento. Copy en rioplatense, corto, sin rayas largas; igual que el prototipo.

## Qué sigue valiendo

- Las rutas viejas no se rompen: `?tab=` de Ventas, `/libros`, `/importar/*`, `?accion=` de las hojas.
- La lógica contable no se toca salvo lo que dice este documento: los formularios mandan lo mismo.
- Permisos: `requireAccountingAccess`, `canWrite`; la contadora ve todo sin botones de carga (salvo reimputar y asientos).
- Lo que ya existía y no se usa todos los días no se borra: va a un «⋯», a una fila de pie o a Ajustes.

## Backend ya aplicado en producción

Migraciones `20261104120000`–`120800`. Lo que queda disponible:

| RPC | Para qué |
|---|---|
| `acc_reimpute_line(p_tenant_id, p_line_id, p_account_id, p_reason)` | Reimputar. Dueños con acceso y contadora. Errores: `period_closed`, `line_not_reimputable`, `line_account_invalid`, `account_unchanged`, `document_voided`. |
| `acc_report_imputation_flags(p_tenant_id, p_from, p_to)` | Renglones cuya cuenta no es la habitual de su proveedor o gasto fijo. |
| `acc_save_payment_budget(p_tenant_id, p_week_start, p_items)` | Celdas del Plan de la semana: `[{party_id, amount_cents}]`. `p_week_start` es lunes. |
| `acc_report_week_plan(p_tenant_id, p_week_start)` | Por proveedor: `party_id, party_name, party_kind, default_voucher_type, debt_cents, overdue_cents, purchased_cents, paid_cents, budget_cents`. |
| `acc_save_employee(p_tenant_id, p_employee)` | `{id?, name, pay_frequency: 'monthly'\|'biweekly', active, notes}` → `{id}`. |
| `acc_save_employee_salary(p_tenant_id, p_employee_id, p_month, p_salary_cents)` | El sueldo desde ese mes. |
| `acc_payroll_prepare_movement(p_tenant_id, p_client_ref, p_employee_id, p_month, p_kind)` | Antes de postear el `cash_movement` con ese `clientRef`. `p_kind`: `advance`, `payment`. |
| `acc_payroll_prepare_accrual(p_tenant_id, p_client_ref, p_month)` | Antes de postear el asiento de «Devengar». |
| `acc_report_payroll(p_tenant_id, p_month)` | `{month, employees: [{id, name, pay_frequency, active, notes, salary_cents, advances_cents, paid_cents, movements: [{document_id, kind, date, amount_cents, treasury}]}], accrual: {document_id, date, amount_cents} \| null}`. |
| `acc_save_tax_settings(p_tenant_id, p_settings)` | `{auto, iibb_bp, municipal_bp, bank_tax_bp, base}`. Usar `taxSettingsPayload`. |
| `acc_set_treasury_bank_tax(p_tenant_id, p_treasury_id, p_value)` | Si la cuenta cobra el impuesto al cheque (`null` = según el tipo). |
| `acc_upload_link_create(p_tenant_id, p_link_id, p_token_hash, p_slots, p_expires_at)` | `p_slots`: `[{path, token}]` con URLs firmadas. Devuelve `{id, stale_paths}`. |
| `acc_upload_link_files_list(p_tenant_id, p_link_id)` | Lo que subió el celular. |
| `acc_upload_link_open(p_token)` | Público. `{ok, reason?, tenant_name, bucket, uploaded, slots}`. |
| `acc_upload_link_add(p_token, p_path, p_file_name, p_mime_type, p_size_bytes)` | Público. |
| `acc_upload_link_close(p_tenant_id, p_link_id)` | Al terminar. |
| `acc_set_card_installments(p_tenant_id, p_bundle_id, p_installments)` | Migración `20261116141226`. Anota en `acc_card_installments` las cuotas (2–48; `1` borra el dato) de los comprobantes vigentes de ese paquete que movieron una tarjeta de crédito. Devuelve `{documents}`; si el paquete no pagó con tarjeta, `0` y no hace nada. Solo quien escribe. La tabla se lee con la política de lectores (`getCardInstallments`). |

Un `payment` puede llevar `recurringExpenseId`: pagarle a Rentas o a la Municipalidad deja pagado su gasto fijo sin
cargar el gasto de nuevo (ya se devengó en cada cierre).

En `PostingContext`: `ctx.settings.taxSettings`, `ctx.treasuries.get(id).chargesBankTax`, `ctx.parties.get(id).systemKey`.
Partícipes del sistema: `personal` (Sueldos a pagar), `rentas` (IIBB a pagar), `municipalidad` (Comercio e Industria a
pagar). La contadora puede usar `postManualEntry`. Ninguna compra exige punto de venta ni número: van los dos o
ninguno (`voucherNumberIncomplete`), y al Libro IVA entra solo la que trae número (`entersIvaBook`).

## Por sucursal (23/11/2026)

Pedido: Piojo pagó un gasto fijo con el Cerro elegido y quedó pagado también en Alta Córdoba. Decisión de Nacho:
**misma empresa** (un CUIT, un libro para Silvia), cada sucursal con lo suyo y «Todas» suma.

- **Por sucursal** (la píldora de arriba filtra): Compras y pagos, Gastos fijos (con su fila de sueldos), Caja y la
  ficha de cada comprobante. Siguen «Todo el bar» hasta la entrega siguiente: Resumen, Ventas, Sueldos,
  Contabilidad y Ajustes (salvo la sucursal de cada caja). Ventas y el Resumen pasaron a ser por sucursal en la
  segunda parte (abajo).
- **Base** (`20261123160922_acc_sucursales`): `branch_id` en `acc_documents` (vacía = de todo el bar: IVA, ejercicio,
  asientos manuales), `acc_treasury_accounts` (vacía = de todo el bar: Mercado Pago, bancos, tarjetas),
  `acc_recurring_expenses`, `acc_employees`, `acc_sales_targets`, `acc_payment_budgets`. Lo histórico quedó en la
  principal. `private.acc_document_branch` decide la sucursal de cada comprobante (la pedida, la del gasto fijo, la
  del corregido, la principal; vacía en `manual`) y `treasury_other_branch` frena mover una caja de otra sucursal
  (salvo «Mover plata»). Diez informes reciben `p_branch_id` (vacío = lo de siempre).
- **El pago de un gasto fijo** va siempre a la sucursal del gasto fijo y ofrece sus cajas y las de todo el bar.
- **«Cambiar de sucursal»** (`acc_set_document_branch`): dueño con carga, mes abierto, auditado; no toca montos ni el
  libro. Cambiar la sucursal de un gasto fijo mueve sus pagos.
- **En «Todas»**: etiqueta de sucursal en cada renglón y barrita bajo los totales; Cargar pide la sucursal.
- **Tex** mira y prepara en la sucursal elegida; en «Todas» pregunta cuál.
- Prueba de integración: `tests/rls/acc-branches.test.ts`.

**Smoke (23/11, bar de ejemplo, dueño de prueba):** con el Cerro elegido, tildar «Alquiler del local» propone
«Caja Cerro»; al cargar el pago queda PAGADO en el Cerro y el «Alquiler del local» de Alta Córdoba sigue vencido
(comprobante #158, sucursal Cerro). Caja en el Cerro muestra «Caja Cerro» y las cuentas de todo el bar, no la caja
de Alta Córdoba. «Nuevo gasto» en «Todas» pide la sucursal.

## Por sucursal, segunda parte (25/11/2026)

Lo que faltaba antes de que abra el Cerro: el cierre del día, Ventas y el Resumen.

- **Por sucursal**: Ventas entera (cierre del día, planilla del mes, Proyección y objetivos, «lo que entró», neto por
  medio, facturado, facturas de venta, cobros y cuentas a cobrar), el plan de pagos de la semana (Compras › semana) y
  el Resumen de Administración. Siguen de todo el bar: Sueldos, Contabilidad (también el cierre de mes, que detalla
  por sucursal los cierres del día que faltan), Ajustes y la guía.
- **Un cierre del día por sucursal** (por día y turno). El medio «Efectivo» apunta a una caja en efectivo (en HUB,
  «Caja Efectivo», de Alta Córdoba): en el cierre de otra sucursal el efectivo va a la caja en efectivo de ESA
  sucursal. Si no tiene, el renglón del efectivo se apaga y lleva a Ajustes › Cajas. La precarga del punto de venta y
  los últimos números facturados son de la sucursal del cierre. En «Todas», la pantalla del cierre pide primero la
  sucursal.
- **Objetivos, «lo que entró» y plan de pagos**: cada sucursal carga lo suyo (también su parte de Mercado Pago y del
  banco, que son de todo el bar). En «Todas» se suman y los objetivos no se editan (son una suma).
- **Desde cuándo debe cierres una sucursal**: desde su fecha de apertura (`branches.opened_on`); si no tiene, la
  principal desde el arranque de los libros y otra sucursal desde su primer cierre. Antes, Ventas y el Resumen no le
  reclaman nada.
- **Base** (migración `20261126183104_acc_sucursales_ventas`, aplicada el 26/11): `acc_daily_cash_counts.branch_id`; la sucursal en la clave de
  `acc_sales_targets`, `acc_payment_budgets` y del cierre del día (`adoc_close_day_uq`, `daily_close_exists`);
  `acc_validate_line` acepta la caja en efectivo de otra sucursal en lugar de la del medio (la guarda
  `treasury_other_branch` asegura que sea la del cierre); `p_branch_id` en `acc_save_daily_cash`,
  `acc_save_sales_targets`, `acc_save_payment_budget`, `acc_report_sales_projection` (+ `closes_due`),
  `acc_report_sales_summary`, `acc_report_net_by_method`, `acc_sales_range_defaults` y `acc_report_summary`;
  `acc_branch_close_starts` (desde cuándo debe cierres cada una); el checklist del cierre de mes suma `branches` a
  los cierres que faltan.
- **Tex** lee y prepara ventas, cierres y el Resumen en la sucursal elegida; en «Todas» pregunta cuál.
- Prueba de integración: `tests/rls/acc-branches-ventas.test.ts`.
- **Ensayo contra la base real** (26/11, en una transacción que se deshace sola): los 25 informes de HUB y del bar de
  ejemplo dan igual en «Todas» con la sucursal vacía; cada función queda con una sola firma y ninguna la puede llamar
  `anon`. En el bar de ejemplo: un cierre del Cerro el 03/11 entra (Alta Córdoba ya tenía el suyo) y un segundo se
  frena (`daily_close_exists`); el efectivo en la caja de la otra sucursal se frena para los dos lados
  (`treasury_other_branch`); objetivos, plan de la semana y «lo que entró» quedan por sucursal y «Todas» suma; el
  Cerro debe cierres recién desde su primer cierre. Ojo: el Resumen muestra hasta 8 avisos; en el bar de ejemplo, en
  «Todas», los llenan los pagos vencidos y el de cierres no entra (igual que antes de la migración).

## Ventas: las señas cuentan y el total compara los mismos días (27/12/2026)

Dos pedidos de Franco (25/12/2026) sobre Ventas › Proyección:

> «Las señas no la suma como ventas del día y debería.»
>
> «Ese 85 % es cuánto vamos del total de venta y lo que necesitamos es cómo venimos vs. el objetivo de los mismos días
> que vamos sumando. Ponele que el objetivo del 1 de diciembre hasta hoy da 100 mil, y vamos 110 mil: debería decir
> 10 %.»

**Las señas.** Lo que se descontó de las cuentas como seña es venta de esa noche: la mesa lo consumió. La planilla la
suma a la venta bar, con cierre o sin él.

- **De dónde sale.** Del punto de venta (`pos_sales_days`, `deposit_cents`). El cierre no la trae a propósito: esa
  plata entró otro día. Cobrado + señas = lo consumido, cuenta por cuenta.
- **Qué día.** El día en que se descontó, no el que se pagó.
- **Dos veces, nunca.** Si el bar prendió el medio «Seña aplicada» y la cargó en el cierre, vale la más grande de las
  dos (`closeDepositCents`; se leen de los cierres vigentes, sin los anulados).
- **«Ventas contra caja» la deja afuera**: no entró esa noche.
- **Dónde se ve.** «Con señas: $ X» debajo de Venta bar, una columna en «Ver detalle» (solo si hay) y, en la noche
  abierta, de qué está hecho el número.
- **Quién.** Quien ya veía lo del punto de venta en Ventas (`projectionUsesPos`). La contadora, solo los cierres.

**El total.** El renglón pasó a ser «Total al 26/12»: lo vendido hasta el último día terminado contra el objetivo de
ESOS días. El porcentaje es la diferencia, con signo y palabras: «+14 % arriba del objetivo».

- **Qué días entran** (`toDate` y `summary.pace` en `lib/accounting/projection.ts`): los que terminaron y tienen su
  venta. La noche en curso, no. Un día sin cargar tampoco, y tampoco su objetivo: se dice cuál falta («falta el 26/12
  de Alta Córdoba»). En «Todas» se mira sucursal por sucursal (`withBranchParts`).
- **Un día con ventas y sin objetivo** suma igual a lo vendido, como en «Falta vender».
- **Todo el renglón es de los mismos días**; el objetivo del mes entero va abajo, en chico.
- **«Falta vender»** sigue siendo contra el mes, con una barra: el riel es el objetivo del mes y la marca, dónde había
  que estar hoy.
- **El porcentaje de cada día no cambió**: lo vendido sobre el objetivo de ese día (114 %, 97 %).
- **Tex** contesta «¿cómo venimos?» con `contra_objetivo_a_hoy`; lo vendido sobre el mes entero va aparte
  (`parte_vendida_del_objetivo_del_mes`).

De paso se arregló «Ver cierre» en Ventas y la ficha del comprobante de un cierre, que daban error desde el 20/12: el
ticket usaba `useBooks()` sin `'use client'`. Lo cuida `administracion-sin-contabilidad.test.ts`.

**Smoke (27/12, bar de ejemplo, dueño de prueba):** Ventas en «Todas», Alta Córdoba y el Cerro, en la compu y en el
celular: el total dice hasta qué día llega, qué falta y el porcentaje de los mismos días; Alta Córdoba + Cerro =
«Todas», en Ventas y en el Resumen. «Ver detalle» muestra la columna Señas. Un día con cierre y señas abre y dice
«$ X del cierre y $ Y de señas cobradas antes».

Código: `lib/accounting/projection.ts` (las cuentas), `lib/accounting/queries/projection.ts` (las lecturas),
`ventas/_lib/planilla.ts` (los textos). Pruebas: `administracion-proyeccion`, `administracion-ventas-*`.

## Sueldos por sucursal (30/11/2026)

Pedido de Nacho: «que se separen las partes de los sueldos también». Sin migración: la base ya lo tenía
(`acc_employees.branch_id` desde el 23/11, `acc_report_payroll` con `p_branch_id` y `acc_save_employee` que acepta
`branch_id`); faltaba que la pantalla y Tex lo usaran.

- **Mirando una sucursal**: la planilla es la de su gente (y sus movimientos, salgan de la caja que salgan); la
  bandeja «De la caja del salón», la de su salón. Alguien nuevo trabaja ahí.
- **En «Todas»**: toda la gente, con la etiqueta de su sucursal; debajo de cada número del totalizador, la parte de
  cada sucursal. Agregar a alguien pide dónde trabaja.
- **Pasar a alguien de sucursal**: Editar › «Trabaja en». Lo que ya se le pagó queda donde está (los comprobantes no
  se mueven); desde ahí, la planilla lo muestra en la nueva. En una edición la sucursal viaja solo si cambió: mandarla
  vacía lo pasaría a la principal (`employeeRpcPayload`).
- **«Devengar», uno por mes y por sucursal** (Nacho: «uno por sucursal»; quién está en cada una lo pasan los socios
  desde Editar › «Trabaja en»). Ver abajo.
- **Tex**: `ver_sueldos` lee la de la sucursal que se mira (en «Todas», con la sucursal de cada uno);
  `preparar_empleado` da de alta en la que se mira (en «Todas», pregunta) y con `sucursal` en una edición lo pasa.
  Busca a la persona en todo el bar, para no repetirla aunque trabaje en otra.
- Lo de la caja (adelantos, pagos, horas extra) ya iba a la sucursal de la caja o, si es de todo el bar, a la de la
  persona (`payrollBranchId`).
- Pruebas: `tests/lib/administracion-sueldos-sucursal.test.ts` y las de la planilla y de Tex.

### Devengar por sucursal (30/11/2026)

«Devengar» es el asiento manual D Sueldos y jornales / H Sueldos a pagar [Personal] a fin de mes, anotado en
`acc_payroll_accruals` (`acc_payroll_prepare_accrual`) y posteado por el camino de siempre. Ahora:

- **Mirando una sucursal** se devenga esa: suma solo los sueldos de su gente y el comprobante lleva su `branch_id`
  (`payrollAccrualValues` con `branch`; la base respeta la sucursal pedida en un asiento manual,
  `private.acc_document_branch`). El concepto dice cuál: «Sueldos de noviembre de 2026 · Cerro».
- **En «Todas»**: una línea por sucursal con gente (o con su asiento): su sello «Devengado» con el asiento, o su botón
  «Devengar noviembre · $ …» con lo que suma su gente (`branchAccruals`). No hay «Devengar las que faltan»: con dos
  sucursales son dos botones, cada uno con su confirmación.
- **Quedan fijos los sueldos de la sucursal devengada**, no los de la otra (`employeeAccrued`). Para cambiarlos, se
  anula su asiento, como siempre.
- **Lo de antes** (un asiento sin sucursal: el de noviembre del bar de ejemplo; HUB no tenía ninguno) vale para
  todas: en «Todas» se ve un solo sello, como antes. Un bar de una sola sucursal devenga la planilla entera, sin
  sucursal, como siempre.
- **Cierre de mes**: el mes está devengado cuando lo está cada sucursal con sueldos; si falta una, «Falta devengar
  sueldos de noviembre en 1 sucursal» (`payrollMonthStatus`, `payrollLine`). Tex lo dice igual.
- **Tex**: `preparar_devengar_sueldos` devenga la sucursal que se mira (en «Todas», pregunta; acepta `sucursal`) y el
  tique lleva el renglón «Sucursal». `ver_sueldos` dice `devengado` de la que se mira y, en «Todas»,
  `devengado_por_sucursal`.
- **Base** (migración `acc_sueldos_devengar_por_sucursal`): `acc_report_payroll` devuelve además `accruals`, los
  devengamientos vigentes del mes con su `branch_id` (mirando una sucursal, los suyos y los de todo el bar);
  `accrual` sigue siendo el último, para lo de antes. Es un parche sobre el cuerpo con candado md5 del `prosrc`
  (el mismo en producción y en el CI). No borra nada ni toca permisos. Con la base de antes (sin `accruals`) la
  pantalla y Tex no devengan por sucursal («todavía no está disponible»): el de una se leería como de todas.
- **Sin candado en la base** contra dos asientos de la misma sucursal y mes (tampoco lo había antes): lo evita la
  pantalla (el sello reemplaza al botón) y Tex («ya están devengados»).
- Si alguien cambia de sucursal después de devengar, su sueldo de ese mes ya quedó en el asiento de la otra.
- Pruebas: `tests/lib/administracion-sueldos-sucursal.test.ts` (lo puro), `administracion-sueldos-planilla.test.tsx`
  (la pantalla con dos sucursales), `tex-sucursales.test.ts` (Tex), `administracion-fin-de-mes.test.ts` (el cierre) y
  `tests/rls/acc-simple.test.ts` (`accruals` en el informe).

## Sueldos: cuándo vencen y el día en que cobra cada uno (01/12/2026)

Audios de Tomi (30/11): «los gastos fijos de sueldo de noviembre se pagan el 6 de diciembre y yo lo veo en noviembre;
los de diciembre se pagan en enero, siempre es el 6», «que nos dé la opción de poner el vencimiento como le ponemos a lo
otro» y «que le podamos poner a cada uno cuándo cobra, porque cobran distintos días». La fila de sueldos de Gastos fijos
vencía siempre el último día del mismo mes, y la planilla solo muestra el mes de hoy y el que viene: en diciembre ya no
se veían los de noviembre que se pagan el 6.

- **La regla de todos** (`acc_settings.payroll_pay_day` + `payroll_pay_next_month`, `acc_save_payroll_schedule`): «el
  día N del mes siguiente» o «del mismo mes». Sin regla, lo de siempre (el último día del mes). Si el mes no tiene ese
  día, el último. HUB quedó con «el 6 del mes siguiente».
- **El día de cada uno** (`acc_employees.pay_day`): Sueldos › Editar › «Cobra el día» (vacío = el de todos). Cae en el
  mes que dice la regla de todos. Dar de baja no lo toca.
- **Gastos fijos**: la hoja de un mes trae los sueldos que VENCEN en ese mes (`payrollWorkMonthFor`): con la regla de
  HUB, la de diciembre muestra «Sueldos de noviembre» con fecha 06/12 y lleva a Sueldos de noviembre. Si alguien
  cobra otro día, una fila por fecha que dice quiénes (`payrollDueGroups`). Pasada la fecha con plata sin pagar, la
  fila dice «Vencido · falta $ X · venció hace N días» y suma al «Vencido» del totalizador (y a la barrita de cada
  sucursal en «Todas»). La fila sigue al final, como en la planilla de los socios. A quien carga, tocar la fecha abre
  «¿Cuándo vencen los sueldos?» con el día, «del mes siguiente / del mismo mes» y cómo queda la hoja; a la
  contadora se le ve como texto.
- **Sueldos**: cada persona dice «cobra el 06/12» (resaltado si tiene su día); el totalizador dice «Vencen el dom
  06/12» y el pie abre la misma tarjeta de la regla.
- **Resumen**: «Falta de fijos y sueldos» cuenta los sueldos que vencen este mes, igual que Gastos fijos.
- **Tex**: `ver_gastos_fijos` dice de qué mes son los sueldos, la regla, lo vencido y cada fecha; `ver_sueldos` dice
  cuándo vencen y quién cobra otro día; `preparar_empleado` acepta `dia_de_cobro` (0 = el de todos).
- **Base** (migración `20261201110457_acc_saldos_por_sucursal_y_dia_de_cobro`, parte B): las dos columnas de
  `acc_settings` y `acc_employees.pay_day` (checks 1–31), `acc_save_payroll_schedule` (con auditoría
  `acc_settings.updated`), `acc_save_employee` con `pay_day` (clave ausente = no se toca; vacía = el de todos) y
  `acc_report_payroll` con `pay_day` y `schedule`. La app lee la regla aparte (`getPayrollSchedule`) porque la
  necesita ANTES de pedir la planilla: dice qué mes de sueldos trae la hoja.
- Lo hizo un fork en paralelo (rama `feat/sueldos-dia-de-cobro`). Decisiones suyas: la fila sigue al final; «Sueldos
  del personal» si son del mismo mes y «Sueldos de noviembre» si son de otro; una fecha sin sueldos (solo un pago
  suelto) no hace fila pero suma en el totalizador; si la regla no se puede leer, la de siempre.
- Pruebas: `tests/lib/administracion-sueldos-vencimiento.test.ts` (lo puro y la hoja),
  `administracion-gastos-fijos-render.test.tsx`, `administracion-sueldos-planilla.test.tsx` y las de Tex.

## Saldos iniciales por sucursal (01/12/2026)

Pedido de los socios (30/11): «hay un apartado para cargar los saldos iniciales, pero no se puede seleccionar una sola
sucursal», y Tex no podía cargarlos: con la lista vieja de deudas de Alta Córdoba armó un asiento manual (de todo el
bar, contra «Resultados no asignados») que quedó en los libros pero no en Compras y pagos mirando Alta Córdoba.

- **Uno por sucursal.** Puesta en marcha › Saldos iniciales sigue al selector de arriba (`administracion/configurar`
  pasó a `PER_BRANCH` en `lib/branches/sections.ts`). Cada sucursal carga los suyos una vez: lo que había en sus cajas
  y lo que les debía a sus proveedores. El asiento de apertura lleva su `branch_id` (`postOpening` lo valida con
  `checkFormBranch`) y la fecha de arranque de los libros, como siempre.
- **Las cajas de todo el bar** (Mercado Pago, los bancos, la tarjeta) van con los saldos de la principal: tienen un
  solo saldo y así no se cargan dos veces. En el formulario de otra sucursal se dice dónde van
  (`treasuriesForOpening`, `sharedTreasuriesElsewhere` en `configurar/_lib/opening-branches.ts`).
- **Mirando «Todas»**: cada sucursal con su estado («Cargados el … por … · $ …» con «Ver el asiento #…», o
  «Pendientes» con «Cargarlos», que cambia el selector a esa sucursal). Mirando una que ya los tiene: que ya están,
  cómo se cambian (se anula el asiento y se cargan de nuevo) y las demás. Con todas cargadas, el «Listo» de siempre
  y el panel por sucursal abajo.
- **Una apertura sin sucursal** (de antes de separar; en la base no hay ninguna) vale para todas.
- **«Arrancar en cero»** sigue siendo de todo el bar: solo se ofrece mientras ninguna sucursal cargó los suyos.
- **El borrador** del navegador es uno por sucursal (`hub:acc:draft:apertura:<bar>:<sucursal>`).
- **Base** (migración `20261201110457_acc_saldos_por_sucursal_y_dia_de_cobro`, parte A): el índice único
  `adoc_one_opening_uq` (una apertura vigente por bar) pasó a `adoc_one_opening_per_branch_uq` (bar, sucursal,
  `nulls not distinct`); `acc_check_document` contesta `opening_exists` si ya hay una de esa sucursal o una sin
  sucursal; `acc_void_doc` deja `opening_status = 'pending'` solo si no queda ninguna; `acc_set_document_branch` no
  pasa una apertura a una sucursal que ya tiene la suya. `opening_status` sigue siendo del bar: con la primera
  apertura queda `posted` (los avisos de «Faltan los saldos iniciales» se apagan).
- **Tex**: `preparar_saldos_iniciales` (`lib/tex/tools/actions/saldos-iniciales.ts`) arma la apertura de una sucursal
  desde una lista pegada, con el motor de la pantalla (`buildOpening`) y la misma acción al confirmar (`postOpening`).
  Los renglones en $ 0 no van (los cuenta el tique), un monto negativo es un saldo a favor (del otro lado de la cuenta
  del proveedor), los proveedores que no encuentra se preguntan todos juntos y, si la sucursal ya los tiene, lo dice.
  `preparar_asiento` avisa que no es para esto.
- **HUB (01/12, con el «sí» de Nacho, como Ignacio Baldovino):** se anuló el asiento manual de Tex del 30/11 y se
  cargaron los saldos iniciales de Alta Córdoba (asiento #96, al 12/10/2026): 28 proveedores de la lista de Tomás,
  todos ya cargados (por nombre o nombre de fantasía; Branca = Magnum SA y Vittis Vino repartido entre American Wine
  Group y Vitis, como dijo Tomás), $ 31.302.573,42 de deuda sin vencimiento y $ 2 a favor de Duo Late. El Cerro no
  tiene los suyos. El ensayo, la carga y el mapa lista → proveedor quedaron en el scratchpad de la sesión
  (`saldos/mapa.mjs`, `saldos/carga-hub.sql`).
- Pruebas: `tests/lib/administracion-opening-branches.test.ts` (lo puro), `tests/lib/tex-saldos-iniciales.test.ts`
  (Tex de punta a punta con el motor) y `tests/lib/branches-engine.test.ts` (la sección por sucursal).

## Un pago a un proveedor siempre se imputa a la deuda (02/12/2026)

Pedido de Tomás (01/12): «hoy cargué un pago sobre un saldo que no está vencido en teoría, porque es el saldo inicial.
Necesito que todos los pagos se imputen a las deudas, nunca vamos a tener saldo a favor con ningún proveedor». La hoja
«Pagar» tildaba solo lo vencido y lo de la semana; el saldo inicial no tiene vencimiento, así que no quedaba tildado y
el pago a San José ($ 915.574,29) se guardó a cuenta: Compras y pagos mostraba «$ 915.574 a favor» al lado de la deuda.

- **La regla:** mientras se le deba algo a un proveedor, lo que se le paga va a sus deudas. Solo queda a cuenta lo que
  pasa de TODO lo que se le debe (un pago que llega antes que la factura), y eso se imputa solo cuando entra la compra.
- **El orden:** de la deuda más vieja a la más nueva. Una deuda sin vencimiento (el saldo inicial, una compra de
  contado) cuenta desde su fecha (`debtAgeDate` en `compras/_lib/payment-plan.ts`): el saldo inicial es lo más viejo.
  La hoja lista las deudas en ese orden. El cobro de las ventas (Tex `byDue`) no cambió.
- **«Pagar» y Tex** (`planPayment` con `others`): lo que el importe pasa de lo tildado va a las otras deudas, de la más
  vieja a la más nueva (también lo que no se tildó de una factura pagada en parte). La fila que recibe algo sin estar
  tildada dice «Este pago la cancela» o «Este pago cubre $ X», y el tique la nombra. Se fue el link «Nada: le dejo
  plata a cuenta». En Tex, `que_paga: a_cuenta` solo deja plata a cuenta si no se le debe nada. «Usar lo que tenés a
  favor» también sigue con las que no se tildaron (`creditPairs` con `others`). Lo tildado por defecto no cambió (lo
  vencido y lo de la semana): el saldo inicial no se tilda solo, pero recibe primero lo que se paga de más.
- **Después de guardar** cualquier comprobante de un proveedor (compra, pago, nota de crédito, saldos iniciales, lo
  que entra por un importador): lo que tenga a favor se imputa solo contra lo que se le debe, en la misma cuenta, el
  saldo a favor más viejo contra la deuda más vieja, con la fecha del más nuevo de los dos (`settleSupplierCredits` en
  `lib/accounting/server/settle-credits.ts`, desde `postBuiltBundle`, `postOpening` y `postImportProposalsFor`). Usa
  `acc_allocate` con la sesión de quien guardó (la base valida y audita); si un mes está cerrado, imputa con la fecha
  de hoy; si falla, se loguea y el comprobante igual queda guardado. Solo proveedores (`kind = 'supplier'`); el IVA
  que espera la factura (`vat_credit_pending`) no se toca. Sin migración.
- **HUB (02/12, como Ignacio Baldovino, con `acc_allocate` y ensayo antes):** el pago #98 a San José ($ 915.574,29)
  quedó imputado a su saldo inicial (Alta Córdoba queda en $ 4.389.823,79), el #135 a La Selecta ($ 769.867, del
  mismo día) también a su saldo inicial, y los $ 2 a favor de Duo Late (de la lista de saldos iniciales) a su factura
  del 25/11 en el Cerro. No quedó ningún proveedor con saldo a favor.
- **Desde el 10/12 prefiere la sucursal del pago:** ver la sección siguiente.
- Pruebas: `tests/lib/administracion-pago-imputa-siempre.test.ts` (el caso de San José, el orden, lo que sobra, la
  imputación después de guardar) y las de siempre de la hoja y de Tex.

## Un pago paga primero lo de su sucursal (10/12/2026)

Pedido de Tomás (10/12, por WhatsApp a Nacho): «esta asignación automática nos rompe cosas… ese pago de 370.000 lo
cargué a la sucursal Cerro, no sé por qué se asigna un poco para cada sucursal». El pago #461 a Coppento (Cerro,
$ 370.000) se repartió $ 156.340 al saldo inicial de Alta Córdoba y $ 213.660 a la compra #44 del Cerro: la hoja
listaba las deudas de las dos sucursales sin decir de cuál era cada una y cancelaba de la más vieja a la más nueva, y
los saldos iniciales (todos de Alta Córdoba, al 12/10) siempre son lo más viejo. En su Plan de la semana el Cerro
tenía $ 370.000 para Coppento y Alta Córdoba $ 156.340 aparte: lo de cada sucursal se paga desde esa sucursal.

- **La regla:** un pago cancela primero las deudas de su sucursal, después las de todo el bar y recién al final las de
  la otra (`branchRank` y `compareDebtsFor` en `compras/_lib/payment-plan.ts`); dentro de cada grupo, de la más vieja
  a la más nueva, como antes. La regla del 01/12 sigue: lo que pasa de todo lo que se le debe en su sucursal va a las
  deudas de la otra (nunca queda a favor mientras se le deba algo).
- **De dónde sale la sucursal de cada deuda:** `OpenItemRef.branchId` (la del comprobante, `acc_documents.branch_id`),
  que lee `loadOpenItems`. Sin migración.
- **La hoja «Pagar»:** la sucursal del pago es la del retiro de la caja, la del gasto fijo, la de la compra que se paga
  (`?partida=`) o la que se mira. Lista primero las deudas de esa sucursal; si el proveedor tiene deudas en las dos,
  cada renglón lleva el toldito de su sucursal (`BranchTag`). Tilda sola lo vencido y lo de esta semana de ESA
  sucursal; lo de la otra se tilda a mano. «Lo vencido» y «Todo» son de esa sucursal (si ahí no se le debe nada, de
  todo). Al cambiar la sucursal del pago, lo tildado solo sigue a la nueva mientras no se haya tildado nada a mano.
- **Tex** (`pagoPlan`, `recurringPaymentValues`): lo mismo, con la sucursal del pago (`draft.branchId`): «todo» y «lo
  vencido» son de esa sucursal; con un monto, lo de la otra recibe solo lo que sobre.
- **Lo que se imputa solo** (`settlementPairs`, «Usar lo que tenés a favor» con `creditPairs`): cada saldo a favor va
  primero contra las deudas de su sucursal.
- Pruebas: `tests/lib/administracion-pago-por-sucursal.test.ts` (Coppento, Carnes La Recta, Carnicería Norte, lo que
  sobra, lo tildado solo, los saldos a favor) y una de Tex en `tests/lib/tex-actions-compras.test.ts`.
- **HUB (10/12, por soporte como Ignacio Baldovino, con el «sí» de Nacho):** los pagos que se habían ido a deudas de
  la otra sucursal se reimputaron con la regla nueva (`acc_unallocate` + `acc_allocate` con la fecha de hoy, en un
  bloque con controles: cada pago imputado por lo mismo, la deuda total de cada proveedor igual, ningún renglón de
  más). 16 imputaciones anuladas y 13 nuevas ($ 3.125.822,69) en 9 proveedores: Coppento (#461 → compra #44 del
  Cerro), Carnes La Recta (#569, cargado en Alta Córdoba desde su Plan de la semana → compra #103 de Alta Córdoba),
  Carnicería Norte (#441 del Cerro → compras del Cerro; #443 → saldo inicial), La Ucho (#463 → #325 del Cerro),
  Matías Mondino (#577 → #34 y #95 del Cerro), Basilico (#455), Debelius (#188), Waggon (#308) y THILIZ (#449) →
  deudas de Alta Córdoba. En los 9 la sucursal del pago coincidía con la del Plan de la semana. Auditado
  `acc_allocation.reimputed_by_branch` (`via: soporte`). Quedan cruzados solo tres, porque en la sucursal del pago no
  se debía nada: Magnum #495 y Vajilla #111 (del Cerro, a Alta Córdoba) y los $ 2 a favor de Duo Late.

## Anular el asiento de apertura borra los saldos de todos (09/12/2026)

**Qué pasó:** a las 17:23 Tomás anuló el asiento de apertura de Alta Córdoba (#96, motivo «mal cargado»). Venía de
cargar gastos de «Marketing»: un pago de $ 450.000 se había imputado solo al saldo inicial de Marketing, lo anuló y
20 segundos después anuló el asiento entero, que tenía los saldos de los 28 proveedores. Los 25 pagos imputados a
esos saldos quedaron «a favor», y la ficha de cada proveedor mostraba plata a favor (Nacho: «aparecen todos como si
tuvieran saldo a favor»). A las 18:18 una compra de Va Food además se llevó solo el pago a favor de Va Food.

**Cómo se restauró (por soporte, con el «Todos menos Marketing» de Nacho):** los comprobantes no se «desanulan» (la
base lo frena). Se cargó una apertura nueva (**#550**, Alta Córdoba, al 12/10/2026) con los mismos renglones del #96
menos Marketing, por `acc_post_bundle` con la sesión de Ignacio Baldovino, y se volvieron a imputar los 25 pagos a
su saldo inicial con su fecha de entonces (`acc_allocate`). Antes se deshizo la imputación automática de Va Food
(`acc_unallocate`). Controles del guion: cada saldo inicial quedó con lo mismo pendiente que tenía justo antes de
anular, y ningún proveedor del bar quedó con plata a favor. El #96 sigue anulado con el nombre de Tomás. Auditado como
`acc_document.opening_restored` (`via: soporte`).

**Para que no vuelva a pasar:**

- En la ficha del asiento de apertura, «¿Hay algo mal?» dice «Los saldos iniciales están mal.» y que anularlo borra
  los de todos los proveedores de la sucursal, no solo el de uno. El diálogo de «Anular» (también desde Libros) suma
  «Es el asiento de apertura: tiene los saldos iniciales de 28 proveedores. Si lo anulás se borran todos…»
  (`openingVoidNote` en `comprobantes/_lib/document-story.ts`).
- Al volver a cargar los saldos iniciales, la imputación automática (`settleSupplierCredits`) recorre a **todos** los
  proveedores del asiento (`OPENING_MAX_PARTIES`), no a los primeros 20: con 28, del 21 en adelante los pagos
  quedaban a favor.

**Sin hacer:** corregir el saldo inicial de UN proveedor sin anular todo el asiento (hoy la única forma es anularlo
y cargarlos todos de nuevo).

## El estado de cuenta por sucursal reparte los pagos (07/12/2026)

Tomás, mirando Waggon en Alta Córdoba: «debía 1.583.909 y pagué 971.063, ¿cuál es el saldo?». El pago #308 estaba
cargado en Alta Córdoba, pero «Pagar» lo había imputado a cinco facturas del Cerro que vencían esa semana
($ 609.778,16) y el resto al saldo inicial ($ 361.284,84), como dice la regla de arriba. Arriba, «Saldo»
($ 1.222.624,58, las partidas abiertas de los comprobantes de la sucursal) y la tabla ($ 612.846,42, que restaba el
pago entero porque el comprobante es de Alta Córdoba) no coincidían. En la base había 9 imputaciones así en 5
partícipes (Waggon, Debelius, Vajilla y Duo Late en HUB; uno en el bar de ejemplo).

- **La regla:** mirando una sucursal, lo que cancela (pago, nota de crédito, cobro, saldo a favor) cuenta donde está
  la deuda que canceló. En su sucursal, lo que fue a deudas de ahí más lo que no canceló nada; en cada otra, lo que fue
  a deudas de esa. Las deudas (facturas, ventas, saldos iniciales) siguen enteras en su sucursal. Así el saldo final
  de cada sucursal es el de sus partidas abiertas (el de arriba) y «Todas» no cambia. Cuentan las imputaciones
  vigentes al cierre del período, como las partidas abiertas de la misma tabla.
- **Cómo se ve:** el renglón que muestra una parte lo dice debajo del comprobante: «De $ 971.063: $ 609.778 fueron a
  facturas en Cerro.» (en Alta Córdoba) y «Cargado en Alta Córdoba: de $ 971.063, esto fue a facturas de acá.» (en el
  Cerro). Un pago que fue ENTERO a deudas de otra sucursal sigue a la vista en la suya, sin importe (no mueve el
  saldo): «De $ 20.000: todo fue a facturas en Alta Córdoba.» (migración `20261207193605`; si no, quien lo cargó no lo
  encontraba: Vajilla #111 en el Cerro, Debelius #188 en Alta Córdoba). Lo mismo en la ficha de un cliente, con
  ventas.
- **Base:** `acc_report_party_statement` (migraciones `20261207192536_acc_estado_de_cuenta_por_sucursal`,
  `20261207192605_acc_estado_de_cuenta_sin_anon` y `20261207193605_acc_estado_de_cuenta_pago_entero_a_otra`,
  aplicadas el 07/12) devuelve tres columnas más:
  `full_amount_cents`, `branch_share` (`part` | `other_branch`) y `other_branch_names`. Sin sucursal
  (también la exportación, que es de todo el bar) sale igual que antes. Ensayo en producción el 07/12, con copias
  temporales de la función vieja y la nueva: las 606 filas de «Todas» idénticas, y las 148 combinaciones de
  partícipe y sucursal cierran en sus partidas abiertas (antes fallaban 10). Trampa: al recrear una función en
  `public`, los privilegios por defecto le dan EXECUTE a `anon`; la segunda migración se lo saca (ningún informe lo
  tiene).
- **La app:** `statementBranchNote` (`lib/accounting/statement-branch-note.ts`) arma la línea; la usan la tabla del
  proveedor (`compras/_lib/statement.ts`) y la del cliente (`StatementTable`, campo `note`).
- Pruebas: `tests/lib/accounting-statement-branch-note.test.ts` y la de Waggon en
  `tests/lib/administracion-proveedor-libreta.test.ts`.

> **Desde el 31/12/2026 la cuenta de todos los proveedores a una fecha tiene su pantalla** (Compras y pagos › Cuenta corriente,
> `cuenta-corriente.md`), con esta misma regla por sucursal y su Excel.

> **Desde el 15/12/2026 las horas extra tienen su pantalla** (Gastos y sueldos › Horas extra, `horas-extra.md`): las carga
> el encargado al cerrar el turno y Sueldos las cuenta desde que se cargan (`pending_overtime`).

## Sueldos: en blanco y en negro, horas extra y la caja del salón (22/11/2026)

Pedido de los socios (Piojo y Tomás): «en sueldos, opción en blanco y en negro», «una opción de hora extra […] se
registra en SUELDOS como horas extra pagadas del mes», «una opción con fechas para el pago de sueldos» y, desde la
caja del salón, «si pongo adelanto de sueldo […] que se cargue» / «cuando se selecciona el proveedor, se debe abrir
[…] para cargar la compra, pago o comprapago».

**Base** (migración `acc_sueldos_y_caja`, después de `pos_revisiones_socios` y `acc_accesos_por_nivel`):

| Qué | Para qué |
|---|---|
| `acc_employee_salaries.off_books_cents` | La parte en negro. `salary_cents` sigue siendo el total. |
| `acc_payroll_movements.off_books`, `period_from`, `period_to`; `kind` acepta `overtime` | La marca de cada movimiento, las fechas que cubre y las horas extra. |
| `acc_save_employee_salary_parts(p_tenant_id, p_employee_id, p_month, p_declared_cents, p_off_books_cents)` | El sueldo en dos partes (guarda el total = la suma). La de un solo importe sigue andando y recorta la parte en negro si el total baja. |
| `acc_payroll_prepare(p_tenant_id, p_client_ref, p_employee_id, p_month, p_kind, p_off_books, p_period_from, p_period_to)` | Reemplaza en la app a `acc_payroll_prepare_movement`. `p_kind`: `advance`, `payment`, `overtime`. |
| `acc_report_payroll` | Suma por empleado `salary_off_books_cents`, `overtime_cents`, `settled_off_books_cents` y `pending_cash` (lo que salió de la caja del salón para esa persona en el mes y no tiene comprobante); cada movimiento trae `off_books`, `period_from`, `period_to`. `advances_cents` y `paid_cents` no incluyen horas extra. |
| `acc_pos_cash_pending(p_tenant_id, p_branch_id?)` | Los retiros de la caja del salón que dicen para qué fueron y esperan su comprobante. Quien tiene «solo compras y pagos» recibe solo los de proveedores. |
| `acc_pos_cash_link(p_tenant_id, p_movement_id, p_client_ref)` | Ata un retiro al comprobante que se está por guardar. Error `pos_cash_already_passed`. |
| `acc_pos_cash_dismiss(p_tenant_id, p_movement_id)` | «Esto no va a los libros». Audita. |

**Reglas**

- **Un solo libro.** En blanco / en negro no cambia ningún asiento: es una parte del sueldo y una marca de cada
  adelanto o pago. A la contadora no se le dibuja (ni la apertura del sueldo, ni la marca, ni «cuánto falta de cada
  parte»); ella ve el total, lo pagado y el saldo. Ojo: la base igual le devuelve esas claves (lee Administración).
- **Horas extra**: `cash_movement` D Sueldos y jornales (`ctx.sys.salaries`) / H la caja, sin partícipe, con detalle
  «Horas extra · Nombre · mes». No bajan el saldo ni entran en «Devengar». Tienen su columna y, si hubo, su total.
- **Las fechas que cubre** un pago son opcionales (atajos: 1.ª quincena, 2.ª quincena, todo el mes; o a mano). Se
  leen en el detalle: «Pago · 1 al 15 nov · en negro».
- **La sucursal del comprobante**: la de la caja si tiene (una caja de otra sucursal no se mueve desde la principal:
  `treasury_other_branch`); si la caja es de todo el bar, la de la persona (`payrollBranchId`).
- **Lo que salió de la caja del salón cuenta desde que sale.** `parsePayrollReport` suma `pending_cash` a Adelantos,
  Pagado y Horas extra (una sola vez, ahí): el saldo, los totales, el Resumen, Gastos fijos y Tex quedan al día sin
  que nadie confirme nada. Cada importe lleva la marca «de la caja» hasta que tiene comprobante.
- **Un retiro «espera»** mientras no esté descartado ni exista un comprobante vigente con su referencia. Por eso se
  ata ANTES de guardar (con el `clientRef` del formulario): si el guardado falla sigue esperando; si el comprobante se
  anula, vuelve a esperar (la plata salió igual del cajón).
- **La app puede salir antes que la base.** Sin las funciones nuevas, un sueldo sin parte en negro y un adelanto o
  pago sin marca ni fechas van por las funciones de antes; lo nuevo avisa «todavía no está disponible»; las bandejas
  no se dibujan.

**Pantallas**

- **Sueldos** (`sueldos/page.tsx`, `payroll-sheet.tsx`, `payroll-dialogs.tsx`, `salary-parts.tsx`): la celda del
  sueldo es la de siempre; el ícono de al lado (o «Sueldo en blanco y en negro» en la fila abierta) lo abre en sus dos
  partes con el total en vivo. Con parte en negro, la celda muestra el total y debajo «En blanco $ … · En negro $ …».
  El diálogo de un movimiento elige qué es (Adelanto · Pago · Horas extra), en blanco o en negro (propone la parte a
  la que más le falta) y, si se quiere, qué fechas cubre.
- **«De la caja del salón»** (`components/administracion/caja-salon/pos-cash-tray.tsx`), arriba de la planilla y solo
  si hay: en Sueldos, los retiros para el personal → «Pasar a <mes>» abre el diálogo de siempre ya completo (persona,
  qué es, monto, fecha del retiro, la caja de efectivo de esa sucursal, fechas) y al guardar sigue con el que viene;
  «¿De <otro mes>?» lleva a la planilla de ese mes. En Compras, los de proveedores → «Cargar la compra» abre «Nuevo
  gasto» y «Era un pago» abre «Pagar», las dos con `?retiro=<id>` (proveedor, monto, fecha y caja ya puestos); desde
  «Nuevo gasto», «Cargala completa» lleva a `compras/nueva?modo=pago&retiro=<id>`. «Descartar» pide confirmación.
- **Links**: `…/administracion/compras?caja=<retiro>` (el que arma la caja del salón) o `?retiro=<retiro>` marcan ese
  renglón. Con una hoja abierta (`?accion=`), `caja` vuelve a ser la caja de la hoja.
- **Permisos**: las bandejas son de quien carga. Atar y descartar piden `buy_write` (los de proveedores los pasa
  también quien tiene «solo compras y pagos»); la base exige acceso completo para los del personal.
- **Tex**: `preparar_movimiento_sueldo` acepta `tipo: 'horas_extra'` y `en_negro`; `ver_sueldos` suma `horas_extra` y
  `de_la_caja_sin_pasar`.

**Decisiones mías (cambiables):** «fechas» = las fechas que cubre el pago (no un calendario de pagos); un retiro se
pasa al mes que se está mirando (se propone el probable: un sueldo pagado del 1 al 10 es del mes anterior); un
proveedor que la caja anotó a mano no se crea solo: se elige o se carga en el formulario; en la caja no se pregunta
blanco o negro (se dice al pasarlo a los libros).

**Pruebas:** `tests/lib/administracion-sueldos-planilla.test.tsx`, `tests/lib/accounting-pos-cash.test.ts`,
`tests/lib/administracion-caja-salon.test.tsx`, `tests/lib/tex-actions-gastos.test.ts`.

**Smoke pendiente** (con las tres migraciones aplicadas, `demo-administracion`, dueño de prueba con acceso completo):

1. Sueldos → ícono al lado del sueldo de «Ana Prueba QA» → En blanco 400.000, En negro 300.000 → Guardar: la celda
   dice $ 700.000 y debajo «En blanco $ 400.000 · En negro $ 300.000»; arriba, «$ 300.000 en negro».
2. «Horas extra» en su fila → 45.000 desde Caja → Cargar: columna Horas extra $ 45.000, el saldo no cambia, y el
   comprobante es D Sueldos y jornales / H Caja.
3. «Pagar» → En negro, «1.ª quincena» → Cargar: en la fila abierta, «Pago · 1 al 15 nov · en negro» y «En negro:
   pagaste … falta …».
4. En la caja del salón (Cerro): Sacar plata → Adelanto de sueldo → Ana → 50.000. En Sueldos aparece «De la caja del
   salón · 1 retiro · $ 50.000», Adelantos suma $ 50.000 con «$ 50.000 de la caja» y el saldo baja. «Pasar a
   noviembre» abre el diálogo con Adelanto, $ 50.000, «Caja Cerro» y la fecha del retiro → Cargar: la bandeja se va,
   la marca también, y el comprobante es de la sucursal Cerro.
5. Sacar plata → Proveedor → uno de la lista → 25.000. En Compras: la bandeja con «Cargar la compra» / «Era un pago».
   «Cargar la compra» abre «Nuevo gasto» con el proveedor, $ 25.000, la fecha y «Caja Cerro»; elegir el papel →
   Cargar: el renglón sale de la bandeja. Repetir con «Era un pago» y con «Descartar».
6. Entrar con `…/administracion/compras?caja=<id del retiro>`: ese renglón queda marcado.
7. Con la contadora: Sueldos sin bandeja, sin «en negro» en ningún lado, sin botones.

### Horas extra con la cantidad de horas (06/12/2026)

Lista de los socios: «Agregar la posibilidad de cargar pago de "Horas extra". Desplegable con nombre de empleado, cantidad
de horas, monto abonado». Migración `sueldos_horas_extra`:

- **«Cargar horas extra»**, arriba de la planilla: el empleado se elige en un desplegable con buscador (los activos de la
  sucursal que se mira), después **Horas** y **Monto pagado**, la caja y la fecha. Desde la fila de cada persona sigue
  igual, ahora con el campo de las horas.
- Las horas son obligatorias en una carga nueva; al pasar un retiro de la caja del salón son opcionales (quien lo pasa
  puede no saberlas). Se escriben como la gente: «4», «2,5», «4 h» (`parseHours`); hasta 300.
- Se guardan en `acc_payroll_movements.hours` (`acc_payroll_prepare(…, p_hours)`; la base rechaza horas en algo que no
  es horas extra). `acc_report_payroll` devuelve las horas de cada pago y `overtime_hours` por persona: el detalle dice
  «Horas extra · 4 h» y el resumen de arriba, el total de horas del mes.
- La plata no cambia: se paga aparte del sueldo y no baja lo que se le debe.
- Tex: `preparar_movimiento_sueldo` pide `horas` en las horas extra («Preguntale cuántas horas fueron») y `ver_sueldos`
  dice `horas_extra_horas`.
- Con la base de antes (sin la migración), las horas extra se guardan igual, sin las horas.

## Smoke manual

**Un pago a un proveedor siempre se imputa a la deuda (02/12/2026, `demo-administracion`, con clics por CDP y mirando
la base)**
1. Compras y pagos › Pagar a Verdulería Los Álamos SRL (3 facturas vencidas): destildar las tres → «Tildá lo que le
   pagás o escribí cuánto.». Ya no está «Nada: le dejo plata a cuenta».
2. Importe $ 100.000 → la factura más vieja (0004-00009120, vence 04/09) dice «Este pago cubre $ 100.000» y la hoja,
   «Le quedás debiendo $ 217.135. Factura A 0004-00009120 queda con $ 6.633 sin pagar.».
3. Cargar pago → «Guardar igual» (la caja del bar de ejemplo queda en negativo) → pago #174 imputado entero a esa
   factura (`acc_allocations`, kind `payment`). Nada quedó a cuenta.
4. Pagar a Distribuidora de Bebidas Demo SA (con una nota de crédito de $ 60.500 a favor): destildar todo, también
   la nota de crédito; importe $ 10.000 → Cargar. Al guardar, el pago va a la compra más vieja y, un segundo después,
   la nota de crédito se imputa sola a esa compra (`settleSupplierCredits`, kind `credit_note`, con fecha 03/10: la
   de la nota). Quedaron los dos pagos y esa imputación en el bar de ejemplo.

**Sueldos: cuándo vencen y el día de cada uno (01/12/2026, `demo-administracion`, con clics por CDP)**
1. Gastos fijos de diciembre, sin regla: «Sueldos del personal» con fecha 31/12. Tocar la fecha → «¿Cuándo vencen los
   sueldos?» → día 6, «del mes siguiente» → «Los de diciembre vencen el mié 06/01» → Guardar.
2. La hoja de diciembre pasa a «Sueldos de noviembre» con fecha 06/12, $ 1.000.000 y «Falta $ 485.000».
3. Sueldos de noviembre: cada persona «cobra el 06/12»; el totalizador «Vencen el dom 06/12». Editar a Bruno Díaz QA →
   «Cobra el día» 10 → «Empleado guardado.» y su fila dice «cobra el 10/12».
4. En el celular (390 px) la fecha de la fila se toca y abre la misma tarjeta.
5. El bar de ejemplo quedó con la regla «el 6 del mes siguiente» y Bruno Díaz QA cobrando el 10.

**Saldos iniciales por sucursal (01/12/2026, `demo-administracion`, con clics por CDP y mirando la base)**
1. `configurar?sucursal=todas`: «Saldos iniciales por sucursal» con Alta Córdoba «Cargados el 07/10/2026 por Dueño
   QA · $ 4.300.000» (Ver el asiento #1) y Cerro «Pendientes» con «Cargarlos». El selector de arriba dice «Todas»
   (ya no está atenuado en «Todo el bar»).
2. `?sucursal=alta-cordoba`: «Los saldos iniciales de Alta Córdoba ya están cargados.», cómo se cambian y el panel.
3. `?sucursal=cerro`: «Saldos iniciales» («Lo que había en cada caja de Cerro…») con una sola caja (Caja Cerro) y debajo «Mercado Pago, Banco
   Nación, Cuenta QA y Visa del bar son de todo el bar: van con los saldos iniciales de Alta Córdoba.»
4. Caja Cerro $ 150.000 → el ticket «Lo que había al 01/09/2026» lo suma; «Guardar los saldos de Cerro» → asiento
   #172 del Cerro y la pantalla pasa a «Listo» con las dos sucursales cargadas. Se anuló después (QA): el bar sigue
   con sus saldos cargados (queda la de Alta Córdoba).
5. En la base real, antes de aplicar: una segunda apertura en la misma sucursal → `opening_exists`; anular la única →
   `pending`; anular una con otra vigente → sigue `posted`.

**«Nuevo gasto» lee la foto (16/11/2026, `demo-administracion`)**
1. `?accion=gasto` → «Leer la foto» → subir una Factura A de prueba sin QR. En ~5 s: «La leímos con IA: el proveedor, el
   número, la fecha y el total». «Listo» cierra la foto.
2. La hoja queda con $ 121.000, el proveedor encontrado por CUIT, Factura A, 0003-00001290 y la fecha del papel, y dice
   «Completamos … con lo que leímos de la foto. Revisalo antes de cargar.»
3. Como esa factura ya estaba cargada, «Cargar gasto» avisa «Esa factura ya está cargada» y no guarda. Con otro número
   guarda: compra #156 con 1 adjunto + pago #157.
4. En el celular (390 px) el botón mide 44 px y la primera pregunta arranca a 191 px del borde.

**Cuotas con tarjeta (16/11/2026, `demo-administracion`, con clics de verdad por CDP y verificando en la base)**
1. En el bar de ejemplo se creó la cuenta «Visa del bar» (Tarjeta de crédito).
2. «Nuevo gasto» (`?accion=gasto`): $ 90.000 a Limpieza Demo SA, «¿Con qué pagaste?» = Visa del bar. Aparece «¿En
   cuántas cuotas?»; con el banco, desaparece. Se eligió 3: «3 cuotas de $ 30.000. La deuda con la tarjeta entra
   entera hoy.» En el celular (390 px) los seis botones entran en un renglón y miden 44 px.
3. «Cargar gasto» con el punto de venta propuesto (0012) y sin número: guarda (antes trababa). Quedaron la compra #154
   (Factura A sin número) y el pago #155 desde la tarjeta, con `installments = 3` y una fila de auditoría
   (`acc_card_installments.set`).
4. La ficha del pago dice «Quedó en Visa del bar, en 3 cuotas»; la de la factura, «La pagaste en el momento, con Pago
   #155, en 3 cuotas»; los movimientos de la tarjeta, «Limpieza Demo SA · Pago · 3 cuotas».

Hecho el 04/11/2026 en `demo-administracion`, contra el sistema compilado (`next build` + `next start`), con clics y
teclas de verdad por CDP y verificando en la base. Compu, celular y oscuro.

**Foto por QR (compu + «celular» sin sesión)**
1. Abrir `compras/nueva`, leer el QR de la pantalla. Abrir ese link sin sesión a 390 px: «Sacar la foto».
2. Subir una imagen con un QR de ARCA. El celular dice «Listo. Ya apareció en la compu».
3. La compu muestra la foto y completa proveedor (por CUIT), letra, punto de venta, número, fecha, neto, IVA y total.
4. «Cargar compra»: queda 1 adjunto en la carpeta del comprobante y hay un QR nuevo para la siguiente.

**Arrastrar**
1. Soltar la misma imagen en Caja: aparece «Soltalo acá» y abre la compra leída.
2. Soltar `collection-…csv`: va a Importar › Mercado Pago y dice que es el reporte de Cobros y qué bajar.

**Cargas**
- Compra y pago sin proveedor (remito): gasto de contado. Con factura desde el banco: `purchase` + `payment` +
  `bank_expense` en un solo paquete, y el impuesto (0,6 %) partido en computable y gasto.
- Tique sin número: guarda y no pide punto de venta. Repetido: avisa «Ya hay un comprobante de $ X… ¿Es otro?».
- Tildar un gasto fijo: tira con Salió de, Papel, QR e impuesto al cheque; cae el sello PAGADO y el totalizador cuenta.
  Con factura, si el gasto fijo no tiene proveedor, viene elegido solo (el que se llama igual, o uno nuevo con ese
  nombre) y queda guardado; el número y el CUIT son opcionales (16/11/2026).
- Gasto fijo con cuenta de Ingresos Brutos: tildar abre el Pago a Rentas con lo devengado y la fila queda Pagado.

**Sueldos**
Agregar empleada, sueldo $ 1.000.000, adelanto $ 100.000 y pago $ 400.000 desde el banco: le debés $ 500.000 (sin
contar el impuesto) y el banco baja $ 503.000. «Devengar noviembre»: asiento y sello DEVENGADO, y la celda de sueldo
queda de solo lectura.

**Ventas y cierre**
Objetivos $ 1.000.000, $ 1.000.000, $ 2.000.000 y $ 500.000: Flojo, Flojo, Fuerte y Flojo solos (margen del 10 % desde el 05/11; con el 20 % los dos primeros daban Normal). Cierre con $ 1.000.000
facturados: IIBB $ 24.793,39 y Comercio e Industria $ 5.785,12 dentro del asiento, contra Rentas y Municipalidad.

**La contadora** (membresía temporal, sacada al terminar)
Entra a Sumas y saldos, sin Resumen ni Cargar. Sumas › Mayor › panel del asiento: «Tostadero siempre va a Café e
infusiones», con la cuenta habitual ya elegida. «Reimputar»: se va del Mayor y queda en el historial a su nombre.
Asiento manual con el modelo de cuota: «Falta $ 10.000,00 en el Haber» y «Grabar» apagado hasta que cuadra; sin
Respaldo no graba; grabó y quedó a su nombre. Si entra a una compra, ve «Solo lectura».

**No probado en un aparato real:** la cámara de un celular y arrastrar con el mouse (se simuló el evento del navegador).
Las pruebas de `tests/rls/acc-simple.test.ts` no corren acá (sin Docker) ni en CI hasta arreglar el job (ver BACKLOG):
el aislamiento se ensayó contra la base, en una transacción revertida.
