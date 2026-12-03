# La carta nueva (rediseño de noviembre 2026, sin fotos desde diciembre)

Pedido de Nacho del 26/11/2026: un rediseño total de la carta pública, con los colores del bar (el
crema y el verde), animaciones, búsqueda fácil y los logos de los sponsors. Que sea fácil de usar y que
además se sienta «qué pro esto».

El 02/12/2026 pidió ponerla en el link de siempre, **sin fotos**: «algo muy importante es que la carta
nueva no va a llevar fotos, tiene que verse así hermosa como está ahora pero adaptala para que no use
fotos». En lugar de fotos lleva **dibujos propios**.

## Dónde está hoy

Hay **dos cartas** sobre los mismos datos (`app/carta/[tenantSlug]/_lib/carta-page.tsx` lee una sola vez
y elige):

| | Dirección | Código |
|---|---|---|
| **La nueva** (la de todos desde el 02/12/2026) | `/carta/<bar>`; y siempre en `/carta/<bar>/nueva` | `nueva/_components/` |
| **La de siempre**, con fotos (los bares con el interruptor apagado) | `/carta/<bar>` | `_components/` |

- El interruptor es **«Carta nueva»** (`carta_nueva`, en `/admin`, grupo Fidelización) y **viene prendido**
  (`lib/platform/features.ts`). Apagarlo en un bar le devuelve la de siempre en el acto, sin publicar nada.
  El QR no cambia.
- El selector de sucursal es uno solo para las dos (`docs/features/carta-por-sucursal.md`).
- `/carta/<bar>/nueva` no se indexa en buscadores. Usa la misma billetera y el mismo club: al sumarse o
  entrar desde ahí se queda ahí (`club-sheet.tsx` vuelve a la carta desde la que se abrió); cerrar sesión
  lleva a `/carta/<bar>`.
- **Cuando todos los bares estén en la nueva**, se retira la de siempre: borrar `_components/` salvo lo
  que la nueva comparte (`branch-picker`, `branch-landscape`, `celebration`, `confetti`, `club-sheet`,
  `carta-freshness`, `carta-brand`, `format`, `sponsors`, `use-dismiss-on-back`, `use-opening-shower`),
  mover `nueva/_components/` a la raíz de la ruta, sacar el interruptor y la ruta `nueva/`.

Lo que **no** cambia en ninguna de las dos: son de solo lectura (no se pide desde la carta), el club y
la billetera son los mismos (`club-sheet.tsx`, `WalletShell`), la carta se sigue poniendo al día sola
(`docs/features/carta-al-dia.md`) y los rubros con horario siguen saliendo según la hora del bar
(`docs/features/carta-horarios-y-sale-primero.md`). No hay migraciones.

Las fotos de los productos se siguen cargando en el panel: las usan el punto de venta y la carta de
siempre. Lo que sigue describe **la nueva**.

## Qué se ve

Dos materiales, los dos de la marca: el **papel** crema, donde se recorre la carta, y la **barra** verde,
que aparece a pantalla completa cuando se abre un plato. El verde sale del acento del bar
(`--brand-accent`): otro bar tiene su propia barra sin tocar nada. Los tokens viven en
`app/carta/[tenantSlug]/carta.css`, con alcance `.carta` (y `.carta-tones` para la franja de sponsors,
que también va en la carta de siempre).

### Los dibujos (`drawings.tsx`, `art.tsx`, `lib/menu/carta-art.ts`)

Son 21 figuras recortadas en pocas tintas, como las de un recetario: hamburguesa, pizza, lomito, papas,
tabla, pasta, plato servido, copa de trago, vaso largo, chopp, botella, vino (tinto, blanco y rosado),
brindis, café, frappé, huevo frito, medialuna, torta y espiga sin TACC.

- **Cuál va con cada cosa sale de su nombre** (`artFor`): el del producto manda sobre el de su sección, y
  el de la sección sobre el de su rubro. «Stella Artois» es un chopp aunque esté en «Bebidas». Otro bar,
  con otros rubros, tiene los suyos sin cargar nada; lo que no se reconoce lleva el plato servido. Para
  sumar una palabra, `RULES` (en orden: manda la primera que coincide) y su caso en
  `tests/lib/menu-carta-art.test.ts`.
- **Cada dibujo está hecho de piezas** (`Part`) que entran de a una: la hamburguesa se arma capa por capa,
  el vaso se llena, la taza larga vapor. Pasa una vez, cuando se llega a él (`useArrival`); si no hay
  JavaScript o el teléfono pide «reducir movimiento», aparecen armados.
