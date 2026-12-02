# Sora · Backend

API REST de **Sora**. Implementa el mismo contrato que la API simulada del front
(`Sora-front/src/mocks/server.ts`), así que el front funciona con solo apuntar `VITE_API_URL` aquí.

**Stack:** Node 22+ · TypeScript · Fastify 5 · Zod 4 (los mismos esquemas del front) · Drizzle ORM · SQLite (better-sqlite3).

**Estado:** Fase 3 en curso. Hay cuentas con correo y contraseña, cada usuaria solo ve sus contactos, alertas y
ajustes, y las alertas y «Estoy a salvo» se envían **por correo** (Gmail) a cada contacto. WhatsApp/SMS: en proceso.

---

## Cómo ejecutarlo

```bash
npm install
npm run db:setup   # crea sora.db desde cero, aplica migraciones y carga los datos de demostración
npm run dev        # http://localhost:3000, se reinicia al guardar
```

Cuentas de demostración (solo desarrollo; el seed se niega a correr con `NODE_ENV=production`):

| Correo | Contraseña | Datos |
|---|---|---|
| `demo@sora.app` | `sora1234` | 3 contactos y 34 alertas |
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
| `npm test` | Pruebas de la API contra SQLite en memoria |
| `npm run typecheck` / `npm run lint` | TypeScript y oxlint |
| `npm run build` y luego `npm start` | Compila a `dist/` y lo ejecuta con Node |
| `npm run db:seed` | **Borra** los datos y vuelve a cargar los de demostración |
| `npm run db:reset` | **Borra** las tablas, aplica las migraciones desde cero y carga los datos de demostración |
| `npm run db:generate` | Genera una migración nueva después de cambiar `src/db/schema.ts` |
| `npm run db:migrate` | Aplica migraciones (el servidor también las aplica al arrancar) |
| `npm run db:studio` | Abre Drizzle Studio para ver la base de datos |

Configuración en [`.env.example`](./.env.example). Cópialo como `.env` para cambiar el puerto, el archivo de la
base de datos o los orígenes permitidos por CORS.

---

## Endpoints

### Cuentas y sesión (públicas)

| Método | Ruta | Respuesta | Errores |
|---|---|---|---|
| GET | `/health` | `{ status: "ok" }` | |
| POST | `/auth/register` | `201 { user, token }`; la cuenta empieza vacía con ajustes por defecto | 400, 409 correo en uso, 429 |
| POST | `/auth/login` | `{ user, token }` | 400, 401 correo o contraseña incorrectos, 429 |
| POST | `/auth/logout` | `204`, invalida el token enviado | |
| GET | `/auth/me` | `User` de la sesión, con `phone` opcional (requiere token) | 401 |
| PATCH | `/auth/me` | `User`; cambia nombre y/o correo. Cambiar el correo exige `currentPassword` (requiere token) | 400 (contraseña incorrecta va en `fieldErrors.currentPassword`, **nunca 401**), 409 correo en uso |

### Datos de la usuaria (requieren `Authorization: Bearer <token>`)

Sin token o con un token inválido responden **401**. Un recurso de otra usuaria responde **404**, igual que
uno que no existe, para no revelar que existe.

| Método | Ruta | Respuesta | Errores |
|---|---|---|---|
| GET | `/contacts` | `Contact[]` (la principal primero, luego por antigüedad) | |
| POST | `/contacts` | `201 Contact` (el primero es la principal). `email` obligatorio, `phone` opcional. Envía la invitación y devuelve `invitedAt` | 400, 409 correo o teléfono repetido, 422 más de 5 |
| POST | `/contacts/:id/invite` | `Contact` con `invitedAt` actualizado: reenvía la invitación | 400 sin correo, 404, 429 enviada hace menos de 5 min, 502 no salió, 503 sin correo configurado |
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

### Avisos por correo

- Al enviar una alerta se crea una fila `pendiente` en `alert_deliveries` por cada contacto **con correo** y
  **se responde de inmediato**: el botón SOS no espera al servidor de correo. Después `AlertNotifier` envía los
  correos en paralelo y marca cada uno como `enviado` o `fallido`. Un correo que falla no afecta a los demás.
- «Estoy a salvo» (`POST /alerts/:id/resolve`) hace lo mismo con un correo de «ya está a salvo». Si se pulsa dos
  veces, no se reenvía.
- Cada correo saluda al contacto por su nombre y lleva el mensaje, la hora, el enlace a Google Maps (si se compartió
  la ubicación) y el teléfono y el correo de la usuaria (como enlaces para contactarle). No se usa `Reply-To`: que las
  respuestas vayan a otra dirección que el remitente es una señal típica de fraude para los filtros de spam.
