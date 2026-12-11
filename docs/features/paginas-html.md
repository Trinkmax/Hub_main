# Marketing — Páginas HTML del bar (`/p/[slug]`)

> El encargado de marketing arma landings a mano (HTML + CSS) para cada evento,
> promo o carta especial. Hasta ahora no tenía dónde publicarlas: terminaban en
> un hosting gratuito con dominio ajeno y publicidad encima, o directamente no
> se hacían. Ahora las sube al panel y quedan en `hubbar.com.ar/p/lo-que-sea`,
> con un link corto listo para pegar en una historia.

## Qué hay

| Ruta | Quién entra | Qué es |
|---|---|---|
| `/[slug]/paginas` | `publishing` | La lista: link, estado, visitas, compras, última edición. |
| `/[slug]/paginas/[pageId]` | `publishing` | El editor: código, previa en vivo, imágenes, qué vende, historial. |
| `/p/[pageSlug]` | **cualquiera, sin sesión** | La landing publicada, servida tal cual (más la barra de compra y el píxel, si el bar los pidió). |

Entra por **Marketing** en el sidebar (pestaña `Páginas` arriba de la página; el editor
de cada página va sin esas pestañas) y por el ⌘K (`Páginas`, `Nueva página HTML`).

---

## 0. Dos modos, una variable

`NEXT_PUBLIC_LANDINGS_HOST` decide todo lo demás.

| | **Con host dedicado** (recomendado) | **Sin host dedicado** |
|---|---|---|
| URL | `paginas.tudominio/halloween` | `tudominio/p/halloween` |
| Sandbox | no hace falta | obligatorio |
| Videos de YouTube y otros `<iframe>` | **andan** | **no andan** |
| `localStorage`, Analytics | andan | no andan |
| Riesgo para la sesión del panel | ninguno: ahí no vive el panel | tapado por el sandbox |

El host dedicado tiene que ser un host donde **no se sirva el panel**. Eso lo
garantiza el proxy (`serveLandingsHost` en `lib/supabase/middleware.ts`): ahí
sólo existen las páginas y cualquier otra ruta se rebota al dominio principal,
así que en ese origen nunca puede haber una sesión que robar.

Sirve cualquier host: un subdominio propio (`paginas.hubbar.com.ar`) o un
`*.vercel.app` distinto del que usa el panel. El segundo aísla todavía más
—`vercel.app` está en la Public Suffix List, así que dos subdominios son
cross-SITE y no sólo cross-origin, lo que además hace imposible el *cookie
tossing* contra el dominio del panel— pero el primero se ve mejor en un link
compartido. Cambiar de uno a otro es cambiar la variable y nada más.

Los links viejos no se rompen: `tudominio/p/<slug>` responde 308 al host nuevo.

**Al probar en local, no uses `localhost` y `127.0.0.1` como los dos hosts**: el
dev server los toma como el mismo origen y normaliza el `Location` a una ruta
relativa, con lo que parece un rebote infinito que en producción no existe.

---

## 1. Lo importante: por qué el HTML va sandboxeado

Esto no es un detalle de implementación, es **la razón por la que la feature es
segura** y hay que entenderlo antes de tocar nada.

El HTML lo escribe una persona (no nosotros) y se sirve desde el **mismo
dominio que el panel**. Las cookies de sesión de `@supabase/ssr` se setean con
`httpOnly: false` por diseño —el cliente del browser necesita leerlas—, así que
un `<script>` copiado de cualquier tutorial dentro de una landing podría hacer
`document.cookie` y llevarse la sesión completa de quien la abra: el dueño de
otro bar, un superadmin, cualquiera.

La defensa es un header:

```
Content-Security-Policy: sandbox allow-scripts allow-forms allow-popups
  allow-popups-to-escape-sandbox allow-modals allow-downloads;
  frame-ancestors 'none'
```

Sin `allow-same-origin`, el documento queda en un **origen opaco**:
`document.cookie`, `localStorage`, `indexedDB` y `fetch` con credenciales tiran
`SecurityError`, y las cookies `SameSite=Lax` (las nuestras) ni siquiera viajan
en sus requests. Es lo que recomienda Google para hostear contenido de usuarios
y lo que hace hoy `raw.githubusercontent.com`.

