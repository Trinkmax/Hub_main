# Roles y permisos

> Reunión con Tomás Burgos (02/12/2026): que los dueños editen qué permisos tiene cada rol, también los actuales, y armen
> roles nuevos; que una persona tenga dos («es encargada y trabaja en el equipo de contenido»); y un resumen, «el rol este ve
> todo esto, el rol este ve esto», para asignarlos bien. Para el Encargado, «el mismo panel que tengo yo, pero con menos
> cosas».

## Dónde

**Configuración › Equipo › Roles** (`/[bar]/configuracion/roles`), solo dueños.

- Cada rol es una **credencial** de su color: para qué es, qué ve (sección por sección) y quién lo tiene. Es el mismo
  resumen que «Copiar el resumen» deja listo para pegar en un WhatsApp.
- Al tocarla se abre el **editor**: a la izquierda los interruptores, por sección; a la derecha, **«Así le queda»**, el
  menú de la compu y la barra del celular de esa persona, que cambian con cada toque.
- **Rol nuevo**: se elige a quién se parece (arranca con lo mismo), se le pone nombre y color, y se prende o apaga lo que
  haga falta. Un rol de fábrica no se borra ni cambia de nombre; tiene **«Volver a como viene»**.
- **«Verlo como este rol»**: el dueño recorre el panel como esa persona, con la píldora «Así lo ve: Encargado · Volver»
  (ver `ver-como.md`).

**Configuración › Equipo › Miembros**: a cada persona se le elige uno **o más** roles. Con más de uno, ve lo de todos.

## Los que vienen

| Rol | Qué ve |
|---|---|
| **Encargado** (`cashier`) | Salón: mesas, caja, plano, stock, puntos y puerta. Reservas completas y la planilla para bajar. **Carta: prende y apaga productos**. Administración: solo compras y pagos a proveedores, y **las horas extra** (las carga al cerrar el turno; `horas-extra.md`). |
| **Mozo** (`waiter`) | Salón: mesas, puntos y puerta. Reservas completas. |
| **Cocina** (`kitchen`) | Salón: las comandas y el stock. |
| **Reservista** (`host`) | Salón: mesas y puerta. Reservas completas, la planilla, los formatos, las ventas online y sus comisiones. Las tareas de los grupos del equipo. |
| **Contenido** (`editor`) | Carta: la edita entera. Las tareas de los grupos del equipo. Marketing: el link de Instagram y las páginas. |
| **Dueño** (`owner`) | Todo. Administración va aparte: se le da a cada socio (`accesos-administracion.md`). No se edita. |
| **Contabilidad** (`accountant`) | Solo Administración, para mirar. No se edita ni se junta con otro. |

Lo nuevo del 02/12: el Encargado prende y apaga la carta, y Contenido ve el link de Instagram y las páginas. Todo lo demás
quedó como estaba: aplicar la migración no le cambió nada a nadie.

Lo nuevo del 15/12: **Horas extra** (`overtime`), de fábrica en el Encargado (audios de un socio, 14/12: «ellos van a
ser los que lo van a cargar al final del turno»). Le suma a Administración la pantalla de las horas extra de su sucursal,
sin sueldos ni libros. A diferencia de «Compras y pagos», lo prende o apaga cualquier dueño.

**Solo de los dueños, siempre:** el Resumen y las ventas en vivo, el equipo y los roles, la configuración, los canales de
Mensajería, las entradas con Mercado Pago, los resultados de los exámenes, los grupos y las rutinas de las tareas, y el
resto de Administración.

## Cómo está hecho

- **El permiso es la unidad.** Son 28 (el último, `claude`, del 30/12: usar HUB desde Claude, `claude.md`), con su texto, en `lib/tenant/permissions.ts`: `floor`, `cash`, `reservations`,
  `menu_availability`… Cada pantalla, cada pestaña, cada botón y cada action preguntan por un permiso (`can`, `meetsNeed`,
  `requirePermission`, `requireNeed`), no por un rol.
- **`memberships.role` sigue siendo el de siempre** (el enum `tenant_role`): es la *identidad*, de quién se trata. Dice a
  dónde entra y cómo lo toma el punto de venta (las mesas de un mozo, quién da el OK a un descuento). Un rol propio del bar
  tiene una base («se parece a»). Con dos roles, la identidad es la de más peso: Encargado, Mozo, Reservista, Cocina,
  Contenido, en ese orden.
- **`tenant_roles`**: los roles de cada bar. Los de fábrica con `permissions` en `null` (como vienen) hasta que alguien los
  cambia. Un bar nuevo nace con ellos (disparador).
- **`memberships.role_ids`**: qué roles tiene. `null` = el de fábrica de su `role`. Lo que puede es la **suma**, calculada
  en el momento (`private.member_permissions`): cambiar un rol vale en el acto para todos los que lo tienen.
- **La base decide**, no la pantalla: `public.user_can(bar, permiso)` y `public.my_tenants_with(permisos…)` están en las
  políticas y en las funciones que antes preguntaban por una lista de roles. El dueño siempre puede.
