import type { FastifyBaseLogger } from 'fastify';

/**
 * Envío de correos (por ahora solo el de recuperar contraseña). La app depende solo de `Mailer`:
 * - `createResendMailer`: real, con la API de Resend (sin SDK, solo fetch).
 * - `createDryRunMailer`: no envía; escribe el correo en el log (desarrollo).
 * - En pruebas se usa un mailer falso que guarda los correos en memoria.
 */

export interface Email {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export interface Mailer {
  send(email: Email): Promise<void>;
}

export class EmailError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = 'EmailError';
    this.status = status;
  }
}

const TIMEOUT_MS = 10_000;

/** Resend: https://resend.com/docs/api-reference/emails/send-email */
export function createResendMailer({ apiKey, from }: { apiKey: string; from: string }): Mailer {
  return {
    async send({ to, subject, text, html }) {
      let res: Response;
      try {
        res = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ from, to: [to], subject, text, html }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch (error) {
        throw new EmailError(`No se pudo conectar con Resend: ${(error as Error).message}`);
      }
      if (!res.ok) {
        const detail = (await res.text().catch(() => '')).slice(0, 300);
        throw new EmailError(`Resend respondió ${res.status}: ${detail}`, res.status);
      }
    },
  };
}

/** Oculta el correo en los logs: `lu***@correo.com`. */
export const maskEmail = (email: string) => email.replace(/^(.{0,2})[^@]*/, '$1***');

/** Desarrollo: el correo completo (con el enlace) va al log para poder probar el flujo sin enviar nada. */
export function createDryRunMailer(log: FastifyBaseLogger): Mailer {
  return {
    async send({ to, subject, text }) {
      log.info({ to: maskEmail(to), subject }, `[correo simulado]\n${text}`);
    },
  };
}
