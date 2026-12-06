/**
 * Configuración leída de las variables de entorno. Ver `.env.example`.
 */
const toNumber = (value: string | undefined, fallback: number) => {
  const n = Number(value);
  return value !== undefined && value !== '' && Number.isFinite(n) ? n : fallback;
};

const toList = (value: string | undefined, fallback: string[]) =>
  value ? value.split(',').map((v) => v.trim()).filter(Boolean) : fallback;

const isProduction = process.env.NODE_ENV === 'production';

export const config = {
  port: toNumber(process.env.PORT, 3000),
  host: process.env.HOST ?? '0.0.0.0',
  /** Cadena de conexión de PostgreSQL (Neon). Obligatoria para el servidor; las pruebas usan PGlite en memoria. */
  databaseUrl: process.env.DATABASE_URL?.trim() ?? '',
  /**
   * Orígenes que pueden llamar a la API, además de localhost en desarrollo. Se puede usar * para las
   * vistas previas de Vercel, p. ej. `https://sora-front.vercel.app,https://sora-front-*.vercel.app`.
   */
  corsOrigins: toList(process.env.CORS_ORIGINS, []),
  /**
   * Fuera de producción se acepta cualquier puerto de localhost/127.0.0.1:
   * Vite cambia de puerto (5174, 5175…) si el 5173 está ocupado.
   */
  corsAllowLocalhost: !isProduction,
  logLevel: process.env.LOG_LEVEL ?? 'info',
  /**
   * Telegram: token del bot (de @BotFather). Sin token no se envían avisos.
   * La URL pública activa el webhook (Render la da en RENDER_EXTERNAL_URL); sin ella, long polling.
   */
  telegram: readTelegram(),
  /** WhatsApp por Twilio: «en proceso». Solo se usa con WHATSAPP_ENABLED=true y las variables de Twilio. */
  twilio: process.env.WHATSAPP_ENABLED === 'true' ? readTwilio() : null,
  /**
   * NOTIFICATIONS_DRY_RUN=true: no se envía nada; los mensajes van al log. Tiene prioridad sobre
   * Telegram y Twilio. Para desarrollar sin mandar mensajes reales.
   */
  dryRun: process.env.NOTIFICATIONS_DRY_RUN === 'true',
  /**
   * SEED_DEMO_IF_EMPTY=true: si la base arranca vacía, carga las cuentas de demostración. Pensado para
   * el plan gratis de Render, donde la base se borra en cada reinicio.
   */
  seedDemoIfEmpty: process.env.SEED_DEMO_IF_EMPTY === 'true',
  /**
   * Correo (recuperar contraseña) con Resend. Sin RESEND_API_KEY: en desarrollo el correo va al log; en
   * producción no se envía nada (y se avisa en el log).
   */
  email: readEmail(),
  /** URL pública del front: los enlaces de los correos apuntan aquí (p. ej. https://sora-front.vercel.app). */
  appUrl: (process.env.APP_URL?.trim() || 'http://localhost:5173').replace(/\/$/, ''),
  isProduction,
} as const;

function readEmail() {
  const resendApiKey = process.env.RESEND_API_KEY?.trim() || null;
  // onboarding@resend.dev solo entrega al correo de la cuenta de Resend: para usuarias reales hay que
  // verificar un dominio en Resend y poner aquí una dirección de ese dominio.
  const from = process.env.EMAIL_FROM?.trim() || 'Sora <onboarding@resend.dev>';
  return { resendApiKey, from };
}

function readTelegram() {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const publicUrl = (process.env.PUBLIC_URL ?? process.env.RENDER_EXTERNAL_URL)?.trim() || null;
  // Usuario del bot en modo simulado (sin token real), para armar enlaces t.me de prueba.
  const dryRunUsername = process.env.TELEGRAM_BOT_USERNAME?.trim() || 'SoraDemoBot';
  return { token: token || null, publicUrl, dryRunUsername };
}

function readTwilio() {
  const accountSid = process.env.TWILIO_ACCOUNT_SID?.trim();
  const authToken = process.env.TWILIO_AUTH_TOKEN?.trim();
  const from = process.env.TWILIO_WHATSAPP_FROM?.trim();
  return accountSid && authToken && from ? { accountSid, authToken, from } : null;
}

/** Límites de negocio. Deben coincidir con `LIMITS` del front (src/config/env.ts). */
export const LIMITS = {
  maxContacts: 5,
  historyPageSize: 10,
  historyMaxPageSize: 50,
} as const;
