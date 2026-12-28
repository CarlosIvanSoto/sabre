// Los candados y la anonimización de scripts/validate-update-reservation.mjs (#272): lo que se puede
// probar sin Sabre. Los sobres son las fixtures sintéticas de U.1 con datos "reales" inventados
// encima (nombre, localizadores, PCC, teléfono, correo, ReceivedFrom).
import { describe, expect, it } from 'vitest';
import {
  getReservationPayload as sdkGetReservationPayload,
  ignoreTransactionRequest as sdkIgnoreTransactionRequest,
} from '../src/reservation/stl-reservation.js';
import { createAnonymizer } from '../src/testing/anonymize.js';
import getFixture from './fixtures/get-reservation.synthetic-guide.json';
import {
  aaaCommand,
  aaaScreenValues,
  anonymizeAaaScreen,
  compareSegmentIds,
  contextChangePayload,
  createScrubber,
  describeError,
  errorMentions,
  firstReadError,
  formatReadError,
  formatStlErrors,
  getReservationPayload,
  getReservationRequest,
  ignoreTransactionRequest,
  isPcc,
  parseContextChange,
  parseAaaScreen,
  pccAliasText,
  previewUpdate,
  readAfterAaa,
  readCandidates,
  readStateful,
  readStlReservation,
  reservationOfError,
  resolveScanRequestType,
  resolveSessionContext,
  resolveSessionPcc,
  receivedFromShape,
  resolvePlan,
  scanRow,
  scrubFixture,
  statusCounts,
} from '../scripts/lib/update-reservation.mjs';

const base = { SABRE_ENVIRONMENT: 'production' };

describe('resolvePlan', () => {
  it('lee por defecto: colas 5 y 6, hasta 5 PNR, sin escribir', () => {
    expect(resolvePlan({})).toEqual({ step: 'read', environment: 'sandbox', write: false, scanRequestType: 'Trip', queues: [5, 6], scan: 5 });
    expect(resolvePlan({ ...base, SABRE_UPDATE_LOCATOR: 'abc123', SABRE_UPDATE_QUEUES: '5', SABRE_UPDATE_SCAN: '10' })).toMatchObject({
      step: 'read',
      locator: 'ABC123',
      queues: [5],
      scan: 10,
      write: false,
    });
  });

  it('rechaza un candado en la lectura y valores inválidos', () => {
    expect(resolvePlan({ ...base }, ['--write=read:ABC123']).error).toMatch(/no va con SABRE_UPDATE_STEP=read/);
    expect(resolvePlan({ SABRE_ENVIRONMENT: 'cert' }).error).toMatch(/sandbox o production/);
    expect(resolvePlan({ SABRE_UPDATE_STEP: 'delete' }).error).toMatch(/SABRE_UPDATE_STEP/);
    expect(resolvePlan({ SABRE_UPDATE_LOCATOR: 'ABC12' }).error).toMatch(/6 letras/);
    expect(resolvePlan({ SABRE_UPDATE_SCAN: '50' }).error).toMatch(/1 a 20/);
    expect(resolvePlan({ SABRE_UPDATE_QUEUES: '5,x' }).error).toMatch(/numéricas/);
  });

  it('scan lee las colas sin localizador y nunca escribe', () => {
    expect(resolvePlan({ ...base, SABRE_UPDATE_STEP: 'scan', SABRE_UPDATE_QUEUES: '5', SABRE_UPDATE_SCAN: '20' })).toEqual({
      step: 'scan',
      environment: 'production',
      write: false,
      scanRequestType: 'Trip',
      queues: [5],
      scan: 20,
    });
    expect(resolvePlan({ ...base, SABRE_UPDATE_STEP: 'scan', SABRE_UPDATE_LOCATOR: 'ABC123' }).error).toMatch(/scan no usa SABRE_UPDATE_LOCATOR/);
    expect(resolvePlan({ ...base, SABRE_UPDATE_STEP: 'scan' }, ['--write=scan:ABC123']).error).toMatch(/no va con SABRE_UPDATE_STEP=scan/);
    expect(resolvePlan({ ...base, SABRE_UPDATE_STEP: 'scan', SABRE_UPDATE_SCAN: '0' }).error).toMatch(/1 a 20/);
    expect(resolvePlan({ ...base, SABRE_UPDATE_STEP: 'scan', SABRE_UPDATE_SCAN: '21' }).error).toMatch(/1 a 20/);
  });

  it('confirm y remove sin candado son en seco, con el candado que incluye los ids', () => {
    const confirm = resolvePlan({ ...base, SABRE_UPDATE_STEP: 'confirm', SABRE_UPDATE_LOCATOR: 'ABC123', SABRE_UPDATE_EXPECTED_IDS: '10, 8' });
    expect(confirm).toEqual({
      step: 'confirm',
      environment: 'production',
      locator: 'ABC123',
      segmentIds: ['10', '8'],
      lock: 'confirm:ABC123:10,8',
      write: false,
    });
    const remove = resolvePlan({
      ...base,
      SABRE_UPDATE_STEP: 'remove',
      SABRE_UPDATE_LOCATOR: 'ABC123',
      SABRE_UPDATE_SEGMENT_IDS: '8',
      SABRE_UPDATE_RECEIVED_FROM: ' BX3 ',
    });
    expect(remove).toMatchObject({ step: 'remove', segmentIds: ['8'], receivedFrom: 'BX3', lock: 'remove:ABC123:8', write: false });
    expect(
      resolvePlan({ ...base, SABRE_UPDATE_STEP: 'remove', SABRE_UPDATE_LOCATOR: 'ABC123', SABRE_UPDATE_SEGMENT_IDS: '8', SABRE_UPDATE_RECEIVED_FROM: '  ' })
        .error,
    ).toMatch(/no puede ir vacío/);
  });

  it('escribe solo con --write exacto en argv, en producción y con ReceivedFrom', () => {
    const env = { ...base, SABRE_UPDATE_STEP: 'confirm', SABRE_UPDATE_LOCATOR: 'ABC123', SABRE_UPDATE_EXPECTED_IDS: '8,10', SABRE_UPDATE_RECEIVED_FROM: 'BX3' };
    expect(resolvePlan(env, ['--write=confirm:ABC123:8,10'])).toMatchObject({ write: true, receivedFrom: 'BX3', lock: 'confirm:ABC123:8,10' });
    for (const lock of [
      'confirm:ABC123',
      'confirm:ABC123:10,8',
      'confirm:ABC123:8',
      'confirm:XYZ999:8,10',
      'remove:ABC123:8,10',
      'confirm',
      'yes',
      '',
      'confirm:abc123:8,10',
    ]) {
      expect(resolvePlan(env, [`--write=${lock}`]).error, lock).toMatch(/candado no cuadra/);
    }
    expect(resolvePlan({ ...env, SABRE_ENVIRONMENT: 'sandbox' }, ['--write=confirm:ABC123:8,10']).error).toMatch(/producción/);
    const { SABRE_UPDATE_RECEIVED_FROM: _, ...withoutReceivedFrom } = env;
    expect(resolvePlan(withoutReceivedFrom, ['--write=confirm:ABC123:8,10']).error).toMatch(
      /falta SABRE_UPDATE_RECEIVED_FROM: la escritura no tiene default \(p\. ej\. SABRE_UPDATE_RECEIVED_FROM=BX3\)/,
    );
  });

  it('el candado no sale del entorno y argv no acepta otra cosa', () => {
    const env = { ...base, SABRE_UPDATE_STEP: 'confirm', SABRE_UPDATE_LOCATOR: 'ABC123', SABRE_UPDATE_EXPECTED_IDS: '8', SABRE_UPDATE_RECEIVED_FROM: 'BX3' };
    // El candado de antes, en el entorno (un `export` o .env.production), es un error incluso en la lectura.
    expect(resolvePlan({ ...env, SABRE_UPDATE_WRITE: 'confirm:ABC123:8' }).error).toMatch(/SABRE_UPDATE_WRITE ya no se acepta/);
    expect(resolvePlan({ ...base, SABRE_UPDATE_WRITE: '' }).error).toMatch(/SABRE_UPDATE_WRITE ya no se acepta/);
    expect(resolvePlan({ ...env, SABRE_UPDATE_WRITE: 'confirm:ABC123:8' }, ['--write=confirm:ABC123:8']).error).toMatch(/SABRE_UPDATE_WRITE ya no se acepta/);
    expect(resolvePlan(env, ['--write=confirm:ABC123:8', '--write=confirm:ABC123:8']).error).toMatch(/una sola vez/);
    expect(resolvePlan(env, ['--write', 'confirm:ABC123:8']).error).toMatch(/va pegado/);
    expect(resolvePlan(env, ['--dry-run']).error).toMatch(/argumento desconocido: --dry-run/);
    expect(resolvePlan(env, ['confirm:ABC123:8']).error).toMatch(/argumento desconocido/);
  });

  it('pide localizador e ids en las escrituras', () => {
    expect(resolvePlan({ ...base, SABRE_UPDATE_STEP: 'confirm', SABRE_UPDATE_EXPECTED_IDS: '8' }).error).toMatch(/falta SABRE_UPDATE_LOCATOR/);
    expect(resolvePlan({ ...base, SABRE_UPDATE_STEP: 'confirm', SABRE_UPDATE_LOCATOR: 'ABC123' }).error).toMatch(/falta SABRE_UPDATE_EXPECTED_IDS/);
    expect(resolvePlan({ ...base, SABRE_UPDATE_STEP: 'remove', SABRE_UPDATE_LOCATOR: 'ABC123' }).error).toMatch(/falta SABRE_UPDATE_SEGMENT_IDS/);
    expect(resolvePlan({ ...base, SABRE_UPDATE_STEP: 'remove', SABRE_UPDATE_LOCATOR: 'ABC123', SABRE_UPDATE_SEGMENT_IDS: '8,a' }).error).toMatch(/numéricos/);
    expect(resolvePlan({ ...base, SABRE_UPDATE_STEP: 'remove', SABRE_UPDATE_LOCATOR: 'ABC123', SABRE_UPDATE_SEGMENT_IDS: '8,8' }).error).toMatch(/repetidos/);
  });

  it('la vista previa usa BX3 de ejemplo si falta ReceivedFrom', () => {
    const plan = resolvePlan({ ...base, SABRE_UPDATE_STEP: 'confirm', SABRE_UPDATE_LOCATOR: 'ABC123', SABRE_UPDATE_EXPECTED_IDS: '10' });
    expect(previewUpdate(plan)).toContain('<ReceivedFrom><Name>BX3</Name></ReceivedFrom>');
    const named = resolvePlan({
      ...base,
      SABRE_UPDATE_STEP: 'confirm',
      SABRE_UPDATE_LOCATOR: 'ABC123',
      SABRE_UPDATE_EXPECTED_IDS: '10',
      SABRE_UPDATE_RECEIVED_FROM: 'BX3 JPEREZ',
    });
    expect(previewUpdate(named)).toContain('<ReceivedFrom><Name>BX3 JPEREZ</Name></ReceivedFrom>');
  });

  it('la vista previa trae el item de cada paso', () => {
    const confirm = resolvePlan({ ...base, SABRE_UPDATE_STEP: 'confirm', SABRE_UPDATE_LOCATOR: 'ABC123', SABRE_UPDATE_EXPECTED_IDS: '10' });
    expect(previewUpdate(confirm)).toContain('<Action>CONFIRM-ALL</Action>');
    const remove = resolvePlan({ ...base, SABRE_UPDATE_STEP: 'remove', SABRE_UPDATE_LOCATOR: 'ABC123', SABRE_UPDATE_SEGMENT_IDS: '8,12' });
    expect(previewUpdate(remove)).toContain('<ProductUpdate id="8" op="D"/>');
    expect(previewUpdate(remove)).toContain('<ProductUpdate id="12" op="D"/>');
  });
});

