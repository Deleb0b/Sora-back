import { fileURLToPath } from 'node:url';
import type { EmailAttachment } from './email.js';

/**
 * Correos de Sora, según el Manual de Identidad Visual:
 * - Combinación Cálida: fondo Durazno Calma, texto Ciruela Noche, tarjeta blanca de esquinas redondas.
 * - Alerta: franja Coral Sora con ícono + palabra (el color nunca es la única señal). «A salvo»: Verde Refugio.
 * - Una sola acción coral por pieza (Coral Texto #C23B47, como los botones principales de la app: 5.2:1
 *   con blanco); la acción secundaria en Violeta Voz (5.0:1). Blanco sobre Coral Sora solo en el título
 *   grande y en negrita (≥ 18 px bold, 3.7:1).
 * - Nunito (títulos) y Nunito Sans (texto) si el lector las tiene; si no, la fuente del sistema, como pide
 *   el manual para el correo. No se cargan fuentes externas: los filtros de spam lo penalizan.
 *   Tres tamaños: 24 / 16 / 13 px.
 *
 * Para no parecer spam ni fraude:
 * - Sin Reply-To distinto del remitente (señal típica de phishing). El correo de la usuaria va en el cuerpo
 *   como enlace para escribirle.
 * - Asunto descriptivo («activó una alerta en Sora»), no el típico «X necesita ayuda» de las estafas.
 * - Siempre con versión de texto plano.
 * - Símbolo de Sora en la esquina superior izquierda (variante C: el nombre «Sora» aparece en el título
 *   y como remitente). Gmail no muestra SVG: va como PNG incrustado (cid). Si el equipo tiene el PNG
 *   del logotipo horizontal, puede reemplazar assets/sora-simbolo.png.
 *
 * Todo el contenido que escribe la usuaria se escapa (esc) antes de entrar al HTML.
 */

const C = {
  coral: '#E4555D',
  coralTexto: '#C23B47',
  ciruela: '#3B1F4E',
  malva: '#8E5FA8',
  violeta: '#A23FD7',
  durazno: '#FFF3EC',
  lavanda: '#EDE4F7',
  grisHumo: '#6B6475',
  verde: '#23785E',
  blanco: '#FFFFFF',
} as const;

const SYSTEM = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const FONT_TITLE = `Nunito, ${SYSTEM}`;
const FONT_TEXT = `'Nunito Sans', ${SYSTEM}`;
const TIME_ZONE = 'America/Mexico_City';

const LOGO_CID = 'sora-simbolo';
export const LOGO_ATTACHMENT: EmailAttachment = {
  filename: 'sora.png',
  path: fileURLToPath(new URL('../../assets/sora-simbolo.png', import.meta.url)),
  cid: LOGO_CID,
};

/** Escapa texto para HTML. */
export const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const formatPhone = (p: string) => `${p.slice(0, 3)} ${p.slice(3, 6)} ${p.slice(6)}`;
const formatTime = (iso: string) =>
  new Intl.DateTimeFormat('es-MX', { timeZone: TIME_ZONE, dateStyle: 'long', timeStyle: 'short' }).format(new Date(iso));
const mapsUrl = ({ lat, lng }: { lat: number; lng: number }) => `https://www.google.com/maps?q=${lat},${lng}`;

export interface EmailSenderInfo {
  name: string;
  /** Correo de la usuaria: va en Reply-To. */
  email: string;
  phone: string | null;
}

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

/* ---------- Piezas ---------- */

function button(label: string, href: string, background: string) {
  return `<a href="${esc(href)}" style="display:inline-block;background:${background};color:${C.blanco};font-family:${FONT_TEXT};font-size:16px;line-height:24px;font-weight:700;text-decoration:none;padding:12px 24px;border-radius:999px;margin:0 8px 8px 0;">${esc(label)}</a>`;
}

function paragraph(html: string, extra = '') {
  return `<p style="margin:0 0 16px;font-family:${FONT_TEXT};font-size:16px;line-height:24px;color:${C.ciruela};${extra}">${html}</p>`;
}

