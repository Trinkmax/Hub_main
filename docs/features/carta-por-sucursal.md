# Carta por sucursal

Un bar con dos o más sucursales activas abre su carta (la dirección del QR, `/carta/<bar>`) con un **selector**:
una tarjeta por sucursal, en su color. Cada sucursal tiene **su carta** en `/carta/<bar>?sucursal=<slug>`
(el mismo `?sucursal=` que usan los links del resto del sistema).

El selector (rediseñado el 02/12/2026 con el idioma de la carta nueva) es el saludo de la hora, «¿Dónde estás
hoy?» y las tarjetas, que ocupan todo lo que queda de pantalla. Cada una lleva su **paisaje** en el color de la
sucursal: las sierras para el Cerro, el barrio con su estación para las demás (`sceneOf`, por el nombre). De noche
hay luna y ventanas prendidas; de día, sol. La hora es la del bar.

Con una sola sucursal (o ninguna cargada) no hay selector: la carta se abre directo, como siempre.

## Qué cambia en la carta de una sucursal

Sale de `menu_item_branches`, la misma fila que usa el punto de venta. Sin fila, vale la carta del bar.

- Lo que en esa sucursal **no se vende** no aparece: tampoco en el buscador ni en los destacados.
- Lo que tiene **precio propio** se muestra con ese precio.

Se cambia en el panel, en la **Carta** (qué se vende) y en **Carta → Precios** (el precio propio), con la sucursal
elegida en el selector de arriba (ver «En el panel»). Los mismos cambios valen para el punto de venta de esa
sucursal: lo que no se vende ahí no aparece en su menú y el pedido se rechaza.

Desde la migración `20261127150000_carta_al_dia_por_sucursal`, cambiar esa fila sube la versión de la carta del bar
(`menu_revisions`): las cartas abiertas en los celulares se ponen al día solas, igual que con cualquier otro cambio
(ver `carta-al-dia.md`).

## En el panel

Pedido de Nacho (29/11/2026): «en la elección de sucursales de carta no me deja elegir sucursal y hoy en el Cerro
hay algunas cosas y otras que no». Desde entonces la Carta (`/<bar>/menu`) y Precios se miran por sucursal con el
selector de arriba (`lib/branches/sections.ts`: `menu` es por sucursal; «Cocina y aclaraciones» sigue siendo del bar).

- **Una sucursal elegida** (por ejemplo, Cerro): es «la carta del Cerro».
  - Al lado del título, la sucursal; abajo, «En Cerro se venden 229 de 238 ítems».
  - Cada categoría dice cuánto de lo suyo (con sus subcategorías) se vende ahí: «Se vende todo», «Se venden 59 de
    68» (con un anillo del color de la sucursal) o «No se vende». Al tocarlo: «Prender todo» / «Apagar todo».
  - Cada producto lleva al pie el interruptor «Se vende en Cerro». Apagado, la tarjeta queda punteada y atenuada.
  - El precio que se ve es el que se cobra ahí (el propio, si lo tiene, con «propio · carta $…»).
  - «Seleccionar» suma «Vender en Cerro» / «No vender en Cerro» para lo elegido.
  - «Ver carta» abre la carta pública de esa sucursal.
- **«Todas»**: la carta del bar entera. Lo que no va en todas lo anota: en el producto «Solo en Alta Córdoba» (o
  «No va en …», «No se vende en ninguna sucursal»); en la categoría, «Cerro: 15 de 17».
- **La ficha del producto** («Editar ítem») tiene «Dónde se vende», con un interruptor por sucursal; se guarda con
  «Guardar», junto con lo demás.
- **Un producto nuevo** se carga con «Se vende en» (todas tildadas, como siempre); lo destildado queda sin vender ahí
  en el mismo paso (`createMenuItem` recibe `unsold_branch_id`).
- **Precios** arranca en la sucursal de arriba, y sus píldoras mueven el selector de arriba («Toda la carta» =
  «Todas»): la carta y los precios muestran siempre la misma sucursal.

Todo se guarda solo y al instante (optimista, con «Deshacer» en el aviso) con la misma acción de Precios
(`setBranchAvailability`): solo viajan los productos que cambian. El nombre, la foto, la descripción, el orden y el
precio de la carta son de todo el bar.

### El Encargado: prender y apagar (02/12/2026)

> Tomás, de los encargados: «de la carta tienen que ver también, para poder ellos subir o bajar productos». Si la cocina
> tiene que bajar algo, «le avisan al encargado de salón y el encargado de salón lo hace».

