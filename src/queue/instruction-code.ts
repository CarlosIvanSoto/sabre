/** Rangos de PIC válidos (`PrefatoryInstructionCode`), según el artículo de selección de colas. */
const INSTRUCTION_CODE_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0, 191],
  [200, 254],
];

/** Si un PIC está en los rangos válidos. */
export function isInstructionCode(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && INSTRUCTION_CODE_RANGES.some(([min, max]) => value >= min && value <= max);
}
