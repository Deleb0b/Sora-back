import { tgEscape } from './telegram.js';

/**
 * Textos del bot de Sora en Telegram (parse_mode HTML). Tono de la marca: cálido, cercano y claro.
 * El estado de alerta siempre lleva ícono + palabra, nunca solo un emoji. Todo lo que escribe la
 * usuaria se escapa con tgEscape.
 */

const TIME_ZONE = 'America/Mexico_City';

const formatPhone = (p: string) => `${p.slice(0, 3)} ${p.slice(3, 6)} ${p.slice(6)}`;
const formatTime = (iso: string) =>
  new Intl.DateTimeFormat('es-MX', { timeZone: TIME_ZONE, dateStyle: 'long', timeStyle: 'short' }).format(new Date(iso));
export const mapsUrl = ({ lat, lng }: { lat: number; lng: number }) => `https://www.google.com/maps?q=${lat},${lng}`;

export interface SenderInfo {
  name: string;
  phone: string | null;
}

export interface TelegramMessage {
  text: string;
  /** Botones con enlace bajo el mensaje (inline keyboard). */
  buttons?: { text: string; url: string }[];
  /** Si viene, se envía además la ubicación como pin del mapa de Telegram. */
  location?: { lat: number; lng: number } | null;
}

export function alertTelegram(input: {
  sender: SenderInfo;
  contactName: string;
  message: string;
  location: { lat: number; lng: number } | null;
  createdAt: string;
}): TelegramMessage {
  const { sender, contactName, message, location, createdAt } = input;
  const name = tgEscape(sender.name);
  const lines = [
    `⚠️ <b>ALERTA DE SORA</b>`,
    `<b>${name}</b> necesita ayuda.`,
    '',
    `Hola, ${tgEscape(contactName)}: ${name} acaba de usar el botón de emergencia y tú eres parte de su red de confianza.`,
    '',
    `«${tgEscape(message)}»`,
    '',
    `🕒 ${tgEscape(formatTime(createdAt))}`,
    location ? '📍 Compartió su ubicación (abajo).' : '📍 No compartió su ubicación.',
    sender.phone ? `📞 Su teléfono: +52 ${formatPhone(sender.phone)}` : null,
    '',
    '<b>Si no logras contactarle y crees que está en peligro, llama al 911.</b>',
  ].filter((l) => l !== null);

  return {
    text: lines.join('\n'),
    buttons: location ? [{ text: 'Ver su ubicación en el mapa', url: mapsUrl(location) }] : undefined,
    location,
  };
}

export function safeTelegram(input: { sender: SenderInfo; contactName: string; resolvedAt: string }): TelegramMessage {
  const name = tgEscape(input.sender.name);
  return {
    text: [
      `✅ <b>${name} ya está a salvo</b>`,
      '',
      `Hola, ${tgEscape(input.contactName)}: ${name} marcó en Sora que ya está a salvo (${tgEscape(formatTime(input.resolvedAt))}).`,
      'Gracias por estar al pendiente.',
    ].join('\n'),
  };
}

/* ---------- Respuestas del bot ---------- */

export const botTexts = {
  linked: (contactName: string, userName: string) =>
    [
      `💜 <b>¡Listo, ${tgEscape(contactName)}!</b>`,
      '',
      `Ahora eres parte de la red de confianza de <b>${tgEscape(userName)}</b> en Sora.`,
      `Si alguna vez activa su alerta, te llegará aquí un mensaje con su ubicación y cómo contactarle.`,
      '',
      'No tienes que hacer nada más. Si quieres dejar de recibir sus avisos, escribe /salir.',
    ].join('\n'),
  invalidLink: () =>
    [
      'Este enlace ya no es válido o ya se usó.',
      'Pide a quien te lo compartió que te envíe uno nuevo desde Sora (Mi red → Compartir enlace).',
    ].join('\n'),
  welcome: () =>
    [
      '👋 Hola, soy el bot de <b>Sora</b>.',
      '',
      'Sora envía alertas de emergencia a la red de confianza de cada usuaria.',
      'Para recibir las de alguien, abre el enlace que esa persona te compartió y pulsa «Iniciar».',
    ].join('\n'),
  stopped: (count: number) =>
    count > 0
      ? 'Listo, ya no recibirás avisos de Sora en este chat. Si cambias de opinión, pide un enlace nuevo.'
      : 'Este chat no estaba recibiendo avisos de nadie.',
  help: () =>
    [
      'Comandos:',
      '/salir: dejar de recibir avisos en este chat.',
      '',
      'Si estás en peligro, llama al 911.',
    ].join('\n'),
};
