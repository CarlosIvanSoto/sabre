/** `code` of the `SabreWarning` for a history item that Sabre sent without `@Action`. */
export const HISTORY_ENTRY_WITHOUT_ACTION = 'HISTORY_ENTRY_WITHOUT_ACTION';

/**
 * The statuses that `removeAirSegments` deletes if `allowedStatuses` is not passed: `UN` and `HX`,
 * the only ones seen in production in a schedule change. **`HK` is never in the default.**
 */
export const DEFAULT_REMOVABLE_STATUSES: readonly string[] = Object.freeze(['UN', 'HX']);
