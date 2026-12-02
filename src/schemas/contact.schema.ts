import { z } from 'zod';

/**
 * Esquemas de contactos de emergencia.
 * Son la única fuente de verdad: los usan los formularios (zodResolver),
 * la capa de servicios (validar respuestas), la API simulada y Sora-back (copia).
 *
 * Las alertas se envían por CORREO: es obligatorio. El teléfono es opcional; sus funciones
 * (llamar, mensajes, WhatsApp/SMS) están «En proceso».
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

/** Correo del contacto: a donde llegan las alertas. Se guarda en minúsculas. */
export const contactEmailSchema = z
  .string()
  .trim()
  .min(1, 'Escribe el correo de tu contacto: ahí le llegarán tus alertas.')
  .max(254, 'El correo es demasiado largo.')
  .toLowerCase()
  .pipe(z.email('Escribe un correo válido, por ejemplo nombre@correo.com.'));

/** Datos que captura la usuaria al crear o editar un contacto. */
export const contactInputSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'El nombre debe tener al menos 2 letras.')
    .max(40, 'El nombre no puede pasar de 40 caracteres.'),
  email: contactEmailSchema,
  phone: contactPhoneSchema,
  relation: z.enum(RELATIONS, { error: 'Elige la relación con este contacto.' }),
});

/**
 * Contacto tal como lo devuelve el servidor. `email` puede ser null en contactos creados antes
 * de que el correo fuera obligatorio: no reciben alertas hasta que se les agregue.
 */
export const contactSchema = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  relation: z.enum(RELATIONS),
  isPrimary: z.boolean(),
  available: z.boolean(),
  createdAt: z.iso.datetime(),
  /**
   * Cuándo le llegó el correo de bienvenida («X te agregó a su red»). null = todavía no.
   * Opcional para datos guardados antes de que existiera (API simulada).
   */
  invitedAt: z.iso.datetime().nullable().optional(),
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
export type Relation = (typeof RELATIONS)[number];
