# Costos: fichas técnicas, precio de los insumos y cuánto se gana

Pedido de un socio (audios y video del 17/12/2026). En sus palabras: «que yo pueda saber más o menos cuánto estamos
ganando y no solo cuánto estamos facturando». Y cómo: «a los insumos tomalos de los que ya están subidos al sistema»,
el precio de venta «es en función de la carta» (no se edita en la ficha), las fichas «debería poder cargarse con un
Excel», los eventos tienen su ficha, y todo en pestañas aparte: «no quiero que arruine nada del otro […] una pestañita
nueva que diga ganancia».

Detrás del interruptor `costs` (apagado de fábrica; se prende por bar en /admin) y del permiso `costs` (de fábrica, de
los dueños). Mientras está apagado no cambia nada de lo que ya hay.

## Dónde está

No tiene entrada propia en el menú: vive donde lo pidió.

| Pantalla | Dirección | Quién |
| --- | --- | --- |
| **Resumen › Ganancia** | `/[bar]/ganancia` | los socios (lo mismo que «En vivo»: dueño con acceso completo a Administración) |
| **Compras › Precios** | `/[bar]/compras/precios` | permiso `costs` |
| **Compras › Preparaciones** | `/[bar]/compras/preparaciones` (+ `/[id]`, `/nueva`) | permiso `costs` |
| **Compras › Fichas técnicas** | `/[bar]/compras/fichas` (+ `/[id]`, `/nueva`, `/planilla`) | permiso `costs` |

Quien tiene solo `costs` (un jefe de cocina con un rol hecho por el bar) entra a Compras por esas tres pestañas, sin
ver pedidos ni proveedores, y no ve lo vendido. Las rutas están en `lib/costs/routes.ts`.

Por sucursal: la Ganancia (lo vendido es de cada una) y el precio de venta de Fichas técnicas (el de la carta de la
sucursal que se mira arriba). Las fichas, las preparaciones y los precios de compra son de todo el bar.

## La cuenta

`lib/costs/engine.ts`, pura y probada (`tests/lib/costs-engine.test.ts`):

- **Insumo**: lo que se paga por la presentación ÷ (envases × contenido × lo que se aprovecha) = costo por kilo, litro
  o unidad. «12 unidades te cuestan $ 7.200, por unidad ya te calcula.»
- **Renglón**: cantidad, pasada a la medida de compra, × ese costo. Si la ficha pide en otra medida (gramos de algo que
  se compra por unidad) hace falta una equivalencia; se pregunta ahí mismo y vale para todas las fichas.
- **Ficha**: la suma de sus renglones ÷ lo que rinde. Tres tipos: **plato** (por porción), **evento** (lo que lleva la
  noche entera, por persona; se cobra con su producto «E-…») y **preparación** (un lote que usan otras fichas, por
  kilo, litro o unidad). Una ficha puede llevar preparaciones; nunca a sí misma.
- Lo que no se puede calcular no frena: se suma lo que se sabe y la ficha queda «a medias» («≥», «por lo menos»), con
  lo que le falta en **Para completar**. Si no se pudo calcular nada, no tiene costo (no es «$ 0»).

## Ganancia

`lib/costs/profit.ts` (`tests/lib/costs-profit.test.ts`). Para un período:

    vendido    = lo que pidieron las mesas, a precio de carta (el comandado de «En vivo» + los descuentos)
    mercadería = unidades vendidas × lo que cuesta hacer una (su ficha × las porciones que lleva)
    ganancia   = vendido con costo − mercadería − descuentos e invitaciones

- Lo vendido de un producto sin ficha no entra en la ganancia: va aparte, «sin costo todavía», rayado en la barra. No
  se le inventa un margen.
- Los descuentos se restan enteros (la cuenta prudente; con las mesas cerradas, es lo mismo que «En vivo» ya le sacó a
  lo comandado desde el 28/12/2026).
- Los costos son los de hoy: un día viejo dice cuánto dejaría con los precios de compra actuales.
- Es ganancia **bruta**: no descuenta sueldos, alquiler ni servicios (lo dice la pantalla).

El período va en la dirección: nada = hoy; `?dia=AAAA-MM-DD`; `?ver=ayer|7|30|mes|mes-pasado`; `?desde=&hasta=` (hasta
93 días). El día es el de servicio (de 05:00 a 05:00). Mirando hoy, se pone al día sola cada minuto.

La pantalla: el número del período (con la barra que parte lo vendido en ganancia, mercadería, descuentos y sin
costo), día por día si son varios (cada barra abre su día) y producto por producto (vendidos, vendió, costó, ganancia,
margen), en lista o en el mapa de la carta (estrellas, caballitos, joyas, para repensar). Para lo que no tiene costo
ofrece el atajo: **copiar** una ficha parecida y ajustarla (la «Triple» de la «Doble») o, si es un insumo tal cual que
se cuenta por unidad (una gaseosa), unirlo **de un toque**. «¿Y si aumenta…?» simula un aumento de un proveedor o de un
insumo sobre un mes de ventas.

