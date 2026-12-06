import type { z } from 'zod';

/** Errores de validación por campo (el front los pasa a `setError` de React Hook Form). */
export type FieldErrors = Record<string, string>;

/** Cuerpo de error de la API. Es el mismo formato que espera `ApiError` en el front. */
export interface ApiErrorBody {
  message: string;
  fieldErrors?: FieldErrors;
}

/** Error que se convierte tal cual en una respuesta HTTP (ver el manejador en app.ts). */
export class HttpError extends Error {
  readonly status: number;
  readonly fieldErrors?: FieldErrors;

  constructor(status: number, message: string, fieldErrors?: FieldErrors) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.fieldErrors = fieldErrors;
  }

  toBody(): ApiErrorBody {
    return this.fieldErrors ? { message: this.message, fieldErrors: this.fieldErrors } : { message: this.message };
  }
}

export const notFound = (message: string) => new HttpError(404, message);

/** Convierte un ZodError en 400 con el primer mensaje de cada campo. */
export function validationError(error: z.ZodError): HttpError {
  const fieldErrors: FieldErrors = {};
  for (const issue of error.issues) {
    const key = issue.path.join('.');
    if (key && !fieldErrors[key]) fieldErrors[key] = issue.message;
  }
  return new HttpError(400, 'Revisa los datos marcados.', Object.keys(fieldErrors).length ? fieldErrors : undefined);
}

/** Valida datos de entrada con un esquema de Zod; lanza 400 si no son válidos. */
export function parseInput<S extends z.ZodType>(schema: S, data: unknown): z.output<S> {
  const result = schema.safeParse(data);
  if (!result.success) throw validationError(result.error);
  return result.data;
}

/**
 * true si el error es una violación de UNIQUE de PostgreSQL (código 23505), p. ej. teléfono repetido por
 * una carrera. Drizzle envuelve los errores del driver en DrizzleQueryError: el original va en `cause`.
 */
export function isUniqueViolation(error: unknown): boolean {
  const e = error as { code?: string; cause?: { code?: string } } | null;
  return e?.code === '23505' || e?.cause?.code === '23505';
}
