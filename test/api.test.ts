import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { createDb, runMigrations, type Db } from '../src/db/client.js';
import { DEMO_PASSWORD, DEMO_USERS, seed } from '../src/db/seed.js';
import { alertPageSchema, alertSchema } from '../src/schemas/alert.schema.js';
import { authResponseSchema, updateAccountInputSchema } from '../src/schemas/auth.schema.js';
import { contactInputSchema, contactListSchema, contactSchema } from '../src/schemas/contact.schema.js';
import { settingsSchema } from '../src/schemas/settings.schema.js';
import { sql } from 'drizzle-orm';
import { EmailError, type EmailMessage, type EmailSender } from '../src/notifications/email.js';

/**
 * Pruebas de la API contra una base SQLite en memoria con los datos de demostración.
 * Las respuestas se validan con los mismos esquemas que usa el front.
 * Salvo en las pruebas de cuentas, las peticiones van con la sesión de demo@sora.app.
 */

let db: Db;
let app: FastifyInstance;
let token: string;

/** Correo falso: guarda los mensajes y puede fallar para direcciones concretas. Nunca envía nada. */
function fakeEmail() {
  const sent: EmailMessage[] = [];
  const failFor = new Set<string>();
  const sender: EmailSender = {
    async send(message) {
      if (failFor.has(message.to)) throw new EmailError('Buzón inexistente.', 'EENVELOPE');
      sent.push(message);
      return { id: `<${sent.length}@test>` };
    },
  };
  return { sender, sent, failFor };
}

let mail: ReturnType<typeof fakeEmail>;

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

const callAs = (sessionToken: string | null, method: Method, url: string, payload?: object) =>
  app.inject({
    method,
    url,
    payload,
    headers: sessionToken ? { authorization: `Bearer ${sessionToken}` } : {},
  });

const call = (method: Method, url: string, payload?: object) => callAs(token, method, url, payload);

async function login(email: string, password = DEMO_PASSWORD) {
  const res = await callAs(null, 'POST', '/auth/login', { email, password });
  assert.equal(res.statusCode, 200, res.body);
  return authResponseSchema.parse(res.json()).token;
}

beforeEach(async () => {
  db = createDb(':memory:');
  runMigrations(db);
  await seed(db);
  mail = fakeEmail();
  // WhatsApp desactivado («en proceso»), como en el servidor por defecto.
  app = await buildApp({ db, email: mail.sender, whatsapp: null });
  token = await login(DEMO_USERS.demo.email);
});

afterEach(async () => {
  await app.close();
  db.close();
});

describe('cuentas y sesión', () => {
  it('crea una cuenta, devuelve token y la cuenta empieza vacía con ajustes por defecto', async () => {
    const res = await callAs(null, 'POST', '/auth/register', {
      name: 'Luz',
      email: '  Luz@Correo.com ',
      password: 'una-contraseña-larga',
    });
    assert.equal(res.statusCode, 201);
    const { user, token: newToken } = authResponseSchema.parse(res.json());
    assert.equal(user.email, 'luz@correo.com');
    assert.equal('passwordHash' in user, false);

    assert.deepEqual((await callAs(newToken, 'GET', '/contacts')).json(), []);
    assert.equal(alertPageSchema.parse((await callAs(newToken, 'GET', '/alerts')).json()).total, 0);
    settingsSchema.parse((await callAs(newToken, 'GET', '/settings')).json());
    assert.equal((await callAs(newToken, 'GET', '/auth/me')).json().email, 'luz@correo.com');
  });

  it('no permite dos cuentas con el mismo correo', async () => {
    const res = await callAs(null, 'POST', '/auth/register', { name: 'Otra', email: 'DEMO@sora.app', password: '12345678' });
    assert.equal(res.statusCode, 409);
    assert.ok(res.json().fieldErrors.email);
  });

  it('valida los datos de registro', async () => {
    const res = await callAs(null, 'POST', '/auth/register', { name: 'A', email: 'no-es-correo', password: 'corta' });
    assert.equal(res.statusCode, 400);
    assert.deepEqual(Object.keys(res.json().fieldErrors).sort(), ['email', 'name', 'password']);
  });

  it('rechaza contraseña incorrecta y correo inexistente con el mismo mensaje', async () => {
    const wrong = await callAs(null, 'POST', '/auth/login', { email: DEMO_USERS.demo.email, password: 'otra-cosa' });
    const unknown = await callAs(null, 'POST', '/auth/login', { email: 'nadie@sora.app', password: 'otra-cosa' });
    assert.equal(wrong.statusCode, 401);
    assert.equal(unknown.statusCode, 401);
    assert.equal(wrong.json().message, unknown.json().message);
  });

  it('sin sesión o con token inválido responde 401', async () => {
    for (const t of [null, 'token-falso']) {
      for (const url of ['/contacts', '/alerts', '/settings', '/auth/me']) {
        const res = await callAs(t, 'GET', url);
        assert.equal(res.statusCode, 401, `${url} con ${t}`);
        assert.equal(typeof res.json().message, 'string');
      }
    }
  });

  it('cerrar sesión invalida el token', async () => {
    assert.equal((await call('POST', '/auth/logout')).statusCode, 204);
    assert.equal((await call('GET', '/contacts')).statusCode, 401);
  });

  it('limita los intentos de entrar', async () => {
    const limitedApp = await buildApp({ db, authRateLimitMax: 2 });
    const attempt = () =>
      limitedApp.inject({ method: 'POST', url: '/auth/login', payload: { email: 'x@sora.app', password: 'x' } });
    await attempt();
    await attempt();
    const res = await attempt();
    assert.equal(res.statusCode, 429);
    assert.match(res.json().message, /Demasiados intentos/);
    await limitedApp.close();
  });
});

