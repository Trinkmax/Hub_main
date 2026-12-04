# Tutoriales

Pedido de Nacho Badra en la reunión del 02/12/2026: «armate acá un cosito que diga tutoriales […] cuando te dicen "Nacho, ¿tenés un video de esto?", le decís: está en tutoriales, se llama tal», y «separado por roles: cada uno que le aparezcan sus videos».

Los videos se suben a YouTube (pueden ser «No listados»); acá se guarda el link, para quiénes es y quién lo vio.

## Qué ve cada uno

**Todo el equipo, menos la contadora** (que entra solo a Administración):

- Arriba, **cuántos le faltan** («Te faltan 3») y el que sigue, listo para darle play. Con todo visto: «Ya viste todos».
- Abajo, todos los suyos por tema, con la miniatura y cuáles ya vio.
- El video se reproduce en la misma pantalla. **Al terminar queda visto solo**; si no, «Ya lo vi». Después, «Siguiente» lleva al primero que le falta.
- «Copiar link» abre derecho ese video. El link es el mismo para todos (`/<bar>/tutoriales?v=<id>`): si el video no es de los suyos, se lo dice y le muestra los suyos.

Dónde está: abajo en el menú lateral, en el menú de la persona, en ⌘K («tutorial», «video», «cómo se usa») y, en el celular, en la cuenta (el avatar) y en «Más». Quien trabaja en el salón lo abre desde **Tu cuenta**. No ocupa un lugar en la barra de abajo del celular.

**Un dueño** ve los de todos y, en la misma pantalla del panel, los administra:

- **Agregar video**: pega el link y vienen solos la miniatura y el nombre. Elige para quiénes es (todos, algunos roles del bar o solo dueños), de qué parte es y si ya está a la vista.
- **Para quiénes** usa los roles del bar, también los que armó él (`roles-y-permisos.md`). Quien tiene dos roles ve los de los dos.
- **El orden** se arrastra de la manija, adentro de cada tema.
- **«Lo vieron 3 de 8»** abre quién falta y quién lo vio, con el link a mano para mandárselo. En los videos de todo el equipo no se cuenta a los dueños: la pregunta es si lo vieron los mozos nuevos.
- **Apagado** lo siguen viendo solo los dueños. Borrarlo lo saca para todos; el video sigue en YouTube.

«Te faltan» de un dueño cuenta solo los suyos: los de todos y los de dueños.

## Subir un video

1. Subirlo a YouTube con la visibilidad **«No listado»**: lo ve solo quien tiene el link. Con «Privado» no se ve acá, y al pegar el link el formulario lo avisa.
2. Copiar el link (sirve cualquiera: el de «Compartir», la barra de direcciones, YouTube Studio, un Short o un mensaje entero con el link adentro).
3. Tutoriales › Agregar video › pegarlo.

El video arranca siempre desde el principio, aunque el link traiga un minuto (`t=`): la barra de direcciones de YouTube lo agrega sola cuando uno ya miró una parte.

**Si se graba de nuevo**, se cambia el link en el mismo tutorial: como es otro video, les vuelve a quedar pendiente a todos. Corregir el nombre, el tema o para quiénes es no toca lo que cada uno ya vio.

## Cómo está hecho

| Qué | Dónde |
|---|---|
| Tablas `tutorials` y `tutorial_views`, sus políticas y `my_role_ids`, `mark_tutorial_seen`, `reorder_tutorials` | migración `tutoriales` |
| Links de YouTube, temas, para quiénes es, quién lo vio (puro) | `lib/tutorials/{youtube,sections,audience,schemas}.ts` |
| Lecturas y acciones | `lib/tutorials/{queries,actions,oembed}.ts` |
| Lo que ve el equipo | `components/tutorials/tutorials-gallery.tsx` (panel y salón) |
| Lo que además ve un dueño | `components/tutorials/tutorials-board.tsx`, `tutorial-form.tsx`, `seen-dialog.tsx` |
| Mirando un video | `components/tutorials/{watch-view,video-player,use-watching}` |
| Pantallas | `/<bar>/tutoriales` y `/<bar>/salon/tutoriales` |

