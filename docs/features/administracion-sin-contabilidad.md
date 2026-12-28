# Administración sin contabilidad

> Pedido de los socios de HUB (18/12/2026), por WhatsApp y con la pantalla de Sumas y saldos abierta: «Borremos la parte de
> contabilidad» y «Todo lo que nos pide para cargar una compra o un pago nos molesta». Nacho: «Todo lo de los asientos y demás
> lo sacamos, luego le vamos a dar una vuelta de rosca, pero por ahora está complicando, así que lo sacamos para facilitar la
> carga».

## Qué es

Un interruptor del bar, **Contabilidad (asientos y libros)** (`books` en `lib/platform/features.ts`), **apagado para todos**. Se
prende por bar desde `/admin`, sin publicar nada ni tocar la base. Apagado no es que no haya asientos: **se siguen haciendo solos
por atrás** con cada carga, porque de ahí salen lo que se le debe a cada proveedor y la plata de cada caja. Lo que se apaga es lo
que se **muestra** y lo que se **pregunta**. Prenderlo devuelve todo, con los asientos de mientras tanto adentro.

El superadmin tampoco lo saltea (`STRICT_FEATURES`): mirando un bar ve lo mismo que sus dueños.

### Lo que no está

- **La sección Contabilidad** entera: Sumas y saldos, Mayor, Diario, IVA, Plan de cuentas, Cierre de mes y el asiento manual.
  Entrar por la dirección lleva al Resumen (`_lib/books-gate.tsx`; a la contadora, a Comprobantes). Tampoco en ⌘K ni en Tex.
- **«Ver el asiento»** en cada carga (`EntryPreview` no se dibuja), «Cómo queda en los libros» y el Libro IVA en la ficha de un
  comprobante, «Devengar» en Sueldos, Ejercicio e Integridad en Ajustes, y en la Guía todo lo de la contadora.
- En la ficha, reimputar es **«Cambiar la categoría»**: la misma acción, sin códigos ni la palabra.
- «Pasar a los libros» (horas extra, retiros de la caja) ahora se dice **«pasar a gastos»**, con o sin el interruptor.

### Cargar una compra

Una pantalla que entra entera en una notebook, con preguntas en vez de campos: **¿A quién le compraste? · ¿Cuánto es? · ¿Ya la
pagaste?** (y según eso, ¿Cuándo vence? o ¿De dónde salió la plata?) **· ¿Qué te dieron? · ¿De qué día es?** Lo demás (la nota, el
número, la nota de crédito) está en «Más datos». **«Nuevo gasto» y «Compra y pago» son esta misma pantalla** ya marcada como pagada.

Lo que se sacó lo decidió el uso real de HUB (253 compras y 109 gastos desde el 12/10): 3 de 173 facturas tenían el número escrito a
mano (el resto lo trajo la foto), ninguna usó «renglón por renglón», 83 de 89 proveedores ya tenían su categoría y cinco plazos (en
el día, 7, 15, 21 y 30) cubren 234 de las 253. Lo que el motor todavía necesita se **deduce** en vez de preguntarlo
(`compras/_lib/purchase-simple.ts`):

- **Cómo factura el proveedor** lo dice el papel: quien da una Factura A es responsable inscripto. Se guarda en su ficha antes de la
  compra (`postWithFix`), y si la foto trajo el CUIT y no estaba, también (lo avisa debajo del nombre). Un CUIT cargado no se pisa
  nunca, y el de la foto completa solo la ficha de quien se eligió con esa foto a la vista (`cuitForParty`). **Lo que el sistema
  propone nunca contradice la ficha** (`proposedPaper`): solo la cambia un papel que alguien eligió o que trajo una foto. Y una nota de
  crédito de quien no se sabe cómo factura no se supone: se elige la letra.
- **Lo que trajo una foto vale mientras esa foto esté puesta** (`changeFiles`). Si se quita o se cambia, se van con ella el CUIT, el
  número y la letra; el importe y la fecha, que se ven grandes, quedan.
- **La categoría** es la de siempre de ese proveedor; si no tiene, «Gastos varios», y se cambia ahí mismo o después. A la ficha le
  queda solo si alguien la eligió. Con un proveedor nuevo hay que decírselo al motor (`rememberAccount: false`): sin eso le guarda la de
  la compra, y «Gastos varios» se volvía su categoría de siempre.
- **El día en que salió la plata** es el del papel, que es el que se ve (`payDay`). Otro día, o solo una parte, se dice en «Más datos».
  Un retiro de la caja del salón ya tiene el suyo y manda ese; sin proveedor, además, es el del gasto y no se pregunta. De un mes
  cerrado, va el primer día abierto.
- **El número** nunca frena: si la ficha no tiene CUIT (un DNI no alcanza), queda escrito en la nota.
- **El IVA** de una Factura A con número se separa solo, con la alícuota de siempre de ese proveedor (21 % si es nuevo), y no se
  muestra. **Al volver a prender Contabilidad hay que revisarlo contra ARCA** antes de usar el Libro IVA de esos meses.

**«Cargar otra» no le deja nada a la siguiente.** No se limpia campo por campo (siempre quedaba alguno puesto): el formulario se
vuelve a montar (`PurchaseForm` → `PurchaseEntry`) y pasa solo lo que está en `Carried`: la sucursal y el proveedor si quedó a deber (4
de cada 10 que siguen son del mismo), o la caja si venían pagadas. La fecha arranca en hoy: las 18 veces que una cargada a mano siguió
a otra con fecha vieja, era otra fecha. Un dato nuevo que tenga que pasar se suma ahí; todo lo demás arranca de cero solo. En la
factura entera sigue como estaba, campo por campo.

