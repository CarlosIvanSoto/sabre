import { describe, expect, it } from 'vitest';

describe('HISTORY_ENTRY_WITHOUT_ACTION', () => {
  it('se importa desde la entrada pública y conserva su valor (#288)', async () => {
    const pkg = await import('../src/index.js');
    expect(pkg.HISTORY_ENTRY_WITHOUT_ACTION).toBe('HISTORY_ENTRY_WITHOUT_ACTION');
  });
});
