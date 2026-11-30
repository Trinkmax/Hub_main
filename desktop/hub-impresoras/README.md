# HUB Impresoras (app de Windows)

La app que imprime las comandas en las comanderas por WiFi o cable del bar. Reemplaza al programa de la
ventana negra (`node hub-impresoras.js`, en `scripts/hub-impresoras/`), con el mismo motor: el mismo tique
(`lib/pos/print/*`), la misma lectura de la cocina, de a un tique por vez y sin repetir ni saltear.

Pedido de Nacho (30/11/2026): «que sea un ejecutable con una UI bonita, que se puedan gestionar y agregar
las comanderas desde ahí». Qué hace y por qué: `docs/features/impresoras-wifi.md`.

## Qué hay acá

```
src/engine/    el motor, sin Electron (lo prueban tests/lib/hub-impresoras-*.test.ts)
  agent.ts       lee la cocina y manda cada tique a su comandera
  config.ts      qué comanderas hay y qué imprime cada una (zod)
  network.ts     buscar en la red, mandar bytes al 9100
  legacy.ts      leer la configuración del programa de antes
  supabase.ts    la cuenta y los datos del bar
  tickets.ts     el número de cada impresora, la prueba y el logo
src/main/      el proceso principal: ventana, ícono al lado del reloj, cuenta, actualizaciones
src/preload/   el puente (`window.hub`)
src/renderer/  la ventana (React + CSS propio, con los colores y letras de la app)
src/shared/    lo que se dicen la ventana y el proceso principal
assets/        íconos (los arma scripts/icons.py desde public/hub-logo.png)
```

## Armar

Necesita Node 22+ y, en esta carpeta, `npm install` (Electron, electron-builder, electron-updater y las
letras). El resto (React, supabase-js, zod, lucide) sale del `node_modules` de la raíz del repo.

```bash
cd desktop/hub-impresoras
npm install
npm run typecheck          # sus tipos (la raíz no la mira: excluye desktop/)
npm run dev                # la abre en esta compu (Mac o Windows)
npm run dist:win           # el instalador de Windows → dist/HUB-Impresoras-Setup.exe + dist/latest.yml
```

`dist:win` anda desde la Mac con procesador Apple sin Wine: usa el `makensis` 3.12 nuevo de electron-builder
(`toolsets.nsis: "1.2.1"` en `electron-builder.yml`; el de siempre es solo Intel y pide Rosetta).

La dirección del servidor y la clave pública salen de `.env` de la raíz (`NEXT_PUBLIC_SUPABASE_URL`,
`NEXT_PUBLIC_SUPABASE_ANON_KEY`, las mismas que viajan en cada página). Nunca la clave de servicio.

## Publicar una versión nueva (se actualiza sola en el bar)

**Cada vez que cambia el tique** (`lib/pos/print/*`) o el motor, hay que publicar una versión nueva; si no,
en el bar sigue el tique viejo. La app instalada mira cada 4 horas si hay una versión nueva, la baja en
silencio y la instala sola a la mañana (de 6 a 11, sin pedidos hace 10 minutos), o cuando alguien toca
«Actualizar ahora».

1. Subir `version` en `package.json` (1.0.0 → 1.0.1).
2. `npm run dist:win`.
3. Subir los dos archivos a la descarga de GitHub, en la etiqueta fija `hub-impresoras` (la crea la
   primera vez `gh release create`):

   ```bash
   gh release upload hub-impresoras dist/HUB-Impresoras-Setup.exe dist/HUB-Impresoras-Setup.exe.blockmap --clobber
   gh release upload hub-impresoras dist/latest.yml --clobber     # último: es el que avisa que hay versión nueva
   ```

La primera vez: `gh release create hub-impresoras --title "HUB Impresoras" --notes "…" dist/HUB-Impresoras-Setup.exe dist/HUB-Impresoras-Setup.exe.blockmap dist/latest.yml`.

El link de descarga (en la hoja «Comanderas por WiFi» de la app web) es siempre el mismo:
`https://github.com/Trinkmax/Hub_main/releases/download/hub-impresoras/HUB-Impresoras-Setup.exe`.

## Probar sin impresoras

En desarrollo hay ayudas que la app instalada no tiene (solo con `npm run dev` / `electron .`):

- `HUB_IMPRESORAS_EXTRA=127.0.0.1:9101,127.0.0.1:9102` suma «impresoras de mentira» a la búsqueda
  (un servidor TCP que guarde lo que recibe) y `HUB_IMPRESORAS_EXTRA_ONLY=1` no busca en la red de la
  oficina.
- `HUB_IMPRESORAS_DATA=<carpeta>` usa otra carpeta de datos (para no pisar la propia).
- `HUB_IMPRESORAS_HEADLESS=1` no abre ventana ni ícono; con `HUB_IMPRESORAS_SCRIPT=<archivo.mjs>` corre
  un guion que recibe `{ state, eval, capture, quit }` (capturas de pantalla, tocar botones).
  `HUB_IMPRESORAS_SCALE=2` y `HUB_IMPRESORAS_WIDTH/HEIGHT` para capturas nítidas al tamaño que se quiera.
- En la Mac de desarrollo la sesión no se cifra (el llavero pediría permiso en pantalla); en Windows va
  cifrada con la cuenta de Windows (DPAPI).

Para probar con pedidos de verdad, usar el bar de ejemplo (`demo-administracion`) con el modo práctica
prendido (`pos_set_practice`): los tiques salen con «PRÁCTICA · NO COCINAR» y al apagarlo las mesas se
cierran solas.

## Qué hace en Windows

- Se instala para el usuario (sin pedir administrador) en `%LOCALAPPDATA%\Programs\hub-impresoras`, con
  acceso en el escritorio y en Inicio. Desinstalar: Configuración › Aplicaciones (deja los datos).
- Sus datos van en `%APPDATA%\HUB Impresoras`: `config.json`, `impresos.json`, `sesion.dat` (cifrada),
  `ajustes.json` y `registro\` (lo que va pasando).
- Arranca sola al prender la compu, al lado del reloj (`--oculto`); cerrar la ventana no corta la
  impresión. Mientras imprime, no deja que la compu se duerma (se puede apagar en Ajustes).
- Una sola copia por compu, y toma el mismo candado que el programa de antes (puerto local 47913): con
  los dos abiertos cada tique saldría dos veces. Si el de antes está abierto, ofrece cerrarlo, traer su
  configuración y su sesión (`hub-impresoras.json`) y sacar su acceso de «Inicio» (queda guardado en
  `%APPDATA%\HUB Impresoras\programa-de-antes`).
- Sin firma digital: la primera vez Windows avisa «Windows protegió tu PC» → «Más información» →
  «Ejecutar de todas formas».