**Quién lee qué lo decide la base.** `tutorials_select`: un dueño, todos; el resto, los publicados que son de todos o de uno de sus roles (`my_role_ids`: los suyos o, si no tiene una lista, el de fábrica). La contadora, ninguno. `tutorial_views`: cada uno lo suyo; un dueño, lo de todo el bar.

**«Lo vi»** se escribe solo por `mark_tutorial_seen`, que comprueba que el video sea de los suyos. Guarda cuándo lo abrió y cuándo lo terminó; volver a abrirlo no lo deja sin ver. Si cambia el video, el disparador `tutorials_new_video` borra esas marcas. Compara el número del video, que va al final del link (`canonicalVideoUrl`): el mismo pegado de otra forma no cuenta como otro.

**Las pantallas son de todo el equipo, sin permiso** (`team: true` en `lib/tenant/permissions.ts`). Tenerlas no es «usar el panel»: a la cocina no le aparece el menú de gestión, y si abre el link del panel va a la del salón.

**El reproductor** es `youtube-nocookie.com`, sin cargar el código de YouTube. Para saber que el video terminó se le habla con el mismo protocolo del IFrame API (`useVideoEnd`), y solo se le cree a ese iframe. Si algún día YouTube lo cambia, queda «Ya lo vi». En un iPhone, Safari pide un toque más para arrancar.

**El nombre del video** sale del oEmbed público de YouTube, sin clave; viaja solo el id. Si no contesta en 4 segundos, se escribe a mano.

**«Ver como»**: la sesión sigue siendo la del dueño, así que la regla de lectura se repite en la app con el rol que se mira (`loadTutorials`). Se ve como lo vería alguien que recién entra, sin nada visto, y mirar no anota nada.

**Mientras hay un video abierto** la app no se recarga sola por una versión nueva (`useHoldReload`).

**El video abierto vive en la URL** (`?v=`): «atrás» vuelve a la lista en el mismo lugar, y pasar de uno a otro no suma pasos.

Todo lo que cambia la lista queda en `audit_log`: `tutorial.created`, `tutorial.updated` (con `new_video` si cambió el video), `tutorial.published`, `tutorial.unpublished`, `tutorial.reordered` y `tutorial.deleted` (con el link, para volver a cargarlo).

## Pruebas

- `tests/lib/tutorials-youtube.test.ts`: los links y lo que dice el reproductor.
- `tests/lib/tutorials-schemas.test.ts` y `tutorials-audience.test.ts`: el formulario, para quiénes es, qué sigue y quién lo vio.
- `tests/lib/tutorials-queries.test.ts`: qué recibe cada uno, también con «Ver como».
- `tests/lib/tutorials-actions.test.ts`: con y sin permiso, qué se escribe y el nombre desde YouTube.
- `tests/lib/tutorials-render.test.tsx` y `tutorials-dialogs.test.tsx`: lo que ve un mozo y lo que ve un dueño.
- `tests/rls/tutorials.test.ts`: lo que decide la base (corre en CI).

## Recorrido a mano

1. Dueño, panel › Tutoriales › **Agregar video**: pegar el link de un video «No listado». Tiene que aparecer la miniatura y completarse el nombre. Elegir «Algunos roles» › Mozo y guardar.
2. Pegar el de un video «Privado»: avisa que no se va a ver acá.
3. Mozo, en el celular: salón › Tu cuenta › **Tutoriales** → «Te falta 1». Verlo hasta el final: queda «Visto» solo.
4. Dueño: la fila dice «Lo vio 1 de N»; al tocarla, quién falta.
5. Mandar el link a alguien de cocina: «Ese video no está entre los tuyos».
6. Arrastrar dos de un mismo tema; recargar: quedaron en ese orden.
7. Configuración › Roles › Mozo › «Verlo como este rol» → Tutoriales: ve solo los suyos, sin «Agregar video».
