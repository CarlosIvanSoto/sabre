// Parser best-effort del párrafo de cola (un PNR en formato de host). Ver
// ADR-018 (punto 3 y decisiones de la revisión).
import { referenceDay, resolveHostDate } from './host-date.js';

export interface QueueParagraphOptions {
  /**
   * Date used to resolve the year of the dates without one: a `'YYYY-MM-DD'` or a `Date` (the UTC
   * day is taken). Required. See `resolveHostDate`.
   */
  referenceDate: Date | string;
}

/** Queue message at the start of the paragraph: the PIC code and its description (`011  SEE REMARKS`). */
export interface QueueParagraphMessage {
  instructionCode: number;
  text: string;
}

/** A name in the PNR (`1.1TEST/SWS*FSG`). */
export interface QueueParagraphPassenger {
  /** Name number, as is: `'1.1'`. */
  nameNumber: string;
  surname: string;
  givenName?: string;
  /** What follows the `*` of the name. */
  nameRemark?: string;
  /** The name as it arrived, without the number: `'TEST/SWS*FSG'`. */
  text: string;
}

/** What the air and non-air segments of a queue paragraph share. */
export interface QueueParagraphSegmentBase {
  /** Segment number in the PNR. */
  number: number;
  /** ISO date (`'2026-05-22'`), with the year resolved with the `'nearest'` rule. */
  date?: string;
  /** Segment status: `HK`, `HX`, `UN`, `GK`… */
  status: string;
  /** Quantity that goes with the status (`HK1` → `1`). */
  quantity: number;
  /** The line as it arrived, without surrounding spaces. */
  text: string;
}

/** An air segment: ` 1 DL2151E 20MAR 5 MIALGA HK1  0700  1003  /DCDL*HTDHAT /E`. */
export interface QueueParagraphAirSegment extends QueueParagraphSegmentBase {
  kind: 'air';
  airlineCode: string;
  flightNumber: number;
  bookingClass: string;
  fromAirportCode: string;
  toAirportCode: string;
  /** Local departure time, in 24 hours (`'07:00'`). */
  departureTime?: string;
  /** Local arrival time, in 24 hours. It can be on another day: the host does not always mark it. */
  arrivalTime?: string;
}

/** A non-air segment with a date: `2  CAR ZE 22APR Q GK1  DFW/24APR/…`. */
export interface QueueParagraphOtherSegment extends QueueParagraphSegmentBase {
  kind: 'other';
  /** Host segment type: `CAR`, `OTH`… */
  segmentType: string;
  vendorCode: string;
}

export type QueueParagraphSegment = QueueParagraphAirSegment | QueueParagraphOtherSegment;

/** An entry of the ticketing field (`TKT/TIME LIMIT`). */
export interface QueueParagraphTicketingEntry {
  /** Entry number: `1` in `1.T-13MAY-X6R3*N18`. */
  number: number;
  /** `'T-'`, `'TAW'` (or `TAC`, `TAM`, `TAT`, `TAX`), or `'TE'`/`'TK'` for a ticket line. */
  code: string;
  /** ISO date of the entry, with the year resolved with the `'nearest'` rule. */
  date?: string;
  pseudoCityCode?: string;
  agentSine?: string;
  /** Ticket number of a `TE` or `TK` line. */
  ticketNumber?: string;
  /** The entry as it arrived, without the number: `'T-13MAY-X6R3*N18'`. */
  text: string;
}

export interface QueueParagraphTicketing {
  entries: QueueParagraphTicketingEntry[];
  /** `true` if any entry is a ticket line (`TE` or `TK`, with a number). */
  issued: boolean;
}

/**
 * The `RECEIVED FROM - …` line and the signature line of the PNR
 * (`<PCC>.<PCC>*<agent> HHMM/DDMMMYY <locator> H`). The signature is that of the last change.
 */
export interface QueueParagraphReceivedFrom {
  /** What follows `RECEIVED FROM - `. */
  name?: string;
  /** The first PCC of the signature. */
  pseudoCityCode?: string;
  /** The agent sine, what follows the `*`. */
  agentSine?: string;
  /** Date and time of the signature, `'YYYY-MM-DDTHH:mm'`. Without a year, it is resolved backward. */
  receivedAt?: string;
  locator?: string;
}

