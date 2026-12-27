/**
 * Fechas, horas y aerolíneas ficticias para las fixtures que se graban con datos reales (#310).
 * Trabaja sobre el texto completo de la fixture (sobres, resultados y hallazgos), como
 * `fictionalizeSales` (scripts/lib/daily-sales.mjs), y no deja un desplazamiento fijo que permita
 * recuperar el original: cada valor sale de su posición.
 *
 * Lo enmascarado (`9999-99-99`, `99:99:99`, `XX`) no se toca: no es una fecha, una hora ni una
 * aerolínea válidas.
 */

/** El «hoy» ficticio de las fixtures de producción y de CERT. */
export const FICTIONAL_TODAY = '2026-03-12';

export const pad = (value) => String(value).padStart(2, '0');
export const addDays = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
export const daysBetween = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

const validDate = (date) => {
  const parsed = Date.parse(`${date}T00:00:00Z`);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().startsWith(date);
};
const validTime = (hour, minute, second = '00') => Number(hour) < 24 && Number(minute) < 60 && Number(second) < 60;

/** El día de `recordedAt` de una fixture ya armada (el «hoy» real de la grabación). */
export function recordedDay(text) {
  const day = /"recordedAt": "(\d{4}-\d{2}-\d{2})"/.exec(text)?.[1];
  return day !== undefined && validDate(day) ? day : new Date().toISOString().slice(0, 10);
}

// Fecha con hora opcional (`2026-12-17T04:09:49Z`), o una hora sola (`06:05`, `15:50:00`).
const DATE_TIME =
  /(?<![\d-])(?<date>\d{4}-\d{2}-\d{2})(?:T(?<hour>\d{2}):(?<minute>\d{2})(?::(?<second>\d{2}))?(?<fraction>\.\d+)?(?<zone>Z)?)?(?![\d-])|(?<![\d:.T-])(?<bareHour>\d{2}):(?<bareMinute>\d{2})(?::(?<bareSecond>\d{2}))?(?![\d:])/g;
// La fecha y hora de un `DateTime` de colas, sin año (`12-17T16:46`).
const YEARLESS = /(DateTime=\\?")(\d{2})-(\d{2})T(\d{2}):(\d{2})(?=\\?")/g;

/**
 * Reemplaza fechas y horas reales por unas ficticias y coherentes entre sí. `today` es el día real
 * de la grabación.
 *
 * - Ese día pasa a `2026-03-12`, el anterior a `2026-03-11`; las fechas más viejas, a fechas
 *   lejanas anteriores que solo conservan el orden;
 * - las posteriores (vuelos, vencimientos) pasan a fechas futuras que conservan el orden y la
 *   consecutividad (un vuelo que llega al día siguiente sigue llegando al día siguiente), pero no
 *   la distancia real;
 * - cada hora distinta (del día, sin importar la fecha) pasa a un reloj que arranca a las 08:00 y
 *   conserva el orden. Se conserva la precisión (con o sin segundos) y la `Z`; las fracciones
 *   pasan a ceros.
 */
export function fictionalizeDates(text, { today }) {
  const yesterday = addDays(today, -1);
  const year = today.slice(0, 4);

  // Lo que `DATE_TIME` toma como fecha y hora válidas: `99:99` o `9999-99-99` (enmascarados) no.
  const read = ({ date, hour, minute, second, bareHour, bareMinute, bareSecond }) => {
    const h = hour ?? bareHour;
    const m = minute ?? bareMinute;
    const sec = second ?? bareSecond;
    const dateOk = date === undefined || validDate(date);
    const timeOk = h === undefined || validTime(h, m, sec);
    return dateOk && timeOk ? { date, time: h === undefined ? undefined : `${h}:${m}:${sec ?? '00'}` } : undefined;
  };

  const dates = new Set();
  const times = new Set();
  for (const match of text.matchAll(DATE_TIME)) {
    const value = read(match.groups);
    if (value?.date !== undefined) dates.add(value.date);
    if (value?.time !== undefined) times.add(value.time);
  }
  for (const [, , month, day, hour, minute] of text.matchAll(YEARLESS)) {
    if (validDate(`${year}-${month}-${day}`) && validTime(hour, minute)) {
      dates.add(`${year}-${month}-${day}`);
      times.add(`${hour}:${minute}:00`);
    }
  }

  const older = [...dates].filter((date) => date < yesterday).sort();
  const future = [...dates].filter((date) => date > today).sort();
  const mapped = new Map([
    [today, FICTIONAL_TODAY],
    [yesterday, addDays(FICTIONAL_TODAY, -1)],
  ]);
  older.forEach((date, index) => {
    mapped.set(date, addDays(FICTIONAL_TODAY, -(3 + 9 * (older.length - 1 - index))));
  });
  let previous = today;
  let previousFictional = FICTIONAL_TODAY;
  for (const date of future) {
    // Un día de distancia se conserva; cualquier otra, a una semana.
    previousFictional = addDays(previousFictional, daysBetween(previous, date) === 1 ? 1 : 7);
    previous = date;
    mapped.set(date, previousFictional);
  }
  const date = (real) => mapped.get(real) ?? real;

  const ranks = new Map([...times].sort().map((time, index) => [time, index]));
  const step = Math.max(1, Math.min(7, Math.floor(600 / Math.max(1, ranks.size))));
  const clock = (time) => {
    const minutes = 8 * 60 + step * (ranks.get(time) ?? 0);
    return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
  };

  return text
    .replace(DATE_TIME, (token, ...rest) => {
      const groups = rest.at(-1);
      const value = read(groups);
      if (value === undefined) return token;
      const { fraction = '', zone = '' } = groups;
      const seconds = (groups.second ?? groups.bareSecond) === undefined ? '' : ':00';
      if (value.time === undefined) return date(value.date);
      const clockText = `${clock(value.time)}${seconds}${fraction.replace(/\d/g, '0')}${zone}`;
      return value.date === undefined ? clockText : `${date(value.date)}T${clockText}`;
    })
    .replace(YEARLESS, (token, head, month, day, hour, minute) => {
      const real = `${year}-${month}-${day}`;
      if (!validDate(real) || !validTime(hour, minute)) return token;
      return `${head}${date(real).slice(5)}T${clock(`${hour}:${minute}:00`)}`;
    });
}