**Lo que el sandbox NO rompe** (verificado): Google Fonts, scripts de CDN
(GSAP, Alpine…), imágenes externas, iframes de YouTube, formularios a servicios
externos, animaciones, `fetch` a APIs con CORS abierto.

**Lo que sí rompe, y por eso la pantalla avisa:**

| Cosa | Qué pasa |
|---|---|
| **Todo `<iframe>` embebido** (YouTube, Vimeo, Spotify, Maps) | **No arranca.** Los iframes anidados HEREDAN los flags del sandbox, así que el reproductor queda con `origin: "null"` y sin storage. Medido en Chrome: adentro del iframe hijo, `localStorage → SecurityError`. Ésta es la razón por la que existe el host dedicado. |
| `localStorage` / `sessionStorage` / `document.cookie` | **Tiran excepción** (no devuelven vacío): el script se corta ahí y la landing queda a medio armar. |
| Google Analytics (`gtag`) | Falla en silencio: cero visitas, cero errores. Por eso el contador propio. |
| `Referer` saliente | No se manda. Para atribuir clicks a partners, usar UTMs. |
| Embeds que necesitan cookies | Cargan, pero degradados (YouTube pierde "reanudar", etc.). |

**Lo que el sandbox no tapa:** `history.pushState` puede reescribir la barra de
direcciones a otra ruta del mismo dominio. Por eso la sección es **sólo del
dueño** y cada publicación queda en `audit_log`.

El header vive en `lib/landings/security.ts` y se aplica **dos veces a
propósito**: en `next.config.ts` (que gana siempre — Next descarta el header del
`Response` si la config ya seteó esa key) y en el Route Handler. Si alguien
borra uno, el otro sigue de pie. `tests/lib/landing-security.test.ts` es el
candado: se pone en rojo si desaparece el sandbox o si alguien agrega
`allow-same-origin` para "arreglar" el `localStorage` de una landing.

---

## 2. El editor — `/[slug]/paginas/[pageId]`

Tres solapas a la izquierda y la previa a la derecha (arriba, en celular).

- **Código** — un textarea monospace. `⌘S` / `Ctrl+S` guarda. Arriba a la
  derecha, el peso contra el techo de 2 MB.

  El archivo `.html` entra por **tres puertas**, porque arrastrarlo es el gesto
  que la gente prueba primero:
  1. **soltándolo sobre el listado** de páginas → abre el alta con el nombre ya
     sacado del archivo (`halloween-2026.html` → "Halloween 2026") y, apenas se
     crea la página, guarda el código adentro;
  2. **soltándolo en cualquier parte del editor** — todo el editor es zona de
     drop, no sólo el textarea, así que también funciona estando en Imágenes o
     Historial (vuelve solo a Código);
  3. con el botón **Subir .html**.

  Con el editor vacío, el cartel "Arrastrá tu archivo .html acá" se dibuja
  ENCIMA del textarea pero con `pointer-events-none`: se ve la invitación y aun
  así hacés click y escribís. Una zona de drop que no se anuncia es una zona de
  drop que no existe.

  Soltar una **imagen** en el editor no falla en silencio: avisa que ese archivo
  va en la solapa Imágenes. (El drop de la galería hace `stopPropagation` para
  que soltar una foto ahí no dispare además el handler del editor.)

  Y **sale** por el botón **Descargar** de la barra (en celular, sólo el ícono).
  Es la otra mitad del ida y vuelta con ChatGPT: si el código se retocó a mano
  en el panel, la vuelta siguiente tiene que partir de eso y no del archivo
  viejo que quedó en la compu. Detalles que importan (`lib/landings/download.ts`):
  - baja **lo que está en el editor**, no lo último guardado; si hay cambios sin
    guardar, lo avisa con un toast (el archivo ya no es igual a lo que está en
    vivo);
  - el archivo es **byte a byte el código**: UTF-8, sin BOM, sin retoques. Vuelve
    a entrar por *Subir .html* idéntico (`tests/lib/landing-download.test.ts`);
  - el nombre lleva la hora — `sushi-libre_2026-09-21_14.38.html` — porque se
    baja muchas veces y sin eso el navegador numera (`sushi-libre (3).html`) y
    no hay forma de saber cuál es el último.

  Mirando una versión vieja del historial, la banda de arriba de la previa
  también tiene su **Descargar**: baja ESA versión (con su fecha en el nombre)
  sin tener que restaurarla ni tocar el editor.
