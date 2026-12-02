/**
 * Configuración leída de las variables de entorno. Ver `.env.example`.
 */
const toNumber = (value: string | undefined, fallback: number) => {
  const n = Number(value);
  return value !== undefined && value !== '' && Number.isFinite(n) ? n : fallback;
};

const toList = (value: string | undefined, fallback: string[]) =>
  value ? value.split(',').map((v) => v.trim()).filter(Boolean) : fallback;

export const config = {
  port: toNumber(process.env.PORT, 3000),
  host: process.env.HOST ?? '0.0.0.0',
  /** Ruta del archivo SQLite. `:memory:` para una base temporal (pruebas). */
  databaseUrl: process.env.DATABASE_URL ?? 'sora.db',
  /** Orígenes que pueden llamar a la API, además de localhost en desarrollo (p. ej. el dominio de Vercel). */
  corsOrigins: toList(process.env.CORS_ORIGINS, []),
  /**
   * Fuera de producción se acepta cualquier puerto de localhost/127.0.0.1:
   * Vite cambia de puerto (5174, 5175…) si el 5173 está ocupado.
   */
  corsAllowLocalhost: process.env.NODE_ENV !== 'production',
  logLevel: process.env.LOG_LEVEL ?? 'info',
  /** Correo por SMTP (Gmail con contraseña de aplicación). Sin SMTP_USER/SMTP_PASS no se envían correos. */
  smtp: readSmtp(),
  /**
   * WhatsApp por Twilio: «en proceso». Solo se usa con WHATSAPP_ENABLED=true y las variables de Twilio.
   */
  twilio: process.env.WHATSAPP_ENABLED === 'true' ? readTwilio() : null,
  /**
   * NOTIFICATIONS_DRY_RUN=true: no se envía nada. Los correos se guardan como .html en
   * DRY_RUN_DIR (por defecto `.correos/`) para revisarlos en el navegador. Tiene prioridad
   * sobre SMTP y Twilio. Para desarrollar sin mandar mensajes reales.
   */
  dryRun: process.env.NOTIFICATIONS_DRY_RUN === 'true',
  dryRunDir: process.env.DRY_RUN_DIR ?? '.correos',
} as const;

function readSmtp() {
  const user = process.env.SMTP_USER?.trim();
  const pass = process.env.SMTP_PASS?.replace(/\s+/g, ''); // Google muestra la contraseña en grupos con espacios
  if (!user || !pass) return null;
  return {
    host: process.env.SMTP_HOST?.trim() || 'smtp.gmail.com',
    port: toNumber(process.env.SMTP_PORT, 465),
    user,
    pass,
    fromName: process.env.MAIL_FROM_NAME?.trim() || 'Sora',
  };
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
