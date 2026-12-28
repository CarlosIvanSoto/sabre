/** Largo máximo de `HostCommand`, contado como Sabre (ver `sabreCommandLength`). */
export const MAX_COMMAND_LENGTH = 1023;
/** Caracteres que Sabre cuenta doble en el largo del comando. */
const DOUBLE_WIDTH = new Set(['!', '%', '$', '&', '¥', '§']);

/**
 * Largo del comando como lo cuenta Sabre: cada carácter vale 1, salvo `!`, `%`, `$`, `&`, `¥` y
 * `§`, que valen 2. Más de `MAX_COMMAND_LENGTH` y Sabre responde `REQUEST EXCEEDED MAXIMUM LENGTH`.
 */
export function sabreCommandLength(command: string): number {
  let length = 0;
  for (const char of command) length += DOUBLE_WIDTH.has(char) ? 2 : 1;
  return length;
}
