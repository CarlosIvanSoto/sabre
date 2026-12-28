/** `code` del `SabreWarning` de un elemento del historial que Sabre mandó sin `@Action`. */
export const HISTORY_ENTRY_WITHOUT_ACTION = 'HISTORY_ENTRY_WITHOUT_ACTION';

/**
 * Los estados que `removeAirSegments` borra si no se pasa `allowedStatuses`: `UN` y `HX`, los
 * únicos vistos en producción en un cambio de horario. **`HK` nunca entra en el default.**
 */
export const DEFAULT_REMOVABLE_STATUSES: readonly string[] = Object.freeze(['UN', 'HX']);