- **Imágenes** — la galería del bar (ver abajo).
- **Historial** — visitas + las últimas 20 versiones.

### La previa no puede mentir

El `<iframe>` de la previa usa **exactamente los mismos flags de sandbox** que
la página publicada (`LANDING_PREVIEW_SANDBOX`, comparado con `LANDING_CSP` en
un test). Si algo no anda online, tampoco anda en la previa — que es
justamente lo que hace que sirva.

Dos modos: **celular** (390 px, con marco) y **escritorio** (renderiza a 1280 px
y lo achica con `transform: scale` midiendo la columna, porque mostrar una
página de escritorio en una columna de 380 px sin escalar daría una vista
mobile, o sea lo contrario de lo que se quiere revisar).

### La revisión rápida

Debajo de la previa, `lib/landings/checks.ts` (función pura, sin DOM) marca lo
que rompe una landing sin dar ningún error visible mientras la editás:

| Aviso | Nivel | Por qué |
|---|---|---|
| Falta `<meta viewport>` | error | En el celular se ve la versión de escritorio en miniatura, y casi todo el tráfico entra desde Instagram. |
| Rutas relativas (`img/hero.jpg`, `/fotos/a.png`) | error | Esas carpetas están en la compu de quien escribió el HTML, no en hubbar.com.ar. Sólo salen ilesas las URLs absolutas, `data:`, `#ancla` y `/p/otra-pagina`. |
| `localStorage` y compañía | error | Ver arriba: cortan el script. |
| Falta `<!DOCTYPE html>` / `<title>` | aviso | Modo compatibilidad y preview feo al compartir. |
| Recursos por `http://` | aviso | El navegador los bloquea en una página https. |
| `gtag` / Analytics | aviso | No cuenta nada dentro del sandbox. |
| `document.write` | aviso | Si corre tarde, borra la página entera. |
| Falta `<meta charset>` / código > 300 KB | tip | Acentos rotos; página lenta en 4G. |

### Guardar es publicar (y por eso existe el historial)

`landing_pages.html` **es lo que está en vivo**. No hay borrador aparte:
mientras la página está apagada no la ve nadie, y una vez publicada, guardar es
publicar (el botón lo dice: *Publicar cambios*). Publicar con cambios sin
guardar guarda primero — publicar la versión vieja sería el peor default.

Cada guardado que cambia algo deja una versión (`Guardada` / `Publicada` /
`Restaurada`) y se podan las que pasan de 20. En el historial, *Ver* la carga en
la previa con una banda arriba y *Restaurar* la trae al editor.

Dos guardas para no perder trabajo, porque el buffer del editor no está en
ninguna base hasta que se guarda:

- **Restaurar con cambios sin guardar los guarda primero** (quedan como una
  versión más) y recién después restaura. Si no, el diálogo prometía que "lo que
  tenés ahora queda guardado en el historial" y era mentira.
- **Volver al listado con cambios sin guardar pregunta** (Seguir editando /
  Guardar y salir / Salir sin guardar). `beforeunload` sólo cubre cerrar la
  pestaña; la navegación del App Router pasa de largo.

El listado del historial **no baja el HTML**: usa la columna generada
`size_chars` (migración `20260905140000`). Traer los 20 documentos para calcular
los KB eran hasta 10 MB por render, y la ruta es `force-dynamic`.

### Vender (04/12/2026)

Pedido de Nacho Badra (02/12/2026): «¿se puede hacer que en cada una de estas páginas salga el botón de comprar y que compre
directo? […] reservar por WhatsApp o pagalo directamente, las dos opciones», «pasame el link y yo veo a qué página se lo
pongo» y «la partecita del prompt» para las nuevas.

En la solapa **Vender** se elige qué se compra desde la página (una película o un evento cargado en Entradas) y con qué botón:

- **Barra**, con «Comprar» o con «Comprar» y «WhatsApp». Se agrega sola abajo de la página publicada, sin tocar el código. Dice
  lo que se puede hacer hoy: agotado o con la venta frenada, «Comprar» se va y queda WhatsApp.
