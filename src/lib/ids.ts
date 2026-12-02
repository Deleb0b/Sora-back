import { randomUUID } from 'node:crypto';

/** Ids con prefijo legible, igual que la API simulada del front: `c-…`, `alerta-…`. */
export const createId = (prefix: string) => `${prefix}-${randomUUID()}`;