describe('editar la cuenta', () => {
  it('cambia el nombre sin pedir contraseña', async () => {
    const res = await call('PATCH', '/auth/me', { name: 'Demo Nueva', email: DEMO_USERS.demo.email });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().name, 'Demo Nueva');
    assert.equal((await call('GET', '/auth/me')).json().name, 'Demo Nueva');
  });

  it('cambiar el correo exige la contraseña actual correcta (400, nunca 401)', async () => {
    const sinPass = await call('PATCH', '/auth/me', { name: 'Demo Sora', email: 'nuevo@sora.app' });
    assert.equal(sinPass.statusCode, 400);
    assert.ok(sinPass.json().fieldErrors.currentPassword);

    const malPass = await call('PATCH', '/auth/me', { name: 'Demo Sora', email: 'nuevo@sora.app', currentPassword: 'no-es' });
    assert.equal(malPass.statusCode, 400);
    assert.equal(malPass.json().fieldErrors.currentPassword, 'La contraseña no es correcta.');
    // La sesión sigue viva.
    assert.equal((await call('GET', '/auth/me')).statusCode, 200);
  });

  it('cambia el correo y se puede entrar con el nuevo', async () => {
    const res = await call('PATCH', '/auth/me', {
      name: 'Demo Sora',
      email: '  Nuevo@Sora.app ',
      currentPassword: DEMO_PASSWORD,
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().email, 'nuevo@sora.app');
    await login('nuevo@sora.app');
    const old = await callAs(null, 'POST', '/auth/login', { email: DEMO_USERS.demo.email, password: DEMO_PASSWORD });
    assert.equal(old.statusCode, 401);
  });

  it('no permite tomar el correo de otra cuenta', async () => {
    const res = await call('PATCH', '/auth/me', {
      name: 'Demo Sora',
      email: DEMO_USERS.prueba.email,
      currentPassword: DEMO_PASSWORD,
    });
    assert.equal(res.statusCode, 409);
    assert.ok(res.json().fieldErrors.email);
  });

  it('valida nombre y correo', async () => {
    const res = await call('PATCH', '/auth/me', { name: 'A', email: 'nope' });
    assert.equal(res.statusCode, 400);
    assert.deepEqual(Object.keys(res.json().fieldErrors).sort(), ['email', 'name']);
  });

  it('sin sesión responde 401', async () => {
    assert.equal((await callAs(null, 'PATCH', '/auth/me', { name: 'X', email: 'x@x.com' })).statusCode, 401);
  });
});