- **Cuatro fondos** (`data-tone`): dos verdes (`night`, `green`) y dos papeles (`butter`, `sage`). El fondo
  trae las tintas que cambian con él: el vidrio, la loza y las líneas van en crema sobre los verdes y en
  verde sobre los papeles. Todo dibujo tiene que leerse en los cuatro.

### Inicio (`carta-home.tsx`)

- Arriba, el logo y la **pastilla de la sucursal** («Cerro ⇄»): tocarla vuelve al selector.
- El saludo sigue el reloj **del bar** («Buen día» de 6 a 12, «Buenas tardes» hasta las 20, «Buenas
  noches» hasta las 6) y nombra a quien ya es del club en ese celular («Buenas noches, Nacho»). Sale
  escrito del servidor.
- Los rubros de arriba (Comida, Bebidas, Vinos…) son un **mosaico de colores**, cada uno con su dibujo: uno
  ancho (con lo que tiene adentro), dos chicos, uno ancho, dos chicos (`tileSpots`). En un celular se ve
  casi toda la carta sin bajar. El último, si queda solo, ocupa el ancho: nunca hay un hueco.
- «Promo de hoy» / «Promos de hoy»: las que el dueño marcó para los clientes, en esa sucursal y a esta hora (y las que
  arrancan más tarde, con «Desde las 19»). Vales de papel, en las dos cartas (`_components/promos-band.tsx`, `promos.md`). Sin
  ninguna marcada, no aparece.
- «Los elegidos de la casa»: una tira con los productos marcados como **recomendados** en el editor.
  Sin ninguno marcado, no aparece.
- La franja de los **sponsors** y, para quien no entró al club en ese celular, la invitación.

### Un rubro (`carta-category.tsx`)

- **Todas sus secciones en una sola página**, una debajo de la otra.
- Arriba, los rubros como palabras grandes: el primero es el título de la página y los demás llevan a
  la suya (se pasa de Comida a Bebidas con un toque). A la derecha, la pastilla de la sucursal.
- Las **pestañas** de las secciones se pegan arriba, marcan la que se está mirando (rellena, y el
  relleno se desliza) y al tocarlas bajan hasta ella.
- Cada sección abre con su **franja de color**: el nombre, cuántas opciones tiene y su dibujo. Abajo, sus
  productos como en una carta impresa: nombre, precio y la descripción **entera** (sin foto, lo que se lee
  es el plato). El renglón de datos de un vino («Malbec · Mendoza») va aparte de sus notas (`describe`).
- Un **recomendado** lleva su estrella arriba del nombre.
- Al final, «Seguí con …» lleva al rubro siguiente.

### La ficha del plato (`item-stage.tsx`)

- Al tocar un plato **su renglón crece** hasta ocupar la pantalla mientras todo se vuelve verde, y el dibujo
  se arma pieza por pieza; al cerrar vuelve a su renglón (aunque se haya pasado a otro plato: la lista se
  corre hasta ese). Con el nombre y el precio en grande, sirve para mostrárselo al mozo.
- Adentro se pasa al plato **de al lado** deslizando hacia los costados, con los botones de abajo (que
  dicen cuál viene) o con las flechas del teclado. Si es de lo mismo, el dibujo se queda quieto; si no, se
  arma el suyo. Se cierra con la X, con «atrás», con Escape o **bajándola con el dedo**.
- Si el producto nombra a un sponsor («Branca y Cola»), la ficha lo muestra: «Con [logo]».

### El buscador (`carta-search.tsx` + `lib/menu/search.ts`)

- Antes de escribir muestra la carta entera como **índice** (cada rubro con sus secciones) y las
  **etiquetas** del bar para filtrar con un toque (vegetariano, sin alcohol…).
- Entiende **dónde está cada cosa** («hamburguesa» trae las hamburguesas aunque se llamen «Clásica
  simple»: antes no traía ninguna), tildes y plurales, lo que se va escribiendo («mila»), **errores de
  dedo** («hamburgesa», «capuchino») y **cómo se pide en la barra**: «birra» trae las cervezas,
  «fernet» el Branca y Cola, «celíaco» lo sin TACC. El vocabulario está en `SPOKEN`, en un solo sentido
  («stella» no trae todas las cervezas).
- Cada resultado lleva su dibujo en chico, para distinguir de un vistazo un trago de un vino.
- Ordena: primero lo que coincide en el nombre, después etiqueta y sección, al final lo que solo lo
  menciona en la descripción. Cada resultado dice dónde está y marca qué parte del nombre coincide.