Quien tiene «Prender y apagar productos» pero no «Editar la carta» (de fábrica, el Encargado) entra a la misma Carta y ve
otra cosa: solo eso, en su sucursal.

- Una **pizarra** con lo que hoy no hay («Hay de todo», o la lista, cada uno con «Volvió»), y aparte lo que en esa
  sucursal no se vende nunca.
- Un **buscador** («¿Qué se terminó?») y los rubros plegados. Cada producto, con un interruptor grande: verde, **Hay**;
  apagado, **No hay**.
- Se ve al instante en la carta pública, en el salón y en la caja, con «Deshacer» en el aviso.

No puede cambiar precios, textos ni fotos, y la base tampoco lo deja: escribe por `menu_set_availability`, que toca solo si
se vende y solo en una sucursal suya. Es la misma acción que usan la Carta y Precios (`setBranchAvailability`). Pantalla:
`menu/_components/availability-view.tsx`; lo puro, `lib/menu/availability-board.ts`
(`tests/lib/menu-availability-board.test.ts`).

### Desde Tex y desde Claude (30/12/2026)

Leen la carta con lo de cada sucursal al lado: dónde no se vende algo y dónde tiene otro precio. «Se terminó el salmón en el
Cerro» prepara el cambio (`preparar_disponibilidad`) y, al confirmarlo, corre la misma `setBranchAvailability`. Si no se dice
la sucursal y hay más de una, preguntan.

Archivos: `lib/menu/branch-sales.ts` (lo puro, pruebas en `tests/lib/menu-branch-sales.test.ts`),
`listMenuBranchSales` en `lib/menu/queries.ts` (con la sesión de quien mira; si falla, la Carta lo dice y no muestra
nada de sucursales), `app/(manager)/[tenantSlug]/menu/_components/branch-carta.tsx` (el proveedor y las piezas).
El paso «Carta» del checklist de apertura del punto de venta lleva a «Qué se vende acá» (`/menu?sucursal=…`).

## La inauguración de una sucursal

Sale de `branches.opened_on` (la fecha de apertura) y del día de servicio del bar, que corta a las 5 de la mañana:
la noche de la inauguración sigue siendo la inauguración después de las 12.

- **El día que abre** (`opening`):
  - en el selector, su tarjeta tiene una cinta dorada con moño y un sello que gira («Inauguramos hoy»). Al tocarla,
    la cinta se corta, sale papel picado y se abre su carta;
  - arriba de su carta va la bienvenida «¡Hoy inauguramos!» con su sello;
  - quien entra sin pasar por el selector recibe una lluvia de papel picado, una vez por pestaña.
- **Los 14 días siguientes** (`new`): solo la etiqueta «Nuevo» al lado del nombre, en el selector.
- Después, nada: no hay que apagar nada a mano.

Con «reducir movimiento» no hay papel picado ni animaciones: el toque abre la carta directo.

La fecha de apertura no tiene pantalla todavía; la carga soporte (`branches.opened_on`). La del Cerro de HUB es el
27/11/2026.

## Archivos

- `lib/menu/carta-branch.ts`: lo puro (aplicar lo de la sucursal, la fiesta, las direcciones). Pruebas en
  `tests/lib/carta-branch.test.ts`.
- `lib/menu/queries.ts`: `listCartaBranches` y `listItemBranchOverrides`. Si fallan, la carta se muestra entera, sin
  selector: nunca se rompe por esto.
- `app/carta/[tenantSlug]/_lib/carta-page.tsx`: `resolveCarta` decide entre el selector y la carta; `loadCarta`
  arma la carta de la sucursal.
- `app/carta/[tenantSlug]/_components/`: `branch-picker.tsx` (el selector), `branch-landscape.tsx` (los
  paisajes), `celebration.tsx` (cinta, sello y bienvenida), `confetti.ts` (papel picado en un lienzo propio, que
  sigue cayendo al cambiar de página) y `use-opening-shower.ts` (la lluvia de bienvenida, una vez por pestaña).
  Las animaciones están en `carta.css`.
- Las dos cartas llevan arriba la pastilla de la sucursal, que vuelve al selector, y la bienvenida del día que
  abre. `/carta/<bar>/nueva` no pasa por el selector: con `?sucursal=<slug>` muestra la carta de esa sucursal y,
  sin él, la del bar entera.