- **Algunos vienen juntos**: Caja y Editar el plano prenden Mesas; Editar la carta prende Prender y apagar; la planilla y
  los formatos se van si se apaga Reservas. Lo mismo en la app (`normalizePermissions`) y en la base
  (`private.normalize_permissions`).
- **Compras y pagos de Administración** (`accounting_purchases`) lo da o lo saca solo quien «da accesos» en
  Administración, también a través de un rol: con Administración prendida, a otro dueño el interruptor le sale trabado.
- **El ruteo** (`proxy.ts`) lee los permisos de la sesión, que puede quedar vieja hasta 1 h. `get_tenant_access` los
  devuelve frescos en cada pantalla, así que un cambio no espera a que la persona vuelva a entrar: lo ve en la próxima
  pantalla que abre. Si lo que pidió ya no es suyo, el layout primero le pone la sesión al día (`/auth/refresh`) y después la
  lleva a su inicio (`lib/tenant/landing.ts`). Sin ese paso, pasar a alguien de Mozo a Contenido con la app abierta lo dejaba
  yendo del salón a la carta sin parar, porque el proxy y el layout lo mandaban a inicios distintos.
- **Cambiar los roles queda en el historial** (`audit_log`: `role.created`, `role.updated` con el antes y el después,
  `role.deleted` y `membership.roles_set`), y dos dueños que editan el mismo rol a la vez no se pisan (`stale_role`).

**Lo que hay que saber: apagar un permiso no tapa la lectura de todo.** La base cuida con permisos lo que se *escribe* y lo
sensible (la caja, Administración, Compras, la agenda). Pero los clientes, las reservas, las charlas de WhatsApp y los números
de Estadísticas los puede *leer* cualquiera del equipo (así era antes de los roles: el salón busca clientes y ve reservas). A un
rol sin «Clientes» no le aparece la pantalla, ni sus acciones; con conocimientos técnicos podría leer esos datos. Está en
`BACKLOG.md`.

| Función de la base | Para qué |
|---|---|
| `user_can(bar, permiso)` / `my_tenants_with(permisos…)` | Las preguntas de las políticas y de las acciones. |
| `my_permissions(bar)` / `member_can(bar, persona, permiso)` | Lo que puede uno; lo que puede otro. |
| `my_panel_tenants()` | Los bares donde abro algo del panel de gestión: quién charla con Tex. |
| `save_tenant_role` / `delete_tenant_role` / `set_member_roles` | Guardar, borrar, dárselos a alguien. Solo dueños. |
| `menu_set_availability(bar, sucursal, productos, hay)` | Prender y apagar sin poder tocar un precio (`carta-por-sucursal.md`). |

Migración: `roles_y_permisos`. La app nueva la necesita aplicada antes; la de antes anda igual con la base nueva. Si la
tabla no estuviera, `listTeamRoles` muestra los de fábrica sin poder editarlos y `readPermissions` usa lo de fábrica.

## Lo que se cerró de paso (02/12/2026)

Salió de revisar el cambio entero, y ya venía de antes:

- **Contraseñas.** Un dueño le cambia la contraseña a su gente, pero la cuenta es de la persona: si también la usa en otro bar
  o maneja la plataforma, no. Con un bar propio y el mail de alguien alcanzaba para quedarse con su cuenta
  (`setMemberPassword`, `tests/lib/equipo-password.test.ts`).
- **El lugar en el equipo no se pasa a otra cuenta** (`memberships_identity`): cambiándole el usuario, un dueño sin acceso a
  Administración podía entrar con el de la contadora o el de un encargado.
- **Las invitaciones por mail** (en desuso) respetan quién da «Compras y pagos», con cualquier rol que lo traiga.
- **Automatizaciones y audiencias**: con el id de una de otro bar se la podía reescribir o contar. Ahora se mira el bar
  (`tests/lib/messaging-other-tenant.test.ts`).

## Para sumar algo

1. **Una pantalla o un botón que ya entra en un permiso**: `need` en su pestaña (`components/shell/*`) y
   `requirePermission(access, '…')` en la página y en la action. Si es del panel, su ruta en `PANEL_ROUTES`.
2. **Un permiso nuevo**: en `PERMISSIONS`, `PERMISSION_INFO`, su grupo y el resumen (`lib/tenant/permissions.ts`) **y** en
   `private.all_permissions` / `private.role_permissions` con una migración. `tests/lib/permissions.test.ts` compara las
   dos listas.
3. Un permiso que no figura en la lista de la ruta **no abre**: lo que nadie declaró es solo del dueño.

## Pruebas

- `tests/lib/permissions.test.ts`, `team-roles.test.ts`, `menu-availability-board.test.ts`: las reglas, que la lista de la
  app y la de la base sean la misma, y que de fábrica cada rol abra lo mismo que antes.
- `tests/lib/stale-session.test.ts`: le cambian el rol con la app abierta, los 110 cambios posibles: siempre termina en una
  pantalla suya.
- `tests/rls/tenant-roles.test.ts` (en CI): quién lee y quién cambia los roles, que valga en el acto, que dos sumen y que
  quien prende y apaga no pueda tocar un precio. Las guardas de Administración, en `acc-levels.test.ts`; Tex, en
  `acc-tex.test.ts`.
