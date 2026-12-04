# El perfil de WhatsApp y la receta de cumpleaños

Dos pedidos de Nacho Badra (reunión del 02/12/2026) que van juntos: que el WhatsApp que manda los códigos tenga **foto, nombre y datos** sin depender del Facebook de un socio, y que a toda la gente registrada le llegue **un aviso un mes antes de su cumpleaños**. El segundo se prende recién cuando está el primero.

## 1. Cómo te ven en WhatsApp

**Dónde:** Mensajería › Canales, debajo del WhatsApp conectado. Solo el dueño, como toda esa pantalla.

A la izquierda está la ficha como la ve un cliente: la fila de la lista de chats y lo que aparece al tocar la foto. A la derecha, los datos. La ficha se va completando mientras se escribe y recién viaja a WhatsApp al guardar. La foto se guarda sola, porque elegirla ya es decidir.

| Pieza | Archivo |
|---|---|
| Pantalla | `app/(manager)/[tenantSlug]/mensajeria/canales/{_whatsapp-profile,_whatsapp-profile-editor,_contact-card,_photo-dialog,_retry-button}.tsx` |
| Formulario, límites y estado del nombre (puro) | `lib/meta/profile-form.ts` |
| Recorte y control de la foto (puro) | `lib/meta/profile-photo.ts` |
| Hablar con Meta | `lib/meta/business-profile.ts`, `lib/meta/resumable-upload.ts` |
| Acciones | `lib/meta/profile-actions.ts` |

**Con Meta, por la API y con el token del canal** (el del bar):

- Leer: `GET /{PHONE_NUMBER_ID}/whatsapp_business_profile` y `GET /{PHONE_NUMBER_ID}?fields=display_phone_number,verified_name,name_status,new_display_name,new_name_status`, en paralelo y con 8 segundos de tope. Si una cuenta no conoce los campos del nombre nuevo, se vuelve a pedir sin ellos.
- Cambiar: `POST /{PHONE_NUMBER_ID}/whatsapp_business_profile` con **solo lo que cambió**, comparado con lo que hay en WhatsApp en ese momento. El texto corto («Info.») no puede quedar vacío: lo exige WhatsApp.
- Foto, tres pedidos: `POST /{APP_ID}/uploads` abre la subida, `POST /upload:…` manda los bytes (`Authorization: OAuth` y `file_offset: 0`; con `Bearer` falla) y el código que devuelve (`h`) se manda como `profile_picture_handle`. Si el canal se conectó con otra app, se prueba con `app`, que es la dueña del token.

**Nada de esto se guarda en la base.** La fuente es WhatsApp y el link de la foto vence. En `audit_log` queda quién cambió qué campo, no lo que decía (`whatsapp_profile.updated`, `whatsapp_profile.photo_updated`).

**La foto** sale siempre de 640 × 640 en JPG. El recorte muestra el círculo, porque WhatsApp la muestra redonda, y se mueve con el dedo, el mouse o las flechas. Un logo transparente arranca entero y con aire, y deja elegir el color del fondo. «Usar el logo del bar» toma el que ya está cargado. El servidor mira los bytes del archivo, no el nombre ni el tipo que dice: JPG o PNG, cuadrada, de 192 píxeles o más y hasta 2 MB.

**El nombre lo aprueba Meta** y desde acá no se cambia: después de aprobarlo hay que volver a registrar el número con su PIN de seis números, que el bar puede no tener a mano. Se muestra en una línea cómo está (`nameStatusInfo`), con lo que dice la doc de cada estado, y un link al administrador cuando hay algo para hacer. Sin el nombre aprobado, en la lista de chats puede salir el número; la ficha de la izquierda lo muestra así.

**Si Meta no contesta**, la ficha lo dice y ofrece probar de nuevo. El resto de la pantalla no la espera (`Suspense`).

## 2. Cumpleaños: avisar antes

**Dónde:** Mensajería › Automatizaciones. Arriba de la lista aparece la tarjeta hasta que la receta trabaja sola; después queda como un renglón más, que abre su pantalla (`/mensajeria/flows/cumpleanos`). La usa quien tiene el permiso `messaging`.

| Pieza | Archivo |
|---|---|
| El mensaje, las reglas y las cuentas (puro) | `lib/flows/birthday-recipe.ts` |
| Lo propio del bar y en qué anda | `lib/flows/recipe-queries.ts` |
| Mandar a revisar, preguntar, prender y pausar | `lib/flows/recipe-actions.ts` |
| Pantalla | `flows/cumpleanos/page.tsx`, `flows/_components/{birthday-recipe-*,customer-chat-preview}.tsx` |

**Es una receta, no un botón de HUB.** El mensaje se arma con lo que el bar ya tiene: el número es el de «WhatsApp para consultas» de Entradas (el de reservas, que ya es público), dice «en cualquiera de nuestras sucursales» si hay más de una abierta, y el botón propone la página publicada que hable de cumpleaños. El WhatsApp de las reseñas no se usa: suele ser el celular de un dueño. Sin número cargado, lo pide.