## Fichas técnicas y Preparaciones

- La lista de fichas muestra, de cada una: a cuánto **se vende**, cuánto **cuesta**, la **ganancia**, el **margen** y
  la parte que es **mercadería** contra el techo del bar. Se ordena por grupo o por margen (las que menos dejan
  primero). La de preparaciones: lo que rinde, lo que cuesta el lote, el costo por medida y en cuántas fichas va.
- El editor (`components/costs/recipes/`) es una planilla: ingrediente, cantidad, unidad y lo que cuesta ese renglón;
  el costo de la porción, lo que deja y de qué está hecho se mueven con cada tecla. Escribir el nombre y Enter toma el
  insumo o la preparación más parecida. El precio de venta se lee de la carta: se cambia allá.
- **Planilla de Excel** (`/compras/fichas/planilla`, `lib/costs/sheet.ts`): baja todas las fichas (una fila por
  ingrediente) y las vuelve a subir con vista previa; guarda todas o ninguna (`cst_import_recipes`). Un ingrediente
  que no se reconoce no frena: queda sin vincular y se resuelve desde «Para completar».
- «Marcar como revisada» es de la cocina: alguien la leyó y la dio por buena.

## Precios

`/compras/precios`: los insumos son los de Compras › Insumos (no se duplican ni se tocan); acá se les pone lo que se
paga por una presentación. Se carga como una planilla, por proveedor, con «Siguen igual» y «Aumentó todo un X %».
Cada cambio queda en el historial con los platos que movió. Un precio viejo o importado se marca «a confirmar».

**Los insumos con los que trabaja Costos** (`usableItems`, en `lib/costs/types.ts`) son los activos de Compras y los
que ya tienen su precio cargado acá aunque Compras los tenga desactivados. Es el caso de la barra: sus botellas están
desactivadas en Compras para que no entren en la lista de insumos, los conteos, los pedidos ni los «datos para
corregir» de la cocina (un insumo activo sin proveedor suma un aviso, también los eventuales), y las fichas de los
tragos las usan igual: se eligen en un renglón, están en Precios y valen como ingrediente en la planilla. Uno
desactivado y sin precio no se ofrece: es uno que el bar dejó de comprar. Cuando la barra empiece a pedir por Compras,
se activan desde Compras › Insumos › «Desactivados».

## Tablas

`cst_settings` (el techo y los días para «viejo») · `cst_item_costs` (el precio vigente de cada insumo de `pur_items`) ·
`cst_price_changes` (el historial) · `cst_recipes` + `cst_recipe_lines` (las fichas) · `cst_recipe_products` (ficha ↔
producto de la carta). Migración `20261221140102_costos.sql`.

RPC: `cst_save_recipe` (una ficha entera, de una), `cst_import_recipes` (muchas, todas o ninguna),
`cst_save_item_costs` (precios con historial) y `cst_sales_by_day` (lo vendido día por día y producto por producto:
lo mismo que cuenta «En vivo», con lo que no se cobró de cada día; solo los dueños y con el punto de venta).

RLS: todo con `my_tenants_with('costs')`. Los precios y su historial solo tienen regla de lectura; se escriben con la
función. Dos reglas de lectura se suman a `pur_items` y `pur_suppliers` para quien tiene `costs` y no compra.

## Carga inicial de HUB (21/12/2026)

De los dos documentos de fichas del 17/12 («Carta de comidas», 83; «Desayunos y meriendas», 46):

- **146 fichas**: 89 platos y 57 preparaciones (las 11 lactonesas, las 4 salsas de pasta y los toppings salen de adentro
  de sus fichas madre). 758 renglones: 498 a un insumo, 202 a una preparación, 22 que no suman costo y 36 sin vincular.
- **102 productos de la carta** unidos a su ficha.
- **177 precios de referencia**, de la planilla vieja (enero de 2026, leída por reconocimiento de texto): todos quedan
  «a confirmar». Sirven para ver la sección andando; no para decidir.
- **13 fichas de evento**, copiadas de Compras › Recetas (lo que se compra para N personas; Compras no se toca): 8
  quedaron unidas a su producto «E-…» (Koreana, Ramen, Tacos, Sushi pasos, Sushi libre, Tapeo y Malbec, Noche Astral y
  Noche Astral parejas). Las de cine comparten un solo producto y quedaron sin unir.

Con eso, en HUB (30 días hasta el 21/12, por la estación que prepara cada cosa, que es como lo separa Ganancia): la
comida queda 81 % cubierta (92 % si se cuenta por rubro de la carta: la limonada la hace la cocina), los eventos 65 %
(faltan «Pizza libre» y «Merienda libre», que no tienen receta en Compras) y las bebidas 0 %: no estaban en Compras.
En total, 51 % de lo vendido tenía costo.

### Las bebidas (21/12/2026, el mismo día, cuando se prendió en HUB)

