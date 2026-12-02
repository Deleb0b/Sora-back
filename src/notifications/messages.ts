/**
 * Textos de los mensajes de WhatsApp. Cortos, en el tono de la marca (cálido y claro) y con lo
 * que la red necesita para actuar: quién, qué dice, dónde y cómo llamarle.
 */

interface Sender {
  name: string;
  /** 10 dígitos, o null si la usuaria no lo ha puesto en su cuenta. */
  phone: string | null;
}

const TIME_ZONE = 'America/Mexico_City';

const formatPhone = (p: string) => `${p.slice(0, 3)} ${p.slice(3, 6)} ${p.slice(6)}`;

const formatTime = (iso: string) =>
  new Intl.DateTimeFormat('es-MX', { timeZone: TIME_ZONE, hour: 'numeric', minute: '2-digit', day: 'numeric', month: 'short' }).format(
    new Date(iso),
  );

const who = ({ name, phone }: Sender) => (phone ? `${name} (${formatPhone(phone)})` : name);

export function alertMessage(input: {
  sender: Sender;
  message: string;
  location: { lat: number; lng: number } | null;
  createdAt: string;
}): string {
  const { sender, message, location, createdAt } = input;
  return [
    `🆘 *Alerta de Sora*`,
    `${who(sender)} necesita ayuda.`,
    ``,
    `“${message}”`,
    ``,
    location
      ? `📍 Ubicación: https://www.google.com/maps?q=${location.lat},${location.lng}`
      : `No compartió su ubicación.`,
    // WhatsApp convierte el número en un enlace para llamar.
    sender.phone ? `📞 Llámale: +52 ${formatPhone(sender.phone)}` : null,
    // Sin punto final: la hora ya termina en «p.m.».
    `Enviada: ${formatTime(createdAt)}`,
    ``,
    `Si no logras contactarle y crees que está en peligro, llama al 911.`,
  ]
    .filter((line) => line !== null)
    .join('\n');
}

export function safeMessage(input: { sender: Sender; resolvedAt: string }): string {
  return [`💚 *Sora*`, `${who(input.sender)} ya está a salvo (${formatTime(input.resolvedAt)}).`, `Gracias por estar ahí.`].join('\n');
}