- **Sin barra** (así arranca): el link de compra, el botón en HTML y el prompt para ChatGPT o Claude, que ya aclara lo que
  suele salir mal (que no acorten el link, que no abra en otra pestaña, que devuelvan el archivo entero).

Se guarda al elegir, aparte del código, y la previa lo muestra enseguida. Duplicar la página copia también lo que vende.

**De dónde vino cada venta.** El link lleva `?desde=<página>` y la compra lo guarda (`ticket_orders.landing_page_id`). En los links
a `/entradas/…` que tenga la página lo pone un script al tocarlos, aunque traigan otro: en una página duplicada, o a la que le
cambiaron la dirección, el botón pegado todavía dice la de antes. La lista de Páginas y la solapa dicen cuántas compras trajo cada
una; lo ve quien ve las ventas online.

**Los links a la app nunca usan el dominio de las páginas.** Ese dominio sirve solo páginas. `getAppUrl()` lo saltea y usa el que
declara la configuración (`lib/canonical-url.ts`): `NEXT_PUBLIC_APP_URL` si no es `localhost`, y si no el de producción que
declara Vercel. Lo que alguien pida ahí y no sea una página (`paginas.…/entradas/hub/…`) va a la app con la query entera.

**Cómo se agrega** (`lib/landings/decorate.ts`, puro y con pruebas): bloques `<script>` sueltos, nunca se reescribe lo que hizo
marketing. La barra vive en un Shadow DOM, así ni los estilos de la página la tocan ni los suyos a la página; los textos viajan como
JSON escapado y se ponen con `textContent`. Una página sin nada para vender y sin píxel sale byte a byte como la subieron. Si algo
falla al armar los agregados, la página sale sin ellos.

**El píxel de Meta** del bar (`entradas-online.md`) se pone solo en el `<head>`, salvo que la página ya traiga el suyo. En Ajustes
se apaga en las que son para el equipo (manuales, fichas, exámenes). Solo con host dedicado: con sandbox la página no tiene cookies
propias y no mediría nada.

**Los parámetros del anuncio pasan a la compra (11/12/2026).** Si alguien llega a una página por un link con `utm_*`, `fbclid` o
`gclid`, al tocar un link a `/entradas/` (y en la barra «Comprar») esos parámetros viajan con él, además de `?desde=`. Así
Marketing › Píxel sabe de qué anuncio vino una compra aunque haya pasado por la página (`pixel.md`). Lo que el botón ya trae no
se pisa.

### Ajustes

Nombre interno, link y **"Que Google la encuentre"** (`indexable`, apagado por
default). Apagado, el handler manda `X-Robots-Tag: noindex, nofollow`: una
landing a medio hacer no tiene por qué quedar pegada al dominio del panel, cuya
reputación es compartida con el login del bar. Cambiar el link de una página ya
publicada avisa explícitamente que el anterior deja de funcionar.

---

## 3. Las imágenes — bucket `landing-media`

Suben **desde el browser** (`lib/landings/media.ts`), no por Server Action: el
body de una action tiene 1 MB y una foto de celular pesa cuatro veces eso. La
sesión del dueño más las policies del bucket (una carpeta por `tenant_id`) son
las que autorizan.

- Se achican a 1600 px y se reencodean a AVIF → WebP → JPEG (se reusa
  `processImageForUpload` de la carta).
- **Los GIF van tal cual**: pasarlos por el canvas los dejaría en un cuadro.
- Bucket público con allowlist de MIME (`webp, avif, jpeg, png, gif`) y techo de
  10 MB. **Sin SVG a propósito**: es contenido activo, no una imagen.
- Cada imagen tiene *Insertar* (mete un `<img>` en la posición del cursor, con
  `max-width:100%` para que no desborde en el celular) y *Copiar link*.

---

## 4. Las visitas

Google Analytics no funciona adentro del sandbox, así que el contador es
nuestro y es server-side: el Route Handler llama a `bump_landing_view(page_id)`,
que en **una sola sentencia atómica** suma al total y al rollup del día — el día
resuelto en la zona horaria del bar, para que una visita de la 1 AM del sábado
cuente como sábado.

Dos detalles que importan:

- El trigger de `updated_at` tiene una cláusula `WHEN` que **excluye** las
  columnas del contador. Si no, el panel diría "editada hace 2 minutos" cada vez
  que entra un visitante. **Si en el futuro se agrega una columna editable a
  `landing_pages`, hay que sumarla a ese `WHEN`.**