function layout({
  preheader,
  bannerColor,
  titleColor = C.blanco,
  title,
  body,
  footer,
}: {
  preheader: string;
  bannerColor: string;
  titleColor?: string;
  title: string;
  body: string;
  footer: string;
}) {
  return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<title>${esc(title)}</title>
</head>
<body style="margin:0;padding:0;background:${C.durazno};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${esc(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.durazno};">
  <tr><td align="center" style="padding:24px 16px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;">
      <tr><td style="padding:0 0 16px;">
        <img src="cid:${LOGO_CID}" width="40" height="40" alt="Sora" style="display:block;border:0;border-radius:10px;">
      </td></tr>
      <tr><td style="background:${C.blanco};border-radius:16px;overflow:hidden;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
          <tr><td style="background:${bannerColor};padding:24px;border-radius:16px 16px 0 0;">
            <h1 style="margin:0;font-family:${FONT_TITLE};font-size:24px;line-height:30px;font-weight:800;color:${titleColor};">${title}</h1>
          </td></tr>
          <tr><td style="padding:24px 24px 8px;">${body}</td></tr>
        </table>
      </td></tr>
      <tr><td style="padding:16px 8px 0;">
        <p style="margin:0;font-family:${FONT_TEXT};font-size:13px;line-height:18px;color:${C.grisHumo};">${footer}</p>
      </td></tr>
    </table>
  </td></tr>
</table>
</body>
</html>`;
}

function mailto(email: string) {
  return `<a href="mailto:${esc(email)}" style="color:${C.coralTexto};">${esc(email)}</a>`;
}

/** Pie: por qué recibe el correo y cómo escribirle a la usuaria (no se responde a Sora). */
const footer = (sender: EmailSenderInfo) =>
  `Recibes este correo porque ${esc(sender.name)} te agregó a su red de confianza en Sora. Este correo lo envía Sora: ` +
  `para escribirle a ${esc(sender.name)}, usa ${mailto(sender.email)}.`;

/* ---------- Correo de alerta ---------- */

export function alertEmail(input: {
  sender: EmailSenderInfo;
  contactName: string;
  message: string;
  location: { lat: number; lng: number } | null;
  createdAt: string;
}): RenderedEmail {
  const { sender, contactName, message, location, createdAt } = input;
  const name = esc(sender.name);
  const when = formatTime(createdAt);
  const tel = sender.phone ? `tel:+52${sender.phone}` : null;

  // Una sola acción coral: ver la ubicación; si no la compartió, llamarle.
  const actions = [
    location ? button('Ver su ubicación en el mapa', mapsUrl(location), C.coralTexto) : '',
    tel ? button(`Llamar a ${sender.name}`, tel, location ? C.violeta : C.coralTexto) : '',
  ].join('');

  const body = [
    paragraph(`Hola, ${esc(contactName)}:`),
    paragraph(`<strong>${name}</strong> acaba de usar el botón de emergencia de Sora y tú eres parte de su red de confianza.`),
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 16px;"><tr>
      <td style="background:${C.lavanda};border-left:4px solid ${C.malva};border-radius:8px;padding:16px;font-family:${FONT_TEXT};font-size:16px;line-height:24px;color:${C.ciruela};">“${esc(message)}”</td>
    </tr></table>`,
    paragraph(
      `<strong>Hora:</strong> ${esc(when)}<br>` +
        (location ? '<strong>Ubicación:</strong> compartida (abre el mapa).' : '<strong>Ubicación:</strong> no la compartió.') +
        (sender.phone ? `<br><strong>Su teléfono:</strong> +52 ${esc(formatPhone(sender.phone))}` : '') +
        `<br><strong>Su correo:</strong> ${mailto(sender.email)}`,
    ),
    actions ? `<div style="margin:0 0 8px;">${actions}</div>` : '',
    paragraph(
      `<strong>Si no logras contactarle y crees que está en peligro, llama al <a href="tel:911" style="color:${C.coralTexto};">911</a>.</strong>`,
    ),
  ].join('\n');

  const html = layout({
    preheader: `${sender.name} necesita ayuda. Abre este correo para ver su mensaje${location ? ' y su ubicación' : ''}.`,
    bannerColor: C.coral,
    // ⚠ + la palabra «necesita ayuda»: el estado no depende solo del color.
    title: `⚠ ${name} necesita ayuda`,
    body,
    footer: footer(sender),
  });

  const text = [
    `ALERTA DE SORA: ${sender.name} necesita ayuda.`,
    '',
    `Hola, ${contactName}: ${sender.name} acaba de usar el botón de emergencia de Sora y tú eres parte de su red de confianza.`,
    '',
    `“${message}”`,
    '',
    `Hora: ${when}`,
    location ? `Ubicación: ${mapsUrl(location)}` : 'Ubicación: no la compartió.',
    sender.phone ? `Su teléfono: +52 ${formatPhone(sender.phone)}` : null,
    `Su correo: ${sender.email}`,
    '',
    'Si no logras contactarle y crees que está en peligro, llama al 911.',
  ]
    .filter((l) => l !== null)
    .join('\n');

  return { subject: `${sender.name} activó una alerta en Sora`, text, html };
}

/* ---------- Correo de «Estoy a salvo» ---------- */

