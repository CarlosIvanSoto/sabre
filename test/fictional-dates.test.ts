// scripts/lib/fictional-dates.mjs (#310): fechas, horas y aerolíneas ficticias para las fixtures grabadas con datos reales.
import { describe, expect, it } from 'vitest';
import { detectAirlines, fictionalizeAirlines, fictionalizeDates, FICTIONAL_TODAY, recordedDay } from '../scripts/lib/fictional-dates.mjs';

const fictionalize = (text: string, today = '2026-12-17'): string => fictionalizeDates(text, { today });

describe('fictionalizeDates', () => {
  it('el día de la grabación pasa a 2026-03-12 y el anterior a 2026-03-11, consecutivos', () => {
    expect(FICTIONAL_TODAY).toBe('2026-03-12');
    expect(fictionalize('2026-12-16 2026-12-17')).toBe('2026-03-11 2026-03-12');
  });

  it('las fechas viejas quedan antes y en orden; las futuras conservan el orden y la consecutividad', () => {
    const [older, old, , future, next, far] = fictionalize('2026-10-01 2026-11-05 2026-12-17 2027-01-10 2027-01-11 2027-02-20').split(' ') as string[];
    expect(older! < old!).toBe(true);
    expect(old! < '2026-03-11').toBe(true);
    expect(future! > '2026-03-12').toBe(true);
    expect(next).toBe(new Date(Date.parse(`${future}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10));
    expect(far! > next!).toBe(true);
  });

  it('no deja ninguna fecha real', () => {
    expect(fictionalize('2026-12-10 2026-12-17 2026-12-24 2027-01-09')).not.toMatch(/2026-1|2027/);
  });

  it('las horas conservan el orden, la precisión, la Z y pasan a un reloj propio', () => {
    const out = fictionalize('2026-12-17T04:09:49Z 2026-12-17T15:50:00Z 06:05 15:50');
    const [a, b, c, d] = out.split(' ') as string[];
    expect(a).toMatch(/^2026-03-12T\d{2}:\d{2}:\d{2}Z$/);
    expect(b).toMatch(/Z$/);
    expect(a! < b!).toBe(true);
    expect(c).toMatch(/^\d{2}:\d{2}$/);
    expect(c! < d!).toBe(true);
    expect(out).not.toMatch(/04:09|06:05|15:50/);
  });

  it('la misma hora se queda igual en todos sus usos', () => {
    const [a, b] = fictionalize('15:50 y 15:50').split(' y ') as string[];
    expect(a).toBe(b);
  });

  it('las máscaras no se tocan', () => {
    const masked = '9999-99-99 99:99 99:99:99 XX 9X';
    expect(fictionalize(masked)).toBe(masked);
  });

  it('el DateTime sin año de las colas usa el año de la grabación', () => {
    const out = fictionalize('DateTime="12-17T16:46"');
    expect(out).toMatch(/^DateTime="03-12T\d{2}:\d{2}"$/);
    expect(fictionalize('DateTime=\\"12-17T16:46\\"')).toMatch(/^DateTime=\\"03-12T\d{2}:\d{2}\\"$/);
  });
});

describe('recordedDay', () => {
  it('lee recordedAt de la fixture', () => {
    expect(recordedDay('{\n  "recordedAt": "2026-12-17",\n}')).toBe('2026-12-17');
  });
  it('sin recordedAt válido, usa hoy', () => {
    expect(recordedDay('{ "recordedAt": "2026-99-99" }')).toBe(new Date().toISOString().slice(0, 10));
  });
});

describe('fictionalizeAirlines', () => {
  const real =
    '<MarketingAirlineCode>AM</MarketingAirlineCode><OperatingAirlineShortName>AEROMEXICO</OperatingAirlineShortName> AM0628 DCAM <MarketingAirlineCode>AF</MarketingAirlineCode>';

  it('detecta códigos y nombres en orden de aparición', () => {
    expect(detectAirlines(real)).toEqual({ codes: ['AM', 'AF'], names: ['AEROMEXICO'] });
  });

  it('cambia código, número de vuelo, DC<código> y nombre, el mismo marcador para la misma aerolínea', () => {
    const out = fictionalizeAirlines(real);
    expect(out).toBe(
      '<MarketingAirlineCode>ZZ</MarketingAirlineCode><OperatingAirlineShortName>AEROLINEA ZZ</OperatingAirlineShortName> ZZ0628 DCZZ <MarketingAirlineCode>ZY</MarketingAirlineCode>',
    );
  });

  it('no toca lo que solo contiene el código dentro de otra palabra', () => {
    expect(fictionalizeAirlines('<MarketingAirlineCode>AM</MarketingAirlineCode> AMX CAMINO')).toBe(
      '<MarketingAirlineCode>ZZ</MarketingAirlineCode> AMX CAMINO',
    );
  });
});
