# Horas extra

> Audios de un socio (14/12/2026): «Necesito un espacio en el sistema para poder cargar las horas extra de los
> empleados. Obviamente poder hacerlo en distintas secciones para Alta Córdoba y Cerro, poder separar eso en ambas
> sucursales. ¿Habrá posibilidad de que me genere un lugar por ahí en Administración, en donde están los sueldos, de
> poder cargar la hora extra, cuántas, el empleado y el monto que se pagó, para poder hacer también un control mensual
> de eso?» y «si le podés dar el permiso a los encargados que puedan manipular eso, genial, porque ellos van a ser los
> que lo van a cargar al final del turno».

## Qué es

Una pantalla, **Administración › Horas extra**, con el mes de una sucursal (el selector de arriba):

- **El encargado** la carga al cerrar el turno: quién se quedó, cuántas horas, cuánto se le pagó y qué noche. La ve
  desde el «Más» del salón y al lado de «Compras y pagos» en Administración. Ve las horas extra del mes de su sucursal y
  nada más: ni sueldos, ni saldos, ni libros.
- **Los socios** la tienen como solapa de «Gastos y sueldos», al lado de Sueldos: es el control del mes. Ven todo el bar,
  lo raro marcado, y pasan a los libros lo que cargó el equipo. La contadora mira.

Arriba, el totalizador (horas, lo que se pagó y lo que se suele pagar la hora; para los socios, lo que falta pasar a los
libros). Abajo, **la planilla del mes**: una fila por persona y un casillero por noche, pintado según las horas (una,
dos, tres o más); al final de cada fila, las horas, lo pagado y lo que se le pagó la hora. Una hora pagada a más de una
vez y media (o a menos de la mitad) de lo del mes sale marcada: es para mirar dos veces, no frena nada. En el celular,
una tarjeta por persona con su mes en una tira.

Tocar a alguien (o una noche suya) abre su ficha: cada renglón con quién lo cargó, si salió del cajón, su estado, y lo
que se puede hacer (corregir, anular con un motivo, y para los socios, pasar a los libros o «no va a los libros»). Lo
anulado se ve tachado, con quién y por qué.

### Cargar

Todo en una hoja, casi todo de un toque: la persona (los que más hacen, arriba), las horas (1, 1½, 2, 3, 4 u otra:
«2,5», «1:30», «90 min»), el monto (con «Usar $ X»: las horas por lo que se le pagó la hora la última vez, o lo que se
suele pagar en el bar) y la noche (hoy o ayer; otra, hasta 45 días atrás para el equipo). Al guardar no se cierra: se
limpia para la persona que sigue (al cerrar suelen ser dos o tres) y lo cargado queda arriba con «Deshacer».

**Del cajón.** Si la caja de esa sucursal tiene el turno abierto y la noche es la del turno, la hoja ofrece «Se le pagó
del cajón» (prendido de entrada para el encargado; apagado para un socio, que puede estar cargando desde otro lado): se
anota también el retiro de la caja, así el arqueo cierra. Desde la caja del salón es lo mismo: «Sacar plata › Hora
extra» pide ahora cuántas horas, y queda en las dos. Si la base no la deja ir por Horas extra (un rol sin el permiso, el
carril de práctica), queda el retiro de siempre y la caja dice «sin las horas».

**Sin señal.** Si se corta antes de saber si se guardó, la hoja lo dice y guarda la clave en el navegador hasta que la
base contesta: volver a cargar lo mismo (aunque se cierre la hoja o se recargue la página) no la carga dos veces ni saca
dos veces la plata del cajón.

### Pasar a los libros

Una hora extra cargada no es un comprobante: espera, como un retiro de la caja del salón, a que un socio la pase. Mientras
espera, **Sueldos ya la cuenta** (columna y total de horas extra), igual que los retiros. Los socios la pasan desde la
banda «N sin pasar a los libros» o desde la ficha: abre el formulario de siempre de Sueldos (horas extra, en blanco o en
negro) con la caja en efectivo de su sucursal, el día, las horas y el monto ya puestos; al guardar queda atada (y su
retiro, si salió del cajón). En Sueldos, el total de horas extra lleva a esta pantalla, y cargar «Horas extra» a mano en
Sueldos avisa si el equipo ya cargó horas extra de esa persona (para no cargarlas dos veces). «No va a los libros»
pregunta antes; una que se dijo que no iba se puede pasar igual desde su ficha.