describe('getReservationPayload (Retrieve Itinerary 1.19.22: Stateless es solo para aerolíneas)', () => {
  it('Stateful es el del SDK, byte a byte', () => {
    expect(getReservationPayload('ABC123')).toBe(sdkGetReservationPayload('ABC123'));
    expect(getReservationPayload('ABC123', 'Stateful')).toBe(
      '<GetReservationRQ Version="1.19.0" xmlns="http://webservices.sabre.com/pnrbuilder/v1_19"><Locator>ABC123</Locator><RequestType>Stateful</RequestType><ReturnOptions><SubjectAreas><SubjectArea>FULL</SubjectArea></SubjectAreas></ReturnOptions></GetReservationRQ>',
    );
  });

  it('Trip: Locator, RequestType y ReturnOptions (ViewName Full, ResponseFormat STL), en el orden del XSD', () => {
    const trip = getReservationPayload('ABC123', 'Trip');
    expect(trip).toBe(
      '<GetReservationRQ Version="1.19.0" xmlns="http://webservices.sabre.com/pnrbuilder/v1_19"><Locator>ABC123</Locator><RequestType>Trip</RequestType><ReturnOptions><ViewName>Full</ViewName><ResponseFormat>STL</ResponseFormat></ReturnOptions></GetReservationRQ>',
    );
    // GetReservationSTLRQ_v1.19.22.xsd: la secuencia es Locator, SnapshotID, RequestType, CreateDate,
    // ReturnOptions…; ReturnOptions es SubjectAreas?, ViewName?, ResponseFormat?, PriceQuote?.
    const order = (xml: string, names: string[]) => names.map((n) => xml.indexOf(`<${n}>`));
    const top = order(trip, ['Locator', 'RequestType', 'ReturnOptions']);
    expect(top.every((i) => i > 0)).toBe(true);
    expect([...top].sort((a, b) => a - b)).toEqual(top);
    const options = order(trip, ['ViewName', 'ResponseFormat']);
    expect(options[0]).toBeLessThan(options[1]!);
  });

  it('nunca arma Stateless, otro tipo ni un localizador sin forma de PNR', () => {
    for (const bad of ['Stateless', 'stateless', 'trip', 'StatefulX', '']) expect(() => getReservationPayload('ABC123', bad), bad).toThrow(TypeError);
    expect(() => getReservationPayload('ABC123', 'Stateless')).toThrow(/solo para aerolíneas/);
    for (const bad of ['ABC12', 'abc123', 'ABC123</Locator>', '']) expect(() => getReservationPayload(bad, 'Trip'), bad).toThrow(/6 letras/);
  });

  it('getReservationRequest: idempotente, por updateReservation', () => {
    expect(getReservationRequest('ABC123', 'Trip', 'reservation.scan')).toEqual({
      service: 'updateReservation',
      action: 'GetReservationRQ',
      payload: getReservationPayload('ABC123', 'Trip'),
      idempotent: true,
      operation: 'reservation.scan',
    });
  });

  it('ignoreTransactionRequest es el del SDK', () => {
    expect(ignoreTransactionRequest('reservation.scan.ignore')).toEqual(sdkIgnoreTransactionRequest('reservation.scan.ignore'));
  });
});

describe('resolveScanRequestType (SABRE_SCAN_REQUEST_TYPE)', () => {
  it('trip por defecto en scan y read; stateful si se pide', () => {
    expect(resolvePlan({ ...base, SABRE_UPDATE_STEP: 'scan' })).toMatchObject({ scanRequestType: 'Trip' });
    expect(resolvePlan({ ...base, SABRE_UPDATE_STEP: 'scan', SABRE_SCAN_REQUEST_TYPE: 'trip' })).toMatchObject({ scanRequestType: 'Trip' });
    expect(resolvePlan({ ...base, SABRE_UPDATE_STEP: 'scan', SABRE_SCAN_REQUEST_TYPE: 'Stateful' })).toMatchObject({ scanRequestType: 'Stateful' });
    expect(resolvePlan({ ...base, SABRE_SCAN_REQUEST_TYPE: 'stateful' })).toMatchObject({ step: 'read', scanRequestType: 'Stateful' });
    expect(resolveScanRequestType({ SABRE_SCAN_REQUEST_TYPE: '' }, 'scan')).toEqual({ requestType: 'Trip' });
  });

  it('stateless es un error con su razón, también en mayúsculas', () => {
    for (const value of ['stateless', 'Stateless', 'STATELESS', ' stateless ']) {
      expect(resolvePlan({ ...base, SABRE_UPDATE_STEP: 'scan', SABRE_SCAN_REQUEST_TYPE: value }).error, value).toMatch(/airlines only/);
    }
    expect(resolvePlan({ ...base, SABRE_SCAN_REQUEST_TYPE: 'stateless' }).error).toMatch(/No se abrió sesión/);
  });

  it('rechaza otros valores y la variable en confirm o remove (leen Stateful, como el SDK)', () => {
    expect(resolvePlan({ ...base, SABRE_UPDATE_STEP: 'scan', SABRE_SCAN_REQUEST_TYPE: 'full' }).error).toMatch(/trip o stateful/);
    const confirm = { ...base, SABRE_UPDATE_STEP: 'confirm', SABRE_UPDATE_LOCATOR: 'ABC123', SABRE_UPDATE_EXPECTED_IDS: '8' };
    expect(resolvePlan(confirm)).not.toHaveProperty('scanRequestType');
    expect(resolvePlan({ ...confirm, SABRE_SCAN_REQUEST_TYPE: 'trip' }).error).toMatch(/solo va con SABRE_UPDATE_STEP=scan o read/);
    expect(resolveScanRequestType({ SABRE_SCAN_REQUEST_TYPE: 'trip' }, 'remove').error).toMatch(/remove lee siempre Stateful/);
    expect(resolveScanRequestType({}, 'confirm')).toEqual({});
  });
});

const tkUn = getFixture.responses.find((r) => r.label === 'tk-un')!.body;
/** El sobre sintético con datos que parecen reales. */
const realistic = tkUn
  .replace('<stl19:RecordLocator>AAAAAA</stl19:RecordLocator>', '<stl19:RecordLocator>QWERTZ</stl19:RecordLocator>')
  .replaceAll('DCB6*AAAAAB', 'DCB6*JKLMNP')
  .replace('<eb:CPAId>XXXX</eb:CPAId>', '<eb:CPAId>P8QA</eb:CPAId>')
  .replace('PseudoCityCode="XXXX"', 'PseudoCityCode="P8QA"')
  .replace('AgentSine="AAA"', 'AgentSine="ZQ7"')
  .replace('<stl19:LastName>PASAJERO</stl19:LastName>', '<stl19:LastName>GUTIÉRREZ</stl19:LastName>')
  .replace('<stl19:FirstName>UNO</stl19:FirstName>', '<stl19:FirstName>MARÍA JOSÉ</stl19:FirstName>')
  .replace('<stl19:Name>TEST</stl19:Name>', '<stl19:Name>LUPITA ROMERO</stl19:Name>')
  .replace('<stl19:Number>0000000</stl19:Number>', '<stl19:Number>5512345678</stl19:Number>')
  .replace(
    '<stl19:EmailAddresses/>',
    '<stl19:EmailAddresses><stl19:EmailAddress id="12"><stl19:Address>maria.g@example.com</stl19:Address></stl19:EmailAddress></stl19:EmailAddresses>',
  )
  .replace('<stl19:Text>12354</stl19:Text>', '<stl19:Text>PAX VIP &amp; TKT 0012345678901</stl19:Text>');

function scrubberFor() {
  const anonymizer = createAnonymizer({ secrets: ['P8QA'] });
  return { anonymizer, scrub: createScrubber({ aliasOf: anonymizer.aliasOf, secrets: ['P8QA'] }) };
}