Si se toca «Cargar» antes de que llegue lo que el sistema recuerda de ese proveedor, espera y guarda apenas llega (4 segundos como
mucho). Si mientras tanto se cambia algo, o llega una foto, no se guarda: hay que volver a tocarlo.

### El mensaje para WhatsApp (28/12/2026)

Pedido: «al momento de cargar una compra, dar la posibilidad de copiar mensaje con el detalle: a qué proveedor, qué monto,
fecha. La idea es copiar el mensaje y que el encargado lo envíe por WhatsApp para nosotros darle seguimiento a lo que no
llegó». Es eso y nada más (`compras/_lib/purchase-message.ts`, puro):

    *Compra cargada · Cerro*
    Proveedor: Distribuidora Sur
    Monto: $ 125.400
    Fecha: 28/12/2026
    Nota: faltaron 2 cajones

La sucursal va si el bar tiene más de una; la nota, solo si la persona escribió algo (ahí se anota lo que faltó). Sin proveedor
dice «Concepto» y la categoría. La fecha es la del papel, no la de hoy.

- **Con «Cargar otra»:** «Copiar mensaje» y «WhatsApp» en el aviso de lo recién cargado, arriba del formulario vacío. En el celular
  la pantalla vuelve arriba y no enfoca nada: antes saltaba al proveedor y el aviso quedaba tapado.
- **Con «Cargar»**, que sale de la pantalla: el aviso de abajo trae «Copiar mensaje» para quien no puede deshacer (los encargados).
  Quien sí puede ve «Deshacer», como siempre.
- **Después, o de una compra vieja:** los mismos dos botones en la ficha del comprobante (`documentMessageFacts`), para cualquiera
  que la pueda ver. Una anulada no los tiene.
- «WhatsApp» abre la app con el texto escrito y ahí se elige a quién: un sistema no puede escribir solo en un grupo.
- El nombre es el de fantasía del proveedor, el mismo que se ve en la lista: la foto del comprobante guarda la razón social, y en
  el grupo nadie la conoce.

### Pagar

El mismo orden para todos: **¿Cuánto le pagás?** (con «Todo» y «Lo vencido» de un toque) **· ¿De dónde sale la plata? · ¿Qué le
pagás? · ¿Qué día?** Si a ese proveedor se le debe una sola cosa, viene elegida. Arriba dice lo que se le debe en la sucursal desde
la que se paga y, si es otro número, lo de todo el bar. Si ESE pago deja la caja en rojo lo dice debajo, sin frenar: «Según el
sistema, en Caja hay $ X: no alcanza. ¿Salió de ahí?» (`boxShortNote`; en la compra pagada, igual). Una caja que ya venía en rojo no
lo repite. Con un retiro de la caja del salón el importe es el que salió: los atajos no van.

### Los carteles

`BOOKS_ONLY_WARNINGS` (`lib/accounting/books.ts`): la caja que queda en negativo, los del IVA y la factura vieja **ya no frenan con un
«¿guardar igual?»**. En HUB el de la caja en negativo se había aceptado 347 veces en un mes, porque el saldo de Mercado Pago no se
concilia. El formulario lo sigue diciendo, sin frenar, y el comprobante guarda el aviso que de verdad apareció (`warnings_ack`),
nunca los demás. El **duplicado** y el **importe raro** se preguntan igual: protegen a quien carga.

## Cómo está hecho

| Pieza | Para qué |
|---|---|
| `lib/accounting/books.ts` | `keepsBooks(tenant)`, los avisos que no se preguntan y los del Resumen que no se muestran. Puro. |
| `useBooks()` (`components/administracion/accounting-provider.tsx`) | Lo mismo adentro de un componente. Toda pieza que muestre el asiento, los libros o el IVA lo mira. |
| `runPostDocument` (`lib/accounting/server/post-document.ts`) | Acepta solo esos avisos cuando aparecen: los del motor antes de guardar y los de la base con un reintento (misma referencia: no se puede cargar dos veces). Si la respuesta se perdió y se toca «Reintentar», encuentra lo que ya está guardado. |
| `books?: true` en `lib/accounting/guides.ts` y `onboarding.ts` | Lo de la guía y la puesta en marcha que solo va con contabilidad (`forBooks`, `guideRecipes`, `onboardingItems`). |
| `TexTool.feature`, `TexArea.forBar`, `ticketForBar` | Las herramientas, el manual y los tiques de Tex según el bar. |

No lleva migraciones: el interruptor vive en `tenants.feature_flags`.

**Pruebas:** `administracion-sin-contabilidad`, `administracion-compra-corta` y `tex-sin-contabilidad` fijan el bar apagado;
`tests/lib/_books-words.ts` es la lista de palabras que no pueden aparecer en una pantalla. Las demás corren con el interruptor
prendido, así que fijan que prenderlo devuelve todo.

## Si se retoma Contabilidad

1. Prenderla para HUB en `/admin` › HUB › Contabilidad.
2. Revisar contra ARCA el IVA de las Factura A cargadas mientras estuvo apagada, y las que quedaron sin número.
3. Conciliar Mercado Pago: sin cargar lo que acredita, su saldo queda muy negativo y «Plata hoy» no dice nada.
