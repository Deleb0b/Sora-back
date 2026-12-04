/**
 * Cliente mínimo de la Bot API de Telegram (https://core.telegram.org/bots/api), solo con fetch.
 * La app depende de la interfaz `TelegramApi`:
 * - `createTelegramApi`: real, con el token del bot (@BotFather).
 * - `createDryRunTelegramApi`: no envía nada; escribe los mensajes en el log.
 * - En pruebas se usa uno falso que guarda las llamadas en memoria.
 */

export interface TelegramApi {
  call<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T>;
}

/** Error de la Bot API. `blocked`: el contacto bloqueó al bot o borró el chat (ya no se le puede escribir). */
export class TelegramError extends Error {
  readonly code?: number;
  readonly blocked: boolean;
  constructor(message: string, code?: number) {
    super(message);
    this.name = 'TelegramError';
    this.code = code;
    // 403: «bot was blocked by the user», «user is deactivated»; 400: «chat not found».
    this.blocked = code === 403 || (code === 400 && /chat not found/i.test(message));
  }
}

const TIMEOUT_MS = 15_000;

export function createTelegramApi(token: string): TelegramApi {
  const base = `https://api.telegram.org/bot${token}`;
  return {
    async call<T>(method: string, params: Record<string, unknown> = {}, ): Promise<T> {
      // getUpdates usa long polling: su espera (timeout) se suma al límite normal.
      const wait = typeof params.timeout === 'number' ? params.timeout * 1000 : 0;
      let res: Response;
      try {
        res = await fetch(`${base}/${method}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(params),
          signal: AbortSignal.timeout(TIMEOUT_MS + wait),
        });
      } catch (error) {
        throw new TelegramError(`No se pudo conectar con Telegram: ${(error as Error).message}`);
      }
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: T; description?: string; error_code?: number };
      if (!data.ok) throw new TelegramError(data.description ?? `Telegram respondió ${res.status}`, data.error_code ?? res.status);
      return data.result as T;
    },
  };
}

/** Modo de prueba: no envía nada. Los mensajes van al log; getMe responde con un bot ficticio. */
export function createDryRunTelegramApi(
  log: { info: (obj: object, msg: string) => void },
  username = 'SoraDemoBot',
): TelegramApi {
  let n = 0;
  return {
    async call<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
      if (method === 'getMe') return { id: 0, is_bot: true, username } as T;
      if (method === 'sendMessage' || method === 'sendLocation') {
        n += 1;
        log.info({ method, chat: String(params.chat_id).slice(-4), text: params.text }, 'Telegram (simulado, no se envió)');
        return { message_id: n } as T;
      }
      return true as T;
    },
  };
}

/** Escapa texto para parse_mode HTML de Telegram (solo &, < y > son especiales). */
export const tgEscape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
