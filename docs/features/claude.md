# HUB en Claude

> Nacho (30/12/2026): «Crea un MCP para conectar el sistema con claude, así los chicos pueden interactuar con el sistema a
> través de claude».

Cada uno agrega HUB a su Claude, entra con su usuario de siempre y le pregunta por el bar desde el chat, en la compu o en el
celular: «¿cómo venimos hoy?», «¿cuánta gente viene el viernes?», «cargá esta factura». Claude ve y puede lo mismo que esa
persona en el panel, y **nada se guarda sin que ella lo toque**.

Un conector de Claude es un servidor MCP. Con uno solo (`/mcp/<bar>`) anda en claude.ai, la app de la compu, el celular y
Claude Code.

## Cómo lo conecta alguien del equipo

1. En el panel, **Claude** (el menú de la persona, ⌘K o Configuración) → «Agregar a Claude». Se abre Claude con el nombre y
   la dirección ya escritos.
2. «Agregar» y después «Conectar». Se abre HUB y ve su **credencial** (su nombre, su rol y qué secciones abre). Escribe su
   contraseña de HUB (si no la acaba de poner para entrar) y toca «Permitir».
3. La primera vez que usa algo, Claude pregunta si puede. «Permitir siempre» es seguro: igual no guarda nada sin su OK.

Sirve el plan gratis (permite un conector propio). Conviene conectarlo en la compu: con la misma cuenta aparece solo en el
celular. En un Claude de empresa (Team o Enterprise) lo agrega quien lo administra. Para Claude Code la pantalla da el
comando.

**Quién puede:** los dueños, siempre. Al resto se lo da un dueño prendiendo «HUB en Claude» en su rol (Configuración ›
Equipo › Roles). Un rol que solo trabaja en el salón no tiene nada para ver acá, y se lo dice.

## Qué puede hacer

- **Preguntar:** todo lo que Tex sabe leer (`tex.md`), con los mismos permisos. Donde el panel sigue a la sucursal, se puede
  pedir una («las reservas del Cerro»); sin decir nada, van las dos.
- **«Hoy en el bar»:** una pizarra con lo comandado y lo cobrado, cada sucursal, las reservas, lo que más sale y la semana.
  Quien no ve las ventas la ve con la gente y los eventos. De un día que ya pasó, los que nadie marcó se dicen aparte: no son
  gente que faltó.
- **Un período:** qué es lo que más sale, qué día se vendió más, cuánto deja cada cosa (`ver_ventas_y_ganancia`). Son los
  números de Resumen › Ganancia, con su misma oración, para los mismos socios.
- **Una fecha:** «¿cuánto les debíamos a los proveedores al 31/12 y cómo se llega a ese saldo?» (`ver_cuenta_corriente`,
  `cuenta-corriente.md`).
- **Preparar:** una reserva, una compra, un pago, un cambio de precios… Sale un **tique** para revisar. Una factura se carga
  con la foto en el chat: la lee Claude y arma la compra.
- **Ir:** el link a la pantalla donde está algo.

## Nada se guarda solo

`preparar_*` valida y arma el tique, y ahí termina. Confirma una persona, por uno de tres lados:

| Dónde | Cómo se sabe que fue una persona |
|---|---|
| La tarjeta en el chat | El botón manda una llave que viaja solo a la tarjeta (`_meta`): Claude no la ve. |
| La pregunta de Claude (`confirmar_tique`) | La contesta la persona en un formulario. Solo la opción exacta «Sí, …» guarda. |
| El panel, `/<bar>/claude?tique=…` | Su sesión de siempre. |

Al confirmar corre la misma acción del formulario (`lib/tex/decide.ts`), con sus permisos, sus validaciones y su auditoría.
Tocar dos veces lo hace una sola. Si al guardar aparece un aviso nuevo (alguien cargó lo mismo hace un rato), el tique vuelve
con el aviso y otra versión: el botón dice qué versión tenía a la vista, así un toque repetido no acepta algo que nadie leyó.
El que manda un WhatsApp a un proveedor necesita siempre el toque, porque abre el chat. Lo que nadie confirma en tres días
queda sin efecto. «Deshacer» está en la tarjeta y en el panel, con los mismos 10 minutos que en Tex; a Claude no se le
ofrece.

**Corregir** («mejor a las 22») prepara otro y deja sin efecto el anterior. Si el anterior ya se había guardado, el nuevo lo
avisa: se sumaría.

## Cortar

- **Uno mismo**, en su credencial. Un **dueño**, la de cualquiera, en «Quién más lo usa».
- Vale en el acto: cada pedido vuelve a preguntar (`claude_session`), y la sesión de esa conexión se borra de Auth. También
  sacarle el permiso o sacarlo del equipo.
- Las que quedaron viejas se cortan solas cuando esa persona vuelve a conectar: 14 días sin uso, o una hora sin haberla usado
  nunca.