describe('createScrubber', () => {
  it('no deja datos reales en el GetReservationRS', () => {
    const { anonymizer, scrub } = scrubberFor();
    const out = scrub.xml(realistic);
    for (const real of [
      'QWERTZ',
      'JKLMNP',
      'P8QA',
      'ZQ7',
      'GUTIÉRREZ',
      'MARÍA',
      'LUPITA',
      'ROMERO',
      '5512345678',
      'maria.g',
      'example.com',
      '0012345678901',
      'VIP',
    ]) {
      expect(out, real).not.toContain(real);
    }
    expect(scrub.leaks(out)).toEqual([]);
    expect(anonymizer.leaks(out)).toEqual([]);
    expect(out).toContain('<stl19:RecordLocator>AAAAAA</stl19:RecordLocator>');
    expect(out).toContain('<stl19:AirlineRefId>DCB6*AAAAAB</stl19:AirlineRefId>');
    expect(out).toContain('<eb:CPAId>XXXX</eb:CPAId>');
    expect(out).toContain('AgentSine="AAA"');
    expect(out).toContain('<stl19:LastName>XXXXXXXXX</stl19:LastName>');
    expect(out).toContain('<stl19:Text>XXX XXX &amp; XXX 9999999999999</stl19:Text>');
  });

  it('conserva los vuelos, los ids, los estados y MarriageGrp', () => {
    const { scrub } = scrubberFor();
    const before = readStlReservation(realistic);
    const after = readStlReservation(scrub.xml(realistic));
    expect(after.segments).toEqual(before.segments);
    expect(after.segments.map((s) => `${s.airId}:${s.status}`)).toEqual(['8:UN', '10:TK', '9:HK']);
    expect(after.segments[0]?.marriage).toEqual({ ind: '0', group: '0', sequence: '0' });
    expect(after.locator).toBe('AAAAAA');
    expect(receivedFromShape(scrub.xml(realistic))).toEqual(receivedFromShape(realistic));
  });

  it('un Group que no es número se enmascara', () => {
    const { scrub } = scrubberFor();
    expect(scrub.xml('<a><Group>FAMILIA PEREZ</Group><Ind>1</Ind></a>')).toBe('<a><Group>XXXXXXX XXXXX</Group><Ind>1</Ind></a>');
  });

  it('enmascara atributos desconocidos, también con comillas simples', () => {
    const { scrub } = scrubberFor();
    expect(scrub.xml(`<a id="3" Owner='JUAN' Note="x1"/>`)).toBe(`<a id="3" Owner="XXXX" Note="X9"/>`);
  });

  it('el mismo localizador da el mismo alias en el SOAP y en Get Booking', () => {
    const { scrub } = scrubberFor();
    scrub.xml(realistic);
    const booking = scrub.json({
      bookingId: 'QWERTZ',
      travelers: [{ givenName: 'MARÍA JOSÉ', surname: 'GUTIÉRREZ', emails: ['maria.g@example.com'], phones: [{ number: '5512345678' }] }],
      flights: [
        {
          itemId: '10',
          confirmationId: 'JKLMNP',
          flightNumber: 3309,
          airlineCode: 'B6',
          fromAirportCode: 'JFK',
          toAirportCode: 'FLL',
          departureDate: '2021-03-30',
          flightStatusCode: 'TK',
        },
      ],
      creationDetails: { creationUserSabreId: 'ZQ7', agencyIataNumber: '12345678', userWorkPcc: 'P8QA' },
    });
    expect(booking.bookingId).toBe('AAAAAA');
    expect(booking.flights[0]).toMatchObject({ itemId: '10', confirmationId: 'AAAAAB', flightNumber: 3309, flightStatusCode: 'TK' });
    const text = JSON.stringify(booking);
    expect(scrub.leaks(text)).toEqual([]);
    for (const real of ['GUTIÉRREZ', 'MARÍA', 'maria.g', '5512345678', 'ZQ7', '12345678', 'P8QA']) expect(text, real).not.toContain(real);
  });

  it('identityDocuments[].itemId pasa a un valor falso del mismo largo, el mismo en travelers y en flights; el de flights[] no cambia', () => {
    const { scrub } = scrubberFor();
    const [first, second] = ['a1b2c3d4'.repeat(16), '9f8e7d6c'.repeat(16)];
    const booking = scrub.json({
      travelers: [{ identityDocuments: [{ itemId: first }] }, { identityDocuments: [{ itemId: second }] }],
      flights: [{ itemId: '10', identityDocuments: [{ itemId: second }, { itemId: first }] }],
    });
    const [one, two] = [`${'0'.repeat(127)}1`, `${'0'.repeat(127)}2`];
    expect(booking.travelers).toEqual([{ identityDocuments: [{ itemId: one }] }, { identityDocuments: [{ itemId: two }] }]);
    expect(booking.flights).toEqual([{ itemId: '10', identityDocuments: [{ itemId: two }, { itemId: one }] }]);
    expect(scrub.leaks(JSON.stringify(booking))).toEqual([]);
    expect(scrub.leaks(`<a>${first}</a>`)).toEqual(['identityDocuments.itemId']);
  });

  it('OpenReservationElement@id pasa a un UUID falso, el mismo en todo el sobre y en los siguientes de la grabación', () => {
    const { scrub } = scrubberFor();
    const [first, second] = ['3f2a9c1e-7b4d-4e8a-9c3f-1a2b3c4d5e6f', 'b8e4d2a7-5c1f-4d9b-8a6e-0f9e8d7c6b5a'];
    const [one, two] = ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002'];
    const element = (id: string) => `<or114:OpenReservationElement id="${id}" type="X"><Ref elementId="pnr-or-${id}"/></or114:OpenReservationElement>`;
    const before = scrub.xml(`<a>${element(first)}${element(second)}</a>`);
    expect(before).toBe(`<a>${element(one)}${element(two)}</a>`);
    // En otro sobre de la misma grabación, en otro orden y también en mayúsculas.
    const after = scrub.xml(`<a>${element(second)}<Ref elementId="pnr-or-${first.toUpperCase()}"/></a>`);
    expect(after).toBe(`<a>${element(two)}<Ref elementId="pnr-or-${one}"/></a>`);
    expect(scrub.leaks(before + after)).toEqual([]);
    expect(scrub.leaks(`<a>${first}</a>`)).toEqual(['OpenReservationElement@id']);
  });

  it('leaks avisa si un valor real quedó en el texto', () => {
    const { scrub } = scrubberFor();
    scrub.xml(realistic);
    expect(scrub.leaks('nota: GUTIÉRREZ llamó al 5512345678')).toEqual(expect.arrayContaining(['LastName', 'Number']));
    expect(scrub.leaks('XXXXXXXXX')).toEqual([]);
    expect(scrub.text('el PNR QWERTZ en P8QA')).toBe('el PNR AAAAAA en XXXX');
  });
});

describe('createScrubber: lo que no es texto de un elemento hoja (I-2)', () => {
  const scrubbed = (body: string) => {
    const { scrub } = scrubberFor();
    const out = scrub.xml(body);
    return { scrub, out };
  };

  it('enmascara el contenido mixto', () => {
    const { out } = scrubbed('<Remark>JUAN PEREZ<Sub/>CALLE 5</Remark>');
    expect(out).toBe('<Remark>XXXX XXXXX<Sub/>XXXXX 9</Remark>');
  });

  it('enmascara un CDATA, también en un elemento de la lista blanca', () => {
    expect(scrubbed('<FreeText><![CDATA[JUAN PEREZ 5512345678]]></FreeText>').out).toBe('<FreeText><![CDATA[XXXX XXXXX 9999999999]]></FreeText>');
    expect(scrubbed('<ActionCode><![CDATA[PEREZ]]></ActionCode>').out).toBe('<ActionCode><![CDATA[XXXXX]]></ActionCode>');
  });

  it('un > entre comillas no corta el atributo, y lo que no es nombre="valor" se enmascara', () => {
    expect(scrubbed('<Person Name="PEREZ>JUAN"/>').out).toBe('<Person Name="XXXXX&gt;XXXX"/>');
    expect(scrubbed('<Person id="1" PEREZ JUAN/>').out).toBe('<Person id="1" XXXXX XXXX/>');
  });

  it('enmascara comentarios, PI y DOCTYPE, y deja la declaración <?xml', () => {
    const { out } = scrubbed('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><!DOCTYPE PEREZ><!-- JUAN 5512345678 --><?pi PEREZ?><a/>');
    expect(out).toBe('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><!XXXXXXX XXXXX><!-- XXXX 9999999999 --><?XX XXXXX?><a/>');
  });

  it('Message y Banner se enmascaran; Code, Severity, Action y Service pasan solo con forma de código', () => {
    expect(scrubbed('<Message>NAME PEREZ/JUAN 5512345678</Message><Banner>JUAN</Banner>').out).toBe(
      '<Message>XXXX XXXXX/XXXX 9999999999</Message><Banner>XXXX</Banner>',
    );
    expect(
      scrubbed(
        '<Code>ERR.SP.PROVIDER_ERROR</Code><Severity>MODERATE</Severity><eb:Action>GetReservationRQ</eb:Action><Action>CONFIRM-ALL</Action><eb:Service>UpdateReservationRQ</eb:Service>',
      ).out,
    ).toBe(
      '<Code>ERR.SP.PROVIDER_ERROR</Code><Severity>MODERATE</Severity><eb:Action>GetReservationRQ</eb:Action><Action>CONFIRM-ALL</Action><eb:Service>UpdateReservationRQ</eb:Service>',
    );
    expect(scrubbed('<Code>PEREZ JUAN</Code><Severity>ALTA 55</Severity>').out).toBe('<Code>XXXXX XXXX</Code><Severity>XXXX 99</Severity>');
  });

  it('un < suelto o un comentario sin cerrar se vuelven texto enmascarado', () => {
    expect(scrubbed('<a>1 < 2 JUAN</a>').out).toBe('<a>9 &lt; 9 XXXX</a>');
    expect(scrubbed('<a/><!-- PEREZ').out).toBe('<a/>&lt;!-- XXXXX');
  });

  it('decodifica referencias numéricas antes de enmascarar', () => {
    expect(scrubbed('<LastName>&#80;EREZ&#x4A;</LastName>').out).toBe('<LastName>XXXXXX</LastName>');
  });

  it('en JSON enmascara description y los números bajo claves que no son seguras', () => {
    const { scrub } = scrubberFor();
    const out = scrub.json({ description: 'PASSENGER PEREZ/JUAN', phone: 5512345678, flightNumber: 3309, numberOfSeats: 2, isPast: false, misc: null });
    expect(out).toEqual({ description: 'XXXXXXXXX XXXXX/XXXX', phone: 9999999999, flightNumber: 3309, numberOfSeats: 2, isPast: false, misc: null });
    expect(scrub.leaks('llamar al 5512345678')).toEqual(['phone']);
  });

  it('leaks busca cada palabra de los nombres del STL y de REST, sin mínimo de largo', () => {
    const { scrub } = scrubberFor();
    scrub.xml('<a><LastName>NG</LastName><FirstName>MARIA ANA DE LA CRUZ MRS</FirstName><MiddleName>J</MiddleName></a>');
    scrub.json({ travelers: [{ givenName: 'LUPE', surname: 'LI' }] });
    expect(scrub.leaks('la nota dice NG')).toEqual(['LastName']);
    expect(scrub.leaks('ANA')).toEqual(['FirstName']);
    expect(scrub.leaks('cruz')).toEqual(['FirstName']);
    expect(scrub.leaks('Li, Lupe')).toEqual(expect.arrayContaining(['surname', 'givenName']));
    // Ni las iniciales, ni las partículas, ni los títulos: `LA` es una aerolínea; `J` y `Y`, clases.
    expect(scrub.leaks('<MarketingAirlineCode>LA</MarketingAirlineCode> DE MRS J Y')).toEqual([]);
    // Dentro de otra palabra no cuenta: NG en ENGLISH, LI en LIMA.
    expect(scrub.leaks('ENGLISH LIMA XX XXXX')).toEqual([]);
  });

  it('leakDetails dice el campo y la palabra que quedaron', () => {
    const { scrub } = scrubberFor();
    scrub.xml('<a><LastName>GUTIÉRREZ</LastName><Number>5512345678</Number></a>');
    expect(scrub.leakDetails('nota: Gutiérrez, 5512345678')).toEqual(
      expect.arrayContaining([
        { field: 'LastName', value: 'GUTIÉRREZ' },
        { field: 'Number', value: '5512345678' },
      ]),
    );
    expect(scrub.leakDetails('XXXXXXXXX 9999999999')).toEqual([]);
  });

  it('addNames también se puede llamar a mano', () => {
    const { scrub } = scrubberFor();
    scrub.addNames(["O'BRIEN", undefined], 'pax');
    expect(scrub.leaks("pasajero O'BRIEN")).toEqual(['pax']);
  });

  it('el sobre realista sigue limpio y los nombres quedan vigilados', () => {
    const { scrub } = scrubberFor();
    const out = scrub.xml(realistic);
    expect(scrub.leaks(out)).toEqual([]);
    expect(scrub.leaks(`${out} JOSÉ`)).toEqual(['FirstName']);
  });
});

/**
 * El paso `read` en producción (2026-11-21, ADR-034, «Hallazgo de la primera corrida») no grabó la
 * fixture por dos falsos positivos: el `MessageId` del encabezado SOAP, que el sobre tapa pero el
 * evento `sabre.request.end` del logger traía tal cual, y los números de vuelo de
 * `allSegments[].text` de Get Booking, que caían en la clave de persona `text`. Todo es inventado.
 */