- Si lo escrito es el nombre de una sección, ofrece ir a verla entera.

### La barra de abajo (`carta-dock.tsx`)

La misma cápsula de vidrio del panel (`components/shell/dock`): **Carta** (vuelve al inicio), **Club** o
**Billetera** (según si ese celular ya entró) y, en el círculo, **Buscar**. Reemplaza al borde verde fijo
de antes, que solo abría el club. La billetera se abre desde ahí y se cierra como siempre (la X, el
fondo, o bajándola con el dedo).

## Los sponsors

Se guardan en `tenants.settings.carta_sponsors` (la misma bolsa que `capture_prompt`), como una lista
ordenada de `{ name, logo_url, ratio, density, keywords }`. Los lee el servidor con
`parseCartaSponsors` (`lib/menu/sponsors-schema.ts`): una marca mal cargada se saltea y las demás se
muestran igual.

Cada logo es un **sello**: una sola tinta sobre transparente, que la carta pinta con `mask-image` del
color que toque (crema sobre la franja verde, verde en el pie de cada página). Así siete marcas con
siete colores se ven como parte de la carta. `sponsorBox` iguala su peso visual (un logo apaisado sale
más ancho y más bajo; uno de letras gruesas, un poco más chico).

`keywords` son las palabras que vinculan una marca con un producto. Se comparan como palabras enteras
contra el nombre y la descripción («blu» no aparece adentro de «blue»), hasta dos marcas por producto.

**Cómo se cargan** (todavía no hay pantalla para el dueño; está en `BACKLOG.md`):

```bash
# ensayo: dice qué haría y deja los sellos en una carpeta para mirarlos
npx tsx scripts/carta-sponsors.ts hub lista.json --out /tmp/sellos
# sube los sellos a Storage (menu-images/<bar>/sponsors/) y guarda la lista
npx tsx scripts/carta-sponsors.ts hub lista.json --apply
# los saca de la carta
npx tsx scripts/carta-sponsors.ts hub --clear --apply
```

`lista.json`: `[{ "name": "Fernet Branca", "file": "branca.png", "keywords": ["branca"] }, …]`, en el
orden en que se muestran. El script acepta un logo con fondo transparente o con fondo liso.
`scripts/backfill-menu-media.ts --prune-orphans` ya no considera huérfanos a los sellos en uso (ni a los
logos de las marcas aliadas del club, que tampoco miraba).

HUB tiene siete desde el 26/11/2026: Carpano, Spirito Blu, Speed Unlimited, Stella Artois, Fernet
Branca, Sernova Vodka y Alpes (en el orden en que los mandó Nacho).

## El lugar y el «atrás»

El lugar (el inicio o un rubro) va en el `#` de la URL: `/carta/hub#bebidas`, y con una sección,
`#bebidas/tragos-hub`. Un QR puede abrir la carta directo ahí.

- Entrar a un rubro desde el inicio **suma un paso** al historial: el «atrás» del teléfono vuelve al
  inicio (antes sacaba de la carta).
- Pasar de un rubro a otro lo **reemplaza**: para volver al inicio alcanza un «atrás».
- La ficha, el buscador, el club y la billetera suman su propio paso y «atrás» cierra **el de arriba**: un
  plato abierto desde el buscador vuelve al buscador, y otro «atrás» vuelve a la carta. Es una sola pila
  para toda la página (`lib/menu/back-stack.ts`, `use-dismiss-on-back.ts`); antes cada hoja escuchaba por
  su cuenta y se terminaba afuera de la carta.
- Si la carta se actualiza con alguien adentro de un rubro que ya no está (terminó su horario), vuelve
  al inicio.

## Movimiento

Una sola curva (`--carta-ease`) y, con «reducir movimiento», nada vuela: se funde.

- **El momento propio**: los dibujos que se arman solos y el renglón que crece hasta ser la ficha (se mide
  su recuadro y se anima el recorte del fondo: no depende de ninguna función nueva del navegador).
- Del inicio a un rubro, donde el navegador lo permite (`document.startViewTransition`: iPhone con iOS
  18, Chrome), el nombre del rubro viaja del mosaico al título. Donde no, cambia sin transición.
- La franja de sponsors pasa despacio solo
  mientras está a la vista (en una pantalla ancha entran todos y se quedan quietos).
- Un «tic» en el dedo al abrir un plato y al pasar al de al lado (lo mismo que la barra del panel).

## Carga