export function safeEmail(input: { sender: EmailSenderInfo; contactName: string; resolvedAt: string }): RenderedEmail {
  const { sender, contactName, resolvedAt } = input;
  const name = esc(sender.name);
  const when = formatTime(resolvedAt);

  const body = [
    paragraph(`Hola, ${esc(contactName)}:`),
    paragraph(`<strong>${name}</strong> marcó en Sora que ya está a salvo (${esc(when)}).`),
    paragraph('Gracias por estar al pendiente. Si quieres, escríbele o llámale para saber cómo está.'),
  ].join('\n');

  const html = layout({
    preheader: `${sender.name} ya está a salvo.`,
    // Verde Refugio (paleta funcional): «a salvo». Con ícono + palabra.
    bannerColor: C.verde,
    title: `✓ ${name} ya está a salvo`,
    body,
    footer: footer(sender),
  });

  const text = [
    `SORA: ${sender.name} ya está a salvo.`,
    '',
    `Hola, ${contactName}: ${sender.name} marcó en Sora que ya está a salvo (${when}).`,
    'Gracias por estar al pendiente.',
    '',
    `Para escribirle: ${sender.email}`,
  ].join('\n');

  return { subject: `${sender.name} ya está a salvo`, text, html };
}

/* ---------- Invitación a la red ---------- */

/**
 * «X te agregó a su red de confianza». Combinación Comunidad del manual (fondo Lavanda, texto Ciruela,
 * acción Malva): contenido informativo sin urgencia. Sirve para que el contacto conozca a Sora ANTES
 * de una emergencia y, si el correo cayó en spam, lo marque como «No es spam» con calma.
 */
export function invitationEmail(input: {
  sender: EmailSenderInfo;
  contactName: string;
  /** Dirección desde la que salen los avisos (para que la agregue a sus contactos). */
  fromAddress: string | null;
}): RenderedEmail {
  const { sender, contactName, fromAddress } = input;
  const name = esc(sender.name);
  const from = fromAddress ? `<strong>${esc(fromAddress)}</strong>` : 'esta dirección';

  const steps = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 16px;"><tr>
      <td style="background:${C.lavanda};border-left:4px solid ${C.malva};border-radius:8px;padding:16px;font-family:${FONT_TEXT};font-size:16px;line-height:24px;color:${C.ciruela};">
        <strong>Para que sus avisos no se pierdan:</strong><br>
        1. Si este correo llegó a <em>Spam</em>, márcalo como «No es spam».<br>
        2. Agrega ${from} a tus contactos.
      </td>
    </tr></table>`;

  const body = [
    paragraph(`Hola, ${esc(contactName)}:`),
    paragraph(
      `<strong>${name}</strong> usa Sora, una app que con un solo gesto envía una alerta con su ubicación a las personas en quienes confía. ` +
        'Te eligió como parte de su red de confianza.',
    ),
    paragraph(
      'Si alguna vez activa su alerta, te llegará un correo desde esta misma dirección con su mensaje, su ubicación y cómo contactarle. ' +
        'No tienes que instalar nada ni crear una cuenta.',
    ),
    steps,
    `<div style="margin:0 0 16px;">${button(`Escribirle a ${sender.name}`, `mailto:${sender.email}`, C.malva)}</div>`,
  ].join('\n');

  const html = layout({
    preheader: `${sender.name} te eligió como parte de su red de confianza en Sora.`,
    bannerColor: C.lavanda,
    titleColor: C.ciruela,
    title: `${name} te agregó a su red de confianza`,
    body,
    footer:
      `Recibes este correo porque ${name} te agregó como contacto de emergencia en Sora. ` +
      `Si no conoces a ${name} o no quieres recibir sus avisos, escríbele a ${mailto(sender.email)} para que te quite de su red.`,
  });

  const text = [
    `${sender.name} te agregó a su red de confianza en Sora.`,
    '',
    `Hola, ${contactName}: ${sender.name} usa Sora, una app que con un solo gesto envía una alerta con su ubicación a las personas en quienes confía. Te eligió como parte de su red de confianza.`,
    '',
    'Si alguna vez activa su alerta, te llegará un correo desde esta misma dirección con su mensaje, su ubicación y cómo contactarle. No tienes que instalar nada ni crear una cuenta.',
    '',
    'Para que sus avisos no se pierdan:',
    '1. Si este correo llegó a Spam, márcalo como «No es spam».',
    `2. Agrega ${fromAddress ?? 'esta dirección'} a tus contactos.`,
    '',
    `Para escribirle: ${sender.email}`,
  ].join('\n');

  return { subject: `${sender.name} te agregó a su red de confianza en Sora`, text, html };
}