- **Para todo el bar:** el interruptor «HUB en Claude» de `/admin`. Es el freno de emergencia; las conexiones quedan y vuelven a
  andar al prenderlo.
- Cambiar la contraseña de HUB también desconecta. Cerrar sesión en el navegador, no.

## Cómo se prende

1. **Supabase, una vez** (lo hace quien administra el proyecto):
   - Authentication › URL Configuration: *Site URL* = `https://www.hubbar.com.ar` (puesta el 30/12/2026; antes decía
     `http://localhost:3000`). El mail de «¿Olvidaste tu contraseña?» ya abre HUB, pero todavía no deja cambiarla: le falta
     código (ver `BACKLOG.md`).
   - Authentication › OAuth Server: *Enable the Supabase OAuth Server*, con *Authorization Path* `/oauth/consent` y *Allow
     Dynamic OAuth Apps*. Al prender esto último avisa que cualquiera puede registrar una app con un nombre conocido. Es
     así, y Claude lo necesita para conectarse solo: lo cubre «Solo Claude», más abajo.
2. **La migración** `conector_claude` (en producción desde el 30/12/2026, `20261230205022`).
3. **El interruptor** «HUB en Claude» del bar, en `/admin`.

La dirección lleva `www`: `hubbar.com.ar` redirige, y Claude no manda la credencial a otro sitio después de una redirección.
No hace falta ninguna variable de entorno nueva: los links salen del sitio por el que entró el pedido, y `CRON_SECRET` (que
ya está, igual al `cron_secret` de Vault) es con lo que el conector se identifica ante la base.

## Cómo funciona

```
Claude ── POST /mcp/<bar> + token ─▶ la puerta (lib/mcp/gate.ts) ─▶ el servidor (lib/mcp/server.ts)
                                       │ sin token: 401 y abre el ingreso      │
                                       └ claude_session: ¿puede seguir?        ├─ Leer: las de Tex
                                                                               ├─ Preparar: un tique en claude_actions
                                                                               └─ Tarjetas: lib/mcp/cards
```

- **El ingreso** es el servidor de OAuth de Supabase Auth: Claude se registra solo, pide permiso, la persona acepta en
  `/oauth/consent` y recibe un token **de esa persona**.
- **Con ese token corre todo** (`lib/supabase/acting.ts`): mientras dura el pedido, `createClient()` devuelve el cliente de la
  persona y las lecturas, las acciones y la RLS andan como siempre. Nunca `service_role`.
- **No guarda sesiones:** el servidor se arma en cada pedido, solo con lo que ese pedido necesita.
- **Las herramientas son las de Tex** (`lib/mcp/tools.ts`), sin las que mueven la pantalla y con dos datos más: `sucursal` y
  `reemplaza_tique` (corregir no deja dos tiques esperando).
- **Dos versiones del protocolo:** la de 2026-07-28 y la anterior. Las resuelve `@modelcontextprotocol/server`.
- **Las tarjetas** son una página entera cada una, sin nada de afuera. Su código está en `lib/mcp/cards/web`; después de
  tocarlo, `npm run claude:cards` (una prueba avisa si quedó viejo). Vuelven a pedir cómo quedó el tique al abrir una charla
  vieja: Claude les pasa siempre el resultado original.
- **Lo que lee Claude es el texto.** `structuredContent` va solo con las tarjetas: Claude Code lo leería en lugar del texto.
- **Claude busca las herramientas por el nombre**, sin leer las 160 descripciones. Lo que un nombre no dice («se terminó la
  pinta» es `preparar_disponibilidad`) va en la guía de las instrucciones (`WHICH_TOOL`, en `words.ts`): solo lo que esa
  persona tiene, y todo en menos de 4.096 caracteres, donde corta Claude Code.

## Lo que lo hace seguro

1. **Los permisos de siempre.** Lo que la persona no ve en el panel, Claude no lo ve: ni la herramienta le aparece.
2. **Un bar por conexión.** El token de Supabase valdría para todos los de esa persona; `claude_session` lo ata al que
   aceptó.
3. **Solo Claude.** Cualquiera puede registrar una app y llamarla «Claude»: lo que se mira es a dónde vuelve la respuesta
   (`lib/mcp/redirects.ts`), que es claude.ai o la propia compu. Otra se rechaza sin preguntar.
4. **Se pregunta siempre.** Auth da por aceptado al que ya aceptó una vez; la pantalla mira el pedido antes de avisarle
   (`claude_request`).
5. **Conectar pide la contraseña.** Es un ingreso que dura meses y se usa desde otro lado: con la sesión de otro abierta en
   una compu del bar, o con un PIN que se sabe, no alcanza. Lo exige la base (`claude_connect`), no solo la pantalla, y una
   app ya conectada no se da permisos a sí misma.
6. **El pase no sirve afuera del conector.** El token es un ingreso completo de la persona: suelto, podría leer y escribir en
   la base sin pasar por ningún tique. Por eso la API de datos y los archivos rechazan los de una app conectada si el pedido
   no lo manda el conector (`connected_app_allowed`), y el panel no los toma como sesión (`isConnectedAppToken`).