**De fábrica** sale lo que se habló: 30 días antes, a las 11, desde 15 personas, «una torta y un champán». Los días se eligen de una lista (cada uno con su manera de decirlo: «en un mes», «en 15 días»), la hora de 9 a 20, y el texto se puede escribir a mano.

**Reglas de Meta que se miran antes de mandar** (`bodyProblem`): el nombre una sola vez y ni al principio ni al final, hasta 1.024 letras y **ningún link de WhatsApp**, ni en el texto ni en el botón. Por eso el número va escrito: al tocarlo se abre el chat.

**La baja va en el pie** («Respondé BAJA…») y no en un botón: una plantilla que junta un botón de respuesta con uno que abre una página no se puede ver en WhatsApp de la computadora.

**Los pasos**, a la vista: ponerle foto al WhatsApp (se lo pregunta a Meta; es un consejo, no un requisito), que Meta apruebe el mensaje y prenderla. Crearla **nunca manda un mensaje**: la plantilla va a revisión y la automatización queda apagada. Prenderla pide WhatsApp conectado, el mensaje aprobado y completos los pasos que le hayan sumado, y se confirma diciendo a cuántos les llegaría en los próximos 30 días.

**Cambiarle el texto** manda una plantilla nueva y no la apaga: si estaba prendida, a quien le toque mientras Meta la revisa le llega cuando la aprueba (la espera, más abajo). Si Meta contesta que no en el momento, la que andaba no se toca. Cambiar solo la hora vale en el momento.

Meta rechaza un mensaje repetido, y para eso mira el texto y el pie, no el botón. Si ya hay una plantilla igual, se usa esa; si tiene el mismo texto y otro botón, o Meta ya la rechazó, se dice antes de mandarla (`repeatedWords`). Y si el nombre está tomado (también por 30 días después de borrar una aprobada), prueba con el que sigue: `cumple_antes`, `cumple_antes_2`…

### Quién lo recibe y cuándo

- Quien cargó su cumpleaños **y** aceptó promos. Se vuelve a mirar al momento de mandar.
- Una vez por cumpleaños: `flow_already_enrolled` no deja volver a entrar por 300 días.
- El día lo cuenta la base con el reloj del bar (`customers_for_birthday_flow`, migración `20261204174616`; antes contaba con la hora de Londres y a las 21 de Córdoba ya era «mañana»). Quien nació un 29 de febrero lo recibe el 28 cuando no hay 29.
- La hora la cuida la app (`lib/flows/send-window.ts`): desde la elegida y hasta las 21. El proceso pasa cada 15 minutos, así que si a las 11 no pasó, sale en la que sigue. Una automatización de cumpleaños de antes, sin hora guardada, sale a las 11.

### «BAJA» ahora da de baja

Las plantillas ofrecían la baja y nadie la leía: la respuesta quedaba en la bandeja (el botón, ni eso: llegaba como un adjunto vacío). Ahora, si **todo** el mensaje es un pedido de baja (`lib/meta/opt-out.ts`), se le saca el permiso de promociones a su ficha en ese bar y queda en `audit_log` (`customer.marketing_opt_out`). No la bloquea: los avisos y las reservas le siguen llegando. Ante la duda no se da de baja a nadie. Y una plantilla con botón de baja tiene que decir algo que después se entienda.

Hay dos clases de pedido (`optOutReply`):

- **Claro:** nombra lo que no quiere recibir («baja de las promos», «no me manden más mensajes», «detener promociones») o pide su propia baja («quiero darme de baja»). Vale siempre.
- **La palabra sola:** «baja», «ok, baja», «dar de baja», «no quiero promo», «borrame», «sacame de esto». Vale si contesta a una promo del último mes (`answersPromo`). En un bar con planta alta y planta baja, «baja» también es dónde quiere la mesa, y «dar de baja» puede ser la reserva. Se mira lo que el bar le mandó, de lo último a lo primero, y cada palabra tiene aquello a lo que podría estar contestando: «baja» es la planta si después de la promo alguien preguntó «¿planta alta o baja?», y es la baja si preguntó «¿te reservo una mesa para el cumple?»; «dar de baja» es la reserva si venían hablando de la reserva o de la seña. Un «¡De nada!» en el medio no cambia nada. Un aviso que sale solo («te recordamos tu reserva») no es una promo: cuenta como algo que le dijo el bar.

«No me interesa» y «¿baja la promo?» no dan de baja a nadie.

## 3. Lo que cambió para todas las automatizaciones

