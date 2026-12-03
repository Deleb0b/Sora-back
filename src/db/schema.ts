import { index, integer, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { ALERT_STATUSES } from '../schemas/alert.schema.js';
import { RELATIONS } from '../schemas/contact.schema.js';
import { HOLD_DURATIONS } from '../schemas/settings.schema.js';

/**
 * Tablas de la base de datos (Drizzle + SQLite).
 * Cada dato pertenece a una usuaria (`userId`); al borrar la cuenta se borra todo en cascada.
 * Las fechas se guardan como texto ISO 8601 (igual que las devuelve la API).
 */

export const users = sqliteTable(
  'users',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    /** Siempre en minúsculas (lo normaliza emailSchema). */
    email: text('email').notNull(),
    /** scrypt con sal aleatoria; ver src/lib/password.ts. */
    passwordHash: text('password_hash').notNull(),
    /** Opcional: 10 dígitos de México. Se incluye en las alertas para que la red pueda llamarle. */
    phone: text('phone'),
    createdAt: text('created_at').notNull(),
  },
  (t) => [uniqueIndex('users_email_unique').on(t.email)],
);

/**
 * Sesiones abiertas. El id es el SHA-256 del token: si alguien lee la base,
 * no obtiene tokens que pueda usar.
 */
export const sessions = sqliteTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: text('created_at').notNull(),
    expiresAt: text('expires_at').notNull(),
  },
  (t) => [index('sessions_user_idx').on(t.userId)],
);

export const contacts = sqliteTable(
  'contacts',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    /** Opcional: sus funciones (llamadas, WhatsApp/SMS) están en proceso. */
    phone: text('phone'),
    relation: text('relation', { enum: RELATIONS }).notNull(),
    isPrimary: integer('is_primary', { mode: 'boolean' }).notNull().default(false),
    available: integer('available', { mode: 'boolean' }).notNull().default(true),
    createdAt: text('created_at').notNull(),
    /**
     * Telegram: el contacto abre t.me/<bot>?start=<telegramLinkToken> y pulsa «Iniciar»; el bot guarda
     * su chat. Sin chat no recibe alertas. El token se borra al usarse (un enlace sirve una vez).
     */
    telegramChatId: text('telegram_chat_id'),
    telegramLinkToken: text('telegram_link_token'),
    telegramLinkedAt: text('telegram_linked_at'),
  },
  // El teléfono no se repite dentro de la red de una usuaria (sí entre usuarias distintas).
  // SQLite permite varios NULL en un índice único, así que los contactos sin teléfono no chocan.
  (t) => [
    uniqueIndex('contacts_user_phone_unique').on(t.userId, t.phone),
    uniqueIndex('contacts_telegram_link_token_unique').on(t.telegramLinkToken),
    index('contacts_telegram_chat_idx').on(t.telegramChatId),
  ],
);

export const alerts = sqliteTable(
  'alerts',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: text('created_at').notNull(),
    status: text('status', { enum: ALERT_STATUSES }).notNull(),
    message: text('message').notNull(),
    lat: real('lat'),
    lng: real('lng'),
    contactsNotified: integer('contacts_notified').notNull(),
  },
  (t) => [index('alerts_user_created_idx').on(t.userId, t.createdAt, t.id)],
);

/** telegram: canal de los avisos. whatsapp: en proceso. (Las filas antiguas pueden decir 'email'.) */
export const DELIVERY_CHANNELS = ['telegram', 'whatsapp'] as const;
export const DELIVERY_KINDS = ['alerta', 'a_salvo'] as const;
export const DELIVERY_STATUSES = ['pendiente', 'enviado', 'fallido'] as const;

/**
 * Un aviso a un contacto por un canal: uno al enviar la alerta (`alerta`) y otro al pulsar
 * «Estoy a salvo» (`a_salvo`). Se guardan el nombre y la dirección (chat de Telegram o teléfono) tal como
 * estaban en ese momento, así el registro no cambia si después se edita o elimina el contacto.
 */
export const alertDeliveries = sqliteTable(
  'alert_deliveries',
  {
    id: text('id').primaryKey(),
    alertId: text('alert_id')
      .notNull()
      .references(() => alerts.id, { onDelete: 'cascade' }),
    contactId: text('contact_id').references(() => contacts.id, { onDelete: 'set null' }),
    contactName: text('contact_name').notNull(),
    channel: text('channel', { enum: DELIVERY_CHANNELS }).notNull(),
    /** Chat de Telegram (telegram) o teléfono de 10 dígitos (whatsapp). */
    address: text('address').notNull(),
    kind: text('kind', { enum: DELIVERY_KINDS }).notNull(),
    status: text('status', { enum: DELIVERY_STATUSES }).notNull(),
    /** Id del mensaje en el proveedor (message_id de Telegram, SID de Twilio…). */
    providerId: text('provider_id'),
    error: text('error'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [index('alert_deliveries_alert_idx').on(t.alertId, t.kind)],
);

export type DeliveryRow = typeof alertDeliveries.$inferSelect;

/** Ajustes de la alerta: una fila por usuaria. */
export const settings = sqliteTable('settings', {
  userId: text('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  alertMessage: text('alert_message').notNull(),
  shareLocation: integer('share_location', { mode: 'boolean' }).notNull(),
  notifyAuthorities: integer('notify_authorities', { mode: 'boolean' }).notNull(),
  holdDuration: text('hold_duration', { enum: HOLD_DURATIONS }).notNull(),
});

export type UserRow = typeof users.$inferSelect;
export type ContactRow = typeof contacts.$inferSelect;
export type AlertRow = typeof alerts.$inferSelect;
export type SettingsRow = typeof settings.$inferSelect;
