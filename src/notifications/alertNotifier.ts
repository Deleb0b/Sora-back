import { and, eq } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import type { Db } from '../db/client.js';
import { alertDeliveries, DELIVERY_CHANNELS, DELIVERY_KINDS, type DeliveryRow } from '../db/schema.js';
import { EmailError, maskEmail, type EmailMessage, type EmailSender } from './email.js';
import { toMexicoE164, WhatsAppError, type WhatsAppSender } from './whatsapp.js';

export type DeliveryChannel = (typeof DELIVERY_CHANNELS)[number];
type DeliveryKind = (typeof DELIVERY_KINDS)[number];

export interface Senders {
  email: EmailSender | null;
  /** «En proceso»: solo se activa con WHATSAPP_ENABLED=true. */
  whatsapp: WhatsAppSender | null;
}

/** Contenido de un aviso para un contacto concreto, por canal. */
export interface DeliveryContent {
  email?: Omit<EmailMessage, 'to'>;
  whatsapp?: string;
}

/**
 * Envía en segundo plano los avisos pendientes de una alerta.
 *
 * La ruta crea una fila `pendiente` en `alert_deliveries` por contacto y canal, y responde de
 * inmediato: el botón SOS no espera al servidor de correo. Después `notify()` envía todos en
 * paralelo y marca cada uno como `enviado` o `fallido`. Un fallo con un contacto no afecta a los demás.
 *
 * `drain()` espera a que terminen los envíos en curso (al cerrar el servidor y en las pruebas).
 */
export class AlertNotifier {
  private readonly inFlight = new Set<Promise<void>>();

  constructor(
    private readonly db: Db,
    private readonly senders: Senders,
    private readonly log: FastifyBaseLogger,
  ) {}

  /** Canales con un remitente configurado. Vacío = las alertas solo se registran. */
  get channels(): DeliveryChannel[] {
    return DELIVERY_CHANNELS.filter((c) => this.senders[c] !== null);
  }

  get enabled() {
    return this.channels.length > 0;
  }

  /** `build` arma el contenido de cada aviso (p. ej. con el nombre del contacto en el saludo). */
  notify(alertId: string, kind: DeliveryKind, build: (delivery: DeliveryRow) => DeliveryContent): void {
    if (!this.enabled) return;
    const job = this.sendPending(alertId, kind, build)
      .catch((error) => this.log.error({ err: error, alertId }, 'error al enviar los avisos de la alerta'))
      .finally(() => this.inFlight.delete(job));
    this.inFlight.add(job);
  }

  /**
   * Envía un correo suelto y ESPERA el resultado (con límite de tiempo). Para avisos que no son de
   * una alerta, como la invitación a un contacto: la ruta necesita saber si llegó para responder.
   * Nunca lanza: devuelve el error para que la ruta decida.
   */
  async sendEmailNow(
    message: EmailMessage,
    timeoutMs = 15_000,
  ): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
    if (!this.senders.email) return { ok: false, error: 'El correo no está configurado.' };
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new EmailError('El servidor de correo tardó demasiado en responder.')), timeoutMs);
    });
    try {
      const { id } = await Promise.race([this.senders.email.send(message), timeout]);
      return { ok: true, id };
    } catch (error) {
      const reason = error instanceof EmailError ? error.message : 'Error inesperado al enviar.';
      this.log.warn({ to: maskEmail(message.to) }, `Correo fallido: ${reason}`);
      if (!(error instanceof EmailError)) this.log.error({ err: error }, 'error inesperado al enviar un correo');
      return { ok: false, error: reason };
    } finally {
      clearTimeout(timer);
    }
  }

  async drain(): Promise<void> {
    while (this.inFlight.size > 0) await Promise.allSettled(this.inFlight);
  }

  private async sendPending(alertId: string, kind: DeliveryKind, build: (delivery: DeliveryRow) => DeliveryContent) {
    const pending = this.db
      .select()
      .from(alertDeliveries)
      .where(and(eq(alertDeliveries.alertId, alertId), eq(alertDeliveries.kind, kind), eq(alertDeliveries.status, 'pendiente')))
      .all();

    await Promise.all(pending.map((delivery) => this.deliver(delivery, build(delivery))));
  }

  private async deliver(delivery: DeliveryRow, content: DeliveryContent) {
    const now = () => new Date().toISOString();
    try {
      const providerId = await this.sendOne(delivery, content);
      this.db
        .update(alertDeliveries)
        .set({ status: 'enviado', providerId, error: null, updatedAt: now() })
        .where(eq(alertDeliveries.id, delivery.id))
        .run();
    } catch (error) {
      const known = error instanceof EmailError || error instanceof WhatsAppError;
      const message = known ? error.message : 'Error inesperado al enviar.';
      // Sin la dirección completa en los logs: es un dato personal.
      const to = delivery.channel === 'email' ? maskEmail(delivery.address) : `…${delivery.address.slice(-4)}`;
      this.log.warn({ alertId: delivery.alertId, channel: delivery.channel, to }, `Aviso fallido: ${message}`);
      if (!known) this.log.error({ err: error }, 'error inesperado al enviar un aviso');
      this.db
        .update(alertDeliveries)
        .set({ status: 'fallido', error: message, updatedAt: now() })
        .where(eq(alertDeliveries.id, delivery.id))
        .run();
    }
  }

  private async sendOne(delivery: DeliveryRow, content: DeliveryContent): Promise<string> {
    if (delivery.channel === 'email') {
      if (!this.senders.email || !content.email) throw new EmailError('El correo no está configurado.');
      return (await this.senders.email.send({ ...content.email, to: delivery.address })).id;
    }
    if (!this.senders.whatsapp || !content.whatsapp) throw new WhatsAppError('WhatsApp no está configurado.');
    return (await this.senders.whatsapp.send(toMexicoE164(delivery.address), content.whatsapp)).id;
  }
}
