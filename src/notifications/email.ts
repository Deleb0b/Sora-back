import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import nodemailer from 'nodemailer';

/**
 * Envío de correo. La app depende solo de la interfaz `EmailSender`:
 * - `createSmtpSender`: real, por SMTP (Gmail con contraseña de aplicación, u otro servidor).
 * - `createDryRunEmailSender`: no envía; guarda cada correo como .html para revisarlo en el navegador.
 * - En pruebas se usa uno falso que guarda los correos en memoria.
 */

export interface EmailAttachment {
  filename: string;
  path: string;
  /** Para incrustar la imagen en el HTML con src="cid:…". */
  cid: string;
}

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
  /** Responder el correo le escribe a la usuaria, no a Sora. */
  replyTo?: string;
  attachments?: EmailAttachment[];
}

export interface EmailSender {
  send(message: EmailMessage): Promise<{ id: string }>;
}

export class EmailError extends Error {
  readonly code?: string;
  constructor(message: string, code?: string) {
    super(message);
    this.name = 'EmailError';
    this.code = code;
  }
}

export interface SmtpConfig {
  host: string;
  port: number;
  user: string;
  pass: string;
  fromName: string;
}

export function createSmtpSender({ host, port, user, pass, fromName }: SmtpConfig): EmailSender {
  const transport = nodemailer.createTransport({
    host,
    port,
    secure: port === 465, // 465 = TLS directo; 587 = STARTTLS
    auth: { user, pass },
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });

  return {
    async send({ to, subject, text, html, replyTo, attachments }) {
      try {
        const info = await transport.sendMail({
          // Gmail solo permite enviar como la propia cuenta; el nombre visible es «Sora».
          from: { name: fromName, address: user },
          to,
          replyTo,
          subject,
          text,
          html,
          attachments,
        });
        return { id: info.messageId };
      } catch (error) {
        const e = error as { code?: string; responseCode?: number; message?: string };
        // EAUTH: usuario o contraseña de aplicación incorrectos. No se incluye nada sensible.
        const reason =
          e.code === 'EAUTH'
            ? 'El servidor de correo rechazó el usuario o la contraseña (revisa SMTP_USER y SMTP_PASS).'
            : `No se pudo enviar el correo (${e.code ?? e.responseCode ?? 'error'}).`;
        throw new EmailError(reason, e.code);
      }
    },
  };
}

/** Modo de prueba: no envía nada. Escribe el correo en el log y lo guarda en `dir` como .html. */
export function createDryRunEmailSender(
  log: { info: (obj: object, msg: string) => void },
  dir: string,
): EmailSender {
  let n = 0;
  return {
    async send({ to, subject, html, attachments }) {
      n += 1;
      const id = `dryrun-${Date.now()}-${n}`;
      // Las imágenes incrustadas (cid:) se cambian por su ruta local para poder ver el .html.
      const preview = (attachments ?? []).reduce(
        (doc, a) => doc.replaceAll(`cid:${a.cid}`, `file:///${a.path.replaceAll('\\', '/')}`),
        html,
      );
      await mkdir(dir, { recursive: true });
      const file = join(dir, `${id}.html`);
      await writeFile(file, preview, 'utf8');
      log.info({ to: maskEmail(to), subject, file }, 'Correo (simulado, no se envió)');
      return { id };
    },
  };
}

/** a***@dominio.com: para logs, sin exponer el correo completo. */
export const maskEmail = (email: string) => email.replace(/^(.).*(@.*)$/, '$1***$2');