describe('scrubFixture: los falsos positivos del paso read (#272)', () => {
  /** El `MessageId` de Sabre y el `RefToMessageId` que trae `realistic` (fixture sintética de U.1). */
  const messageId = '1669686781576790940';
  const requestMid = 'mid:8b06a5d6-8324-45d6-a77b-9e36e29b3caa';
  /** El sobre que manda el SDK (soap-transport.ts): su `MessageId` es `mid:` y un UUID. */
  const request = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<soap-env:Envelope xmlns:soap-env="http://schemas.xmlsoap.org/soap/envelope/" xmlns:eb="http://www.ebxml.org/namespaces/messageHeader">',
    '<soap-env:Header><eb:MessageHeader soap-env:mustUnderstand="1" eb:version="1.0"><eb:From><eb:PartyId/></eb:From><eb:To><eb:PartyId/></eb:To>',
    '<eb:CPAId>P8QA</eb:CPAId><eb:ConversationId>4513c160-2668-4da7-8f52-acb508137b02</eb:ConversationId><eb:Service>GetReservationRQ</eb:Service><eb:Action>GetReservationRQ</eb:Action>',
    `<eb:MessageData><eb:MessageId>${requestMid}</eb:MessageId><eb:Timestamp>2026-11-21T17:27:44Z</eb:Timestamp></eb:MessageData></eb:MessageHeader></soap-env:Header>`,
    `<soap-env:Body>${getReservationPayload('QWERTZ')}</soap-env:Body></soap-env:Envelope>`,
  ].join('');
  /** El evento que emite el transporte SOAP al terminar cada request, con el `MessageId` de la respuesta. */
  const endEvent = (id: string, extra: Record<string, unknown> = {}) => ({
    level: 'info',
    message: 'sabre.request.end',
    context: {
      protocol: 'soap',
      service: 'updateReservation',
      action: 'GetReservationRQ',
      attempt: 1,
      status: 200,
      durationMs: 12,
      messageId: id,
      warnings: 0,
      ...extra,
    },
  });
  /** Get Booking del mismo PNR: los vuelos de `realistic` (B6 3309 y 1908) también en `allSegments[].text`. */
  const booking = (extra: Record<string, unknown> = {}) => ({
    bookingId: 'QWERTZ',
    flights: [
      { itemId: '8', flightNumber: 3309, airlineCode: 'B6', fromAirportCode: 'JFK', toAirportCode: 'FLL', departureDate: '2021-03-30', flightStatusCode: 'UN' },
      { itemId: '9', flightNumber: 1908, airlineCode: 'B6', fromAirportCode: 'FLL', toAirportCode: 'JFK', departureDate: '2021-04-02', flightStatusCode: 'HK' },
    ],
    allSegments: [
      { id: '8', type: 'FLIGHT', text: '3309', vendorCode: 'B6', startDate: '2021-03-30', startLocationCode: 'JFK', endLocationCode: 'FLL' },
      { id: '9', type: 'FLIGHT', text: '1908', vendorCode: 'B6', startDate: '2021-04-02', startLocationCode: 'FLL', endLocationCode: 'JFK' },
    ],
    ...extra,
  });

  function fixtureFor({
    response = realistic,
    events = [endEvent(messageId)],
    rest = booking(),
    results = [{ step: 'GetReservationRQ Stateful', ok: true }],
  }: {
    response?: string;
    events?: unknown[];
    rest?: unknown;
    results?: unknown[];
  } = {}) {
    const { anonymizer, scrub } = scrubberFor();
    const fixture = scrubFixture(scrub, {
      recordedAt: '2026-11-21',
      environment: 'production',
      meta: { step: 'read', locator: 'QWERTZ' },
      results,
      findings: {},
      events,
      requests: [
        { operation: 'reservation.get', protocol: 'soap', method: 'POST', url: 'https://example.test/websvc', body: request },
        {
          operation: 'booking.get',
          protocol: 'rest',
          method: 'POST',
          url: 'https://example.test/v1/trip/orders/getBooking',
          body: JSON.stringify({ confirmationId: 'QWERTZ' }),
        },
      ],
      responses: [
        { operation: 'reservation.get', status: 200, attempts: 1, body: response },
        { operation: 'booking.get', status: 200, attempts: 1, body: JSON.stringify(rest) },
      ],
    });
    // Lo mismo que revisa writeFixture antes de escribir.
    const text = `${JSON.stringify(fixture, null, 2)}\n`;
    return { fixture, text, scrub, details: scrub.leakDetails(text), general: anonymizer.leaks(text) };
  }
  const restBody = (fixture: any) => JSON.parse(fixture.responses[1].body);

  it('reproduce la corrida: con MessageId y allSegments la fixture sale limpia', () => {
    const { details, general, text } = fixtureFor();
    expect(details).toEqual([]);
    expect(general).toEqual([]);
    for (const real of ['QWERTZ', 'JKLMNP', 'P8QA', 'ZQ7', 'GUTIÉRREZ', 'MARÍA', 'LUPITA', '5512345678', 'maria.g', '0012345678901'])
      expect(text, real).not.toContain(real);
  });

  it('el MessageId se tapa en el sobre, en el request y en el evento del logger', () => {
    const { fixture, details, text } = fixtureFor({ rest: { bookingId: 'QWERTZ' } });
    expect(details).toEqual([]);
    expect(text).not.toContain(messageId);
    expect(text).not.toContain(requestMid);
    expect(text).not.toContain('8b06a5d6');
    expect(fixture.events[0].context.messageId).toBe('9999999999999999999');
    expect(fixture.responses[0].body).toContain('<eb:MessageId>9999999999999999999</eb:MessageId>');
    expect(fixture.requests[0].body).toMatch(/<eb:MessageId>XXX:[X9]{8}-[X9]{4}-[X9]{4}-[X9]{4}-[X9]{12}<\/eb:MessageId>/);
    expect(fixture.responses[0].body).not.toContain('<eb:RefToMessageId>mid:');
  });

  it('el MessageId de un request que no se graba (sesión, AAA, IgnoreTransaction) también se tapa en su evento', () => {
    const { fixture, details, text } = fixtureFor({ events: [endEvent(messageId), endEvent('1669693781580050940', { action: 'SabreCommandLLSRQ' })] });
    expect(details).toEqual([]);
    expect(text).not.toContain('1669693781580050940');
    expect(fixture.events[1].context.messageId).toBe('9999999999999999999');
  });

  it('los números de vuelo de allSegments[].text quedan si el segmento es FLIGHT', () => {
    const { fixture, details } = fixtureFor({ events: [] });
    expect(details).toEqual([]);
    expect(restBody(fixture).allSegments.map((s: any) => `${s.type}:${s.text}`)).toEqual(['FLIGHT:3309', 'FLIGHT:1908']);
    expect(restBody(fixture).flights.map((f: any) => f.flightNumber)).toEqual([3309, 1908]);
    expect(fixture.responses[0].body).toContain('<stl19:FlightNumber>3309</stl19:FlightNumber>');
  });

  describe('no se debilita el control: lo que coincide con un vuelo o con el MessageId sigue siendo fuga', () => {
    const fields = (details: Array<{ field: string; value: string }>) => details.map((d) => `${d.field}=${d.value}`);

    it('un teléfono, un boleto, un documento y un nombre con el número de un vuelo', () => {
      for (const [extra, expected] of [
        [{ contactInfo: { phones: [{ number: '3309' }] } }, ['number=3309']],
        [{ flightTickets: [{ number: '1908' }] }, ['number=1908']],
        [{ travelers: [{ identityDocuments: [{ documentNumber: '1908' }] }] }, ['documentNumber=1908']],
        [{ travelers: [{ givenName: '3309', surname: 'GUTIÉRREZ' }] }, ['givenName=3309', 'givenName=3309']],
      ] as const) {
        const { details } = fixtureFor({ events: [], rest: booking(extra) });
        expect(fields(details), JSON.stringify(extra)).toEqual(expected);
      }
      // En el STL: el teléfono y un FirstName con el número de un vuelo.
      const response = realistic.replace('<stl19:FirstName>MARÍA JOSÉ</stl19:FirstName>', '<stl19:FirstName>1908</stl19:FirstName>');
      expect(fields(fixtureFor({ response, events: [], rest: { bookingId: 'QWERTZ' } }).details)).toEqual(['FirstName=1908', 'FirstName=1908']);
    });

    it('allSegments[].text que no es de un FLIGHT, o que no tiene forma de número de vuelo, se tapa y se vigila', () => {
      const rest = booking({
        allSegments: [
          { id: '8', type: 'FLIGHT', text: '3309' },
          { id: '20', type: 'OTHER', text: '1908' },
          { id: '21', type: 'HOTEL', text: 'HOTEL GUTIERREZ' },
          { id: '22', type: 'FLIGHT', text: 'LLAMAR 5598765432' },
          { id: '23', type: 'FLIGHT', text: '55123' },
        ],
      });
      const { fixture, details, scrub } = fixtureFor({ events: [], rest });
      expect(restBody(fixture).allSegments.map((s: any) => s.text)).toEqual(['3309', '9999', 'XXXXX XXXXXXXXX', 'XXXXXX 9999999999', '99999']);
      // El 1908 del OTHER sigue en el texto por flights[].flightNumber: es fuga.
      expect(fields(details)).toEqual(['text=1908']);
      expect(scrub.leaks('HOTEL GUTIERREZ')).toEqual(['text']);
      expect(scrub.leaks('LLAMAR 5598765432')).toEqual(['text']);
      expect(scrub.leaks('vuelo 55123')).toEqual(['text']);
    });

    it('un text con un número de vuelo fuera de allSegments (remarks) sigue siendo fuga', () => {
      const { details } = fixtureFor({ events: [], rest: booking({ remarks: [{ type: 'GENERAL', text: '3309' }] }) });
      expect(fields(details)).toEqual(['text=3309']);
    });

    it('un elemento Number o Text del STL con el número de un vuelo sigue siendo fuga', () => {
      const response = realistic.replace('<stl19:Number>5512345678</stl19:Number>', '<stl19:Number>3309</stl19:Number>');
      const { details } = fixtureFor({ response, events: [], rest: { bookingId: 'QWERTZ' } });
      expect(fields(details)).toEqual(['Number=3309']);
    });

    it('un teléfono, un boleto, un documento y un nombre iguales al MessageId', () => {
      for (const rest of [
        { contactInfo: { phones: [{ number: messageId }] } },
        { flightTickets: [{ number: messageId }] },
        { travelers: [{ identityDocuments: [{ documentNumber: messageId }] }] },
        { travelers: [{ givenName: messageId }] },
      ]) {
        const { details, text } = fixtureFor({ rest });
        expect(text).not.toContain(messageId);
        expect(details.length, JSON.stringify(rest)).toBeGreaterThan(0);
        expect(details.every((d) => d.value === messageId)).toBe(true);
      }
    });

    it('un teléfono con la forma del MessageId (19 dígitos), pero otro valor, sigue siendo fuga', () => {
      const phone = '1669686781576790941';
      const response = realistic.replace('<stl19:Number>5512345678</stl19:Number>', `<stl19:Number>${phone}</stl19:Number>`);
      const { details } = fixtureFor({ response, events: [endEvent(messageId, { note: `llamar al ${phone}` })], rest: { bookingId: 'QWERTZ' } });
      expect(fields(details)).toEqual([`Number=${phone}`]);
    });

    it('un MessageId fuera de MessageHeader/MessageData no se trata como MessageId', () => {
      const { scrub } = scrubberFor();
      const out = scrub.xml('<a><MessageId>5512345678</MessageId><MessageData><MessageId>5512345679</MessageId></MessageData></a>');
      expect(out).toBe('<a><MessageId>9999999999</MessageId><MessageData><MessageId>9999999999</MessageId></MessageData></a>');
      expect(scrub.leaks('llamar al 5512345678 o al 5512345679')).toEqual(['MessageId']);
      expect(scrub.text('5512345678 5512345679')).toBe('5512345678 5512345679');
    });

    it('un MessageId real que quedó en un texto que no pasó por el scrubber es fuga', () => {
      const { scrub } = fixtureFor();
      expect(fields(scrub.leakDetails(`soporte: ${messageId}`))).toEqual([`MessageId=${messageId}`]);
      expect(fields(scrub.leakDetails(`soporte: ${requestMid}`))).toEqual([`MessageId=${requestMid}`]);
    });

    it('un MessageId dentro de otro número no se toca: el boleto entero sigue vigilado', () => {
      const ticket = `00${messageId}`;
      const { details, text } = fixtureFor({
        events: [endEvent(messageId, { note: `TKT ${ticket}` })],
        rest: { bookingId: 'QWERTZ', flightTickets: [{ number: ticket }] },
      });
      expect(text).toContain(ticket);
      expect(fields(details)).toEqual([`number=${ticket}`]);
    });

    /** Revisión de #284, M-1: el reemplazo del MessageId no puede esconder un valor vigilado que lo contiene. */
    const withText = (text: string) => realistic.replace('<stl19:Text>PAX VIP &amp; TKT 0012345678901</stl19:Text>', `<stl19:Text>${text}</stl19:Text>`);
    const withPhone = (phone: string) => realistic.replace('<stl19:Number>5512345678</stl19:Number>', `<stl19:Number>${phone}</stl19:Number>`);
    const warn = (context: Record<string, unknown>) => ({ level: 'warn', message: 'nota', context });

    it('A: un remark que contiene el MessageId real, repetido en un evento, sigue siendo fuga', () => {
      const remark = `REF ${messageId} GOMEZ`;
      const { details, text } = fixtureFor({
        response: withText(remark),
        events: [endEvent(messageId), warn({ remark: `remark: ${remark}` })],
        rest: { bookingId: 'QWERTZ' },
      });
      expect(fields(details)).toEqual([`Text=${remark}`]);
      expect(text).toContain('GOMEZ');
    });

    it('B: un context.messageId corto no se registra: se vigila, y el teléfono que lo contiene sigue siendo fuga', () => {
      const { details, text } = fixtureFor({
        response: withPhone('555 1234'),
        events: [endEvent('555'), warn({ note: 'TEL 555 1234' })],
        rest: { bookingId: 'QWERTZ' },
      });
      expect(fields(details)).toEqual(['Number=555 1234', 'MessageId=555']);
      expect(text).toContain('TEL 555 1234');
    });

    it('C: un MessageId del sobre sin forma de MessageId se tapa y se vigila, y el teléfono que lo contiene sigue siendo fuga', () => {
      const response = withPhone('4455 1234').replace(`<eb:MessageId>${messageId}</eb:MessageId>`, '<eb:MessageId>4455</eb:MessageId>');
      const { fixture, details } = fixtureFor({
        response,
        events: [],
        rest: { bookingId: 'QWERTZ' },
        results: [{ step: 'read', ok: true, note: 'TEL 4455 1234' }],
      });
      expect(fixture.responses[0].body).toContain('<eb:MessageId>9999</eb:MessageId>');
      expect(fixture.results[0].note).toBe('TEL 4455 1234');
      expect(fields(details)).toEqual(['MessageId=4455', 'Number=4455 1234']);
    });

    it('un nombre o un correo que contiene el MessageId como palabra suelta sigue siendo fuga', () => {
      const name = fixtureFor({ rest: { bookingId: 'QWERTZ', travelers: [{ givenName: `ANA ${messageId}` }] } });
      expect(fields(name.details)).toEqual(expect.arrayContaining([`givenName=ANA ${messageId}`, `givenName=${messageId}`]));
      const email = fixtureFor({ rest: { bookingId: 'QWERTZ', contactInfo: { emails: [`${messageId}@example.com`] } } });
      expect(fields(email.details)).toEqual([`emails=${messageId}@example.com`]);
    });

    it('solo se registra lo que tiene forma de MessageId: de 15 a 20 dígitos, o mid: y un UUID', () => {
      const { scrub } = scrubberFor();
      for (const id of ['123456789012345', '12345678901234567890', 'mid:8b06a5d6-8324-45d6-a77b-9e36e29b3caa', 'MID:8B06A5D6-8324-45D6-A77B-9E36E29B3CAA']) {
        expect(scrub.messageId(id), id).toBe(id.replace(/\p{L}/gu, 'X').replace(/\p{N}/gu, '9'));
        expect(scrub.text(`id ${id}`), id).not.toContain(id);
        expect(scrub.leaks(scrub.text(`id ${id}`)), id).toEqual([]);
        // Sin tapar sigue siendo fuga.
        expect(scrub.leaks(`id ${id}`), id).toEqual(['MessageId']);
      }
      for (const id of ['12345678901234', '123456789012345678901', 'mid:8b06a5d6', 'mid:x8b06a5d6-8324-45d6-a77b-9e36e29b3caa', 'ABC', '4455']) {
        scrub.messageId(id);
        expect(scrub.text(`id ${id}`), id).toBe(`id ${id}`);
        expect(scrub.leaks(`id ${id}`), id).toEqual(['MessageId']);
      }
    });

    it('localizadores, PCC, sine, nombres, teléfono, correo y boleto del sobre siguen vigilados', () => {
      const { scrub } = fixtureFor();
      const leaked = scrub.leaks('GUTIÉRREZ LUPITA ROMERO 5512345678 maria.g@example.com PAX VIP & TKT 0012345678901');
      expect(leaked).toEqual(expect.arrayContaining(['LastName', 'Number', 'Address', 'Text', 'Name']));
      expect(scrub.text('QWERTZ en P8QA')).toBe('AAAAAA en XXXX');
    });
  });
});