describe('avisos por correo', () => {
  const sendAlert = (location: { lat: number; lng: number } | null = { lat: 19.7, lng: -101.18 }) =>
    call('POST', '/alerts', { message: 'Me siguen, ayuda <b>ya</b>', location });
  const latest = async () => alertPageSchema.parse((await call('GET', '/alerts?limit=1')).json()).items[0]!;

  it('responde sin esperar al correo y después avisa a cada contacto con correo', async () => {
    const res = await sendAlert();
    assert.equal(res.statusCode, 201);
    const alert = alertSchema.parse(res.json());
    assert.deepEqual(alert.notifications, { enviados: 0, fallidos: 0, pendientes: 3 });
    assert.equal(alert.contactsNotified, 3);

    await app.alertNotifier.drain();
    assert.deepEqual(mail.sent.map((m) => m.to).sort(), ['ana@example.com', 'fer@example.com', 'mama@example.com']);
    const toMama = mail.sent.find((m) => m.to === 'mama@example.com')!;
    assert.equal(toMama.subject, 'Demo Sora activó una alerta en Sora');
    // Sin Reply-To (señal de phishing): el correo de la usuaria va en el cuerpo.
    assert.equal(toMama.replyTo, undefined);
    assert.match(toMama.html, /href="mailto:demo@sora.app"/);
    assert.match(toMama.text, /Su correo: demo@sora.app/);
    assert.doesNotMatch(toMama.html, /fonts.googleapis/);
    assert.match(toMama.html, /Hola, Mamá:/);
    assert.match(toMama.html, /google\.com\/maps\?q=19\.7,-101\.18/);
    assert.match(toMama.text, /Me siguen, ayuda <b>ya<\/b>/);
    assert.ok(toMama.attachments?.some((a) => a.cid === 'sora-simbolo'));
    assert.deepEqual((await latest()).notifications, { enviados: 3, fallidos: 0, pendientes: 0 });
  });

  it('escapa el contenido de la usuaria en el HTML', async () => {
    await call('PATCH', '/auth/me', { name: 'Ana <script>', email: DEMO_USERS.demo.email });
    await sendAlert();
    await app.alertNotifier.drain();
    const { html } = mail.sent[0]!;
    assert.doesNotMatch(html, /<script>|<b>ya<\/b>/);
    assert.match(html, /Ana &lt;script&gt;/);
    assert.match(html, /&lt;b&gt;ya&lt;\/b&gt;/);
  });

  it('los contactos sin correo no reciben avisos ni cuentan como avisados', async () => {
    const other = await login(DEMO_USERS.prueba.email);
    db.run(sql`insert into contacts (id, user_id, name, email, phone, relation, is_primary, available, created_at)
      values ('c-viejo', ${DEMO_USERS.prueba.id}, 'Sin correo', null, '4430001111', 'otro', 1, 1, '2026-01-01T00:00:00.000Z')`);
    const res = await callAs(other, 'POST', '/alerts', { message: 'Ayuda', location: null });
    assert.equal(res.json().contactsNotified, 0);
    assert.equal(res.json().notifications, null);
    await app.alertNotifier.drain();
    assert.equal(mail.sent.length, 0);
  });

  it('un correo que falla no impide avisar a los demás', async () => {
    mail.failFor.add('fer@example.com');
    await sendAlert();
    await app.alertNotifier.drain();
    assert.equal(mail.sent.length, 2);
    assert.deepEqual((await latest()).notifications, { enviados: 2, fallidos: 1, pendientes: 0 });
  });

  it('sin ubicación, la acción principal es llamar si la usuaria puso su teléfono', async () => {
    await call('PATCH', '/auth/me', { name: 'Demo Sora', email: DEMO_USERS.demo.email, phone: '443 222 3333' });
    await sendAlert(null);
    await app.alertNotifier.drain();
    const { html, text } = mail.sent[0]!;
    assert.doesNotMatch(html, /Ver su ubicación/);
    assert.match(html, /href="tel:\+524432223333"/);
    assert.match(text, /Ubicación: no la compartió/);
    assert.match(text, /Su teléfono: \+52 443 222 3333/);
  });

  it('«Estoy a salvo» resuelve la alerta y avisa a la red una sola vez', async () => {
    const { id } = alertSchema.parse((await sendAlert()).json());
    await app.alertNotifier.drain();
    mail.sent.length = 0;

    const res = await call('POST', `/alerts/${id}/resolve`);
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().status, 'resuelta');
    await app.alertNotifier.drain();
    assert.equal(mail.sent.length, 3);
    assert.equal(mail.sent[0]!.subject, 'Demo Sora ya está a salvo');

    // Segunda vez (doble toque o reintento): no reenvía.
    assert.equal((await call('POST', `/alerts/${id}/resolve`)).statusCode, 200);
    await app.alertNotifier.drain();
    assert.equal(mail.sent.length, 3);
  });

  it('no se puede resolver la alerta de otra cuenta', async () => {
    const { id } = alertSchema.parse((await sendAlert()).json());
    const other = await login(DEMO_USERS.prueba.email);
    assert.equal((await callAs(other, 'POST', `/alerts/${id}/resolve`)).statusCode, 404);
  });

  it('WhatsApp está «en proceso»: solo se usa si se activa explícitamente', async () => {
    assert.deepEqual((await app.inject({ url: '/health' })).json().channels, ['email']);
    const sent: string[] = [];
    const withWhatsApp = await buildApp({
      db,
      email: null,
      whatsapp: { send: async (to) => (sent.push(to), { id: 'SM1', status: 'queued' }) },
    });
    await withWhatsApp.inject({ method: 'POST', url: '/alerts', headers: { authorization: `Bearer ${token}` }, payload: { message: 'Ayuda', location: null } });
    await withWhatsApp.alertNotifier.drain();
    assert.deepEqual(sent.sort(), ['+524431234567', '+524435550101', '+524439876543']);
    await withWhatsApp.close();
  });

  it('sin canales configurados la alerta solo se registra', async () => {
    const plain = await buildApp({ db, email: null, whatsapp: null });
    const res = await plain.inject({
      method: 'POST',
      url: '/alerts',
      headers: { authorization: `Bearer ${token}` },
      payload: { message: 'Ayuda', location: null },
    });
    assert.equal(res.statusCode, 201);
    assert.equal(res.json().notifications, null);
    assert.deepEqual((await plain.inject({ url: '/health' })).json().channels, []);
    await plain.close();
  });
});

