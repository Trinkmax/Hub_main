# Marketing › Píxel: el píxel de Meta y lo que mide (11/12/2026)

Pedido de Nacho Badra (11/12): «Necesito que en la web hubbar.com.ar/entradas/hub instales el píxel», con el código de Meta
(píxel `1860087098360890`). Y de Nacho Baldovino: «instalá el píxel e integrá la info que se recibe en alguna parte de
Marketing».

## Qué se hizo

- **El píxel ya estaba programado desde el 04/12** (`entradas-online.md` › «El píxel de Meta»): faltaba su número. Se cargó el
  11/12 por soporte (`audit_log`: `ticketing.meta_pixel_saved`, `via: soporte`). No hace falta pegar el código de Meta en el
  `<head>`: la cartelera pone el mismo programa sola en cada pantalla (`lib/ticketing/pixel.ts`) y las páginas de marketing lo
  llevan en su `<head>` (`lib/landings/decorate.ts`).
- **Las páginas internas no se miden.** Se apagó «Medir con el píxel de Meta» en las 13 que no son para clientes (exámenes,
  manuales, fichas técnicas, `organizacion-diseno`, `stella-propuesta`, `sucursal-sponsors`): si no, el personal entraba en los
  públicos de los anuncios. Queda en `audit_log` (`landings.meta_pixel_off`) y se vuelve a prender desde Ajustes de cada página.
  `nueva-sucursal` quedó prendida (no se sabe si es para clientes).
- **Cada pantalla le llega a Meta.** La librería de Meta tira el segundo `PageView` de una misma carga, así que al pasar de la
  cartelera a una película esa pantalla no le llegaba (medido en producción el 11/12). `fbq.allowDuplicatePageViews = true`.
- **Meta no le devuelve nada al bar.** Lo que recibe el píxel se ve en su Administrador de eventos y en el de anuncios. Por eso la
  cartelera cuenta cada paso también acá, en el mismo momento en que se lo cuenta a Meta, y **Marketing › Píxel** lo muestra.

## La pantalla (`/[bar]/pixel`, del dueño)

Una pestaña de Marketing, al lado de Entradas. `?periodo=hoy|semana|mes` (sin nada, 7 días). De arriba a abajo:

1. **La pizarra:** las compras del período, «N de cada 100» visitas compraron, cuánto suman y, al lado, **el mosaico**: cada
   cuadradito es una visita, pintado según hasta dónde llegó (dorado = compró). Con más de 400 visitas cada cuadradito vale
   varias (lo dice). Tocando la leyenda quedan encendidos los de ese paso. Abajo, día por día.
2. **Dónde se quedan:** entraron → miraron una función → empezaron a comprar → compraron, cuántos siguieron y cuántos se fueron
   en cada paso. Donde se va la mayor parte (con 5 visitas o más) va un aviso con qué mirar: son sugerencias, la pantalla no
   sabe por qué.
3. **De dónde vienen:** cada origen con sus visitas, sus compras y cuántos de cada 100 compran. Tocando uno se abren sus
   campañas y anuncios (o las páginas del bar que mandaron gente). Con dos orígenes o más con gente suficiente, dice cuál compra
   más.
4. **Qué miran:** cada película o evento con su propia escalera.
5. **El píxel:** su número, el token de la API de conversiones y si Meta rechazó algo. Era la tarjeta de Entradas; se mudó acá.
   Sin píxel cargado, va arriba de todo.

### Los orígenes (`lib/ticketing/visit-source.ts`)

| Origen | Cuándo |
|---|---|
| Anuncios de Meta | `utm_source` de Meta (`meta`, `facebook`, `fb`, `instagram`, `ig`…) **y** `utm_medium` de pago (`paid`, `cpc`, `ads`…) |
| Instagram y Facebook | `fbclid` sin esos parámetros, o viene de instagram.com / facebook.com / threads |
| Tus páginas | `?desde=<página>` o viene de `paginas.hubbar.com.ar` |
| Google · WhatsApp | por `utm_source`, `gclid` o el sitio de origen |
| Tu carta y tu web | viene de otra pantalla del bar |
| Link directo | sin nada: compartido por WhatsApp, guardado o escrito |
| Otros sitios | el resto |

**Por qué hay dos de Meta:** Meta le pega `fbclid` a todo link que sale de sus apps, sea un anuncio o una historia. Sin
parámetros no se puede saber si fue pago. La pantalla da el texto para pegar en «Parámetros de URL» de cada anuncio
(`AD_URL_PARAMS`: `utm_source=meta&utm_medium=paid&utm_campaign={{campaign.name}}&utm_content={{ad.name}}`); desde ahí cada
anuncio aparece con su campaña y su nombre.

Lo que dice el link manda sobre de dónde venía. Una página del bar le pasa a la cartelera los parámetros del anuncio por el que
llegó la persona (al tocar un link a `/entradas/` y en la barra «Comprar»): la compra sabe de qué anuncio vino aunque haya
pasado por la página. El desglose de «Tus páginas» cuenta solo lo que llegó por una página (un anuncio que pasó por una página
es del anuncio).

