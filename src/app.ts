import cors from '@fastify/cors';
import Fastify, { type FastifyBaseLogger, type FastifyServerOptions } from 'fastify';
import { timingSafeEqual } from 'node:crypto';
import { config } from './config.js';
import type { Db } from './db/client.js';
import { HttpError, type ApiErrorBody } from './lib/errors.js';
import { AlertNotifier } from './notifications/alertNotifier.js';
import { createDryRunTelegramApi, createTelegramApi, type TelegramApi } from './notifications/telegram.js';
import { TelegramBot, webhookSecret } from './notifications/telegramBot.js';
import { createDryRunSender, createTwilioSender, type WhatsAppSender } from './notifications/whatsapp.js';
import { createDryRunMailer, createResendMailer, type Mailer } from './notifications/email.js';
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
   * Canales de aviso. Por defecto salen del .env (ver `defaults`); `null` en un canal lo desactiva.
   * Las pruebas pasan una API de Telegram falsa.
   */
  telegram?: TelegramApi | null;
  whatsapp?: WhatsAppSender | null;
  /** Secreto que Telegram manda en cada petición al webhook. Por defecto, derivado del token del bot. */
  telegramWebhookSecret?: string;
  /** Correo (recuperar contraseña). Por defecto sale del .env; `null` lo desactiva. Las pruebas pasan uno falso. */
  mailer?: Mailer | null;
  /** URL pública del front para los enlaces de los correos. */
  appUrl?: string;
}

declare module 'fastify' {
  interface FastifyInstance {
    alertNotifier: AlertNotifier;
    telegramBot: TelegramBot | null;
  }
}

/**
 * Telegram si hay token; WhatsApp solo si está activado («en proceso»). En dry-run no se envía nada.
 * Correo: Resend si hay RESEND_API_KEY; sin ella, al log en desarrollo y desactivado en producción.
 */
function defaults(log: FastifyBaseLogger): { telegram: TelegramApi | null; whatsapp: WhatsAppSender | null; mailer: Mailer | null } {
  if (config.dryRun) {
    return {
      telegram: createDryRunTelegramApi(log, config.telegram.dryRunUsername),
      whatsapp: config.twilio ? createDryRunSender(log) : null,
      mailer: createDryRunMailer(log),
    };
  }
  const { resendApiKey, from } = config.email;
  return {
    telegram: config.telegram.token ? createTelegramApi(config.telegram.token) : null,
    whatsapp: config.twilio ? createTwilioSender(config.twilio) : null,
    mailer: resendApiKey ? createResendMailer({ apiKey: resendApiKey, from }) : config.isProduction ? null : createDryRunMailer(log),
  };
}

const LOCALHOST_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

/** `https://sora-*.vercel.app` → RegExp; los demás orígenes quedan como texto exacto. */
const toOrigin = (origin: string): string | RegExp =>
  origin.includes('*')
    ? new RegExp(`^${origin.split('*').map((part) => part.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')).join('[a-z0-9-]+')}$`)
    : origin;

const sameSecret = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Crea la app de Fastify sin abrir el puerto (las pruebas usan `app.inject`). */
export async function buildApp({
  db,
  logger = false,
  corsOrigins = config.corsOrigins,
  corsAllowLocalhost = config.corsAllowLocalhost,
  authRateLimitMax = 10,
  telegram,
  whatsapp,
  telegramWebhookSecret = config.telegram.token ? webhookSecret(config.telegram.token) : '',
  mailer,
  appUrl = config.appUrl,
}: BuildAppOptions) {
  const app = Fastify({ logger });

  await app.register(cors, {
    origin: corsAllowLocalhost ? [...corsOrigins.map(toOrigin), LOCALHOST_ORIGIN] : corsOrigins.map(toOrigin),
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

  // Canales de aviso. El bot pregunta su @usuario a Telegram (para armar los enlaces t.me).
  const fallback = defaults(app.log);
  const telegramApi = telegram === undefined ? fallback.telegram : telegram;
  const bot = telegramApi ? new TelegramBot(db, telegramApi, app.log) : null;
  await bot?.init();
  const notifier = new AlertNotifier(db, { telegram: bot, whatsapp: whatsapp === undefined ? fallback.whatsapp : whatsapp }, app.log);
  app.decorate('alertNotifier', notifier);
  app.decorate('telegramBot', bot);
  // Al cerrar: dejar de recibir mensajes y esperar los avisos en curso.
  app.addHook('onClose', async () => {
    bot?.stop();
    await notifier.drain();
  });

  // Las rutas se registran después de los manejadores para que los hereden.
  app.decorateRequest('userId', '');
  // `channels`: por dónde se avisa a la red (vacío = las alertas solo se registran). `dryRun`: no envía.
  app.get('/health', async () => ({
    status: 'ok',
    channels: notifier.channels,
    telegramBot: bot?.username ?? null,
    dryRun: config.dryRun,
  }));

  // Webhook de Telegram (público). Solo se aceptan peticiones con el secreto registrado en setWebhook.
  app.post('/telegram/webhook', async (req, reply) => {
    const header = req.headers['x-telegram-bot-api-secret-token'];
    if (!bot || !telegramWebhookSecret || typeof header !== 'string' || !sameSecret(header, telegramWebhookSecret)) {
      return reply.code(401).send({ message: 'No autorizado.' } satisfies ApiErrorBody);
    }
    await bot.handleUpdate(req.body as Parameters<TelegramBot['handleUpdate']>[0]);
    return reply.code(200).send({ ok: true });
  });

  // Públicas: crear cuenta, entrar y recuperar la contraseña.
  await app.register(authRoutes, {
    db,
    rateLimitMax: authRateLimitMax,
    mailer: mailer === undefined ? fallback.mailer : mailer,
    appUrl,
  });

  // Protegidas: todo lo demás exige sesión y solo ve los datos de su usuaria.
  await app.register(async (scope) => {
    requireAuth(scope, db);
    await scope.register(contactsRoutes, { db, bot });
    await scope.register(alertsRoutes, { db, notifier });
    await scope.register(settingsRoutes, { db });
  });

  return app;
}
