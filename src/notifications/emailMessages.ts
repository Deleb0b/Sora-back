import type { Email } from './email.js';

/** Textos de los correos. Cada correo va en texto plano y en HTML sencillo (se ve bien en cualquier cliente). */

const escapeHtml = (value: string) =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

export function passwordResetEmail({ to, name, link, minutes }: { to: string; name: string; link: string; minutes: number }): Email {
  const subject = 'Cambia tu contraseña de Sora';
  const text = [
    `Hola, ${name}:`,
    '',
    'Pediste cambiar la contraseña de tu cuenta de Sora. Abre este enlace para elegir una nueva:',
    '',
    link,
    '',
    `El enlace sirve una sola vez y vence en ${minutes} minutos.`,
    'Si no fuiste tú, ignora este correo: tu contraseña no cambia.',
    '',
    '¿Estás en peligro ahora? Llama al 911.',
  ].join('\n');

  const safeLink = escapeHtml(link);
  const html = `<!doctype html>
<html lang="es">
  <body style="margin:0;padding:24px;background:#fff3ec;font-family:Arial,Helvetica,sans-serif;color:#3b1f4e;">
    <div style="max-width:480px;margin:0 auto;background:#ffffff;border-radius:16px;padding:24px;">
      <p style="font-size:16px;margin:0 0 16px;">Hola, ${escapeHtml(name)}:</p>
      <p style="font-size:16px;margin:0 0 24px;">Pediste cambiar la contraseña de tu cuenta de Sora. Pulsa el botón para elegir una nueva.</p>
      <p style="margin:0 0 24px;text-align:center;">
        <a href="${safeLink}" style="display:inline-block;background:#c23b47;color:#ffffff;text-decoration:none;font-weight:bold;font-size:16px;padding:14px 24px;border-radius:999px;">Cambiar mi contraseña</a>
      </p>
      <p style="font-size:14px;margin:0 0 8px;">El enlace sirve una sola vez y vence en ${minutes} minutos.</p>
      <p style="font-size:14px;margin:0 0 16px;">Si no fuiste tú, ignora este correo: tu contraseña no cambia.</p>
      <p style="font-size:13px;margin:0;color:#6b6475;word-break:break-all;">Si el botón no funciona, copia este enlace en tu navegador:<br>${safeLink}</p>
    </div>
    <p style="max-width:480px;margin:16px auto 0;font-size:13px;color:#6b6475;text-align:center;">¿Estás en peligro ahora? Llama al 911.</p>
  </body>
</html>`;
  return { to, subject, text, html };
}
