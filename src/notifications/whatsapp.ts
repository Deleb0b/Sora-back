/**
 * Envío de WhatsApp. La app depende solo de la interfaz `WhatsAppSender`:
 * - `createTwilioSender`: real, con la API REST de Twilio (sin SDK, solo fetch).
 * - En pruebas se usa un sender falso que guarda los mensajes en memoria.
 */

export interface SentMessage {
  /** SID del mensaje en Twilio (SM…). */
  id: string;
  /** Estado inicial que devuelve Twilio (queued, accepted…). */
  status: string;
}

export interface WhatsAppSender {
  /** `to` en formato E.164 sin prefijo, p. ej. +524431234567. */
  send(to: string, body: string): Promise<SentMessage>;
}

/** Error al enviar, con un mensaje que se puede guardar en la base y mostrar en logs. */
export class WhatsAppError extends Error {
  readonly code?: number | string;
  constructor(message: string, code?: number | string) {
    super(message);
    this.name = 'WhatsAppError';
    this.code = code;
  }
}

export interface TwilioConfig {
  accountSid: string;
  authToken: string;
  /** Número remitente con prefijo, p. ej. whatsapp:+14155238886 (el del sandbox). */
  from: string;
}

const TIMEOUT_MS = 10_000;

export function createTwilioSender({ accountSid, authToken, from }: TwilioConfig): WhatsAppSender {
  const url = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Messages.json`;
  const auth = `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString('base64')}`;
  const sender = from.startsWith('whatsapp:') ? from : `whatsapp:${from}`;

  return {
    async send(to, body) {
      let res: Response;
      try {
        res = await fetch(url, {
          method: 'POST',
          headers: { Authorization: auth, 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ From: sender, To: `whatsapp:${to}`, Body: body }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch (error) {
        throw new WhatsAppError(`No se pudo conectar con Twilio: ${(error as Error).message}`);
      }

      const data = (await res.json().catch(() => ({}))) as { sid?: string; status?: string; message?: string; code?: number };
      if (!res.ok || !data.sid) {
        // p. ej. 63015: el destinatario no se ha unido al sandbox; 21211: número inválido.
        throw new WhatsAppError(data.message ?? `Twilio respondió ${res.status}`, data.code);
      }
      return { id: data.sid, status: data.status ?? 'queued' };
    },
  };
}

/** Modo de prueba: no envía nada, escribe el mensaje en el log (sin el número completo). */
export function createDryRunSender(log: { info: (obj: object, msg: string) => void }): WhatsAppSender {
  let n = 0;
  return {
    async send(to, body) {
      n += 1;
      log.info({ to: `${to.slice(0, 5)}…${to.slice(-2)}`, body }, 'WhatsApp (simulado, no se envió)');
      return { id: `DRYRUN${n}`, status: 'simulado' };
    },
  };
}

/** Teléfono de México de 10 dígitos → E.164 (+52XXXXXXXXXX). */
export const toMexicoE164 = (phone: string) => `+52${phone}`;