describe('segmentos', () => {
  const segments = readStlReservation(tkUn).segments;

  it('lee los tres ids y cuenta los estados', () => {
    expect(segments[1]).toMatchObject({
      segmentId: '10',
      airId: '10',
      productId: '10',
      status: 'TK',
      carrier: 'B6',
      flightNumber: '3309',
      from: 'JFK',
      to: 'FLL',
    });
    expect(statusCounts(segments)).toEqual({ UN: 1, TK: 1, HK: 1 });
  });

  it('compara Air@id con flights[].itemId (Q-140)', () => {
    const flights = [
      {
        itemId: '10',
        airlineCode: 'B6',
        flightNumber: 3309,
        fromAirportCode: 'JFK',
        toAirportCode: 'FLL',
        departureDate: '2021-03-30',
        departureTime: '12:45',
        flightStatusCode: 'TK',
      },
      {
        itemId: '9',
        airlineCode: 'B6',
        flightNumber: 1908,
        fromAirportCode: 'FLL',
        toAirportCode: 'JFK',
        departureDate: '2021-04-15',
        departureTime: '12:00',
        flightStatusCode: 'HK',
      },
    ];
    const result = compareSegmentIds(segments, flights);
    // El UN (8) y el TK (10) son el mismo vuelo el mismo día: la hora los separa.
    expect(result.pairs.map((p: { airId?: string; matched: boolean; itemId?: string }) => [p.airId, p.matched, p.itemId])).toEqual([
      ['8', false, undefined],
      ['10', true, '10'],
      ['9', true, '9'],
    ]);
    expect(result).toMatchObject({ airIdEqualsProductId: true, itemIdIsAirId: true, statusesAgree: true, unmatchedStl: ['8'], unmatchedRest: [] });
  });

  it('lee los errores de un GetReservationRS', () => {
    const error = getFixture.responses.find((r) => r.label === 'error-pnr-not-found')!.body;
    const read = readStlReservation(error);
    expect(read.hasReservation).toBe(false);
    expect(read.errors[0]).toMatchObject({ severity: 'MODERATE' });
  });
  it('sin Air@id, airId sale de Segment@id, como el SDK (M-4)', () => {
    const read = readStlReservation(tkUn.replace('<stl19:Air id="8" ', '<stl19:Air '));
    expect(read.segments[0]).toMatchObject({ segmentId: '8', airId: '8', airIdFromSegment: true });
    expect(read.segments[1]).toMatchObject({ airId: '10', airIdFromSegment: false });
  });

  it('scanRow arma la fila de la tabla del paso scan', () => {
    const pnr = readStlReservation(tkUn);
    expect(pnr).toMatchObject({ passengers: 1, numberInParty: '1', ticketing: { issued: false, children: ['FutureTicketing'] } });
    const row = scanRow(new Set([5, 6]), 'QWERTZ', pnr, (t: string) => t);
    expect(row).toMatchObject({
      cola: '5,6',
      localizador: 'QWERTZ',
      aerolíneas: 'B6',
      HK: 1,
      otros: '—',
      boleto: 'desconocido (FutureTicketing)',
      marriage: 'no',
      pax: 1,
      errores: '—',
    });
    expect(row.viejos).toMatch(/^8 UN B6\d+ \w{3}-\w{3} \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    expect(row.nuevos).toMatch(/^10 TK B63309 JFK-FLL /);
  });

  it('scanRow: boleto, marriage con grupo y los otros estados de CONFIRM-ALL', () => {
    const segment = (airId: string, status: string, marriage?: { group: string }) => ({
      airId,
      status,
      carrier: 'AM',
      flightNumber: '1',
      from: 'MEX',
      to: 'CUN',
      departure: '2026-12-01T10:00:00',
      marriage,
    });
    const pnr = {
      segments: [
        segment('1', 'HX', { group: '2' }),
        segment('2', 'TK', { group: '2' }),
        segment('3', 'KK'),
        segment('4', 'KK'),
        segment('5', 'TL', { group: '0' }),
      ],
      passengers: 0,
      numberInParty: '3',
      ticketing: { issued: true, children: ['TicketDetails'] },
      errors: [{ code: 'WARN.X' }],
    };
    expect(scanRow([5], 'ABC123', pnr, (t: string) => t)).toMatchObject({
      viejos: '1 HX AM1 MEX-CUN 2026-12-01 10:00',
      nuevos: '2 TK AM1 MEX-CUN 2026-12-01 10:00',
      otros: 'KK×2 TL×1',
      boleto: 'sí',
      marriage: 'sí (2)',
      pax: 3,
      errores: 'WARN.X: sin mensaje',
    });
    expect(scanRow([5], 'ABC123', { ...pnr, ticketing: undefined }, (t: string) => t).boleto).toBe('desconocido (sin TicketingInfo)');
  });
});

// Q-143: el AAA de la sesión antes de leer o escribir (SABRE_SESSION_PCC).
describe('resolveSessionPcc', () => {
  it('sin la variable no hay PCC: no se manda ningún AAA', () => {
    expect(resolveSessionPcc({})).toEqual({});
    expect(resolveSessionPcc({ SABRE_SESSION_PCC: '' })).toEqual({});
    // SABRE_QUEUE_PCC y SABRE_TARGET_PCC solos no mandan un AAA.
    expect(resolveSessionPcc({ SABRE_QUEUE_PCC: 'target', SABRE_TARGET_PCC: 'P8AB' })).toEqual({});
    const plan = resolvePlan({ ...base, SABRE_QUEUE_PCC: 'target', SABRE_TARGET_PCC: 'P8AB' });
    expect(plan).toEqual({ step: 'read', environment: 'production', write: false, scanRequestType: 'Trip', queues: [5, 6], scan: 5 });
    expect(plan).not.toHaveProperty('sessionPcc');
  });

  it('target toma SABRE_TARGET_PCC y cualquier otro valor es el PCC directo', () => {
    expect(resolveSessionPcc({ SABRE_SESSION_PCC: 'target', SABRE_TARGET_PCC: 'P8AB' })).toEqual({ pcc: 'P8AB', label: 'SABRE_TARGET_PCC' });
    expect(resolveSessionPcc({ SABRE_SESSION_PCC: 'P8A', SABRE_TARGET_PCC: 'ZZZZ' })).toEqual({ pcc: 'P8A', label: 'SABRE_SESSION_PCC' });
    expect(resolveSessionPcc({ SABRE_SESSION_PCC: 'target' }).error).toMatch(/pide SABRE_TARGET_PCC/);
    expect(resolveSessionPcc({ SABRE_SESSION_PCC: 'target', SABRE_TARGET_PCC: '' }).error).toMatch(/pide SABRE_TARGET_PCC/);
  });

  it('valida el PCC: alfanumérico, mayúsculas, 3 o 4 caracteres', () => {
    for (const ok of ['P8A', 'P8AB', '7TZA', 'T9PK', '123']) expect(isPcc(ok), ok).toBe(true);
    for (const bad of ['', 'P8', 'P8ABC', 'p8ab', 'P8 B', 'P8A¥', 'P8A\nI', 'P8A/B', 'AAAP8AB', 'P8AB ', undefined, 8]) {
      expect(isPcc(bad), String(bad)).toBe(false);
      if (typeof bad === 'string') expect(resolveSessionPcc({ SABRE_SESSION_PCC: bad === '' ? 'x' : bad }).error, bad).toMatch(/PCC de 3 o 4/);
    }
    expect(resolveSessionPcc({ SABRE_SESSION_PCC: 'target', SABRE_TARGET_PCC: 'P8+B' }).error).toMatch(/PCC de 3 o 4/);
    // El mensaje no repite un TARGET_PCC inválido (podría ser otra cosa); el directo sí lo muestra.
    expect(resolveSessionPcc({ SABRE_SESSION_PCC: 'target', SABRE_TARGET_PCC: 'P8+B' }).error).not.toContain('P8+B');
  });

  it('resolvePlan lo deja en el plan de los cuatro pasos y corta con un PCC inválido', () => {
    const session = { SABRE_SESSION_PCC: 'target', SABRE_TARGET_PCC: 'P8AB' };
    expect(resolvePlan({ ...base, ...session, SABRE_UPDATE_STEP: 'scan' })).toMatchObject({ sessionPcc: 'P8AB', sessionPccLabel: 'SABRE_TARGET_PCC' });
    expect(resolvePlan({ ...base, ...session })).toMatchObject({ step: 'read', sessionPcc: 'P8AB' });
    const confirm = { ...base, ...session, SABRE_UPDATE_STEP: 'confirm', SABRE_UPDATE_LOCATOR: 'ABC123', SABRE_UPDATE_EXPECTED_IDS: '8' };
    expect(resolvePlan(confirm)).toMatchObject({ step: 'confirm', sessionPcc: 'P8AB', write: false });
    expect(resolvePlan({ ...confirm, SABRE_UPDATE_RECEIVED_FROM: 'BX3' }, ['--write=confirm:ABC123:8'])).toMatchObject({ write: true, sessionPcc: 'P8AB' });
    expect(resolvePlan({ ...confirm, SABRE_UPDATE_STEP: 'remove', SABRE_UPDATE_SEGMENT_IDS: '8' })).toMatchObject({ step: 'remove', sessionPcc: 'P8AB' });
    expect(resolvePlan({ ...base, SABRE_SESSION_PCC: 'P8' }).error).toMatch(/SABRE_SESSION_PCC/);
    // El AAA no cambia el candado de escritura.
    expect(resolvePlan({ ...confirm, SABRE_UPDATE_RECEIVED_FROM: 'BX3' }, ['--write=confirm:ABC123:8,10']).error).toMatch(/candado no cuadra/);
  });
});

describe('aaaCommand', () => {
  it('arma AAA<PCC> y nada más', () => {
    expect(aaaCommand('P8AB')).toBe('AAAP8AB');
    expect(aaaCommand('7TZA')).toBe('AAA7TZA');
    expect(aaaCommand('T9P')).toBe('AAAT9P');
  });

  it('no arma un comando con un PCC que no lo es', () => {
    for (const bad of ['', 'P8', 'P8ABC', 'p8ab', 'P8AB¥SI9', 'P8AB\nI', 'P8 B', undefined, null, 1234]) {
      expect(() => aaaCommand(bad as string), String(bad)).toThrow(/PCC del AAA/);
    }
  });
});

describe('parseAaaScreen: sin ella el script aborta antes de leer o escribir', () => {
  it('confirma solo la línea <PCC>.<home>*<sine>.<duty> con el PCC pedido', () => {
    expect(parseAaaScreen('7TZA.T9PK*AWS.A\nNO MESSAGE..12NOV', '7TZA')).toEqual({
      ok: true,
      reason: 'el host confirma el AAA 7TZA',
      activePcc: '7TZA',
      home: 'T9PK',
      sine: 'AWS',
    });
    expect(parseAaaScreen('  P8AB.BX3*AWS.A', 'P8AB').ok).toBe(true);
    expect(parseAaaScreen('\r\n7TZA.T9PK*AWS.A\r\n', '7TZA').ok).toBe(true);
  });

  it('no confirma si el host quedó en otro PCC', () => {
    const result = parseAaaScreen('T9PK.T9PK*AWS.A', 'P8AB');
    expect(result).toMatchObject({ ok: false, activePcc: 'T9PK', home: 'T9PK', sine: 'AWS' });
    expect(result.reason).toMatch(/quedó en T9PK, no en P8AB/);
  });

  it('no confirma una pantalla de error ni una vacía', () => {
    expect(parseAaaScreen('NOT AUTHORIZED FOR PCC', 'P8AB')).toMatchObject({ ok: false, reason: 'el host respondió un error: NOT AUTHORIZED' });
    expect(parseAaaScreen('INVALID PCC', 'P8AB').ok).toBe(false);
    expect(parseAaaScreen('FORMAT', 'P8AB').reason).toMatch(/FORMAT/);
    expect(parseAaaScreen('', 'P8AB')).toEqual({ ok: false, reason: 'la pantalla vino vacía' });
    expect(parseAaaScreen(undefined, 'P8AB').ok).toBe(false);
    expect(parseAaaScreen('   \n  ', 'P8AB').ok).toBe(false);
  });

  it('una pantalla que no se reconoce no cuenta como cambio, ni siquiera si menciona el PCC', () => {
    const result = parseAaaScreen('CHANGED TO P8AB', 'P8AB');
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/primera línea/);
    // El PCC pedido en una línea de error no es una confirmación.
    expect(parseAaaScreen('INVALID P8AB.BX3*AWS.A', 'P8AB').ok).toBe(false);
    // Solo vale la primera línea: una segunda línea con la forma correcta no confirma.
    expect(parseAaaScreen('UNABLE\nP8AB.BX3*AWS.A', 'P8AB').ok).toBe(false);
  });
});