describe('el servidor acepta lo que envía el formulario', () => {
  // Regresión: el formulario valida con Zod y envía la SALIDA (teléfono vacío → null). El servidor vuelve
  // a validar con el mismo esquema, así que debe aceptar esa salida.
  it('contacto sin teléfono (phone: null)', async () => {
    const input = contactInputSchema.parse({ name: 'Sin tel', email: 'SinTel@Example.com', phone: '', relation: 'otro' });
    assert.equal(input.phone, null);
    const res = await call('POST', '/contacts', input);
    assert.equal(res.statusCode, 201, res.body);
    assert.equal(res.json().phone, null);
  });

  it('editar un contacto quitándole el teléfono', async () => {
    const patch = contactInputSchema.parse({ name: 'Mamá', email: 'mama@example.com', phone: '', relation: 'familia' });
    const res = await call('PATCH', '/contacts/c-1', patch);
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json().phone, null);
  });

  it('cuenta sin teléfono (phone: null) y con teléfono', async () => {
    const empty = updateAccountInputSchema.parse({ name: 'Demo Sora', email: DEMO_USERS.demo.email, phone: '' });
    assert.equal((await call('PATCH', '/auth/me', empty)).statusCode, 200);
    const withPhone = updateAccountInputSchema.parse({ name: 'Demo Sora', email: DEMO_USERS.demo.email, phone: '443 222 3333' });
    const res = await call('PATCH', '/auth/me', withPhone);
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json().phone, '4432223333');
  });

  it('un teléfono mal escrito sigue dando el mensaje claro', async () => {
    const res = await call('POST', '/contacts', { name: 'Mal', email: 'mal@example.com', phone: '12', relation: 'otro' });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().fieldErrors.phone, 'El teléfono debe tener 10 dígitos.');
  });
});

