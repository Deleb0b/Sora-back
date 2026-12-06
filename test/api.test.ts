import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import type { Db } from '../src/db/client.js';
import { passwordResets } from '../src/db/schema.js';
import { DEMO_PASSWORD, DEMO_USERS, seed } from '../src/db/seed.js';
import { alertPageSchema, alertSchema } from '../src/schemas/alert.schema.js';
import { authResponseSchema, updateAccountInputSchema } from '../src/schemas/auth.schema.js';
import { contactInputSchema, contactListSchema, contactSchema } from '../src/schemas/contact.schema.js';
import { settingsSchema } from '../src/schemas/settings.schema.js';
import { TelegramError, type TelegramApi } from '../src/notifications/telegram.js';
import type { Email, Mailer } from '../src/notifications/email.js';
import { createTestDb } from './db.js';

/**
 * Pruebas de la API contra PostgreSQL en memoria (PGlite) con los datos de demostración.
 * La base se crea una vez por archivo y se vuelve a sembrar antes de cada prueba.
 * Las respuestas se validan con los mismos esquemas que usa el front.
 * Salvo en las pruebas de cuentas, las peticiones van con la sesión de demo@sora.app.
 */

let db: Db;
let app: FastifyInstance;
let token: string;

/** Telegram falso: guarda las llamadas a la Bot API. Nunca habla con Telegram de verdad. */
function fakeTelegram() {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const blocked = new Set<string>();
  const api: TelegramApi = {
    async call<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
      calls.push({ method, params });
      if (method === 'getMe') return { username: 'SoraPruebaBot' } as T;
      if ((method === 'sendMessage' || method === 'sendLocation') && blocked.has(String(params.chat_id))) {
        throw new TelegramError('Forbidden: bot was blocked by the user', 403);
      }
      if (method === 'sendMessage') return { message_id: calls.length } as T;
      return true as T;
    },
  };
  /** Mensajes enviados (sendMessage) a un chat, o a todos. */
  const messages = (chatId?: string) =>
    calls.filter((c) => c.method === 'sendMessage' && (chatId === undefined || String(c.params.chat_id) === chatId));
  return { api, calls, blocked, messages };
}

let tg: ReturnType<typeof fakeTelegram>;

/** Correo falso: guarda los correos enviados. */
function fakeMailer() {
  const sent: Email[] = [];
  const mailer: Mailer = { send: async (email) => void sent.push(email) };
  /** Token del último enlace enviado a `to` (va en el fragmento #token=… del enlace). */
  const lastToken = (to: string) => {
    const email = sent.filter((e) => e.to === to).at(-1);
    return email ? new URLSearchParams(new URL(email.text.match(/https?:\/\/\S+/)![0]).hash.slice(1)).get('token') : null;
  };
  return { mailer, sent, lastToken };
}

let mail: ReturnType<typeof fakeMailer>;
const APP_URL = 'https://sora.test';
const WEBHOOK_SECRET = 'secreto-de-prueba';

/** Simula que Telegram nos manda un mensaje privado de `chatId`. */
const telegramUpdate = (chatId: string, text: string, secret = WEBHOOK_SECRET) =>
  app.inject({
    method: 'POST',
    url: '/telegram/webhook',
    headers: { 'x-telegram-bot-api-secret-token': secret },
    payload: { update_id: Date.now(), message: { chat: { id: Number(chatId), type: 'private' }, text } },
  });

/** Vincula un contacto de demo como lo haría la persona: abre el enlace y pulsa «Iniciar». */
async function linkContact(contactId: string, chatId: string, sessionToken = token) {
  const list = contactListSchema.parse((await callAs(sessionToken, 'GET', '/contacts')).json());
  const link = list.find((c) => c.id === contactId)!.telegram.link!;
  const res = await telegramUpdate(chatId, `/start ${new URL(link).searchParams.get('start')}`);
  assert.equal(res.statusCode, 200);
}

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

