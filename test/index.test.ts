import { describe, expect, it } from 'vitest';
import pkg from '../package.json';
import { VERSION } from '../src/index.js';

describe('sabre-client', () => {
  it('exporta la versión del paquete', () => {
    expect(VERSION).toBe(pkg.version);
  });
});