- **Van exactamente los datos que la plantilla tiene** (`lib/broadcasts/template-fill.ts`). Antes iba siempre el nombre, también en las que no llevan ninguno, y Meta las rechazaba. El editor muestra qué va en cada hueco y pide escribir los que no salen de la ficha. Si a alguien le falta un dato, se saltea y se dice. Una plantilla con una foto arriba, con un dato en el título o en el botón no se puede mandar sola, y se avisa al elegirla.
- **Nunca dos veces.** Antes de llamar a Meta queda anotado qué paso se está mandando; si el proceso se muere en el medio, o Meta no contesta en 30 segundos, no se sabe si salió y no se repite: queda en Registros como «puede que le haya llegado». Tampoco se repite si Meta contesta un error sin código (una página de error, una respuesta vacía). Solo se vuelve a mandar cuando es seguro que no salió.
- **Lo de una persona se corta, lo del bar espera** (`classifySendFailure`, `lib/flows/hold.ts`). Un número sin WhatsApp o alguien que bloqueó al bar se anota y se sigue con las demás. Una conexión vencida, el medio de pago de Meta, una plantilla en revisión o pausada, o un paso a medio armar le pasan a todas: la ejecución espera, prueba una vez por hora y sale sola cuando se arregla. Antes eso se cortaba, y la persona perdía el mensaje del año. Con Meta caída prueba a los 2, 4, 8 y 16 minutos y después cada media hora.
- **Hasta cuándo sirve** (`sendBy`), contado desde la hora en que le tocaba y no desde la primera falla: un aviso de cumpleaños con un mes de anticipación, 4 días (uno por semana de anticipación); el saludo del mismo día y las que responden a algo que pasó, 12 horas (así el saludo nunca llega al otro día); «hace rato que no viene», 2 días; el aviso de un evento, hasta que empieza. Se mira al mandar: vale también para lo que nunca falló pero llega tarde porque el proceso automático estuvo parado. Después se corta y queda dicho por qué.
- **En pausa no sale nada**, tampoco para quien ya estaba adentro: queda donde está y no le ocupa el turno a las demás (`dueExecutions`). Si la prenden cuando todavía sirve, sale enseguida; si no, se corta ahí.
- **Prenderla pide todo en regla** (`lib/flows/readiness.ts`), desde el editor, la receta o Tex. Si falta algo, lo armado se guarda igual y queda en pausa, con el motivo. Una sin nada unido al disparador ya no dice «Terminó el flujo» sin haber hecho nada: espera y lo dice.
- **Guardar un cambio no adelanta a nadie:** quien esperaba una semana sigue esperándola. Antes, guardar cualquier cosa les mandaba a todos el mensaje siguiente en el momento. Si el guardado se corta a la mitad, queda en pausa y pide guardar de nuevo.
- **«Hace rato que no venís» no le sale a quien vino mientras esperaba.**
- **«A quién le llegó» dice si le llegó.** El estado de un mensaje es el que avisa WhatsApp después (enviado, le llegó, lo leyó, no le llegó y por qué), no «ejecutado».
- **De 21 a 9 no salen** las que mueve el calendario (cumpleaños y «hace rato que no viene»): esperan a las 9. Las que responden a algo que la persona acaba de hacer salen cuando tocan; con más de 15 minutos de atraso ya no es cuando tocaba, y también esperan a la mañana (un «gracias por venir» de las 23:40 no sale a las 3 porque a esa hora volvió la conexión).

## Probarlo

1. **Canales.** Con WhatsApp conectado aparece «Cómo te ven en WhatsApp» con lo que hay hoy. Cambiar la dirección: la ficha se actualiza mientras se escribe; «Guardar» y mirar el perfil del número desde otro celular.
2. Tocar la foto › «Usar el logo del bar», acomodarlo adentro del círculo, elegir el fondo, «Poner esta foto». Mirarla desde otro celular.
3. **Automatizaciones** › «Cumpleaños: avisar antes». Revisar el mensaje, cambiar la hora y «Mandar a revisar». Tiene que quedar «Meta lo está revisando», la automatización en pausa y la plantilla en Plantillas.
4. «¿Ya lo aprobaron?» hasta que diga «Aprobado». «Prenderla» y confirmar.
5. Con una ficha propia que cumpla años en 30 días y acepte promos: en los 15 minutos siguientes (dentro del horario) llega el mensaje, y en «A quién le llegó» queda el renglón.
6. Contestar «BAJA» desde ese celular: en la ficha, «Acepta recibir promos» queda apagado.
7. Con alguien adentro, desconectar WhatsApp en Canales: en la receta aparece «Hay 1 mensaje esperando» con el motivo. Conectarlo de nuevo: en la hora siguiente sale (de 9 a 21).

Pruebas: `flow-send-window`, `template-fill`, `flow-hold`, `flow-readiness`, `flow-runtime-send`, `flows-triggers`, `birthday-recipe`, `birthday-recipe-actions`, `meta-opt-out`, `whatsapp-profile`, `whatsapp-profile-photo`, `whatsapp-profile-actions`, `mensajeria-cumple-render`.

**Lo que solo se puede comprobar con Meta de verdad:** que acepte la foto y los datos con los permisos de cada cuenta, cuánto tarda en mostrarlos y que apruebe el texto.

Documentación oficial: [perfil](https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/business-profiles) · [nombre](https://developers.facebook.com/documentation/business-messaging/whatsapp/display-names) · [subir un archivo](https://developers.facebook.com/docs/graph-api/guides/upload) · [componentes de una plantilla](https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/components) · [revisión](https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/template-review) · [errores](https://developers.facebook.com/documentation/business-messaging/whatsapp/support/error-codes)