/** Marcadores, no pretenden ser códigos asignables. */
const MARKERS = ['ZZ', 'ZY', 'ZX', 'ZW'];
/** Lo que ya es una máscara de la anonimización (o el GDS), no una aerolínea. */
const NOT_AIRLINES = new Set(['XX', 'YY', '9X', '1S']);

// Dónde la anonimización deja el código de la aerolínea (XML y JSON, también escapado) y su nombre.
const CODE_CONTEXTS = [
  /(?:Marketing|Operating)AirlineCode>([A-Z0-9]{2})</g,
  /\\?"(?:airlineCode|operatingAirlineCode|marketingCarrier|operatingCarrier)\\?":\s*\\?"([A-Z0-9]{2})\\?"/g,
  /DisclosureCarrier[^>]*?Code=\\?"([A-Z0-9]{2})\\?"/g,
];
const NAME_CONTEXTS = [/(?<!\/)OperatingAirlineShortName>([^<]+)</g, /\\?"(?:airlineName|operatingAirlineName)\\?":\s*\\?"([^"\\]+)\\?"/g];

/** Los códigos y nombres de aerolínea reales de una fixture, en el orden en que aparecen. */
export function detectAirlines(text) {
  const inOrder = (contexts, accept = () => true) => {
    const hits = contexts.flatMap((context) => [...text.matchAll(context)].map((match) => ({ value: match[1], index: match.index })));
    const values = hits
      .filter(({ value }) => accept(value))
      .sort((a, b) => a.index - b.index)
      .map(({ value }) => value);
    return [...new Set(values)];
  };
  return { codes: inOrder(CODE_CONTEXTS, (code) => !NOT_AIRLINES.has(code)), names: inOrder(NAME_CONTEXTS) };
}

/**
 * Cambia cada aerolínea real (código, número de vuelo, referencia `DC<código>` y nombre) por un
 * marcador ficticio: el mismo para la misma aerolínea. Sin `airlines`, las detecta
 * (`detectAirlines`); con un solo nombre por aerolínea, el nombre i es el de la aerolínea i (los dos van por orden de aparición).
 */
export function fictionalizeAirlines(text, { codes, names } = detectAirlines(text)) {
  const word = '(?<![A-Za-z0-9])';
  let result = text;
  codes.forEach((code, index) => {
    const marker = MARKERS[index] ?? `Z${index}`;
    result = result
      .replace(new RegExp(`${word}${code}(?![A-Za-z0-9])`, 'g'), marker)
      .replace(new RegExp(`${word}${code}(?=\\d{1,4}(?!\\d))`, 'g'), marker)
      .replace(new RegExp(`DC${code}(?![A-Za-z0-9])`, 'g'), `DC${marker}`);
  });
  // El más largo primero, por si un nombre contiene a otro.
  [...names]
    .sort((a, b) => b.length - a.length)
    .forEach((name) => {
      const index = names.indexOf(name);
      result = result.replaceAll(name, `AEROLINEA ${MARKERS[index] ?? `Z${index}`}`);
    });
  return result;
}