describe('invitación a la red', () => {
  const nueva = { name: 'Luz', email: 'luz@example.com', phone: '', relation: 'amistad' };

  it('al agregar un contacto le llega la invitación y queda registrada', async () => {
    const res = await call('POST', '/contacts', nueva);
    assert.equal(res.statusCode, 201);
    const contact = contactSchema.parse(res.json());
    assert.ok(contact.invitedAt, 'invitedAt debería tener fecha');

    assert.equal(mail.sent.length, 1);
    const invite = mail.sent[0]!;
    assert.equal(invite.to, 'luz@example.com');
    assert.equal(invite.subject, 'Demo Sora te agregó a su red de confianza en Sora');
    assert.match(invite.html, /Hola, Luz:/);
    assert.match(invite.html, /No es spam/);
    assert.match(invite.text, /No tienes que instalar nada/);
    assert.equal(invite.replyTo, undefined);
  });

  it('si el correo falla, el contacto se guarda igual sin invitedAt', async () => {
    mail.failFor.add('luz@example.com');
    const res = await call('POST', '/contacts', nueva);
    assert.equal(res.statusCode, 201);
    assert.equal(res.json().invitedAt, null);
  });

  it('cambiar el correo envía una invitación nueva; editar otra cosa no', async () => {
    await call('PATCH', '/contacts/c-2', { name: 'Fernanda López', email: 'fer@example.com' });
    assert.equal(mail.sent.length, 0);

    const res = await call('PATCH', '/contacts/c-2', { email: 'fer.nuevo@example.com' });
    assert.equal(res.statusCode, 200);
    assert.ok(res.json().invitedAt);
    assert.deepEqual(mail.sent.map((m) => m.to), ['fer.nuevo@example.com']);
  });

  it('se puede reenviar, pero no dos veces en pocos minutos', async () => {
    const first = await call('POST', '/contacts/c-1/invite');
    assert.equal(first.statusCode, 200);
    assert.ok(first.json().invitedAt);
    const again = await call('POST', '/contacts/c-1/invite');
    assert.equal(again.statusCode, 429);
    assert.equal(mail.sent.length, 1);
  });

  it('borrar y volver a crear el contacto no salta la espera (evita llenarle el correo a alguien)', async () => {
    const created = await call('POST', '/contacts', nueva);
    assert.ok(created.json().invitedAt);
    await call('DELETE', `/contacts/${created.json().id}`);
    const again = await call('POST', '/contacts', nueva);
    assert.equal(again.statusCode, 201);
    assert.equal(again.json().invitedAt, null);
    assert.equal((await call('POST', `/contacts/${again.json().id}/invite`)).statusCode, 429);
    assert.equal(mail.sent.length, 1);
  });

  it('reenviar falla con 502 si el correo no sale, y 404 con contactos ajenos', async () => {
    mail.failFor.add('mama@example.com');
    assert.equal((await call('POST', '/contacts/c-1/invite')).statusCode, 502);
    const other = await login(DEMO_USERS.prueba.email);
    assert.equal((await callAs(other, 'POST', '/contacts/c-2/invite')).statusCode, 404);
  });

  it('sin correo configurado no se invita (503 al reenviar) y crear funciona igual', async () => {
    const plain = await buildApp({ db, email: null, whatsapp: null });
    const auth = { authorization: `Bearer ${token}` };
    const created = await plain.inject({ method: 'POST', url: '/contacts', headers: auth, payload: nueva });
    assert.equal(created.statusCode, 201);
    assert.equal(created.json().invitedAt, null);
    assert.equal((await plain.inject({ method: 'POST', url: '/contacts/c-1/invite', headers: auth })).statusCode, 503);
    await plain.close();
  });
});

describe('cada usuaria solo ve lo suyo', () => {
  it('otra cuenta no ve ni puede tocar los contactos, alertas o ajustes de demo', async () => {
    const other = await login(DEMO_USERS.prueba.email);

    assert.deepEqual((await callAs(other, 'GET', '/contacts')).json(), []);
    assert.equal(alertPageSchema.parse((await callAs(other, 'GET', '/alerts')).json()).total, 0);
    assert.equal((await callAs(other, 'PATCH', '/contacts/c-1', { name: 'Hackeado' })).statusCode, 404);
    assert.equal((await callAs(other, 'DELETE', '/contacts/c-1')).statusCode, 404);

    await callAs(other, 'PUT', '/settings', {
      alertMessage: 'Mensaje de la otra cuenta.',
      shareLocation: false,
      notifyAuthorities: false,
      holdDuration: '2000',
    });
    const mine = settingsSchema.parse((await call('GET', '/settings')).json());
    assert.notEqual(mine.alertMessage, 'Mensaje de la otra cuenta.');
    assert.equal(contactListSchema.parse((await call('GET', '/contacts')).json())[0]?.name, 'Mamá');
  });

  it('el mismo correo y teléfono pueden estar en la red de dos usuarias', async () => {
    const other = await login(DEMO_USERS.prueba.email);
    const res = await callAs(other, 'POST', '/contacts', { name: 'Mamá', email: 'mama@example.com', phone: '4431234567', relation: 'familia' });
    assert.equal(res.statusCode, 201);
    assert.equal(contactSchema.parse(res.json()).isPrimary, true);
  });
});

