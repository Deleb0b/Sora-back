import { createHash, randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import type { Db } from '../db/client.js';
import { contacts, users } from '../db/schema.js';
import { TelegramError, type TelegramApi } from './telegram.js';
import { botTexts, type TelegramMessage } from './telegramMessages.js';

/**
 * Bot de Sora en Telegram.
 *
 * Vincular un contacto:
 *   1. Al crear el contacto se genera un token (`telegramLinkToken`) y la app muestra
 *      t.me/<bot>?start=<token> para que la usuaria se lo comparta.
 *   2. El contacto lo abre y pulsa «Iniciar»: Telegram nos manda «/start <token>».
 *   3. Guardamos su chat, borramos el token (el enlace sirve una vez) y le confirmamos.
 *   /salir (o /stop) desvincula ese chat de todas las redes.
 *
 * Recibir mensajes: por webhook en producción (Render da la URL pública) o por long polling en
 * desarrollo (sin URL pública). Ver `start()`.
 */

/** Token del enlace: 128 bits, solo caracteres permitidos por Telegram en ?start= (A-Z a-z 0-9 _ -). */
export const newLinkToken = () => randomBytes(16).toString('base64url');

/** Secreto del webhook derivado del token del bot: Telegram lo manda en cada petición. */
export const webhookSecret = (botToken: string) => createHash('sha256').update(`sora-webhook:${botToken}`).digest('hex').slice(0, 64);

interface Update {
  update_id: number;
  message?: { chat: { id: number; type: string }; text?: string };
}

export class TelegramBot {
  username: string | null = null;
  private polling = false;

  constructor(
    private readonly db: Db,
    private readonly api: TelegramApi,
    private readonly log: FastifyBaseLogger,
  ) {}

  /** Enlace para vincular a un contacto, o null si aún no sabemos el usuario del bot. */
  linkFor(token: string): string | null {
    return this.username ? `https://t.me/${this.username}?start=${token}` : null;
  }

  /** Pregunta a Telegram el @usuario del bot (para los enlaces t.me). Nunca lanza. */
  async init() {
    try {
      const me = await this.api.call<{ username: string }>('getMe');
      this.username = me.username;
    } catch (error) {
      this.log.error({ err: error }, 'Telegram: no se pudo conectar con el bot (revisa TELEGRAM_BOT_TOKEN)');
    }
  }

  /**
   * Empieza a recibir mensajes (lo llama server.ts, no las pruebas).
   * - publicUrl: registra el webhook (producción).
   * - sin publicUrl: borra cualquier webhook y usa long polling (desarrollo).
   * Nunca lanza: si Telegram falla, la API sigue funcionando y se registra el error.
   */
  async listen({ publicUrl, secret }: { publicUrl: string | null; secret: string }) {
    if (!this.username) return;
    try {
      await this.api.call('setMyCommands', { commands: [{ command: 'salir', description: 'Dejar de recibir avisos de Sora' }] });
      if (publicUrl) {
        await this.api.call('setWebhook', {
          url: `${publicUrl.replace(/\/$/, '')}/telegram/webhook`,
          secret_token: secret,
          allowed_updates: ['message'],
        });
        this.log.info({ bot: this.username }, 'Telegram: webhook registrado');
      } else {
        await this.api.call('deleteWebhook', { drop_pending_updates: false });
        this.log.info({ bot: this.username }, 'Telegram: recibiendo mensajes por long polling (desarrollo)');
        void this.poll();
      }
    } catch (error) {
      this.log.error({ err: error }, 'Telegram: no se pudo iniciar el bot (revisa TELEGRAM_BOT_TOKEN)');
    }
  }

  stop() {
    this.polling = false;
  }

  /** Long polling: pide mensajes nuevos en bucle mientras el servidor esté encendido. */
  private async poll() {
    this.polling = true;
    let offset = 0;
    while (this.polling) {
      try {
        const updates = await this.api.call<Update[]>('getUpdates', { offset, timeout: 25, allowed_updates: ['message'] });
        for (const update of updates) {
          offset = update.update_id + 1;
          await this.handleUpdate(update);
        }
      } catch (error) {
        if (!this.polling) return;
        this.log.warn({ err: error }, 'Telegram: error al recibir mensajes; reintento en 5 s');
        await new Promise((r) => setTimeout(r, 5000));
      }
    }
  }

  /** Procesa un mensaje recibido (desde el webhook o el polling). Nunca lanza. */
  async handleUpdate(update: Update): Promise<void> {
    const message = update.message;
    if (!message?.text || message.chat.type !== 'private') return;
    const chatId = String(message.chat.id);
    const [command = '', arg] = message.text.trim().split(/\s+/, 2);
    const cmd = command.toLowerCase().replace(/@.*$/, '');

    try {
      if (cmd === '/start' && arg) await this.link(chatId, arg);
      else if (cmd === '/start') await this.reply(chatId, botTexts.welcome());
      else if (cmd === '/salir' || cmd === '/stop') await this.unlinkChat(chatId);
      else await this.reply(chatId, botTexts.help());
    } catch (error) {
      this.log.error({ err: error }, 'Telegram: error al procesar un mensaje');
    }
  }

  private async link(chatId: string, token: string) {
    // Se toma el token y se vincula en un solo UPDATE: si el mismo enlace llega dos veces a la vez,
    // solo una lo usa (el enlace sirve una vez).
    const [contact] = await this.db
      .update(contacts)
      .set({ telegramChatId: chatId, telegramLinkedAt: new Date().toISOString(), telegramLinkToken: null })
      .where(eq(contacts.telegramLinkToken, token))
      .returning();
    if (!contact) return this.reply(chatId, botTexts.invalidLink());

    const [owner] = await this.db.select({ name: users.name }).from(users).where(eq(users.id, contact.userId)).limit(1);
    await this.reply(chatId, botTexts.linked(contact.name, owner?.name ?? 'una usuaria de Sora'));
  }

  private async unlinkChat(chatId: string) {
    const unlinked = await this.unlinkByChat(chatId);
    await this.reply(chatId, botTexts.stopped(unlinked));
  }

  /**
   * Desvincula el chat de todas las redes y les da un enlace nuevo, para poder volver a vincularse.
   * Se usa con /salir y cuando Telegram dice que el contacto bloqueó al bot.
   */
  async unlinkByChat(chatId: string): Promise<number> {
    const linked = await this.db.select({ id: contacts.id }).from(contacts).where(eq(contacts.telegramChatId, chatId));
    for (const { id } of linked) {
      await this.db
        .update(contacts)
        .set({ telegramChatId: null, telegramLinkedAt: null, telegramLinkToken: newLinkToken() })
        .where(eq(contacts.id, id));
    }
    return linked.length;
  }

  /** Envía un mensaje (y la ubicación, si la hay). Devuelve el id del mensaje. Lanza TelegramError. */
  async send(chatId: string, message: TelegramMessage): Promise<string> {
    const sent = await this.api.call<{ message_id: number }>('sendMessage', {
      chat_id: chatId,
      text: message.text,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      ...(message.buttons?.length && {
        reply_markup: { inline_keyboard: message.buttons.map((b) => [{ text: b.text, url: b.url }]) },
      }),
    });
    if (message.location) {
      await this.api.call('sendLocation', { chat_id: chatId, latitude: message.location.lat, longitude: message.location.lng });
    }
    return String(sent.message_id);
  }

  private async reply(chatId: string, text: string) {
    try {
      await this.api.call('sendMessage', { chat_id: chatId, text, parse_mode: 'HTML' });
    } catch (error) {
      if (!(error instanceof TelegramError)) throw error;
      this.log.warn({ code: error.code }, `Telegram: no se pudo responder (${error.message})`);
    }
  }
}
