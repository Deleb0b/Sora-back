import { z } from 'zod';

/**
 * Esquemas de cuentas y sesión. Los comparten los formularios de Entrar/Crear cuenta,
 * la capa de servicios, la API simulada y Sora-back (copia en Sora-back/src/schemas).
 */

export const PASSWORD_MIN = 8;
/** Límite práctico para no hashear textos enormes. */
export const PASSWORD_MAX = 128;

export const emailSchema = z
  .string()
  .trim()
  .min(1, 'Escribe tu correo.')
  .max(254, 'El correo es demasiado largo.')
  .toLowerCase()
  .pipe(z.email('Escribe un correo válido, por ejemplo nombre@correo.com.'));

/** Datos para entrar. La contraseña no se valida aquí más que "no vacía": eso lo decide el servidor. */
export const loginInputSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, 'Escribe tu contraseña.').max(PASSWORD_MAX, 'La contraseña es demasiado larga.'),
});

export const nameSchema = z
  .string()
  .trim()
  .min(2, 'Tu nombre debe tener al menos 2 letras.')
  .max(40, 'Tu nombre no puede pasar de 40 caracteres.');

/** Contraseña nueva (crear cuenta o restablecerla): mismas reglas en los dos lugares. */
export const newPasswordSchema = z
  .string()
  .min(PASSWORD_MIN, `La contraseña debe tener al menos ${PASSWORD_MIN} caracteres.`)
  .max(PASSWORD_MAX, 'La contraseña es demasiado larga.');

/** Datos para crear una cuenta. */
export const registerInputSchema = z.object({
  name: nameSchema,
  email: emailSchema,
  password: newPasswordSchema,
});

/** «¿Olvidaste tu contraseña?»: el correo al que se manda el enlace. */
export const forgotPasswordInputSchema = z.object({
  email: emailSchema,
});

/**
 * Restablecer la contraseña con el enlace del correo. El token viene en el enlace (no lo escribe la
 * usuaria); si falta, el formulario ni se muestra.
 */
export const resetPasswordInputSchema = z.object({
  token: z.string().trim().min(1, 'El enlace no es válido. Pide uno nuevo.').max(200, 'El enlace no es válido. Pide uno nuevo.'),
  password: newPasswordSchema,
});

/**
 * Teléfono de la usuaria (opcional). Va en sus alertas para que la red pueda llamarle.
 * Mismo formato que el de los contactos: 10 dígitos de México. Vacío → null.
 */
export const optionalPhoneSchema = z
  .string()
  .trim()
  // null: el formulario envía su salida (vacío → null) y el servidor la valida con este mismo esquema.
  .nullable()
  .transform((v) => (v ?? '').replace(/[\s()-]/g, '').replace(/^\+?52/, ''))
  .pipe(z.union([z.literal(''), z.string().regex(/^\d{10}$/, 'El teléfono debe tener 10 dígitos.')]))
  .transform((v) => (v === '' ? null : v));

/**
 * Cambios de la cuenta (Ajustes → Tu cuenta). Cambiar el correo exige la contraseña actual: con el
 * correo se entra a la cuenta, así que alguien con el teléfono desbloqueado no debe poder cambiarlo.
 * El servidor decide si hace falta (solo cuando el correo es distinto); aquí puede venir vacía.
 */
export const updateAccountInputSchema = z.object({
  name: nameSchema,
  email: emailSchema,
  /** Si no se envía, no cambia. */
  phone: optionalPhoneSchema.optional(),
  currentPassword: z.string().max(PASSWORD_MAX, 'La contraseña es demasiado larga.').optional(),
});

/** Cuenta tal como la devuelve el servidor (nunca incluye la contraseña). */
export const userSchema = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string(),
  phone: z.string().nullable(),
  createdAt: z.iso.datetime(),
});

/** Respuesta de entrar y crear cuenta: la cuenta y el token de sesión. */
export const authResponseSchema = z.object({
  user: userSchema,
  token: z.string().min(1),
});

export type LoginFormValues = z.input<typeof loginInputSchema>;
export type LoginInput = z.output<typeof loginInputSchema>;
export type RegisterFormValues = z.input<typeof registerInputSchema>;
export type RegisterInput = z.output<typeof registerInputSchema>;
export type ForgotPasswordFormValues = z.input<typeof forgotPasswordInputSchema>;
export type ForgotPasswordInput = z.output<typeof forgotPasswordInputSchema>;
export type ResetPasswordFormValues = z.input<typeof resetPasswordInputSchema>;
export type ResetPasswordInput = z.output<typeof resetPasswordInputSchema>;
export type UpdateAccountFormValues = z.input<typeof updateAccountInputSchema>;
export type UpdateAccountInput = z.output<typeof updateAccountInputSchema>;
export type User = z.infer<typeof userSchema>;
export type AuthResponse = z.infer<typeof authResponseSchema>;