- La función es `security definer` y no tiene `execute` para `anon` ni
  `authenticated`: sólo la llama el server con `service_role`. Nadie puede
  inflar el contador desde afuera.

La respuesta va con `Cache-Control: no-store` a propósito: sin eso el CDN
serviría la página sin pasar por el origen y el contador mentiría, además de
demorar los cambios que el dueño espera ver al toque en el celular.

## 5. Exámenes con resultados — `/[slug]/paginas/[pageId]/resultados`

Pedido de Nacho el 26/11/2026: los exámenes de la carta para mozos y cocina se
publican como páginas y «que se guarden los resultados de todos». Una página es
examen si su HTML trae `<meta name="hub-exam" content="1">`.

- **Cómo llega una nota.** El examen es HTML suelto sin sesión: al terminar
  llama a `submit_landing_exam_result(...)` por PostgREST con la **clave
  pública** (la misma que viaja en el JS de la carta). La función es `security
  definer` y es la única puerta de escritura: acepta solo páginas publicadas con
  la marca de examen, recalcula que la nota coincida con las respuestas, frena en
  300 resultados por examen cada 10 minutos y es idempotente por
  `submission_id` (el celular lo genera al terminar y lo repite en cada
  reintento: una respuesta perdida no duplica la nota).
- **Qué se guarda.** Nombre, nota, total, nota por estación, cada respuesta con
  el **texto** de la pregunta, lo elegido y lo correcto (si el examen se corrige
  después, el resultado sigue diciendo qué vio esa persona), tiempo, veces que
  salió de la pantalla, número de intento en ese celular y un id al azar del
  celular.
- **Quién lo ve.** Solo el dueño: RLS `user_role_in_tenant = 'owner'` para leer
  y borrar; nadie puede insertar ni cambiar una nota (no hay grant).
- **La pantalla.** Número grande + oración («A todos les fue bien: sacaron 14 o
  más»; «les fue bien» = 70 % o más), por estación con barras, «Lo que más les
  costó» (las 3 preguntas con más errores, con la respuesta correcta) y la lista
  uno por uno, ordenable por nota o por los más nuevos, con lo que tuvo mal
  desplegable y un botón para borrar un intento (prueba o repetido).
- **Para el promedio cuenta el primer intento de cada persona** (por nombre sin
  tildes ni mayúsculas); los demás se ven marcados «Lo volvió a rendir».
- Se llega desde la lista de Páginas (el número de resultados al lado de las
  visitas, y «Ver resultados» en el menú) y desde el botón «Resultados» del
  editor.
- El generador de los exámenes no está en el repo (se armaron por soporte); lo
  que importa para que un HTML nuevo guarde notas es la marca y la llamada a la
  función. Los resultados que quedaron solo en un celular antes de esto se
  suben cuando la persona vuelve a abrir el link.

---

## Datos

```sql
landing_pages          -- id, tenant_id, slug UNIQUE GLOBAL, title, html,
                       -- published, indexable, views, last_viewed_at,
                       -- published_at + unique (id, tenant_id)
landing_page_versions  -- id, tenant_id, page_id, html, label, created_by
                       -- FK compuesta (page_id, tenant_id)
landing_page_views     -- tenant_id, page_id, day, views  PK (page_id, day)
bump_landing_view(uuid)-- suma total + día, atómico, sólo service_role
landing_exam_results   -- un intento de un examen: nombre, nota, estaciones,
                       -- respuestas (texto), tiempo, salidas, intento, celular
                       -- FK compuesta (page_id, tenant_id); unique (page_id, submission_id)
submit_landing_exam_result(...) -- la única escritura; anon y authenticated
```

- **El slug es único en TODA la plataforma**, no por bar: `/p/promo` no lleva el
  bar adentro. Mismo criterio que `customer_capture_links.slug`. El editor
  chequea disponibilidad antes (con `service_role`, devolviendo sólo un
  booleano) y el `unique` de la DB es la verdad final: un `23505` se traduce a
  "ese final de link ya está usado".
- Las tres tablas son **owner-only** (`user_role_in_tenant(tenant_id) = 'owner'`)
  y ninguna tiene grant a `anon`: la página publicada la sirve el handler con
  `service_role` filtrando por `slug` + `published`.
