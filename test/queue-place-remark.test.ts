// parseQueuePlaceRemark (#163, A4 de ADR-027). La forma es la de Q-090.
import { describe, expect, it } from 'vitest';
import { parseQueuePlaceRemark } from '../src/index.js';

describe('parseQueuePlaceRemark: las formas de Q-090', () => {
  it.each([
    ['Q1W25SEP146/015', { pcc: 'Q1W', date: '25SEP', queue: 146, pic: 15 }],
    ['HDQ05JUL313/036', { pcc: 'HDQ', date: '05JUL', queue: 313, pic: 36 }],
    ['Q1W15AUG134/015', { pcc: 'Q1W', date: '15AUG', queue: 134, pic: 15 }],
    ['Q1W17AUG146/015', { pcc: 'Q1W', date: '17AUG', queue: 146, pic: 15 }],
  ])('%s', (text, expected) => {
    expect(parseQueuePlaceRemark(text)).toEqual(expected);
  });
});

describe('parseQueuePlaceRemark: PCC de 3 y 4 caracteres', () => {
  it.each([
    ['ABC01JAN0/000', { pcc: 'ABC', date: '01JAN', queue: 0, pic: 0 }],
    ['Z9Z931DEC511/254', { pcc: 'Z9Z9', date: '31DEC', queue: 511, pic: 254 }],
    // Un PCC de 4 que termina en dígito: el día son los 2 dígitos antes del mes.
    ['AB1205JUL50/200', { pcc: 'AB12', date: '05JUL', queue: 50, pic: 200 }],
    ['ABC10OCT7/191', { pcc: 'ABC', date: '10OCT', queue: 7, pic: 191 }],
    ['  ABC10OCT7/011  ', { pcc: 'ABC', date: '10OCT', queue: 7, pic: 11 }],
  ])('%j', (text, expected) => {
    expect(parseQueuePlaceRemark(text)).toEqual(expected);
  });
});

describe('parseQueuePlaceRemark: un texto inválido da null', () => {
  it.each([
    ['', 'vacío'],
    ['Q1W25SEP146', 'sin PIC'],
    ['Q1W25SEP/015', 'sin cola'],
    ['Q1W 25SEP146/015', 'con separadores'],
    ['Q1W25SEP146-015', 'otro separador'],
    ['QW25SEP146/015', 'PCC de 2'],
    ['ABCDE25SEP146/015', 'PCC de 5'],
    ['Q1W5SEP146/015', 'día de un dígito'],
    ['Q1W00SEP146/015', 'día 00'],
    ['Q1W32SEP146/015', 'día 32'],
    ['Q1W25SET146/015', 'mes que no existe'],
    ['q1w25sep146/015', 'minúsculas'],
    ['Q1W25SEP512/015', 'cola 512'],
    ['Q1W25SEP1460/015', 'cola de 4 dígitos'],
    ['Q1W25SEP146/192', 'PIC 192'],
    ['Q1W25SEP146/199', 'PIC 199'],
    ['Q1W25SEP146/255', 'PIC 255'],
    ['Q1W25SEP146/015X', 'texto de más'],
  ])('%j (%s)', (text) => {
    expect(parseQueuePlaceRemark(text)).toBeNull();
  });

  it('un valor que no es string da null sin lanzar', () => {
    for (const value of [undefined, null, 146, { text: 'Q1W25SEP146/015' }]) {
      expect(parseQueuePlaceRemark(value as unknown as string)).toBeNull();
    }
  });
});