describe('contactos', () => {
  it('lista la principal primero', async () => {
    const res = await call('GET', '/contacts');
    assert.equal(res.statusCode, 200);
    const list = contactListSchema.parse(res.json());
    assert.equal(list.length, 3);
    assert.equal(list[0]?.isPrimary, true);
  });

  it('crea un contacto normalizando correo y teléfono', async () => {
    const res = await call('POST', '/contacts', { name: 'Luz', email: ' Luz@Example.com ', phone: '+52 443 111 2222', relation: 'amistad' });
    assert.equal(res.statusCode, 201);
    const contact = contactSchema.parse(res.json());
    assert.equal(contact.phone, '4431112222');
    assert.equal(contact.email, 'luz@example.com');
    assert.equal(contact.isPrimary, false);
  });

  it('devuelve 400 con errores por campo', async () => {
    const res = await call('POST', '/contacts', { name: 'A', email: 'nope', phone: '123', relation: 'x' });
    assert.equal(res.statusCode, 400);
    const body = res.json();
    assert.equal(body.message, 'Revisa los datos marcados.');
    assert.deepEqual(Object.keys(body.fieldErrors).sort(), ['email', 'name', 'phone', 'relation']);
  });

  it('el teléfono es opcional', async () => {
    const res = await call('POST', '/contacts', { name: 'Sin tel', email: 'sintel@example.com', phone: '', relation: 'otro' });
    assert.equal(res.statusCode, 201);
    assert.equal(res.json().phone, null);
  });

  it('el correo es obligatorio', async () => {
    const res = await call('POST', '/contacts', { name: 'Sin correo', email: '', phone: '', relation: 'otro' });
    assert.equal(res.statusCode, 400);
    assert.ok(res.json().fieldErrors.email);
  });

  it('devuelve 409 si el correo o el teléfono ya están en la red', async () => {
    const email = await call('POST', '/contacts', { name: 'Otra', email: 'MAMA@example.com', phone: '', relation: 'otro' });
    assert.equal(email.statusCode, 409);
    assert.ok(email.json().fieldErrors.email);
    const phone = await call('POST', '/contacts', { name: 'Otra', email: 'otra@example.com', phone: '4431234567', relation: 'otro' });
    assert.equal(phone.statusCode, 409);
    assert.ok(phone.json().fieldErrors.phone);
  });

  it('se puede agregar el correo a un contacto que no lo tenía', async () => {
    db.run(sql`update contacts set email = null where id = 'c-3'`);
    const res = await call('PATCH', '/contacts/c-3', { email: 'ana.nueva@example.com' });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().email, 'ana.nueva@example.com');
  });

  it('devuelve 422 al pasar el límite de contactos', async () => {
    await call('POST', '/contacts', { name: 'Cuatro', email: 'c4@example.com', phone: '', relation: 'otro' });
    await call('POST', '/contacts', { name: 'Cinco', email: 'c5@example.com', phone: '', relation: 'otro' });
    const res = await call('POST', '/contacts', { name: 'Seis', email: 'c6@example.com', phone: '', relation: 'otro' });
    assert.equal(res.statusCode, 422);
  });

  it('marcar como principal desmarca a la anterior', async () => {
    const res = await call('PATCH', '/contacts/c-2', { isPrimary: true });
    assert.equal(res.statusCode, 200);
    const list = contactListSchema.parse((await call('GET', '/contacts')).json());
    assert.deepEqual(list.filter((c) => c.isPrimary).map((c) => c.id), ['c-2']);
    assert.equal(list[0]?.id, 'c-2');
  });

  it('al eliminar la principal, la siguiente más antigua la hereda', async () => {
    const res = await call('DELETE', '/contacts/c-1');
    assert.equal(res.statusCode, 204);
    assert.equal(res.body, '');
    const list = contactListSchema.parse((await call('GET', '/contacts')).json());
    assert.equal(list.length, 2);
    assert.equal(list.find((c) => c.isPrimary)?.id, 'c-2');
  });

  it('devuelve 404 para un contacto que no existe', async () => {
    assert.equal((await call('PATCH', '/contacts/nope', { name: 'Hola' })).statusCode, 404);
    assert.equal((await call('DELETE', '/contacts/nope')).statusCode, 404);
  });
});

