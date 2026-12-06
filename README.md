# Sora · Backend

API REST de **Sora**. Implementa el mismo contrato que la API simulada del front
(`Sora-front/src/mocks/server.ts`), así que el front funciona con solo apuntar `VITE_API_URL` aquí.

**Stack:** Node 22+ · TypeScript · Fastify 5 · Zod 4 (los mismos esquemas del front) · Drizzle ORM · PostgreSQL (Neon, con node-postgres). Pruebas con PGlite.

**Estado:** Fase 3 en curso. Hay cuentas con correo y contraseña, cada usuaria solo ve sus contactos, alertas y
ajustes, y las alertas y «Estoy a salvo» se envían **por Telegram** a cada contacto vinculado. WhatsApp/SMS: en proceso.

---

## Cómo ejecutarlo

```bash
npm install
cp .env.example .env   # y pon en DATABASE_URL la cadena de tu rama de desarrollo de Neon (ver abajo)
npm run db:setup       # borra la base, aplica migraciones y carga los datos de demostración
npm run dev            # http://localhost:3000, se reinicia al guardar
```

### Base de datos (PostgreSQL en Neon)

1. Crea un proyecto gratis en [neon.tech](https://neon.tech). Neon crea la rama `main`: úsala para producción.
2. Crea otra rama (**Branches → New branch**, p. ej. `dev`) para desarrollo, así `npm run db:setup` nunca
   toca los datos reales.
3. En cada rama, **Connect** → copia la cadena *Pooled connection* (termina en `?sslmode=require`) y ponla en
   `DATABASE_URL`: la de `dev` en tu `.env`, la de `main` en el panel de Render.
4. Las tablas se crean solas: el servidor aplica las migraciones de `drizzle/` al arrancar.

Las pruebas (`npm test`) no necesitan Neon: usan [PGlite](https://pglite.dev), un PostgreSQL en memoria.

Antes se usaba SQLite en el disco de Render, que se borraba en cada reinicio, así que no hay datos que
pasar: las cuentas de demostración se cargan con `SEED_DEMO_IF_EMPTY=true` y lo demás empieza de cero.

Cuentas de demostración (`npm run db:seed` se niega a correr con `NODE_ENV=production`; en Render las carga
`SEED_DEMO_IF_EMPTY=true` solo si la base está vacía):

| Correo | Contraseña | Datos |
|---|---|---|
| `demo@sora.app` | `sora1234` | 3 contactos (sin vincular a Telegram) y 34 alertas |
| `prueba@sora.app` | `sora1234` | vacía, para comprobar que cada cuenta ve solo lo suyo |

La API simulada del front tiene las mismas cuentas.

Para que el front use esta API, crea `Sora-front/.env.local` con:

```
VITE_API_URL=http://localhost:3000
```

Si borras ese archivo, el front vuelve a la API simulada del navegador.

| Script | Qué hace |
|---|---|
| `npm run dev` | Servidor en modo desarrollo (tsx watch) |
| `npm test` | Pruebas de la API contra PostgreSQL en memoria (PGlite) |
| `npm run typecheck` / `npm run lint` | TypeScript y oxlint |
| `npm run build` y luego `npm start` | Compila a `dist/` y lo ejecuta con Node |
| `npm run db:seed` | **Borra** los datos y vuelve a cargar los de demostración |
| `npm run db:reset` | **Borra** todas las tablas, aplica las migraciones desde cero y carga los datos de demostración |
| `npm run db:generate` | Genera una migración nueva después de cambiar `src/db/schema.ts` |
| `npm run db:migrate` | Aplica migraciones (el servidor también las aplica al arrancar) |
| `npm run db:studio` | Abre Drizzle Studio para ver la base de datos |

Configuración en [`.env.example`](./.env.example). Cópialo como `.env` para poner la base de datos, el correo,
el puerto o los orígenes permitidos por CORS.

---

## Endpoints

### Cuentas y sesión (públicas)

| Método | Ruta | Respuesta | Errores |
|---|---|---|---|
| GET | `/health` | `{ status: "ok" }` | |
| POST | `/auth/register` | `201 { user, token }`; la cuenta empieza vacía con ajustes por defecto | 400, 409 correo en uso, 429 |
| POST | `/auth/login` | `{ user, token }` | 400, 401 correo o contraseña incorrectos, 429 |
| POST | `/auth/logout` | `204`, invalida el token enviado | |
| POST | `/auth/password/forgot` | `204` siempre (exista o no la cuenta). Si existe, manda un correo con el enlace | 400, 429 |
| POST | `/auth/password/reset` | `{ user, token }`: cambia la contraseña con `{ token, password }`, cierra todas las sesiones y abre una nueva | 400 enlace caducado, usado o inválido (**nunca 401**), 429 |
| GET | `/auth/me` | `User` de la sesión, con `phone` opcional (requiere token) | 401 |
| PATCH | `/auth/me` | `User`; cambia nombre y/o correo. Cambiar el correo exige `currentPassword` (requiere token) | 400 (contraseña incorrecta va en `fieldErrors.currentPassword`, **nunca 401**), 409 correo en uso |

### Datos de la usuaria (requieren `Authorization: Bearer <token>`)

Sin token o con un token inválido responden **401**. Un recurso de otra usuaria responde **404**, igual que
uno que no existe, para no revelar que existe.

| Método | Ruta | Respuesta | Errores |
|---|---|---|---|
| GET | `/contacts` | `Contact[]` (la principal primero, luego por antigüedad) | |
| POST | `/contacts` | `201 Contact` (el primero es la principal). `phone` opcional. Trae `telegram.link` para vincularlo | 400, 409 teléfono repetido, 422 más de 5 |
| POST | `/contacts/:id/telegram/link` | `Contact` con un enlace nuevo (el anterior deja de servir) | 404, 409 ya vinculado |
| DELETE | `/contacts/:id/telegram` | `Contact` desvinculado, con enlace nuevo | 404 |
| POST | `/telegram/webhook` | Pública. La llama Telegram con la cabecera `X-Telegram-Bot-Api-Secret-Token` | 401 sin el secreto |
| PATCH | `/contacts/:id` | `Contact` (`isPrimary: true` desmarca a la anterior) | 400, 404, 409 |
| DELETE | `/contacts/:id` | `204` (si era la principal, la hereda la siguiente más antigua) | 404 |
| GET | `/alerts?cursor&limit` | `{ items, nextCursor, total }`, las más recientes primero | 400 cursor inválido o `limit` fuera de 1–50 |
| POST | `/alerts` | `201 SosAlert` con estado `enviada` y `notifications: { enviados, fallidos, pendientes }` (null si no hay canal configurado) | 400 |
| POST | `/alerts/:id/resolve` | `SosAlert` con estado `resuelta`; avisa a la red que está a salvo. Idempotente | 404 |
| GET | `/settings` | `Settings` | |
| PUT | `/settings` | `Settings` | 400 |

Todos los errores tienen la forma que espera `ApiError` en el front:

```json
{ "message": "Revisa los datos marcados.", "fieldErrors": { "phone": "El teléfono debe tener 10 dígitos." } }
```

### Avisos por Telegram

**Vincular a un contacto.** Cada contacto tiene un enlace `https://t.me/<bot>?start=<código>` (en
`telegram.link`). La usuaria se lo comparte desde la app (botón «Compartir enlace»); el contacto lo abre y pulsa
**Iniciar**. Telegram nos manda `/start <código>`, guardamos su chat y el bot le confirma. Eso es además su
consentimiento. Un enlace sirve una sola vez. `/salir` en el chat lo desvincula de todas las redes.
La API nunca devuelve el chat de Telegram, solo `linked`, `linkedAt` y el enlace.

**Avisos.** Al enviar una alerta se crea una fila `pendiente` en `alert_deliveries` por cada contacto
**vinculado** y se responde de inmediato: el botón SOS no espera a Telegram. Después `AlertNotifier` envía los
mensajes en paralelo y marca cada uno como `enviado` o `fallido`. Cada mensaje saluda al contacto por su
nombre y lleva el mensaje, la hora, el teléfono de la usuaria (si lo puso en su cuenta), un botón «Ver su
ubicación en el mapa» y la ubicación como pin de Telegram. «Estoy a salvo» manda un segundo mensaje (una vez).
Si Telegram dice que el contacto bloqueó al bot, ese aviso falla, el contacto se desvincula y recibe un enlace
nuevo. Textos en `src/notifications/telegramMessages.ts`.

**Recibir mensajes del bot.** Con URL pública (`PUBLIC_URL`, o `RENDER_EXTERNAL_URL` que Render pone solo) el
servidor registra un **webhook** en `/telegram/webhook`, protegido con un secreto derivado del token. Sin URL
pública (desarrollo) usa **long polling**. Usen **un bot distinto para desarrollo**: el polling borra el webhook
del bot de producción.

**Desarrollar sin enviar nada.** Con `NOTIFICATIONS_DRY_RUN=true` los mensajes van al log y los enlaces usan
`TELEGRAM_BOT_USERNAME`. Las pruebas usan una API de Telegram falsa.

**WhatsApp («en proceso»).** El envío por Twilio sigue en el código (`src/notifications/whatsapp.ts`) pero está
desactivado. Se activa con `WHATSAPP_ENABLED=true` y las variables de Twilio; usa el teléfono del contacto.

### Recuperar la contraseña

1. En Entrar, «¿Olvidaste tu contraseña?» → `POST /auth/password/forgot` con el correo. Responde `204` exista o
   no la cuenta (no revela qué correos están registrados).
2. Si existe, se guarda el SHA-256 de un token aleatorio en `password_resets` y se manda con
   [Resend](https://resend.com) un correo con `<APP_URL>/restablecer-contrasena#token=…`. El token va después de
   `#`, así no llega a los logs de ningún servidor. El correo sale después de responder.
3. El front lee el token, lo quita de la barra de direcciones y manda `POST /auth/password/reset` con la
   contraseña nueva. Se cambia, se cierran **todas** las sesiones (si alguien más tenía acceso, lo pierde) y
   se abre una nueva en ese dispositivo.

Reglas: el enlace caduca a los 30 minutos, sirve una vez, pedir otro invalida el anterior, como mucho un
correo por minuto por cuenta, y el límite de 10 intentos por IP cada 15 minutos también aplica aquí.
Textos del correo en `src/notifications/emailMessages.ts`.

Sin `RESEND_API_KEY`, en desarrollo el correo completo (con el enlace) se escribe en el log, para probar el
flujo sin enviar nada. `onboarding@resend.dev` solo entrega al correo dueño de la cuenta de Resend: para
usuarias reales hay que verificar un dominio en Resend y ponerlo en `EMAIL_FROM`.

## Despliegue en Render (plan gratis)

El repo trae [`render.yaml`](./render.yaml): en Render, **New → Blueprint** y elegir este repo. Pide estos valores:
`DATABASE_URL` (la cadena de la rama de producción de Neon), `TELEGRAM_BOT_TOKEN` (el bot de producción),
`CORS_ORIGINS` (el dominio de Vercel; se puede usar `*` para las vistas previas, p. ej.
`https://sora-front.vercel.app,https://sora-front-*.vercel.app`), `APP_URL` (el dominio del front, para los
enlaces de los correos), `RESEND_API_KEY` y `EMAIL_FROM`.

Si el servicio ya existía, agrega esas variables a mano en **Environment** (un Blueprint ya creado no las pide).

Limitaciones del plan gratis:
- **Se duerme tras ~15 min sin peticiones** y tarda ~1 min en despertar. Los datos ya no se pierden (viven en
  Neon), pero si quieren evitar la espera, un monitor gratuito (p. ej. UptimeRobot) que pida `/health` cada 10
  minutos.
- Neon también suspende la base tras unos minutos sin uso; la primera consulta después tarda ~1 s más.

### Cómo funciona la sesión

- **Token opaco, no JWT.** Al entrar se genera un token aleatorio; en la base se guarda solo su SHA-256
  (`sessions`). Cerrar sesión borra la fila, así que el token deja de servir al instante.
- **Dura 90 días y se renueva solo** cuando le quedan menos de 60. En una app de emergencia no queremos que
  la sesión caduque justo cuando se necesita el botón SOS.
- **Contraseñas con scrypt** (incluido en Node) y sal aleatoria. Si el correo no existe, igual se calcula un
  hash para que la respuesta tarde lo mismo y no revele qué correos tienen cuenta.
- **Límite de intentos:** 10 por IP cada 15 minutos en `/auth/login` y `/auth/register` (429).
- Se envía en la cabecera `Authorization` (no en cookies) porque el front (Vercel) y la API viven en dominios
  distintos, donde las cookies de terceros dan problemas.

**Paginación.** `nextCursor` es opaco: codifica `(createdAt, id)` de la última alerta de la página. A diferencia
de un offset, no repite ni salta elementos si llega una alerta nueva mientras se recorre el historial.

---

## Estructura

```
src/
  server.ts        Arranque: base, migraciones, siembra de demo (si aplica), puerto y bot de Telegram
  app.ts           buildApp(): CORS, manejo de errores, rutas públicas y protegidas (sin abrir puerto)
  config.ts        Variables de entorno y límites de negocio (iguales a LIMITS del front)
  routes/          Un plugin de Fastify por recurso: auth (y requireAuth), contacts, alerts, settings
  schemas/         Esquemas Zod copiados de Sora-front/src/schemas (ver abajo)
  db/
    schema.ts      Tablas de Drizzle (PostgreSQL)
    client.ts      Conexión a PostgreSQL (pool de node-postgres) y migraciones
    seed.ts        Datos de demostración (los mismos del mock del front)
    defaults.ts    Ajustes iniciales
  lib/             Errores HTTP, ids, hash de contraseñas, sesiones y enlaces para restablecer la contraseña
  notifications/   Avisos: bot y mensajes de Telegram (telegram*.ts), despachador (alertNotifier.ts),
                   WhatsApp por Twilio («en proceso») y correo con Resend (email*.ts)
drizzle/           Migraciones SQL generadas (se suben al repositorio)
assets/            Símbolo de Sora (PNG) para la foto del bot en @BotFather
render.yaml        Blueprint de Render
test/              Pruebas con node:test y app.inject contra PGlite (test/db.ts)
```

### Esquemas compartidos

`src/schemas` es una **copia** de `Sora-front/src/schemas`. Si cambian una validación, cámbienla en los dos
repositorios. Las pruebas validan las respuestas con estos esquemas, así que detectan cuando el back deja de
cumplir lo que el front espera. Más adelante conviene moverlos a un paquete compartido (por ejemplo,
`@sora-app/schemas` en npm o un monorepo).

### Cómo agregar un endpoint

1. Si necesita una tabla o columna nueva, edítala en `src/db/schema.ts` y ejecuta `npm run db:generate`.
2. Agrega la ruta en `src/routes/<recurso>.ts`. Valida la entrada con `parseInput(esquema, req.body)` y lanza
   `HttpError` para los errores de negocio. **Filtra siempre por `req.userId`**: es lo que separa los datos de
   cada usuaria.
3. Si es un recurso nuevo, regístralo en `src/app.ts` dentro del scope protegido (el que llama a `requireAuth`),
   que va **después** de `setErrorHandler`. Los plugins heredan el manejador y los hooks que existan en el
   momento de registrarlos.
4. Agrega pruebas en `test/`.

---

## Siguientes fases

- ~~Fase 2: usuarias y autenticación.~~ Hecha, con recuperar contraseña por correo. Pendiente: cambiar la
  contraseña desde Ajustes, cerrar sesión en todos los dispositivos y avisar por correo cuando la contraseña cambia.
- **Fase 3: envío real de alertas.** Hecho: Telegram, «Estoy a salvo» y estado por contacto. WhatsApp por
  Twilio está implementado pero en pausa («en proceso»).
  Pendiente: WhatsApp/SMS, reintentos y clave de idempotencia
  en `POST /alerts` (una alerta enviada sin conexión se reintenta sola y podría duplicarse).
- **Fase 4: extras.** Enlace de seguimiento de ubicación, consentimiento del contacto (campo `available`),
  retención y cifrado de datos sensibles. ~~Base persistente en producción~~: hecho (PostgreSQL en Neon).