- **No baja ni una foto**: los dibujos son vectores que van adentro del código de la carta. Lo único que
  viene de Storage son los sellos de los sponsors.
- La ficha y el alta del club (con el campo de teléfono de todos los países) se bajan **aparte**, de fondo,
  cuando la página queda quieta.
- Mientras llega se ve el papel crema con la marca y el saludo en su lugar (`app/carta/loading.tsx`), no el
  «Cargando…» de la plataforma. Está en `app/carta/` y no en `[tenantSlug]/` a propósito: así, al elegir la
  sucursal, el selector queda a la vista con su «Abriendo la carta…» en lugar de apagarse.
- Si una parte no baja (se cortó la señal), `[tenantSlug]/error.tsx` ofrece probar de nuevo.

## Accesibilidad

- Contraste medido en pantalla: el texto secundario sobre el papel da 5,5:1, el precio 9,8:1, el texto
  sobre la barra de noche 14:1 (el suave, 8:1).
- La ficha y el buscador son diálogos: el foco entra y no sale, Escape los cierra, y lo de atrás queda
  inerte. La posición en la ficha («3 de 12») se anuncia al cambiar.
- Los rubros, las secciones y los productos son encabezados; todo lo que se toca es un botón de al
  menos 40 px.

## Dónde está cada cosa

| Qué | Dónde |
|---|---|
| Rubros y secciones, direcciones, saludo, descripciones | `lib/menu/carta.ts` (`tests/lib/menu-carta.test.ts`) |
| Qué dibujo va con cada cosa, el mosaico y sus fondos | `lib/menu/carta-art.ts` (`tests/lib/menu-carta-art.test.ts`) |
| Los dibujos, y cuándo se arman | `nueva/_components/drawings.tsx`, `art.tsx` |
| Buscador | `lib/menu/search.ts` (`tests/lib/menu-search.test.ts`) |
| «Atrás» con hojas abiertas | `lib/menu/back-stack.ts` (`tests/lib/menu-back-stack.test.ts`) |
| Sponsors | `lib/menu/sponsors.ts`, `sponsors-schema.ts` (`tests/lib/menu-sponsors.test.ts`) |
| Pantallas de la nueva | `app/carta/[tenantSlug]/nueva/_components/` |
| Lo que comparten las dos (selector, club, sponsors, «atrás») | `app/carta/[tenantSlug]/_components/` |
| Qué carta se muestra | `app/carta/[tenantSlug]/_lib/carta-page.tsx` |
| Estilos, tintas y movimiento | `app/carta/[tenantSlug]/carta.css` |

## Cómo probarla (smoke)

1. `/carta/hub`: el saludo de la hora y las dos sucursales con su paisaje. Tocar **Cerro**: «Abriendo la
   carta…» y el inicio, con la pastilla «Cerro ⇄» arriba.
2. El inicio: el mosaico de rubros con sus dibujos armándose, la franja con los siete sponsors y la
   invitación al club. **Ninguna foto.** Abajo, la barra: Carta, Club y la lupa.
3. Tocar **Comida**: el nombre viaja al título; cada sección con su franja. Bajar: la pestaña rellena va
   cambiando sola. Tocar «Pizza» en las pestañas: baja hasta Pizza.
4. Tocar una hamburguesa: el renglón crece, todo se pone verde y la hamburguesa se arma. Deslizar a la
   izquierda: pasa a la siguiente. Bajar la ficha con el dedo: vuelve a su renglón.
5. «Atrás» del teléfono: vuelve al inicio, en el lugar donde estaba. Otro «atrás»: el selector.
6. La lupa → escribir `hamburgesa` (con el error): ofrece «Hamburguesas» y lista las doce. Escribir
   `fernet`: aparece «Branca y Cola»; abrirlo: «Con Fernet Branca». Cerrarlo: sigue el buscador.
7. `/carta/hub?sucursal=cerro#bebidas/tragos-hub` abre directo en los tragos.
8. **Club** en la barra: abre el alta. Con un celular que ya entró, dice **Billetera** y abre la
   billetera; el inicio saluda por el nombre. `/carta/hub?club=1` abre la carta con el formulario.
9. La pastilla de la sucursal, en el inicio y adentro de un rubro: vuelve al selector.
10. La de siempre (un bar con el interruptor apagado): se ve como antes, con fotos. El club, la billetera y
    «atrás» andan igual.
11. El interruptor: en `/admin`, apagar «Carta nueva» en un bar → `/carta/<bar>` muestra la de siempre.