before(async () => {
  db = await createTestDb();
});

after(async () => {
  await db.close();
});

beforeEach(async () => {
  await seed(db);
  tg = fakeTelegram();
  mail = fakeMailer();
  // WhatsApp desactivado («en proceso»), como en el servidor por defecto.
  app = await buildApp({
    db,
    telegram: tg.api,
    whatsapp: null,
    telegramWebhookSecret: WEBHOOK_SECRET,
    mailer: mail.mailer,
    appUrl: APP_URL,
  });
  token = await login(DEMO_USERS.demo.email);
});

afterEach(async () => {
  await app.close();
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

describe('recuperar la contraseña', () => {
  const forgot = (email: string) => callAs(null, 'POST', '/auth/password/forgot', { email });
  const reset = (resetToken: string | null, password = 'contraseña-nueva-1') =>
    callAs(null, 'POST', '/auth/password/reset', { token: resetToken, password });
  const demoEmail = DEMO_USERS.demo.email;

  it('manda un enlace al correo de la cuenta y responde 204', async () => {
    const res = await forgot('  DEMO@Sora.app ');
    assert.equal(res.statusCode, 204);
    assert.equal(res.body, '');
    assert.equal(mail.sent.length, 1);
    const [email] = mail.sent;
    assert.equal(email!.to, demoEmail);
    assert.match(email!.subject, /contraseña/);
    assert.match(email!.text, /Hola, Demo Sora:/);
    assert.match(email!.text, new RegExp(`^${APP_URL}/restablecer-contrasena#token=[A-Za-z0-9_-]{43}$`, 'm'));
    assert.match(email!.html, /restablecer-contrasena#token=/);
  });

  it('con un correo sin cuenta responde igual y no manda nada', async () => {
    const res = await forgot('nadie@sora.app');
    assert.equal(res.statusCode, 204);
    assert.equal(mail.sent.length, 0);
  });

  it('valida el correo', async () => {
    const res = await forgot('no-es-correo');
    assert.equal(res.statusCode, 400);
    assert.ok(res.json().fieldErrors.email);
  });

  it('no manda más de un correo por minuto a la misma cuenta', async () => {
    await forgot(demoEmail);
    assert.equal((await forgot(demoEmail)).statusCode, 204);
    assert.equal(mail.sent.length, 1);
  });

  it('cambia la contraseña, cierra las demás sesiones y entra con la nueva', async () => {
    const otherDevice = await login(demoEmail);
    await forgot(demoEmail);

    const res = await reset(mail.lastToken(demoEmail));
    assert.equal(res.statusCode, 200, res.body);
    const { user, token: newToken } = authResponseSchema.parse(res.json());
    assert.equal(user.email, demoEmail);

    // La sesión nueva sirve; las anteriores (este dispositivo y el otro) ya no.
    assert.equal((await callAs(newToken, 'GET', '/auth/me')).statusCode, 200);
    assert.equal((await call('GET', '/auth/me')).statusCode, 401);
    assert.equal((await callAs(otherDevice, 'GET', '/auth/me')).statusCode, 401);

    await login(demoEmail, 'contraseña-nueva-1');
    const old = await callAs(null, 'POST', '/auth/login', { email: demoEmail, password: DEMO_PASSWORD });
    assert.equal(old.statusCode, 401);
  });

  it('el enlace sirve una sola vez', async () => {
    await forgot(demoEmail);
    const resetToken = mail.lastToken(demoEmail);
    assert.equal((await reset(resetToken)).statusCode, 200);
    const again = await reset(resetToken, 'otra-contraseña-2');
    assert.equal(again.statusCode, 400);
    assert.match(again.json().message, /Pide uno nuevo/);
  });

  it('un enlace inventado o caducado no sirve (400, nunca 401)', async () => {
    assert.equal((await reset('token-inventado')).statusCode, 400);

    await forgot(demoEmail);
    const resetToken = mail.lastToken(demoEmail);
    await db.update(passwordResets).set({ expiresAt: new Date(Date.now() - 1000).toISOString() });
    const res = await reset(resetToken);
    assert.equal(res.statusCode, 400);
    // La contraseña no cambió.
    await login(demoEmail);
  });

  it('pedir un enlace nuevo invalida el anterior', async () => {
    await forgot(demoEmail);
    const first = mail.lastToken(demoEmail);
    // Simula que pasó más de un minuto.
    await db.update(passwordResets).set({ createdAt: new Date(Date.now() - 120_000).toISOString() });
    await forgot(demoEmail);
    const second = mail.lastToken(demoEmail);
    assert.notEqual(first, second);
    assert.equal((await reset(first)).statusCode, 400);
    assert.equal((await reset(second)).statusCode, 200);
  });

  it('valida la contraseña nueva y no gasta el enlace', async () => {
    await forgot(demoEmail);
    const resetToken = mail.lastToken(demoEmail);
    const res = await reset(resetToken, 'corta');
    assert.equal(res.statusCode, 400);
    assert.ok(res.json().fieldErrors.password);
    assert.equal((await reset(resetToken)).statusCode, 200);
  });

  it('sin correo configurado responde igual y no falla', async () => {
    const noMail = await buildApp({ db, telegram: null, whatsapp: null, mailer: null });
    const res = await noMail.inject({ method: 'POST', url: '/auth/password/forgot', payload: { email: demoEmail } });
    assert.equal(res.statusCode, 204);
    await noMail.close();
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

describe('vincular contactos con Telegram', () => {
  it('cada contacto tiene un enlace t.me al bot y empieza sin vincular', async () => {
    const list = contactListSchema.parse((await call('GET', '/contacts')).json());
    for (const c of list) {
      assert.equal(c.telegram.linked, false);
      assert.match(c.telegram.link!, /^https:\/\/t\.me\/SoraPruebaBot\?start=[A-Za-z0-9_-]{22}$/);
    }
    const created = await call('POST', '/contacts', { name: 'Luz', phone: '', relation: 'amistad' });
    assert.match(created.json().telegram.link, /^https:\/\/t\.me\/SoraPruebaBot\?start=/);
  });

  it('al pulsar «Iniciar» con el enlace queda vinculado y el bot le confirma', async () => {
    await linkContact('c-1', '1001');
    const mama = contactListSchema.parse((await call('GET', '/contacts')).json()).find((c) => c.id === 'c-1')!;
    assert.equal(mama.telegram.linked, true);
    assert.equal(mama.telegram.link, null);
    assert.ok(mama.telegram.linkedAt);
    const [reply] = tg.messages('1001');
    assert.match(String(reply!.params.text), /Listo, Mamá/);
    assert.match(String(reply!.params.text), /Demo Sora/);
  });

  it('un enlace sirve una sola vez', async () => {
    const link = contactListSchema.parse((await call('GET', '/contacts')).json())[0]!.telegram.link!;
    const start = `/start ${new URL(link).searchParams.get('start')}`;
    await telegramUpdate('1001', start);
    await telegramUpdate('2002', start);
    assert.match(String(tg.messages('2002')[0]!.params.text), /ya no es válido/);
  });

  it('el webhook rechaza peticiones sin el secreto correcto', async () => {
    assert.equal((await telegramUpdate('1001', '/start x', 'otro-secreto')).statusCode, 401);
    const noHeader = await app.inject({ method: 'POST', url: '/telegram/webhook', payload: {} });
    assert.equal(noHeader.statusCode, 401);
  });

  it('/salir desvincula ese chat y el contacto recibe un enlace nuevo', async () => {
    await linkContact('c-1', '1001');
    await telegramUpdate('1001', '/salir');
    const mama = contactListSchema.parse((await call('GET', '/contacts')).json()).find((c) => c.id === 'c-1')!;
    assert.equal(mama.telegram.linked, false);
    assert.ok(mama.telegram.link);
    assert.match(String(tg.messages('1001').at(-1)!.params.text), /ya no recibirás avisos/);
  });

  it('se puede pedir un enlace nuevo (el anterior deja de servir) y desvincular desde la app', async () => {
    const before = contactListSchema.parse((await call('GET', '/contacts')).json())[1]!;
    const renewed = await call('POST', `/contacts/${before.id}/telegram/link`);
    assert.equal(renewed.statusCode, 200);
    assert.notEqual(renewed.json().telegram.link, before.telegram.link);
    await telegramUpdate('3003', `/start ${new URL(before.telegram.link!).searchParams.get('start')}`);
    assert.match(String(tg.messages('3003')[0]!.params.text), /ya no es válido/);

    await linkContact(before.id, '3003');
    assert.equal((await call('POST', `/contacts/${before.id}/telegram/link`)).statusCode, 409);
    const unlinked = await call('DELETE', `/contacts/${before.id}/telegram`);
    assert.equal(unlinked.json().telegram.linked, false);
    assert.ok(unlinked.json().telegram.link);
  });

  it('la API nunca expone el chat de Telegram', async () => {
    await linkContact('c-1', '1001');
    assert.doesNotMatch((await call('GET', '/contacts')).body, /1001|telegramChatId|telegramLinkToken/);
  });
});

describe('avisos por Telegram', () => {
  const sendAlert = (location: { lat: number; lng: number } | null = { lat: 19.7, lng: -101.18 }) =>
    call('POST', '/alerts', { message: 'Me siguen, ayuda <b>ya</b>', location });
  const latest = async () => alertPageSchema.parse((await call('GET', '/alerts?limit=1')).json()).items[0]!;

  beforeEach(async () => {
    await linkContact('c-1', '1001');
    await linkContact('c-2', '2002');
    tg.calls.length = 0;
  });

  it('responde sin esperar a Telegram y después avisa a cada contacto vinculado', async () => {
    const res = await sendAlert();
    assert.equal(res.statusCode, 201);
    const alert = alertSchema.parse(res.json());
    assert.deepEqual(alert.notifications, { enviados: 0, fallidos: 0, pendientes: 2 });
    assert.equal(alert.contactsNotified, 2);

    await app.alertNotifier.drain();
    assert.deepEqual(tg.messages().map((m) => m.params.chat_id).sort(), ['1001', '2002']);
    const toMama = tg.messages('1001')[0]!.params;
    assert.equal(toMama.parse_mode, 'HTML');
    assert.match(String(toMama.text), /ALERTA DE SORA/);
    assert.match(String(toMama.text), /Hola, Mamá:/);
    assert.match(JSON.stringify(toMama.reply_markup), /google\.com\/maps\?q=19\.7,-101\.18/);
    const pins = tg.calls.filter((c) => c.method === 'sendLocation');
    assert.equal(pins.length, 2);
    assert.equal(pins[0]!.params.latitude, 19.7);
    assert.deepEqual((await latest()).notifications, { enviados: 2, fallidos: 0, pendientes: 0 });
  });

  it('escapa el contenido de la usuaria (HTML de Telegram)', async () => {
    await call('PATCH', '/auth/me', { name: 'Ana <script>', email: DEMO_USERS.demo.email });
    await sendAlert();
    await app.alertNotifier.drain();
    const text = String(tg.messages('1001')[0]!.params.text);
    assert.doesNotMatch(text, /<script>|<b>ya<\/b>/);
    assert.match(text, /Ana &lt;script&gt;/);
  });

  it('sin ubicación no hay botón de mapa ni pin; incluye el teléfono si lo tiene', async () => {
    await call('PATCH', '/auth/me', { name: 'Demo Sora', email: DEMO_USERS.demo.email, phone: '443 222 3333' });
    await sendAlert(null);
    await app.alertNotifier.drain();
    const msg = tg.messages('1001')[0]!.params;
    assert.equal(msg.reply_markup, undefined);
    assert.equal(tg.calls.filter((c) => c.method === 'sendLocation').length, 0);
    assert.match(String(msg.text), /No compartió su ubicación/);
    assert.match(String(msg.text), /\+52 443 222 3333/);
  });

  it('si un contacto bloqueó al bot, falla solo ese aviso y el contacto queda sin vincular', async () => {
    tg.blocked.add('2002');
    await sendAlert();
    await app.alertNotifier.drain();
    assert.deepEqual((await latest()).notifications, { enviados: 1, fallidos: 1, pendientes: 0 });
    const fer = contactListSchema.parse((await call('GET', '/contacts')).json()).find((c) => c.id === 'c-2')!;
    assert.equal(fer.telegram.linked, false);
    assert.ok(fer.telegram.link, 'debe tener un enlace nuevo para volver a vincularse');
  });

  it('«Estoy a salvo» resuelve la alerta y avisa a la red una sola vez', async () => {
    const { id } = alertSchema.parse((await sendAlert()).json());
    await app.alertNotifier.drain();
    tg.calls.length = 0;

    const res = await call('POST', `/alerts/${id}/resolve`);
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().status, 'resuelta');
    await app.alertNotifier.drain();
    assert.equal(tg.messages().length, 2);
    assert.match(String(tg.messages('1001')[0]!.params.text), /ya está a salvo/);

    // Segunda vez (doble toque o reintento): no reenvía.
    assert.equal((await call('POST', `/alerts/${id}/resolve`)).statusCode, 200);
    await app.alertNotifier.drain();
    assert.equal(tg.messages().length, 2);
  });

  it('no se puede resolver la alerta de otra cuenta', async () => {
    const { id } = alertSchema.parse((await sendAlert()).json());
    const other = await login(DEMO_USERS.prueba.email);
    assert.equal((await callAs(other, 'POST', `/alerts/${id}/resolve`)).statusCode, 404);
  });
});

describe('sin contactos vinculados o sin Telegram', () => {
  it('sin contactos vinculados la alerta se registra pero no avisa a nadie', async () => {
    const res = await call('POST', '/alerts', { message: 'Ayuda', location: null });
    assert.equal(res.statusCode, 201);
    assert.equal(res.json().contactsNotified, 0);
    assert.equal(res.json().notifications, null);
    await app.alertNotifier.drain();
    assert.equal(tg.messages().length, 0);
  });

  it('sin Telegram configurado: sin canales, sin enlaces y la alerta solo se registra', async () => {
    const plain = await buildApp({ db, telegram: null, whatsapp: null });
    const auth = { authorization: `Bearer ${token}` };
    assert.deepEqual((await plain.inject({ url: '/health' })).json().channels, []);
    const list = contactListSchema.parse((await plain.inject({ url: '/contacts', headers: auth })).json());
    assert.equal(list[0]!.telegram.link, null);
    const res = await plain.inject({ method: 'POST', url: '/alerts', headers: auth, payload: { message: 'Ayuda', location: null } });
    assert.equal(res.json().notifications, null);
    assert.equal((await plain.inject({ method: 'POST', url: '/telegram/webhook', payload: {} })).statusCode, 401);
    await plain.close();
  });

  it('WhatsApp está «en proceso»: solo se usa si se activa explícitamente', async () => {
    assert.deepEqual((await app.inject({ url: '/health' })).json().channels, ['telegram']);
    const sent: string[] = [];
    const withWhatsApp = await buildApp({
      db,
      telegram: null,
      whatsapp: { send: async (to) => (sent.push(to), { id: 'SM1', status: 'queued' }) },
    });
    await withWhatsApp.inject({ method: 'POST', url: '/alerts', headers: { authorization: `Bearer ${token}` }, payload: { message: 'Ayuda', location: null } });
    await withWhatsApp.alertNotifier.drain();
    assert.deepEqual(sent.sort(), ['+524431234567', '+524435550101', '+524439876543']);
    await withWhatsApp.close();
  });
});

describe('el servidor acepta lo que envía el formulario', () => {
  // Regresión: el formulario valida con Zod y envía la SALIDA (teléfono vacío → null). El servidor vuelve
  // a validar con el mismo esquema, así que debe aceptar esa salida.
  it('contacto sin teléfono (phone: null)', async () => {
    const input = contactInputSchema.parse({ name: 'Sin tel', phone: '', relation: 'otro' });
    assert.equal(input.phone, null);
    const res = await call('POST', '/contacts', input);
    assert.equal(res.statusCode, 201, res.body);
    assert.equal(res.json().phone, null);
  });

  it('editar un contacto quitándole el teléfono', async () => {
    const patch = contactInputSchema.parse({ name: 'Mamá', phone: '', relation: 'familia' });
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
    const res = await call('POST', '/contacts', { name: 'Mal', phone: '12', relation: 'otro' });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().fieldErrors.phone, 'El teléfono debe tener 10 dígitos.');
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

  it('el mismo teléfono puede estar en la red de dos usuarias', async () => {
    const other = await login(DEMO_USERS.prueba.email);
    const res = await callAs(other, 'POST', '/contacts', { name: 'Mamá', phone: '4431234567', relation: 'familia' });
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

  it('crea un contacto normalizando el teléfono', async () => {
    const res = await call('POST', '/contacts', { name: 'Luz', phone: '+52 443 111 2222', relation: 'amistad' });
    assert.equal(res.statusCode, 201);
    const contact = contactSchema.parse(res.json());
    assert.equal(contact.phone, '4431112222');
    assert.equal(contact.isPrimary, false);
  });

  it('devuelve 400 con errores por campo', async () => {
    const res = await call('POST', '/contacts', { name: 'A', phone: '123', relation: 'x' });
    assert.equal(res.statusCode, 400);
    const body = res.json();
    assert.equal(body.message, 'Revisa los datos marcados.');
    assert.deepEqual(Object.keys(body.fieldErrors).sort(), ['name', 'phone', 'relation']);
  });

  it('el teléfono es opcional', async () => {
    const res = await call('POST', '/contacts', { name: 'Sin tel', phone: '', relation: 'otro' });
    assert.equal(res.statusCode, 201);
    assert.equal(res.json().phone, null);
  });

  it('devuelve 409 si el teléfono ya está en la red', async () => {
    const phone = await call('POST', '/contacts', { name: 'Otra', phone: '4431234567', relation: 'otro' });
    assert.equal(phone.statusCode, 409);
    assert.ok(phone.json().fieldErrors.phone);
  });

  it('devuelve 422 al pasar el límite de contactos', async () => {
    await call('POST', '/contacts', { name: 'Cuatro', phone: '', relation: 'otro' });
    await call('POST', '/contacts', { name: 'Cinco', phone: '', relation: 'otro' });
    const res = await call('POST', '/contacts', { name: 'Seis', phone: '', relation: 'otro' });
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
    assert.equal(alert.contactsNotified, 0); // ninguno vinculado a Telegram todavía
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

  it('acepta comodines para las vistas previas de Vercel, sin abrirse a otros dominios', async () => {
    const prod = await buildApp({ db, telegram: null, corsOrigins: ['https://sora-front-*.vercel.app'], corsAllowLocalhost: false });
    const allowed = async (origin: string) =>
      (await prod.inject({ method: 'OPTIONS', url: '/contacts', headers: { origin, 'access-control-request-method': 'POST' } }))
        .headers['access-control-allow-origin'];
    assert.equal(await allowed('https://sora-front-abc123-deleb0b.vercel.app'), 'https://sora-front-abc123-deleb0b.vercel.app');
    assert.equal(await allowed('https://evil.com/?x=https://sora-front-a.vercel.app'), undefined);
    assert.equal(await allowed('https://sora-front-a.vercel.app.evil.com'), undefined);
    await prod.close();
  });
});
