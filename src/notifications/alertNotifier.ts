import { and, eq } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import type { Db } from '../db/client.js';
import { alertDeliveries, DELIVERY_CHANNELS, DELIVERY_KINDS, type DeliveryRow } from '../db/schema.js';
import { TelegramError } from './telegram.js';
import type { TelegramBot } from './telegramBot.js';
import type { TelegramMessage } from './telegramMessages.js';
import { toMexicoE164, WhatsAppError, type WhatsAppSender } from './whatsapp.js';

export type DeliveryChannel = (typeof DELIVERY_CHANNELS)[number];
type DeliveryKind = (typeof DELIVERY_KINDS)[number];

export interface Senders {
  telegram: TelegramBot | null;
  /** «En proceso»: solo se activa con WHATSAPP_ENABLED=true. */
  whatsapp: WhatsAppSender | null;
}

/** Contenido de un aviso para un contacto concreto, por canal. */
export interface DeliveryContent {
  telegram?: TelegramMessage;
  whatsapp?: string;
}

/**
 * Envía en segundo plano los avisos pendientes de una alerta.
 *
 * La ruta crea una fila `pendiente` en `alert_deliveries` por contacto y canal, y responde de
 * inmediato: el botón SOS no espera a Telegram. Después `notify()` envía todos en paralelo y marca
 * cada uno como `enviado` o `fallido`. Un fallo con un contacto no afecta a los demás.
 *
 * Si Telegram dice que el contacto bloqueó al bot, se desvincula (y recibe un enlace nuevo) para
 * que la app se lo muestre a la usuaria.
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
      const known = error instanceof TelegramError || error instanceof WhatsAppError;
      let message = known ? error.message : 'Error inesperado al enviar.';
      if (error instanceof TelegramError && error.blocked && this.senders.telegram) {
        this.senders.telegram.unlinkByChat(delivery.address);
        message = 'El contacto bloqueó al bot o borró el chat: hay que volver a vincularlo.';
      }
      // Sin el chat ni el teléfono completos en los logs: son datos personales.
      this.log.warn({ alertId: delivery.alertId, channel: delivery.channel, to: `…${delivery.address.slice(-4)}` }, `Aviso fallido: ${message}`);
      if (!known) this.log.error({ err: error }, 'error inesperado al enviar un aviso');
      this.db
        .update(alertDeliveries)
        .set({ status: 'fallido', error: message, updatedAt: now() })
        .where(eq(alertDeliveries.id, delivery.id))
        .run();
    }
  }

  private async sendOne(delivery: DeliveryRow, content: DeliveryContent): Promise<string> {
    if (delivery.channel === 'telegram') {
      if (!this.senders.telegram || !content.telegram) throw new TelegramError('Telegram no está configurado.');
      return this.senders.telegram.send(delivery.address, content.telegram);
    }
    if (!this.senders.whatsapp || !content.whatsapp) throw new WhatsAppError('WhatsApp no está configurado.');
    return (await this.senders.whatsapp.send(toMexicoE164(delivery.address), content.whatsapp)).id;
  }
}