7. **Los tiques son de quien los pidió.** Ni un dueño ve lo que otro le pidió a Claude. Lo que se guardó queda en
   `audit_log` (`claude.action.*`), igual que conectar y cortar.
8. **Los errores no cuentan cómo es por dentro**, y el registro dice qué herramienta se usó y cuánto tardó, nunca con qué
   datos.
9. **120 pedidos por minuto** por persona.

**Lo que hay que saber**

- Lo que Claude lee queda en la charla de cada uno, en su cuenta de Claude: por eso las herramientas no dan teléfonos ni mails
  completos.
- El punto 6 corre **en cada pedido a la base de todo el sistema** (`pgrst.db_pre_request`). A quien no es una app conectada
  le cuesta unos 16 microsegundos, medidos en producción: mira si el token trae `client_id` y sigue. Si alguna vez molesta, se saca así, y lo demás
  sigue andando:

  ```sql
  alter role authenticator reset pgrst.db_pre_request;
  notify pgrst, 'reload config';
  ```

  No borrar `guard_connected_apps()` sin hacer eso antes: sin ella no anda ningún pedido.
- Si se cambia `CRON_SECRET` hay que cambiar también el `cron_secret` de Vault (`mensajeria-dispatcher.md`): distintos, Claude
  deja de andar para todos (contesta 503 y queda en el registro `[mcp.gate]`), y el resto del sistema no se entera.
- Los avisos en vivo (Realtime) no pasan por esa puerta. Quien tuviera el token podría escuchar los de esa persona hasta que
  venza, una hora como mucho. Por ahí no se cambia nada.

La contadora no tiene permisos (`roles-y-permisos.md`), así que por ahora no puede conectarlo.

## Datos

Migración `conector_claude`: `claude_connections` (quién conectó su Claude, desde cuándo y cuándo lo usó), `claude_actions`
(los tiques y cómo quedaron) y las funciones `claude_request`, `claude_connect`, `claude_session` y `claude_disconnect`. Suma
el permiso `claude`, la puerta de la API de datos (`guard_connected_apps`) y una regla sobre los archivos. No toca ninguna
tabla ni fila de lo que ya estaba.

## Dónde está cada cosa

- `app/mcp/[tenantSlug]/route.ts`: la entrada. `app/.well-known/oauth-protected-resource/mcp/[tenantSlug]`: dónde se
  ingresa. `app/oauth/consent`: el permiso.
- `app/(manager)/[tenantSlug]/claude` y `components/claude`: la pantalla del panel.
- `lib/mcp`: `gate` (la puerta), `server` (el protocolo), `tools` y `titles` (las herramientas), `tickets` y `ticket-tools`
  (confirmar), `today*` (la pizarra), `sales-*` (un período), `offers` (qué tiene cada uno), `consent` (el permiso), `words`
  (los textos), `cards` (las tarjetas).

**Para sumarle algo:** una herramienta nueva de Tex aparece sola; solo pide su nombre en `lib/mcp/titles.ts` (una prueba lo
exige). Un permiso nuevo tiene que abrir algo acá o quedar en `lib/mcp/opens.ts` como «no es de Claude» (también hay prueba).

## Pruebas

- `tests/lib/mcp-*.test.ts`, `supabase-acting`, `connected-app-token` y `auth-reauth`: qué ve cada rol, la puerta, el
  permiso, la contraseña, los tiques, la pizarra y el servidor entero con el protocolo de verdad.
- `tests/rls/claude.test.ts`: contra una base de verdad y con el ingreso completo (registro, permiso y canje), y que el token
  suelto no abre nada. Necesita el servidor de OAuth prendido (`supabase/config.toml`, `[auth.oauth_server]`) y el
  `cron_secret` de Vault (`supabase/seed.sql` pone uno de mentira en la base local).

### A mano, después de publicarlo

1. En el panel, Claude → «Agregar a Claude» → «Agregar» → «Conectar» → la credencial dice lo que corresponde → la contraseña
   → «Permitir». Vuelve a Claude, conectado.
2. «¿Cómo venimos hoy?»: sale la pizarra, con los mismos números que Resumen › En vivo. «¿Qué es lo que más sale este mes?»:
   los mismos que Resumen › Ganancia.
3. «Reservá para Prueba, 2 personas, mañana a las 21»: sale el tique. «No»: dice que no se guardó y en Reservas no está.
4. Otra vez, y ahora «Guardar»: sello HECHO, y está en Reservas. Borrarla.
5. En el panel, Claude: aparece en tu credencial. «Cortar»: la próxima pregunta en Claude pide volver a conectar.
6. Alguien sin el permiso: después de entrar, la pantalla dice que su rol no lo tiene y quién se lo da.

Si después de actualizar HUB una tarjeta o una herramienta nueva no aparece: en Claude, el conector → «⋯» → «Refresh tools
list».