## Cómo está hecho

| Pieza | Para qué |
|---|---|
| `acc_overtime` | Una fila por hora extra cargada: sucursal, persona, día de servicio, horas (hasta 24), monto, nota, quién; `pos_cash_movement_id` si salió del cajón; `acc_client_ref` / `acc_dismissed_at` para los libros; anulada con quién y por qué. Nadie escribe directo. |
| Permiso `overtime` («Horas extra») | De fábrica en el Encargado. Cualquier dueño lo prende o apaga en un rol (no abre los libros ni los sueldos). |
| `private.acc_overtime_level` | `full` (socio: acceso completo a Administración), `staff` (un rol con el permiso, o un dueño con «solo compras y pagos»), `read` (la contadora). Un dueño sin acceso a Administración: nada. Espejo en `lib/accounting/overtime-access.ts`. |
| `acc_overtime_people` | El equipo (solo nombres), lo que se le pagó la hora la última vez a cada uno, la mediana del bar, las sucursales donde puede cargar y los turnos abiertos (si puede sacar del cajón). |
| `acc_overtime_save` | Cargar o corregir. Con `shift_id` llama a `pos_cash_move` (las reglas de la caja) y ata el retiro. La misma `idempotency_key` no carga dos veces. Lo que salió del cajón solo cambia horas y nota. |
| `acc_overtime_void` | Anular (con motivo). Si salió del cajón, anula el retiro con `pos_void_cash_movement` (con el turno cerrado, solo un dueño). |
| `acc_overtime_link` / `acc_overtime_dismiss` | Los socios: atar el comprobante (o el retiro) antes de guardarlo; «no va a los libros». |
| `acc_overtime_report` | El control del mes: lo cargado acá (`entry`), lo que un socio cargó directo en Sueldos (`doc`) y los retiros «horas extra» de la caja que no pasaron por acá (`cash`). Con `state` y lo que se puede hacer con cada una. |
| `acc_report_payroll` | Suma `pending_overtime` por persona (lo cargado sin retiro que espera) y las horas de los retiros (`pending_cash.hours`). |
| `acc_pos_cash_pending` | Los retiros dicen sus horas: la bandeja de Sueldos las trae puestas. |

**La sucursal** de cada hora extra es donde se hizo (la del encargado que la carga); la de un comprobante de Sueldos, la
del comprobante o la de la persona. Por eso el control del Cerro puede tener a alguien de Alta Córdoba que se quedó ahí,
y Sueldos lo cuenta en la planilla de su persona.

**La app puede salir antes que la base**: sin la función, la caja anota el retiro como siempre (sin horas) y la pantalla
dice que todavía no está.

## Decisiones (cambiables)

- El encargado ve las horas extra del mes de su sucursal que cargó el equipo (y los retiros «horas extra» de la caja),
  con lo pagado: son las que él paga al cerrar. Lo que un socio cargó directo en Sueldos es de los libros: no lo ve, y
  lo que se propone pagar la hora sale solo de lo que cargó el equipo (revisión independiente del 15/12).
- El equipo carga, corrige y anula hasta 45 días atrás; un socio, cualquier día pasado. Nunca un día que no llegó.
- Se carga lo que se pagó (el monto es obligatorio). Una hora extra que se compensa con un franco no va acá.
- Lo anulado y lo que «no va a los libros» se ve pero no suma.
- «Horas extra» lo da cualquier dueño (a diferencia de «Compras y pagos», que da quien da accesos): no abre los libros.

## Pruebas

- `tests/lib/accounting-overtime.test.ts`: la lectura, qué suma, la planilla, lo raro, las horas como las dice la gente,
  quién puede, la pestaña del salón y que Sueldos cuente lo que cargó el equipo.
- `tests/lib/accounting-overtime-actions.test.ts`: las acciones (quién, qué se manda, los errores) y el camino de la caja
  con su vuelta a lo de siempre.
- `tests/rls/acc-overtime.test.ts` (en CI): el encargado carga y lee su sucursal; el mozo, la contadora y otro bar no
  cargan; del cajón se anota el retiro una sola vez y anularla lo anula; los libros son de los socios.
- `tests/lib/permissions.test.ts` compara el catálogo de la app con el de la base (el parche de la migración).