- Las FK son **compuestas** `(page_id, tenant_id)`: RLS filtra filas al leer,
  no valida valores al escribir, así que sin esto una versión podría colgar de
  la página de otro bar.
- El HTML tiene techo de 2 MB en el CHECK y en zod (subió de 512 KB en la
  migración `20260908120000`: las landings reales traen tipografías y fotos
  pegadas adentro). El número vive en TRES lugares que tienen que decir lo
  mismo: los dos CHECK, `LANDING_HTML_MAX_CHARS` y el `bodySizeLimit` de
  `next.config.ts` — el HTML viaja entero en el body de la Server Action y
  Vercel corta en 4,5 MB. En Postgres `length()`
  cuenta caracteres y en JS `.length` cuenta unidades UTF-16 (más, para los
  emojis): si pasa zod, pasa el CHECK.

---

## Ruta pública nueva: los tres lugares

Igual que con `/l/`, agregar `/p/` fueron tres ediciones y saltearse cualquiera
rompe algo distinto:

1. `PUBLIC_PREFIXES` en `lib/supabase/middleware.ts` — si no, el proxy exige
   sesión y quien abre la landing desde Instagram cae en `/login`.
   (También está en `MACHINE_PREFIXES`: la landing es anónima, no hace falta ni
   instanciar el cliente de Supabase en el proxy.)
2. `RESERVED_SLUGS` en `lib/tenant/types.ts` — si no, un usuario logueado que
   entre a `/p/promo` cae en el ruteo por rol tratando `p` como slug de un bar.
3. El test `tests/lib/middleware-public-paths.test.ts`, que es el candado.

Y una cuarta, propia de esta feature: el bloque de headers de `/p/:slug*` en
`next.config.ts` **tiene que ir después** del `/:path*` general, porque en Next
gana la última definición para la misma key.

---

## Smoke manual

```bash
# 1. Publicá una página desde el panel con este HTML mínimo y guardá.
#    <!doctype html><html lang="es-AR"><head><meta charset="utf-8">
#    <meta name="viewport" content="width=device-width, initial-scale=1">
#    <title>Prueba</title></head><body><h1>Hola</h1></body></html>

# 2. Los headers tienen que salir así (UN solo CSP, con sandbox):
curl -sI https://hubbar.com.ar/p/<slug> | grep -iE \
  'content-type|content-security-policy|x-robots-tag|referrer|cross-origin|cache-control'

# 3. En la landing publicada, consola del navegador:
#    document.cookie  → SecurityError
#    localStorage     → SecurityError

# 4. Apagá "Publicada" → /p/<slug> tiene que dar 404.
# 5. Prendé "Que Google la encuentre" → desaparece el X-Robots-Tag.
```

Pendiente de probar en **Safari iOS** (todo el testeo empírico del sandbox fue
en Chrome; la spec dice lo mismo y MDN lo marca Baseline desde 2016, pero el
tráfico real del bar entra por ahí).

---

## Archivos

```
app/(manager)/[tenantSlug]/paginas/           page + loading + _components/
  _components/pages-list.tsx                  lista, duplicar, borrar
  _components/new-page-dialog.tsx             alta (nombre → slug sugerido)
app/(manager)/[tenantSlug]/paginas/[pageId]/  page + loading + _components/
  _components/landing-editor.tsx              barra, estado, guardar/publicar
  _components/preview-panel.tsx               iframe sandbox + revisión
  _components/media-panel.tsx                 galería de imágenes
  _components/history-panel.tsx               visitas + versiones
  _components/settings-dialog.tsx             nombre, link, indexable
app/(manager)/[tenantSlug]/paginas/[pageId]/resultados/  notas de un examen
lib/landings/exam-results.ts                  resumen, orden y formato (con tests)
app/p/[slug]/route.ts                         la landing publicada (HTML crudo)
lib/landings/security.ts                      ← los headers, en un solo lugar
lib/landings/{schemas,checks,queries,actions,media}.ts
supabase/migrations/20260905120000_landing_pages.sql
supabase/migrations/20260905140000_landing_version_size.sql
tests/lib/{landing-checks,landing-schemas,landing-security}.test.ts
tests/rls/landings.test.ts
```