- **Diseño según el Manual de Identidad** (`src/notifications/emailTemplates.ts`): combinación Cálida, franja Coral
  con ícono y palabra, una sola acción coral, la secundaria en Violeta Voz, «a salvo» en Verde Refugio, Nunito con la
  fuente del sistema como respaldo y el símbolo de Sora (`assets/sora-simbolo.png`, incrustado como imagen porque
  Gmail no muestra SVG). Si tienen el PNG del logotipo horizontal original, reemplacen ese archivo.
- Los contactos creados antes de que el correo fuera obligatorio quedan con `email: null`: no reciben avisos ni
  cuentan en `contactsNotified` hasta que se les agregue (la app los marca).
- `enviado` significa que el servidor de correo aceptó el mensaje, no que se leyó.

**Invitación al agregar un contacto.** Al crear un contacto o cambiarle el correo se le envía «X te agregó a su
red de confianza en Sora» (combinación Comunidad del manual: Lavanda, Ciruela y Malva). Así conoce a Sora antes de
una emergencia, puede sacar el remitente de *Spam* con calma y agregarlo a sus contactos, lo que mejora la entrega
de las alertas. Aquí la ruta **sí espera** al servidor de correo (máximo 15 s) para devolver `invitedAt`; si falla,
el contacto se guarda igual y la app ofrece «Enviar invitación». Entre dos envíos al mismo contacto hay que esperar
5 minutos, para que nadie use Sora para molestar a otra persona.

**Configurar Gmail.** En la cuenta de Gmail del equipo: activar la verificación en 2 pasos → *Contraseñas de
aplicaciones* → crear una para «Sora». Poner en `.env` `SMTP_USER=cuenta@gmail.com` y `SMTP_PASS=` con esa
contraseña (los espacios dan igual) y reiniciar el servidor. `GET /health` debe responder `"channels":["email"]`.
Gmail permite unos 500 correos al día.

**Para que no caigan en *Spam*.** El correo ya evita lo que penalizan los filtros (sin `Reply-To` distinto, sin
recursos externos, asunto descriptivo y versión de texto plano). Lo que más ayuda es la reputación: que cada
contacto marque el primer correo como «No es spam» y agregue la cuenta del equipo a sus contactos. Para
producción, enviar desde un dominio propio con SPF, DKIM y DMARC (por ejemplo, con Brevo, Resend o Amazon SES).

**Desarrollar sin enviar nada.** Con `NOTIFICATIONS_DRY_RUN=true` no se envía ningún correo: cada uno se guarda como
`.html` en `.correos/` (ignorada por git) para abrirlo en el navegador. Las pruebas usan un remitente falso.

**WhatsApp («en proceso»).** El envío por Twilio sigue en el código (`src/notifications/whatsapp.ts`) pero está
desactivado. Se activa con `WHATSAPP_ENABLED=true` y las variables de Twilio; usa el teléfono del contacto.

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
  server.ts        Arranque: abre la base, aplica migraciones y escucha el puerto
  app.ts           buildApp(): CORS, manejo de errores, rutas públicas y protegidas (sin abrir puerto)
  config.ts        Variables de entorno y límites de negocio (iguales a LIMITS del front)
  routes/          Un plugin de Fastify por recurso: auth (y requireAuth), contacts, alerts, settings
  schemas/         Esquemas Zod copiados de Sora-front/src/schemas (ver abajo)
  db/
    schema.ts      Tablas de Drizzle
    client.ts      Conexión a SQLite y migraciones
    seed.ts        Datos de demostración (los mismos del mock del front)
    defaults.ts    Ajustes iniciales
  lib/             Errores HTTP, ids, hash de contraseñas y sesiones
drizzle/           Migraciones SQL generadas (se suben al repositorio)
test/              Pruebas con node:test y app.inject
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

- ~~Fase 2: usuarias y autenticación.~~ Hecha. Pendiente para más adelante: recuperar contraseña por correo,
  cambiar contraseña y cerrar sesión en todos los dispositivos.
- **Fase 3: envío real de alertas.** Hecho: correo (Gmail), «Estoy a salvo» y estado por contacto. WhatsApp por
  Twilio está implementado pero en pausa («en proceso»).
  Pendiente: WhatsApp/SMS, reintentos y clave de idempotencia
  en `POST /alerts` (una alerta enviada sin conexión se reintenta sola y podría duplicarse).
- **Fase 4: extras.** Enlace de seguimiento de ubicación, consentimiento del contacto (campo `available`),
  retención y cifrado de datos sensibles, y despliegue con Postgres.
