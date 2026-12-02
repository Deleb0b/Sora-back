import type { Settings } from '../schemas/settings.schema.js';

/** Ajustes con los que empieza una cuenta nueva. */
export const DEFAULT_SETTINGS: Settings = {
  alertMessage: 'Necesito ayuda. Esta es mi ubicación actual, por favor contáctame.',
  shareLocation: true,
  notifyAuthorities: false,
  holdDuration: '3000',
};
