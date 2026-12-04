import { z } from 'zod';

/**
 * Esquemas de contactos de emergencia.
 * Son la única fuente de verdad: los usan los formularios (zodResolver),
 * la capa de servicios (validar respuestas), la API simulada y Sora-back (copia).
 *
 * Las alertas se envían por TELEGRAM: cada contacto abre un enlace al bot de Sora y pulsa
 * «Iniciar» para vincularse. El teléfono es opcional; sus funciones (llamar, mensajes,
 * WhatsApp/SMS) están «En proceso».
 *
 * Este archivo no importa otros esquemas a propósito: se copia tal cual a Sora-back, donde los
 * imports relativos necesitan otra extensión.
 */

export const RELATIONS = ['familia', 'pareja', 'amistad', 'trabajo', 'otro'] as const;

export const relationLabels: Record<(typeof RELATIONS)[number], string> = {
  familia: 'Familia',
  pareja: 'Pareja',
  amistad: 'Amistad',
  trabajo: 'Trabajo',
  otro: 'Otro',
};

const PHONE_DIGITS = /^\d{10}$/;
const normalizePhone = (v: string) => v.replace(/[\s()-]/g, '').replace(/^\+?52/, '');

/**
 * Teléfono de México (opcional): 10 dígitos; se aceptan espacios, guiones y +52. Vacío → null.
 * Acepta también null: el formulario convierte el campo vacío en null y el servidor vuelve a validar
 * lo que recibe con este mismo esquema; si no, rechazaría su propia salida.
 */
export const contactPhoneSchema = z
  .string()
  .trim()
  .nullable()
  .transform((v) => normalizePhone(v ?? ''))
  .pipe(z.union([z.literal(''), z.string().regex(PHONE_DIGITS, 'El teléfono debe tener 10 dígitos.')]))
  .transform((v) => (v === '' ? null : v));

/** Datos que captura la usuaria al crear o editar un contacto. */
export const contactInputSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'El nombre debe tener al menos 2 letras.')
    .max(40, 'El nombre no puede pasar de 40 caracteres.'),
  phone: contactPhoneSchema,
  relation: z.enum(RELATIONS, { error: 'Elige la relación con este contacto.' }),
});

/**
 * Vinculación con Telegram:
 * - `linked`: el contacto ya pulsó «Iniciar» en el bot y recibe las alertas.
 * - `link`: enlace para que se vincule (t.me/<bot>?start=…). null si ya está vinculado o si el
 *   servidor no tiene Telegram configurado.
 */
export const telegramStatusSchema = z.object({
  linked: z.boolean(),
  linkedAt: z.iso.datetime().nullable(),
  link: z.url().nullable(),
});

/** Contacto tal como lo devuelve el servidor. */
export const contactSchema = z.object({
  id: z.string(),
  name: z.string(),
  phone: z.string().nullable(),
  relation: z.enum(RELATIONS),
  isPrimary: z.boolean(),
  available: z.boolean(),
  createdAt: z.iso.datetime(),
  telegram: telegramStatusSchema,
});

export const contactListSchema = z.array(contactSchema);

/** Cambios parciales (p. ej. marcar como contacto principal). */
export const contactPatchSchema = contactInputSchema.partial().extend({
  isPrimary: z.boolean().optional(),
});

/** Valores del formulario (antes de transformar) y datos ya validados. */
export type ContactFormValues = z.input<typeof contactInputSchema>;
export type ContactInput = z.output<typeof contactInputSchema>;
export type Contact = z.infer<typeof contactSchema>;
export type ContactPatch = z.infer<typeof contactPatchSchema>;
export type TelegramStatus = z.infer<typeof telegramStatusSchema>;
export type Relation = (typeof RELATIONS)[number];