describe('anonymizeAaaScreen', () => {
  it('deja el PCC y el home en XXXX y la sine en AAA', () => {
    expect(anonymizeAaaScreen('7TZA.T9PK*AWS.A\nNO MESSAGE..12NOV', ['7TZA', 'T9PK'])).toBe('XXXX.XXXX*AAA.A\nNO MESSAGE..12NOV');
    // Un home que no está en los secretos también se tapa: sale de la forma de la línea.
    expect(anonymizeAaaScreen('P8AB.BX3*JDOE.9', [])).toBe('XXXX.XXXX*AAA.9');
  });

  it('tapa los PCC conocidos en cualquier línea de una pantalla de error', () => {
    expect(anonymizeAaaScreen('NOT AUTHORIZED FOR P8AB', ['P8AB'])).toBe('NOT AUTHORIZED FOR XXXX');
    expect(anonymizeAaaScreen('INVALID PCC', ['P8AB', undefined as unknown as string])).toBe('INVALID PCC');
  });

  it('tapa por forma toda línea <PCC>.<home>*<sine>.<duty>, no solo la primera (M-1)', () => {
    const screen = 'P8AB.T9PK*AWS.A\nNO MESSAGE..12NOV\nANTES H7QZ.K2LM*JDOE.B\nOTRA  Z9Y8.Q1W2*XY.C';
    // Ninguno de esos valores está en los secretos conocidos: salen de la forma.
    expect(anonymizeAaaScreen(screen, [])).toBe('XXXX.XXXX*AAA.A\nNO MESSAGE..12NOV\nANTES XXXX.XXXX*AAA.B\nOTRA  XXXX.XXXX*AAA.C');
    // Una pantalla de error que cita la forma tampoco deja el home ni la sine.
    expect(anonymizeAaaScreen('INVALID P8AB.BX3*AWS.A', [])).toBe('INVALID XXXX.XXXX*AAA.A');
  });

  it('la pantalla anonimizada no deja un PCC real', () => {
    const screen = anonymizeAaaScreen('P8AB.T9PK*AWS.A\nP8AB ACTIVE', ['P8AB', 'T9PK']);
    expect(screen).not.toMatch(/P8AB|T9PK|AWS/);
  });
});

describe('aaaScreenValues', () => {
  it('saca el PCC, el home y la sine de cada línea con la forma, no solo de la primera', () => {
    expect(aaaScreenValues('P8AB.T9PK*AWS.A\nNO MESSAGE..12NOV\nANTES H7QZ.K2LM*JDOE.B')).toEqual(['P8AB', 'T9PK', 'AWS', 'H7QZ', 'K2LM', 'JDOE']);
    expect(aaaScreenValues('NOT AUTHORIZED')).toEqual([]);
    expect(aaaScreenValues(undefined)).toEqual([]);
  });
});

