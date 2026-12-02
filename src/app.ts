import cors from '@fastify/cors';
import Fastify, { type FastifyBaseLogger, type FastifyServerOptions } from 'fastify';
import { config } from './config.js';
import type { Db } from './db/client.js';
import { HttpError, type ApiErrorBody } from './lib/errors.js';
import { AlertNotifier, type Senders } from './notifications/alertNotifier.js';
import { createDryRunEmailSender, createSmtpSender, type EmailSender } from './notifications/email.js';
import { createDryRunSender, createTwilioSender, type WhatsAppSender } from './notifications/whatsapp.js';
import { alertsRoutes } from './routes/alerts.js';
import { authRoutes, requireAuth } from './routes/auth.js';
import { contactsRoutes } from './routes/contacts.js';
import { settingsRoutes } from './routes/settings.js';

interface BuildAppOptions {
  db: Db;
  logger?: FastifyServerOptions['logger'];
  corsOrigins?: readonly string[];
  corsAllowLocalhost?: boolean;
  /** Intentos de entrar/crear cuenta por IP cada 15 minutos. */
  authRateLimitMax?: number;
  /**
   * Remitentes de avisos. Por defecto salen del .env (ver `defaultSenders`); `null` en un canal
   * lo desactiva. Las pruebas pasan remitentes falsos.
   */
  email?: EmailSender | null;
  whatsapp?: WhatsAppSender | null;
}

declare module 'fastify' {
  interface FastifyInstance {
    alertNotifier: AlertNotifier;
  }
}

/** Correo por SMTP; WhatsApp solo si está activado («en proceso»). En dry-run no se envía nada. */
function defaultSenders(log: FastifyBaseLogger): Senders {
  if (config.dryRun) {
    return {
      email: createDryRunEmailSender(log, config.dryRunDir),
      whatsapp: config.twilio ? createDryRunSender(log) : null,
    };
  }
  return {
    email: config.smtp ? createSmtpSender(config.smtp) : null,
    whatsapp: config.twilio ? createTwilioSender(config.twilio) : null,
  };
}

const LOCALHOST_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

/** Crea la app de Fastify sin abrir el puerto (las pruebas usan `app.inject`). */
export async function buildApp({
  db,
  logger = false,
  corsOrigins = config.corsOrigins,
  corsAllowLocalhost = config.corsAllowLocalhost,
  authRateLimitMax = 10,
  email,
  whatsapp,
}: BuildAppOptions) {
  const app = Fastify({ logger });

  await app.register(cors, {
    origin: corsAllowLocalhost ? [...corsOrigins, LOCALHOST_ORIGIN] : [...corsOrigins],
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  });

  // Todas las respuestas de error tienen la forma { message, fieldErrors? } que espera el front.
  app.setErrorHandler((error, req, reply) => {
    const send = (status: number, body: ApiErrorBody) => reply.code(status).send(body);

    if (error instanceof HttpError) return send(error.status, error.toBody());

    const status = (error as { statusCode?: number }).statusCode;
    if (status && status >= 400 && status < 500) {
      // Errores de Fastify: JSON mal formado, cuerpo demasiado grande, tipo de contenido no soportado…
      req.log.info({ err: error }, 'petición inválida');
      return send(status, { message: 'La petición no es válida.' });
    }
    req.log.error({ err: error }, 'error inesperado');
    return send(500, { message: 'Ocurrió un error inesperado. Inténtalo de nuevo.' });
  });

  app.setNotFoundHandler((_req, reply) => {
    reply.code(404).send({ message: 'Recurso no encontrado.' } satisfies ApiErrorBody);
  });

  // Envío de WhatsApp en segundo plano. Al cerrar, se esperan los envíos en curso.
  const defaults = defaultSenders(app.log);
  const notifier = new AlertNotifier(
    db,
    { email: email === undefined ? defaults.email : email, whatsapp: whatsapp === undefined ? defaults.whatsapp : whatsapp },
    app.log,
  );
  app.decorate('alertNotifier', notifier);
  app.addHook('onClose', () => notifier.drain());

  // Las rutas se registran después de los manejadores para que los hereden.
  app.decorateRequest('userId', '');
  // `channels`: por dónde se avisa a la red (vacío = las alertas solo se registran). `dryRun`: no envía.
  app.get('/health', async () => ({ status: 'ok', channels: notifier.channels, dryRun: config.dryRun }));

  // Públicas: crear cuenta y entrar.
  await app.register(authRoutes, { db, rateLimitMax: authRateLimitMax });

  // Protegidas: todo lo demás exige sesión y solo ve los datos de su usuaria.
  await app.register(async (scope) => {
    requireAuth(scope, db);
    await scope.register(contactsRoutes, { db, notifier });
    await scope.register(alertsRoutes, { db, notifier });
    await scope.register(settingsRoutes, { db });
  });

  return app;
}
