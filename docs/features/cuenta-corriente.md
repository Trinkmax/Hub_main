# Cuenta corriente de los proveedores, a una fecha

> Pedido del bar (30 y 31/12/2026), para cerrar el año: «elegir una fecha y pedir un resumen de cuenta de cuánto le debemos a
> los proveedores en tal fecha», «cómo se llega a ese saldo» y «exportar todos los movimientos de los proveedores, en donde nos
> muestre todas sus compras y todos sus pagos». La IA daba los saldos, pero no la cuenta.

## Qué es

**Compras y pagos › Cuenta corriente** (`/administracion/compras/cuenta-corriente`). Contesta dos preguntas en la misma pantalla:
cuánto se les debía a los proveedores ese día, y cómo se llega a ese número.

- **Arriba, la fecha.** Una oración con la fecha adentro («Al 30 de noviembre les debías»), el total y la línea de la deuda día por
  día. La fecha se elige arrastrando la perilla, tocando un mes, con las flechas del teclado o desde la fecha misma (un calendario y
  «Fin de noviembre», «Fin de 2026»…, cada uno con lo que se debía). Arrastrando, el número acompaña; la planilla llega al soltar.
- **Abajo, la cuenta.** Los títulos de la planilla son la cuenta escrita: **saldo inicial + compras − pagos − notas de crédito =
  saldo**. Cada proveedor es un renglón, primero a quien más se le debe; los que quedaron en cero van juntos en uno solo.
- **Tocando un proveedor** se despliegan sus movimientos en esas mismas columnas, con lo que se le debía después de cada uno. Cada
  movimiento abre su comprobante.
- **Desde cuándo.** «Todo», el mes de esa fecha o el año. Lo de antes queda en la primera columna («Saldo al 30/11»): el saldo final
  es el mismo.
- **«Bajar Excel»**, un solo archivo con todo: los saldos (con fórmulas que suman la hoja de al lado), **todos los movimientos de
  todos los proveedores**, los saldos iniciales con su fecha y su sucursal, y las compras pagadas en el momento.
- **Con la IA.** Tex y Claude contestan lo mismo con `ver_cuenta_corriente`: todos a una fecha, o un proveedor con sus movimientos.

La fecha vive en la dirección (`?hasta=yyyy-MM-dd`, `?desde=mes|anio|yyyy-MM-dd`, `?id=` el proveedor abierto): se comparte y «atrás»
funciona. También se llega desde el «⋯» de Proveedores («Saldos a una fecha y Excel»), con ⌘K y desde la Guía.

## Las reglas

- **Es la cuenta a esa fecha con lo que está cargado hoy.** Una compra del 31/12 que se carga en enero cambia el saldo del 31/12, y
  una anulada deja de contar también en las fechas de antes. Para que un número quede fijo, se baja el Excel: dice cuándo se bajó.
- **Mirando una sucursal**, una compra cuenta entera en la suya y un pago, donde estaba la deuda que canceló: la misma regla que el
  estado de cuenta (`administracion-simple.md` › El estado de cuenta por sucursal reparte los pagos). El renglón repartido lo dice.
- **Lo que se pagó en el momento no es cuenta corriente**: no deja deuda. Se avisa cuánto fue y va en una hoja aparte del Excel, para
  que estén todas las compras.
- **No están los impuestos ni los sueldos**: son otra deuda, y su lugar es Gastos fijos y Sueldos.
- **A favor del bar** va dicho con palabras; un «−» suelto se lee al revés.
- **Quién la ve:** el acceso completo a Administración (los dueños y la contadora, que mira y baja). «Solo compras y pagos» no: ni la
  solapa, ni el Excel, ni la función de la base.

## Cómo está hecho

| Pieza | Para qué |
|---|---|
| `acc_report_supplier_accounts` (migración `20261231211028`) | Una sola lectura para la pantalla, el Excel y la IA: los días en que cambió la deuda, la cuenta de cada proveedor y, si se piden, sus movimientos. `security invoker` y `acc_assert_reader`. |
| `lib/accounting/supplier-accounts.ts` | Lo que piensa: la fecha, la línea de tiempo, los grupos y las palabras de cada movimiento. Puro. |
| `lib/accounting/queries/supplier-accounts.ts` | La lectura y su forma. |
| `lib/accounting/supplier-accounts-sheet.ts` + `lib/xlsx/write.ts` | Las hojas del Excel. Cada fórmula lleva su resultado escrito: se ve en el celular y en la vista protegida. |
| `app/api/administracion/cuenta-corriente` | «Bajar Excel». Anota quién lo bajó (`acc_export.downloaded`), sin nombrar proveedores. |
| `compras/cuenta-corriente/_components` | `account-board` (la fecha y el total), `debt-timeline` (la línea), `account-sheet` (la planilla), `account-movements` (un proveedor abierto). |
| `lib/tex/tools/read/cuenta-corriente.ts` | `ver_cuenta_corriente`, para Tex y para Claude. |

- **La planilla mira su propio ancho, no el de la pantalla** (47,5rem): con Tex abierto al lado, en una tableta o en el celular
  queda el nombre y el saldo, y la cuenta de todos va arriba en renglones. Nunca se desliza para el costado.
- **Los movimientos se piden al abrir cada proveedor**: los de todos juntos pesan diez veces más que la pantalla y casi nunca se
  miran todos.
- **La base devuelve los números de las sucursales y no sus nombres** (la contadora no los puede leer por SQL): los pone la app.
- **Dos fichas que se llaman igual** salen en el Excel como «Nombre» y «Nombre (2)»: los saldos se suman por nombre.

**Pruebas:** `supplier-accounts*`, `tex-cuenta-corriente` y `administracion-cuenta-corriente` en `tests/lib`; en `tests/rls`,
`acc-supplier-accounts` fija que dé lo mismo que `acc_report_party_balances` y que `acc_report_party_statement`, renglón por
renglón, y quién puede leerla.

## Smoke (31/12/2026)

En la compu (1190 × 660 y 1512 × 860) y en el celular (390 × 844), con el dueño de prueba de `demo-administracion` y una copia
local de los datos de HUB:

1. Entrar a Compras y pagos › Cuenta corriente: «Hoy, 31 de diciembre, les debés», el total y la línea de la deuda.
2. Arrastrar la perilla, tocar un mes, usar las flechas y elegir «Fin de noviembre» desde la fecha: el total y la planilla dan lo
   de ese día, y la dirección queda con `?hasta=`.
3. Abrir un proveedor: su saldo inicial, cada compra y cada pago, y el último renglón da su saldo. Abrir «Además, … pagadas en el
   momento».
4. Cortar la conexión y abrir otro: «Sin conexión…» con «Probar de nuevo», que lo trae.
5. «Bajar Excel»: cuatro hojas; cada fórmula da lo mismo que su valor escrito.
6. Elegir una sucursal: cambian el total, la línea y los pagos repartidos lo dicen.
7. 120 cambios de fecha seguidos en la versión compilada: ninguno quedó esperando.