De las hojas «Insumos bebidas», «Recetas bebidas» y «Recetas comidas» de la planilla vieja (enero de 2026). Esas
hojas son una lectura automática con errores («Femet», «4,5 lts x 6» por seis botellas de 750 ml): se curaron a mano
contra la carta de ese día y lo dudoso quedó escrito en la nota de cada ficha o de cada precio.

- **68 insumos de barra nuevos**, desactivados en Compras (ver «Precios»): botellas que se sirven por medida (el
  precio es el del pack, con cuántas trae y de cuánto), lo que se vende tal cual (cervezas, gaseosas, agua, Speed) y
  28 vinos. Solo los que alguna ficha usa. Para lo demás se usan los insumos que ya estaban (hielo, limón, azúcar…).
- **70 precios de referencia** «a confirmar», y uno corregido de la carga de comidas (el tabasco decía «0,15 ml»).
- **94 fichas** y **99 productos** unidos: 30 tragos, 12 combos, 6 de la cocina (limonadas, pomeladas y dos
  licuados) y 46 que se venden tal cual (rubro «Se vende tal cual»: una unidad del insumo).
- Las cantidades son las de la planilla. Donde la planilla se contradice o parece mal (dos versiones del fernet con
  Coca, la copa de vermut con 350 ml, 250 g de frutilla en un trago) se cargó lo que dice y la nota lo avisa. Cuatro
  fichas no estaban y se armaron con otra de la planilla o con lo que dice su nombre (Beefeater gin, Caipiroska,
  Caipirísima y Champán Salentein + 4 Speed): también lo dice su nota.
- El almíbar de la casa va como renglón que no suma costo.

Con eso las bebidas pasan a 92 % y el total a 86 % de lo vendido con costo.

No entró, porque la planilla no trae su receta: toda la cafetería, Branca Menta y Soda, Bianco Tonic, Baileys coffee,
los dos Jack Daniel’s, los daiquiris, la Margarita (está rota en la planilla), Candy Sour, Norton cosecha tardía, la
Stella de 710 y la de 330, el vaso de jugo de naranja y el licuado Berry y Plátano.

Cómo se cargó: `respaldos/costos/tools/cargar-bebidas.mjs <bar> [--dry]` con `datos/bebidas.mjs` (fuera del repo, en
la carpeta de respaldos de la sesión). No pisa una ficha que alguien tocó; `--deshacer` saca solo lo que creó y nadie
tocó.

Lo que el documento no trae y quedó marcado en «Para completar»:

- Ocho lotes que las fichas nombran («ver lote abajo») y no vinieron: salsa especial, lactonesa de mostaza antigua,
  crutones, hummus de zanahoria, cremoso de zapallo, puré de papa y verdeo, pesto de rúcula y manteca de hierbas (y el
  braseado de la bondiola).
- Cosas que no están en Compras › Insumos: lomo, vacío, pan de lomo, pan fino de los tostados, canelones, las tortas,
  mafalda, mozzarella sticks, salchicha alemana, panqueques, comino, cebolla en polvo, vinagre de manzana.
- Las fichas de cafetería (el propio documento dice que faltan). Las de bebidas se cargaron aparte: ver abajo.
- Las hamburguesas son de dos medallones: quedaron unidas a la «Doble». La «Simple» y la «Triple» se arman duplicando.

Lo que se supuso (cada uno está en las notas de su ficha o de su insumo):

- Rinde de las preparaciones que no lo dicen: la suma de lo que llevan.
- Equivalencias: una aceituna 4 g, un limón 120 g, una cabeza de ajo 50 g, un nugget 20 g (lo dice la ficha), una
  galleta Oreo 11,7 g, un litro de crema 1 kg.
- «Queso feta» de los lomitos y tostados es queso en fetas (tybo). «Mix de hojas verdes» es lechuga.
- «Aros de cebolla» va a la receta casera de la ficha; en Insumos también figuran comprados.

## Pendiente

- Las fichas para la cocina, sin plata (una vista de solo lectura en el salón).
- Tomar el precio solo: al recibir un pedido de Compras, o leyendo la factura del proveedor.
- Una planilla de Excel para bajar y subir **precios**, como la de fichas.
- Traer una receta de Compras a una ficha de evento desde la pantalla (hoy fue la carga inicial).
- Guardar el costo de cada día (hoy la ganancia de un día viejo se calcula con los precios de compra de hoy).
- Tex: «¿cuánto deja la muzza?», «subile 8 % a San José».
- Precio de compra por sucursal (hoy es uno por bar) y costo con modificadores («Armá tu milanesa»).

## Smoke manual

Ver el PR. Recorrido en el bar de ejemplo (`demo-administracion`, con `costs` prendido): Resumen › Ganancia (hoy, un
día con ventas, 7 días, el mes), Compras › Fichas técnicas (lista, una ficha, una nueva copiada de otra), Preparaciones,
Precios (cambiar uno y ver el historial) y la planilla (bajar, cambiar una cantidad, subir).