**El link de la bio** (`/l/[bar]`, «Link de Instagram») abre la cartelera en otra pestaña sin decir de dónde viene: esas
visitas eran «Link directo». Ahora sus botones a `/entradas/` llevan los parámetros con que llegó la persona y, si no trae
ninguno, `utm_source=ig&utm_medium=social&utm_content=link_in_bio` (`lib/public-links/bio-params.ts`): aparecen en «Instagram y
Facebook» como «Link de la bio». En HUB, el botón «Cine y Degustación-Próximas Fechas».

## Cómo se cuenta

- **Una visita** es una pestaña hasta 30 minutos sin moverse (`sessionStorage`); su id lo inventa el navegador y no dice quién
  es. Un link con otra campaña empieza otra visita.
- **De dónde vino se mira una vez por carga de la página.** Al pasar de la cartelera a una película la dirección pierde los
  parámetros del anuncio (React no recarga): lo que vale es lo que se vio al entrar. Si la visita vence por quedarse quieta en
  la misma carga (miró la película, fue a preguntar por WhatsApp y volvió a comprar), la que sigue viene de lo mismo.
- **Una campaña se recuerda 7 días** (`localStorage`), como hace Meta con un clic: quien vio el anuncio el lunes y vuelve el
  miércoles con el link pelado, o desde Instagram sin nada en el link (atrás, recargar), vino por el anuncio. Desde Google, no.
- **Los pasos** salen del navegador con `sendBeacon` a `/api/entradas/paso` (`lib/ticketing/visit-steps.ts`): `view` en cada
  pantalla, `content` al abrir una película o un evento, `checkout` al pasar a poner los datos. Son los mismos momentos que el
  `PageView`, el `ViewContent` y el `InitiateCheckout` del píxel. La entrada ya comprada (`/mi-entrada`) y la de muestra no se
  cuentan.
- **Las compras** son las aprobadas (también la transferencia que se confirma a mano) que empezaron en el período y vienen de una
  visita medida: cada compra guarda de dónde vino su visita (`ticket_orders.visit_channel`, `visit_campaign`, `visit_ad`). Valen
  la entrada entera (precio por persona × personas) aunque se haya pagado solo la seña, como se lo cuenta al píxel.
- **«De cada 100»** = compras ÷ visitas, nunca más de 100.
- Lo de antes del 11/12 no se midió: si el período empieza antes, la pantalla dice desde cuándo se mide.
- Esta cuenta y la de Meta no van a coincidir: Meta no ve a quien bloquea su píxel (Safari con protección, bloqueadores) y
  atribuye con su propio criterio. Esta es la de la cartelera.

## Qué se guarda y qué no

`ticketing_visit_steps` (migración `20261211154945_pixel_lo_que_mide.sql`): el bar, la visita, el paso, la película, el origen
ya clasificado, la campaña y el anuncio (`utm_campaign` / `utm_content`), la página del bar y si es un celular. **Ni la IP, ni
el navegador, ni la dirección de donde venía, ni nada de la persona**: la IP y el navegador solo deciden si se cuenta.

No se cuenta: a quien tiene sesión del equipo (el layout no lo manda y el servidor lo vuelve a mirar), a los robots y las vistas
previas de links (WhatsApp, Meta, Google), lo que llega de otro sitio (`Sec-Fetch-Site`), lo que pesa más de 2 KB (se corta la
lectura aunque llegue por partes) y lo que llega a montones: 240 pasos por minuto por conexión (una IPv6 cuenta por su red,
/64) y 3.000 por minuto por bar. El servidor contesta siempre 204. Los parámetros se limpian antes de guardarse (sin
caracteres de control y cortados por letra, sin partir un emoji).

En la compra, de dónde vino la visita se guarda en una escritura aparte de la atribución de Meta: si la base no la acepta, la
de Meta queda igual.

Lo ve solo el dueño (RLS `user_role_in_tenant = 'owner'`); lo escribe solo el servidor (service_role). El resumen es
`ticketing_visit_report(bar, desde, hasta, zona)`, con la sesión de quien mira: a otro le da todo en cero.

## Archivos

- `lib/ticketing/visit-source.ts` — el toque y su clasificación (puro).
- `lib/ticketing/visit.ts` — la visita en el navegador.
- `lib/ticketing/visit-steps.ts` + `app/api/entradas/paso/route.ts` — lo que recibe los pasos.
- `lib/ticketing/visit-report.ts` (lee) y `visit-report-view.ts` (la cuenta y las oraciones, puro).
- `lib/public-links/bio-params.ts` — los botones del link de la bio.
- `app/(manager)/[tenantSlug]/pixel/` — la pantalla.
- Pruebas: `tests/lib/ticketing-visit*.test.ts`, `ticketing-checkout-visit.test.ts`, `pixel-render.test.tsx`,
  `public-links-bio-params.test.ts`, `tests/rls/ticketing-visit-steps.test.ts`.

## Lo que falta del lado del bar

- **El token de la API de conversiones** (Administrador de eventos › el píxel › Configuración › «Generar token de acceso»),
  pegado en Marketing › Píxel. Sin él, Meta cuenta la compra solo si la persona vuelve a su entrada después de pagar.
- En Meta, **dejar apagadas las coincidencias avanzadas automáticas**: prendidas, el píxel lee el nombre y el teléfono de lo que
  la gente escribe al comprar.
- **Los parámetros en cada anuncio** (los da la pantalla), para que «Anuncios de Meta» aparezca separado.
- En el Administrador de anuncios: objetivo «Ventas», evento «Compra». Ahí está el costo por compra.