describe('errorMentions (M-3)', () => {
  it('encuentra el código en code, message, thrown o los errores anidados', () => {
    expect(errorMentions({ name: 'SabreError', code: '700102' }, '700102')).toBe(true);
    expect(errorMentions({ message: 'ERR.700102 Viewership is restricted' }, '700102')).toBe(true);
    expect(errorMentions({ thrown: 'boom 700102' }, '700102')).toBe(true);
    expect(errorMentions({ message: 'otro', errors: [{ message: 'x', errors: [{ code: 700102 }] }] }, '700102')).toBe(true);
  });

  it('no lo da por visto donde no está', () => {
    expect(errorMentions(undefined, '700102')).toBe(false);
    expect(errorMentions({ code: '700101', message: 'otro' }, '700102')).toBe(false);
    expect(errorMentions({ message: 'x', errors: [] }, '700102')).toBe(false);
  });

  it('funciona con un Error cuyo message no es enumerable, donde JSON.stringify da {}', () => {
    const error = new Error('Viewership is restricted (700102)');
    Object.defineProperty(error, 'message', { value: 'Viewership is restricted (700102)', enumerable: false });
    expect(JSON.stringify(error)).toBe('{}');
    expect(errorMentions(error, '700102')).toBe(true);
    // Lo que el script guarda en `results`.
    expect(errorMentions(describeError(error), '700102')).toBe(true);
  });
});

describe('readAfterAaa', () => {
  const stl = (errors: Array<{ code?: string }>, hasReservation = false) => ({ errors, hasReservation });

  it('ok si la lectura trajo la reserva', () => {
    expect(readAfterAaa(stl([], true), undefined)).toBe('ok');
  });

  it('el código de error de GetReservationRS, p. ej. 700102', () => {
    expect(readAfterAaa(stl([{ code: '700102' }]), undefined)).toBe('700102');
    expect(readAfterAaa(stl([{ code: '700102' }, { code: 'X1' }]), undefined)).toBe('700102 X1');
  });

  it('sin GetReservationRS usa el código del error del paso, o dice que no hubo respuesta', () => {
    expect(readAfterAaa(undefined, { code: '700102' })).toBe('700102');
    expect(readAfterAaa(undefined, undefined)).toBe('sin respuesta');
    expect(readAfterAaa(stl([]), undefined)).toBe('sin reserva');
  });
});

describe('resolveSessionContext (SABRE_SESSION_CONTEXT)', () => {
  it('por defecto es aaa, con o sin PCC destino', () => {
    expect(resolveSessionContext({}, undefined)).toEqual({ context: 'aaa' });
    expect(resolveSessionContext({ SABRE_SESSION_CONTEXT: '' }, 'P8AB')).toEqual({ context: 'aaa' });
    expect(resolveSessionContext({ SABRE_SESSION_CONTEXT: 'aaa' }, undefined)).toEqual({ context: 'aaa' });
  });

  it('acepta las tres variantes con PCC destino', () => {
    for (const context of ['aaa', 'context-change', 'context-change-cpaid']) {
      expect(resolveSessionContext({ SABRE_SESSION_CONTEXT: context }, 'P8AB')).toEqual({ context });
    }
  });

  it('un valor desconocido es un error, no un aaa por omisión', () => {
    expect(resolveSessionContext({ SABRE_SESSION_CONTEXT: 'AAA' }, 'P8AB').error).toMatch(/aaa, context-change, context-change-cpaid/);
    expect(resolveSessionContext({ SABRE_SESSION_CONTEXT: 'cpaid' }, 'P8AB').error).toMatch(/recibido: cpaid/);
  });

  it('context-change y context-change-cpaid piden SABRE_SESSION_PCC', () => {
    for (const context of ['context-change', 'context-change-cpaid']) {
      expect(resolveSessionContext({ SABRE_SESSION_CONTEXT: context }, undefined).error).toMatch(/pide SABRE_SESSION_PCC/);
    }
  });

  it('resolvePlan lo deja en el plan de scan y read y corta si no es válido', () => {
    const session = { ...base, SABRE_SESSION_PCC: 'P8AB', SABRE_SESSION_CONTEXT: 'context-change-cpaid' };
    expect(resolvePlan({ ...session, SABRE_UPDATE_STEP: 'scan' })).toMatchObject({ step: 'scan', sessionPcc: 'P8AB', sessionContext: 'context-change-cpaid' });
    expect(resolvePlan({ ...session, SABRE_UPDATE_STEP: 'read', SABRE_UPDATE_LOCATOR: 'ABC123' })).toMatchObject({
      step: 'read',
      sessionPcc: 'P8AB',
      sessionContext: 'context-change-cpaid',
    });
    // Sin la variable, la variante es aaa.
    expect(resolvePlan({ ...base, SABRE_SESSION_PCC: 'P8AB' })).toMatchObject({ sessionContext: 'aaa' });
    expect(resolvePlan({ ...base, SABRE_SESSION_CONTEXT: 'context-change' }).error).toMatch(/pide SABRE_SESSION_PCC/);
    expect(resolvePlan({ ...base, SABRE_SESSION_PCC: 'P8AB', SABRE_SESSION_CONTEXT: 'otro' }).error).toMatch(/SABRE_SESSION_CONTEXT debe ser/);
  });
});

describe('resolvePlan: SABRE_UPDATE_REST_CHECK', () => {
  it('solo acepta 1 y solo con scan', () => {
    expect(resolvePlan({ ...base, SABRE_UPDATE_STEP: 'scan', SABRE_UPDATE_REST_CHECK: '1' })).toMatchObject({ step: 'scan', restCheck: true, write: false });
    expect(resolvePlan({ ...base, SABRE_UPDATE_STEP: 'scan' })).not.toHaveProperty('restCheck');
    expect(resolvePlan({ ...base, SABRE_UPDATE_STEP: 'scan', SABRE_UPDATE_REST_CHECK: '' })).not.toHaveProperty('restCheck');
    for (const bad of ['true', '0', 'yes', '2']) {
      expect(resolvePlan({ ...base, SABRE_UPDATE_STEP: 'scan', SABRE_UPDATE_REST_CHECK: bad }).error, bad).toMatch(/solo acepta 1/);
    }
    expect(resolvePlan({ ...base, SABRE_UPDATE_REST_CHECK: '1' }).error).toMatch(/solo va con SABRE_UPDATE_STEP=scan/);
  });
});

describe('contextChangePayload', () => {
  it('arma ContextChangeLLSRQ 2.0.3 con ChangeAAA hacia el PCC', () => {
    expect(contextChangePayload('P8AB')).toBe(
      '<ContextChangeRQ ReturnHostCommand="true" Version="2.0.3" xmlns="http://webservices.sabre.com/sabreXML/2011/10"><ChangeAAA PseudoCityCode="P8AB"/></ContextChangeRQ>',
    );
    expect(contextChangePayload('P8A')).toContain('PseudoCityCode="P8A"');
  });

  it('rechaza lo que no es un PCC: nunca arma otra cosa', () => {
    for (const bad of ['', 'p8ab', 'P8"/><x', 'P8ABC', 'P8 B', undefined]) {
      expect(() => contextChangePayload(bad as string), String(bad)).toThrow(TypeError);
    }
  });
});

describe('parseContextChange', () => {
  const token = 'Shared/IDL:IceSess\\/SessMgr:1\\.0.IDL/Common/!ICESMS\\/STSB!1769772916289!4392!517!2';
  const ok = {
    ApplicationResults: { '@status': 'Complete' },
    SecurityToken: { '@Updated': 'true', '#text': token },
    Text: ['P8AB.T9PK*AWS.A', 'NO MESSAGE..30JAN'],
  };

  it('confirma con Complete y un Text que empieza con el PCC', () => {
    const result = parseContextChange(ok, 'P8AB');
    expect(result).toMatchObject({ ok: true, status: 'Complete', tokenUpdated: true, screen: 'P8AB.T9PK*AWS.A\nNO MESSAGE..30JAN' });
    expect(result.reason).toMatch(/confirma el cambio de contexto a P8AB/);
  });

  it('el token sale por result.token pero no es enumerable: no llega a JSON ni a un spread', () => {
    const result = parseContextChange(ok, 'P8AB');
    expect(result.token).toBe(token);
    expect(Object.keys(result)).not.toContain('token');
    expect(JSON.stringify(result)).not.toContain('IceSess');
    expect(JSON.stringify({ ...result })).not.toContain('IceSess');
  });

  it('sin Updated="true" o con el token vacío no hay token nuevo', () => {
    const none = parseContextChange({ ...ok, SecurityToken: undefined }, 'P8AB');
    expect(none).toMatchObject({ ok: true, tokenUpdated: false });
    expect(none.token).toBeUndefined();
    expect(parseContextChange({ ...ok, SecurityToken: { '@Updated': 'false', '#text': token } }, 'P8AB').tokenUpdated).toBe(false);
    expect(parseContextChange({ ...ok, SecurityToken: { '@Updated': 'true', '#text': '  ' } }, 'P8AB').tokenUpdated).toBe(false);
  });

  it('el Text puede ser un solo string', () => {
    expect(parseContextChange({ ...ok, Text: 'P8AB.T9PK*AWS.A' }, 'P8AB')).toMatchObject({ ok: true, screen: 'P8AB.T9PK*AWS.A' });
  });

  it('no confirma si el status no es Complete, falta o es de otro PCC', () => {
    expect(parseContextChange({ ...ok, ApplicationResults: { '@status': 'NotProcessed' } }, 'P8AB')).toMatchObject({ ok: false, status: 'NotProcessed' });
    expect(parseContextChange({ ...ok, ApplicationResults: undefined }, 'P8AB').reason).toMatch(/sin status/);
    expect(parseContextChange({ ...ok, Text: undefined }, 'P8AB').reason).toMatch(/no trae Text/);
    expect(parseContextChange({ ...ok, Text: ['', '  '] }, 'P8AB').reason).toMatch(/no trae Text/);
    expect(parseContextChange({ ...ok, Text: ['T9PK.T9PK*AWS.A'] }, 'P8AB').reason).toMatch(/no empieza con P8AB/);
    expect(parseContextChange(undefined, 'P8AB')).toMatchObject({ ok: false, tokenUpdated: false, screen: '' });
  });
});

describe('firstReadError y formatReadError', () => {
  const err = { name: 'SabreBusinessError', code: '700102', reason: 'x', message: 'sin acceso', errors: [{ name: 'Inner', message: 'detalle' }] };
  const results = [
    { step: 'cola 5', ok: true },
    { step: 'revisar 1', ok: true },
    { step: 'revisar 2', ok: false, error: err },
    { step: 'revisar 3', ok: false, error: { name: 'Otro', message: 'otro' } },
  ];

  it('devuelve el primer error de lectura, completo', () => {
    expect(firstReadError(results)).toEqual({ step: 'revisar 2', ...err });
    expect(
      firstReadError([
        { step: 'cola 5', ok: false, error: { name: 'E' } },
        { step: 'revisar 1', ok: true },
      ]),
    ).toBeUndefined();
    expect(firstReadError([])).toBeUndefined();
  });

  it('formatReadError muestra nombre, código, reason, mensaje y los anidados', () => {
    const text = formatReadError(firstReadError(results));
    expect(text).toContain('SabreBusinessError [código 700102] (reason x): sin acceso');
    expect(text).toContain('↳ Inner: detalle');
    expect(formatReadError({ thrown: 'boom' })).toBe('Error: boom');
  });
});

