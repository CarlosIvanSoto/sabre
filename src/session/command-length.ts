/** Maximum length of `HostCommand`, counted the way Sabre does (see `sabreCommandLength`). */
export const MAX_COMMAND_LENGTH = 1023;
/** Caracteres que Sabre cuenta doble en el largo del comando. */
const DOUBLE_WIDTH = new Set(['!', '%', '$', '&', '¥', '§']);

/**
 * Length of the command the way Sabre counts it: each character counts as 1, except `!`, `%`, `$`,
 * `&`, `¥` and `§`, which count as 2. Over `MAX_COMMAND_LENGTH`, Sabre answers
 * `REQUEST EXCEEDED MAXIMUM LENGTH`.
 */
export function sabreCommandLength(command: string): number {
  let length = 0;
  for (const char of command) length += DOUBLE_WIDTH.has(char) ? 2 : 1;
  return length;
}