export interface QueueParagraph {
  messages: QueueParagraphMessage[];
  passengers: QueueParagraphPassenger[];
  segments: QueueParagraphSegment[];
  /** The ticketing field, if the paragraph has the `TKT/TIME LIMIT` section. */
  ticketing?: QueueParagraphTicketing;
  /** The received-from line and the signature, if either of them is there. */
  receivedFrom?: QueueParagraphReceivedFrom;
  /** The lines that were not recognized, as is and in order. Empty lines are not included. */
  unparsed: string[];
}

const MESSAGE = /^\s*(\d{3})\s{2,}(\S.*?)\s*$/;
const PASSENGER_LINE = /^\s*\d+\.\d+[A-Z]/;
const PASSENGER_SPLIT = /\s+(?=\d+\.\d+[A-Z])/;
const PASSENGER = /^(\d+\.\d+)([^/*]+?)\s*(?:\/([^*]*?))?\s*(?:\*(.*?))?\s*$/;
const AIR_SEGMENT = /^\s*(\d{1,2})\s+([A-Z0-9]{2})\s*(\d{1,4})([A-Z])\s+(\d{2}[A-Z]{3})\s+[A-Z0-9]\s+([A-Z]{3})([A-Z]{3})\s+([A-Z]{2})(\d{1,3})(?=\s|$)(.*)$/;
const SEGMENT_TIMES = /^\s+(\d{3,4}[APNM]?)\s+(\d{3,4}[APNM]?)(?=\s|$)/;
const OTHER_SEGMENT = /^\s*(\d{1,2})\s+([A-Z]{3})\s+([A-Z0-9]{2})\s+(\d{2}[A-Z]{3})\s+[A-Z0-9]\s+([A-Z]{2})(\d{1,3})(?=\s|$)/;
const NO_ITINERARY = /^\s*NO ITIN\s*$/;
const TICKETING_HEADER = /^\s*TKT\/TIME LIMIT\s*$/;
const TICKETING_ENTRY = /^\s*(\d+)\.(.*?)\s*$/;
const TICKETED = /^T-(\d{2}[A-Z]{3})?(?:-([A-Z0-9]{3,4})\*([A-Z0-9]+))?(?:\/.*)?$/;
const ARRANGEMENT = /^(TA[WCMTX])([A-Z0-9]{3,4})?(\d{2}[A-Z]{3})?\d{0,3}\/.*$/;
const TICKET = /^(TE|TK)\s+(\d{13})\b/;
const RECEIVED = /^\s*RECEIVED FROM -\s?(.*?)\s*$/;
const SIGNATURE = /^\s*([A-Z0-9]{3,4})\.(\S+)\s+(\d{2})(\d{2})\/(\d{2}[A-Z]{3}\d{2})\s+([A-Z0-9]{6})\s+H\s*$/;

/** En qué parte del párrafo va el parser: cada sección solo se reconoce hasta que empieza la siguiente. */
const Phase = { Messages: 0, Passengers: 1, Segments: 2, Body: 3 } as const;
type Phase = (typeof Phase)[keyof typeof Phase];

/**
 * Reads a queue paragraph (`QueueItem.paragraph`) and extracts the standard sections of a PNR in
 * host format: the queue messages, the names, the segments with their status, the ticketing field
 * and the received-from line with the signature.
 *
 * **It is best-effort**: the host format has no contract. A line it does not recognize goes to
 * `unparsed`, and it never throws because of the content of the paragraph. It only throws
 * `TypeError` if `lines` is not an array or if `referenceDate` is missing or not valid.
 *
 * **It does not extract** the deadlines that the airline writes in free text (`ADTK BY`, `BEFORE`
 * in remarks, SSR or OSI): each airline sets its own format. Those lines go to `unparsed`.
 *
 * Dates come out as ISO strings without a time zone. Segments and ticketing take the date closest
 * to `referenceDate` within ±6 months, and the signature is resolved backward.
 *
 * **Versioning**: a line moving from `unparsed` to a new field is a minor change. A change in the
 * shape of an existing field is major.
 */
export function parseQueueParagraph(lines: readonly string[], options: QueueParagraphOptions): QueueParagraph {
  if (!Array.isArray(lines)) throw new TypeError('sabre-client: lines must be an array of strings');
  if (typeof options !== 'object' || options === null) {
    throw new TypeError("sabre-client: referenceDate is required, as 'YYYY-MM-DD' or a valid Date");
  }
  const { referenceDate } = options;
  referenceDay(referenceDate);

  const result: QueueParagraph = { messages: [], passengers: [], segments: [], unparsed: [] };
  const signatureIndex = lastSignatureIndex(lines);
  let phase: Phase = Phase.Messages;
  let inTicketing = false;

  lines.forEach((value, index) => {
    const line = typeof value === 'string' ? value : '';
    if (line.trim() === '') return;

    if (index === signatureIndex) {
      result.receivedFrom = { ...result.receivedFrom, ...parseSignature(line, referenceDate) };
      return;
    }

    if (inTicketing) {
      const entry = TICKETING_ENTRY.exec(line);
      if (entry !== null) {
        const parsed = parseTicketingEntry(Number(entry[1]), entry[2]!, referenceDate);
        if (parsed === undefined) result.unparsed.push(line);
        else result.ticketing!.entries.push(parsed);
        return;
      }
      inTicketing = false;
    }

    if (TICKETING_HEADER.test(line)) {
      phase = Phase.Body;
      inTicketing = true;
      result.ticketing ??= { entries: [], issued: false };
      return;
    }

    const received = RECEIVED.exec(line);
    if (received !== null) {
      phase = Phase.Body;
      result.receivedFrom = { ...result.receivedFrom, ...(received[1] !== '' && { name: received[1]! }) };
      return;
    }

    if (phase === Phase.Messages) {
      const message = MESSAGE.exec(line);
      if (message !== null) {
        result.messages.push({ instructionCode: Number(message[1]), text: message[2]! });
        return;
      }
    }

    if (phase <= Phase.Passengers && PASSENGER_LINE.test(line)) {
      const passengers = parsePassengers(line);
      if (passengers !== undefined) {
        phase = Phase.Passengers;
        result.passengers.push(...passengers);
        return;
      }
    }

    if (phase <= Phase.Segments) {
      if (NO_ITINERARY.test(line)) {
        phase = Phase.Segments;
        return;
      }
      const segment = parseSegment(line, referenceDate);
      if (segment !== undefined) {
        phase = Phase.Segments;
        result.segments.push(segment);
        return;
      }
    }

    result.unparsed.push(line);
  });

  if (result.ticketing !== undefined) {
    result.ticketing.issued = result.ticketing.entries.some((entry) => entry.ticketNumber !== undefined);
  }
  return result;
}

function parsePassengers(line: string): QueueParagraphPassenger[] | undefined {
  const passengers: QueueParagraphPassenger[] = [];
  for (const part of line.trim().split(PASSENGER_SPLIT)) {
    const match = PASSENGER.exec(part);
    if (match === null) return undefined;
    const [, nameNumber, surname, givenName, nameRemark] = match;
    passengers.push({
      nameNumber: nameNumber!,
      surname: surname!.trim(),
      ...(givenName !== undefined && givenName !== '' && { givenName }),
      ...(nameRemark !== undefined && nameRemark !== '' && { nameRemark }),
      text: part.slice(nameNumber!.length).trim(),
    });
  }
  return passengers;
}

function parseSegment(line: string, referenceDate: Date | string): QueueParagraphSegment | undefined {
  const air = AIR_SEGMENT.exec(line);
  if (air !== null) {
    const [, number, airlineCode, flightNumber, bookingClass, date, from, to, status, quantity, rest] = air;
    const times = SEGMENT_TIMES.exec(rest!);
    const departureTime = times === null ? undefined : hostTime(times[1]!);
    const arrivalTime = times === null ? undefined : hostTime(times[2]!);
    return {
      kind: 'air',
      number: Number(number),
      ...withDate(date!, referenceDate),
      status: status!,
      quantity: Number(quantity),
      airlineCode: airlineCode!,
      flightNumber: Number(flightNumber),
      bookingClass: bookingClass!,
      fromAirportCode: from!,
      toAirportCode: to!,
      ...(departureTime !== undefined && { departureTime }),
      ...(arrivalTime !== undefined && { arrivalTime }),
      text: line.trim(),
    };
  }

  const other = OTHER_SEGMENT.exec(line);
  if (other === null) return undefined;
  const [, number, segmentType, vendorCode, date, status, quantity] = other;
  return {
    kind: 'other',
    number: Number(number),
    ...withDate(date!, referenceDate),
    status: status!,
    quantity: Number(quantity),
    segmentType: segmentType!,
    vendorCode: vendorCode!,
    text: line.trim(),
  };
}

function parseTicketingEntry(number: number, text: string, referenceDate: Date | string): QueueParagraphTicketingEntry | undefined {
  const ticketed = TICKETED.exec(text);
  if (ticketed !== null) {
    const [, date, pseudoCityCode, agentSine] = ticketed;
    return {
      number,
      code: 'T-',
      ...(date !== undefined && withDate(date, referenceDate)),
      ...(pseudoCityCode !== undefined && { pseudoCityCode }),
      ...(agentSine !== undefined && { agentSine }),
      text,
    };
  }

  const arrangement = ARRANGEMENT.exec(text);
  if (arrangement !== null) {
    const [, code, pseudoCityCode, date] = arrangement;
    return {
      number,
      code: code!,
      ...(date !== undefined && withDate(date, referenceDate)),
      ...(pseudoCityCode !== undefined && { pseudoCityCode }),
      text,
    };
  }

  const ticket = TICKET.exec(text);
  if (ticket !== null) return { number, code: ticket[1]!, ticketNumber: ticket[2]!, text };
  return undefined;
}

/** La firma, si hay una, es la última línea con ese formato. Las anteriores van a `unparsed`. */
function lastSignatureIndex(lines: readonly string[]): number {
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = lines[index];
    if (typeof line === 'string' && SIGNATURE.test(line)) return index;
  }
  return -1;
}

function parseSignature(line: string, referenceDate: Date | string): QueueParagraphReceivedFrom {
  const [, pseudoCityCode, sign, hours, minutes, date, locator] = SIGNATURE.exec(line)!;
  const agentSine = /\*([A-Z0-9]+)$/.exec(sign!)?.[1];
  const day = Number(hours) <= 23 && Number(minutes) <= 59 ? resolveHostDate(date!, referenceDate) : undefined;
  return {
    pseudoCityCode: pseudoCityCode!,
    ...(agentSine !== undefined && { agentSine }),
    ...(day !== undefined && { receivedAt: `${day}T${hours}:${minutes}` }),
    locator: locator!,
  };
}

function withDate(text: string, referenceDate: Date | string): { date?: string } {
  const date = resolveHostDate(text, referenceDate, { direction: 'nearest' });
  return date === undefined ? {} : { date };
}

/**
 * Hora del host en 24 horas: `0700` y `1003` tal cual, y con sufijo `A` (a. m.), `P` (p. m.),
 * `N` (mediodía) o `M` (medianoche): `740P` → `19:40`, `1200N` → `12:00`.
 */
function hostTime(text: string): string | undefined {
  const match = /^(\d{1,2})(\d{2})([APNM])?$/.exec(text);
  if (match === null) return undefined;
  let hours = Number(match[1]);
  const minutes = Number(match[2]);
  const suffix = match[3];
  if (minutes > 59) return undefined;
  if (suffix === undefined) {
    if (hours > 23) return undefined;
  } else {
    if (hours < 1 || hours > 12) return undefined;
    if (suffix === 'A' || suffix === 'M') hours %= 12;
    else if (suffix === 'P') hours = (hours % 12) + 12;
    else if (hours !== 12) return undefined;
  }
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}