describe('alertas', () => {
  it('recorre todo el historial por cursor sin repetir ni saltar', async () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const url: string = `/alerts?limit=10${cursor ? `&cursor=${cursor}` : ''}`;
      const res = await call('GET', url);
      assert.equal(res.statusCode, 200);
      const page = alertPageSchema.parse(res.json());
      assert.equal(page.total, 34);
      seen.push(...page.items.map((a) => a.id));
      cursor = page.nextCursor;
      pages++;
    } while (cursor);
    assert.equal(pages, 4);
    assert.equal(new Set(seen).size, 34);
    assert.equal(seen[0], 'alerta-34'); // la más reciente primero
  });

  it('rechaza un cursor inválido y un limit fuera de rango', async () => {
    assert.equal((await call('GET', '/alerts?cursor=basura')).statusCode, 400);
    assert.equal((await call('GET', '/alerts?limit=500')).statusCode, 400);
  });

  it('envía una alerta y aparece primero en el historial', async () => {
    const res = await call('POST', '/alerts', { message: 'Ayuda', location: { lat: 19.7, lng: -101.18 } });
    assert.equal(res.statusCode, 201);
    const alert = alertSchema.parse(res.json());
    assert.equal(alert.status, 'enviada');
    assert.equal(alert.contactsNotified, 3);
    const page = alertPageSchema.parse((await call('GET', '/alerts?limit=1')).json());
    assert.equal(page.items[0]?.id, alert.id);
  });

  it('acepta una alerta sin ubicación', async () => {
    const res = await call('POST', '/alerts', { message: 'Ayuda', location: null });
    assert.equal(res.statusCode, 201);
    assert.equal(res.json().location, null);
  });
});

describe('ajustes', () => {
  it('lee y guarda los ajustes', async () => {
    settingsSchema.parse((await call('GET', '/settings')).json());
    const next = { alertMessage: 'Estoy en peligro, llámame.', shareLocation: false, notifyAuthorities: true, holdDuration: '5000' };
    const res = await call('PUT', '/settings', next);
    assert.equal(res.statusCode, 200);
    assert.deepEqual((await call('GET', '/settings')).json(), next);
  });

  it('valida el mensaje', async () => {
    const res = await call('PUT', '/settings', { alertMessage: 'corto', shareLocation: true, notifyAuthorities: false, holdDuration: '3000' });
    assert.equal(res.statusCode, 400);
    assert.ok(res.json().fieldErrors.alertMessage);
  });
});

describe('errores generales', () => {
  it('404 con el formato de la API', async () => {
    const res = await call('GET', '/no-existe');
    assert.equal(res.statusCode, 404);
    assert.deepEqual(res.json(), { message: 'Recurso no encontrado.' });
  });

  it('JSON mal formado da 400', async () => {
    const res = await app.inject({ method: 'POST', url: '/contacts', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, payload: '{mal' });
    assert.equal(res.statusCode, 400);
    assert.equal(typeof res.json().message, 'string');
  });

  it('CORS permite al front en localhost:5173', async () => {
    const res = await app.inject({
      method: 'OPTIONS',
      url: '/contacts/c-1',
      headers: { origin: 'http://localhost:5173', 'access-control-request-method': 'PATCH' },
    });
    assert.equal(res.headers['access-control-allow-origin'], 'http://localhost:5173');
  });
  it('en desarrollo acepta cualquier puerto de localhost (Vite cambia de puerto si el 5173 está ocupado)', async () => {
    const res = await app.inject({
      method: 'OPTIONS',
      url: '/contacts',
      headers: { origin: 'http://localhost:5174', 'access-control-request-method': 'POST' },
    });
    assert.equal(res.headers['access-control-allow-origin'], 'http://localhost:5174');
  });

  it('en producción solo acepta los orígenes configurados', async () => {
    const prod = await buildApp({ db, corsOrigins: ['https://sora.vercel.app'], corsAllowLocalhost: false });
    const preflight = (origin: string) =>
      prod.inject({ method: 'OPTIONS', url: '/contacts', headers: { origin, 'access-control-request-method': 'POST' } });
    assert.equal((await preflight('https://sora.vercel.app')).headers['access-control-allow-origin'], 'https://sora.vercel.app');
    assert.equal((await preflight('http://localhost:5173')).headers['access-control-allow-origin'], undefined);
    await prod.close();
  });
});