/** Un `GetReservationRS` con un `Errors/Error`, como el de la guía (Sample Error Responses). */
const errorRs = (code: string, message: string) =>
  `<soap-env:Envelope xmlns:soap-env="http://schemas.xmlsoap.org/soap/envelope/"><soap-env:Body><stl19:GetReservationRS xmlns:stl19="http://webservices.sabre.com/pnrbuilder/v1_19" Version="1.19.0"><stl19:Errors><stl19:Error><stl19:Code>${code}</stl19:Code><stl19:Message>${message}</stl19:Message><stl19:Severity>MODERATE</stl19:Severity></stl19:Error></stl19:Errors></stl19:GetReservationRS></soap-env:Body></soap-env:Envelope>`;

describe('readCandidates: Trip o Stateful con IgnoreTransaction, nunca un ET', () => {
  const candidates = [
    { locator: 'AAAAAA', queues: [5] },
    { locator: 'BBBBBB', queues: [6] },
    { locator: 'CCCCCC', queues: [5, 6] },
  ];
  /** Una sesión falsa: responde cada request con `answer` y los anota. */
  function fakeSession(answer: (request: { action: string; payload: string }) => unknown) {
    const sent: Array<{ action: string; payload: string; operation: string }> = [];
    const send = async (request: { action: string; payload: string; operation: string }) => {
      sent.push(request);
      const result = answer(request);
      if (result instanceof Error) throw result;
      return result;
    };
    const step = async (_name: string, run: () => Promise<unknown>) => {
      try {
        return { value: await run() };
      } catch (error) {
        return { error };
      }
    };
    return { sent, send, step };
  }
  const ok = { raw: tkUn };
  const noEndTransaction = (sent: Array<{ action: string; payload: string }>) => {
    for (const request of sent) {
      expect(request.action).not.toMatch(/EndTransaction/);
      expect(request.payload).not.toMatch(/EndTransaction/);
    }
  };

  it('Trip lee cada candidato y no manda IgnoreTransaction', async () => {
    const { sent, send, step } = fakeSession(() => ok);
    const { reads, stopped } = await readCandidates({ candidates, requestType: 'Trip', send, step });
    expect(stopped).toBeUndefined();
    expect(sent.map((r) => r.action)).toEqual(['GetReservationRQ', 'GetReservationRQ', 'GetReservationRQ']);
    expect(sent.every((r) => r.payload.includes('<RequestType>Trip</RequestType>'))).toBe(true);
    expect(reads.map((r) => [r.locator, r.ok, r.pnr.hasReservation])).toEqual([
      ['AAAAAA', true, true],
      ['BBBBBB', true, true],
      ['CCCCCC', true, true],
    ]);
    noEndTransaction(sent);
  });

  it('Stateful manda IgnoreTransaction después de cada lectura, también si falló', async () => {
    const { sent, send, step } = fakeSession((r) =>
      r.action === 'IgnoreTransactionLLSRQ'
        ? {}
        : r.payload.includes('BBBBBB')
          ? Object.assign(new Error('Viewership'), { raw: errorRs('700102', 'Viewership is restricted for the PNR (PNR not created by P8QA)') })
          : ok,
    );
    const { reads, stopped } = await readCandidates({ candidates, requestType: 'Stateful', send, step });
    expect(stopped).toBeUndefined();
    expect(sent.map((r) => r.action)).toEqual([
      'GetReservationRQ',
      'IgnoreTransactionLLSRQ',
      'GetReservationRQ',
      'IgnoreTransactionLLSRQ',
      'GetReservationRQ',
      'IgnoreTransactionLLSRQ',
    ]);
    expect(
      sent
        .filter((r) => r.action === 'GetReservationRQ')
        .every((r) => r.payload === getReservationPayload(r.payload.match(/<Locator>(\w+)</)![1]!, 'Stateful')),
    ).toBe(true);
    expect(sent.find((r) => r.action === 'IgnoreTransactionLLSRQ')).toMatchObject({ ...ignoreTransactionRequest('reservation.scan.ignore') });
    expect(reads[1]).toMatchObject({
      locator: 'BBBBBB',
      ok: false,
      pnr: { hasReservation: false, errors: [{ code: '700102', message: 'Viewership is restricted for the PNR (PNR not created by P8QA)' }] },
    });
    noEndTransaction(sent);
  });

  it('Stateful no sigue si el IgnoreTransaction falla', async () => {
    const { sent, send, step } = fakeSession((r) => (r.action === 'IgnoreTransactionLLSRQ' ? new Error('timeout') : ok));
    const { reads, stopped } = await readCandidates({ candidates, requestType: 'Stateful', send, step, label: () => 'PNR-1' });
    expect(sent.map((r) => r.action)).toEqual(['GetReservationRQ', 'IgnoreTransactionLLSRQ']);
    expect(reads).toHaveLength(1);
    expect(stopped).toMatch(/IgnoreTransaction después de PNR-1 falló/);
  });

  it('Stateful no sigue si el AAA tenía algo pendiente (700411, 700412)', async () => {
    for (const code of ['700411', '700412']) {
      const { sent, send, step } = fakeSession((r) => (r.action === 'IgnoreTransactionLLSRQ' ? {} : { raw: errorRs(code, 'pendiente') }));
      const { reads, stopped } = await readCandidates({ candidates, requestType: 'Stateful', send, step });
      expect(
        sent.map((r) => r.action),
        code,
      ).toEqual(['GetReservationRQ', 'IgnoreTransactionLLSRQ']);
      expect(reads, code).toHaveLength(1);
      expect(stopped, code).toMatch(new RegExp(`dio ${code}`));
      noEndTransaction(sent);
    }
  });

  // Revisión del PR #282, hallazgo 1: el paso read también manda IgnoreTransaction.
  it('readStateful: GetReservationRQ Stateful con los hooks y después IgnoreTransaction, con o sin error', async () => {
    const hooks = { onRawRequest: () => {} };
    for (const fails of [false, true]) {
      const { sent, send, step } = fakeSession((r) => (r.action === 'GetReservationRQ' && fails ? new Error('700102') : ok));
      const { read, ignored } = await readStateful({ locator: 'AAAAAA', send, step, hooks, name: 'GetReservationRQ Stateful' });
      expect(
        sent.map((r) => r.action),
        String(fails),
      ).toEqual(['GetReservationRQ', 'IgnoreTransactionLLSRQ']);
      expect(sent[0], String(fails)).toMatchObject({ ...getReservationRequest('AAAAAA', 'Stateful', 'reservation.get'), ...hooks });
      expect(sent[1], String(fails)).toEqual(ignoreTransactionRequest('reservation.get.ignore'));
      expect(read.error !== undefined, String(fails)).toBe(fails);
      expect(ignored.error, String(fails)).toBeUndefined();
      noEndTransaction(sent);
    }
  });

  it('readStateful: un IgnoreTransaction que falla se devuelve, no lanza', async () => {
    const { sent, send, step } = fakeSession((r) => (r.action === 'IgnoreTransactionLLSRQ' ? new Error('timeout') : ok));
    const { read, ignored } = await readStateful({ locator: 'AAAAAA', send, step });
    expect(sent.map((r) => r.action)).toEqual(['GetReservationRQ', 'IgnoreTransactionLLSRQ']);
    expect(read.error).toBeUndefined();
    expect(ignored.error).toBeInstanceOf(Error);
  });

  it('no lee con Stateless ni otro tipo', async () => {
    const { sent, send, step } = fakeSession(() => ok);
    await expect(readCandidates({ candidates, requestType: 'Stateless', send, step })).rejects.toThrow(TypeError);
    expect(sent).toEqual([]);
  });

  it('reservationOfError: los Errors del sobre, o el código y mensaje del error', () => {
    expect(reservationOfError(Object.assign(new Error('x'), { raw: errorRs('700102', 'Viewership') })).errors).toEqual([
      { code: '700102', message: 'Viewership', severity: 'MODERATE' },
    ]);
    expect(reservationOfError(Object.assign(new Error('se cortó'), { code: 'TIMEOUT' }))).toMatchObject({
      hasReservation: false,
      errors: [{ code: 'TIMEOUT', message: 'se cortó' }],
    });
    expect(reservationOfError(Object.assign(new Error('raro'), { raw: '{"no":"xml"}' })).errors).toEqual([{ code: undefined, message: 'raro' }]);
  });
});

describe('los Errors de GetReservationRS en la consola: completos y con alias', () => {
  const message = 'Viewership is restricted for the PNR (PNR not created by P8QA, home XY12) QWERTZ';
  function show() {
    const { scrub } = scrubberFor();
    scrub.alias('QWERTZ');
    const alias = pccAliasText([
      ['P8QA', 'P8'],
      ['XY12', 'home'],
      [undefined, 'P8'],
      ['', 'x'],
    ]);
    return { scrub, show: (text: string) => scrub.text(alias(text)) };
  }

  it('pccAliasText cambia cada PCC como palabra completa', () => {
    const alias = pccAliasText([
      ['P8QA', 'P8'],
      ['XY12', 'home'],
    ]);
    expect(alias('by P8QA, XY12.')).toBe('by P8, home.');
    expect(alias('P8QAX XXY12 P8QA')).toBe('P8QAX XXY12 P8');
    expect(pccAliasText([])('sin cambios')).toBe('sin cambios');
  });

  it('formatStlErrors: código, mensaje completo y severidad, sin PCC ni localizador reales', () => {
    const { scrub, show: s } = show();
    const text = formatStlErrors(
      [
        { code: '700102', message, severity: 'MODERATE' },
        { code: '700226', message: 'PNR not found' },
      ],
      s,
    );
    expect(text).toBe(
      `700102: Viewership is restricted for the PNR (PNR not created by P8, home home) ${scrub.alias('QWERTZ')} (MODERATE) · 700226: PNR not found`,
    );
    expect(text).not.toMatch(/P8QA|XY12|QWERTZ/);
    expect(formatStlErrors([], s)).toBe('—');
    expect(() => formatStlErrors([], undefined as never)).toThrow(TypeError);
  });

  it('scanRow con una lectura que falló: los errores completos, boleto y pax en —', () => {
    const { show: s } = show();
    const pnr = reservationOfError(Object.assign(new Error('x'), { raw: errorRs('700102', message) }));
    const row = scanRow([5], 'QWERTZ', pnr, s);
    expect(row).toMatchObject({ cola: '5', HK: '—', boleto: '—', pax: '—', otros: '—' });
    expect(row.errores).toMatch(/^700102: Viewership is restricted for the PNR \(PNR not created by P8, home home\)/);
    expect(row.errores).not.toMatch(/P8QA|XY12|QWERTZ/);
  });
});
