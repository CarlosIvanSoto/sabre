// Sobres SOAP de ejemplo y un SoapTransport con fetch, logger y espera mockeados.
import { vi } from 'vitest';
import { resolveConfig } from '../src/config.js';
import { type SoapRequest, SoapTransport } from '../src/http/soap-transport.js';
import { SabreLegacy } from '../src/sabre-legacy.js';
import type { SabreLogger } from '../src/logging/index.js';
import { config, mockFetch } from './helpers.js';

// Valores de ejemplo para los campos de PCC. Si un test o un ejemplo necesita otro, invéntalo y agrégalo aquí.
export const EXAMPLE_PCCS =
  '7TZA 9XXX A1B AB12 ABC ABC1 ABCD BX3 FSG G7HE H7QZ HDQ IH9A IPC1 K2LM MEX P8A P8AB P8QA P8X1 PCC1 Q1W Q1W2 T9PK X9XX XXX XXXX Z9Y8 Z9Z9 ZZ99 ZZ9Z ZZZZ'.split(
    ' ',
  );

export const SESSION_TOKEN = 'Shared/IDL:IceSess\\/SessMgr:1\\.0.IDL/Common/!ICESMS\\/RESG!ICESMSLB\\/RES.LB!-3142469889442586496!1404637!0';
export const NEW_TOKEN = 'Shared/IDL:IceSess\\/SessMgr:1\\.0.IDL/Common/!ICESMS\\/CERTG!ICESMSLB\\/CRT.LB!-3206400065398209398!380374!0';

export function soap(body: string, header = ''): string {
  return [
    '<soap-env:Envelope xmlns:soap-env="http://schemas.xmlsoap.org/soap/envelope/">',
    '<soap-env:Header>',
    '<eb:MessageHeader xmlns:eb="http://www.ebxml.org/namespaces/messageHeader" eb:version="1.0" soap-env:mustUnderstand="1">',
    '<eb:CPAId>ABCD</eb:CPAId>',
    '<eb:ConversationId>conv-1</eb:ConversationId>',
    '<eb:MessageData><eb:MessageId>3412287548732070140</eb:MessageId><eb:Timestamp>2026-10-31T12:00:00</eb:Timestamp></eb:MessageData>',
    '</eb:MessageHeader>',
    header,
    '</soap-env:Header>',
    `<soap-env:Body>${body}</soap-env:Body>`,
    '</soap-env:Envelope>',
  ].join('\n');
}

export const tokenHeader = (token: string) =>
  `<wsse:Security xmlns:wsse="http://schemas.xmlsoap.org/ws/2002/12/secext"><wsse:BinarySecurityToken valueType="String" EncodingType="wsse:Base64Binary">${token}</wsse:BinarySecurityToken></wsse:Security>`;

export function queueRS(results: string, extra = ''): string {
  return `<QueueAccessRS xmlns="http://webservices.sabre.com/sabreXML/2011/10" xmlns:stl="http://services.sabre.com/STL/v01" Version="2.1.1"><stl:ApplicationResults status="Complete">${results}</stl:ApplicationResults>${extra}</QueueAccessRS>`;
}

export const success = '<stl:Success timeStamp="2026-10-31T12:00:00-06:00"/>';

export function entry(kind: 'Error' | 'Warning', code: string, text: string, shortText?: string, type = 'BusinessLogic'): string {
  return `<stl:${kind} type="${type}" timeStamp="2026-10-31T12:00:00-06:00"><stl:SystemSpecificResults><stl:Message code="${code}">${text}</stl:Message>${shortText === undefined ? '' : `<stl:ShortText>${shortText}</stl:ShortText>`}</stl:SystemSpecificResults></stl:${kind}>`;
}

/**
 * Un `stl:Error` con la forma real de producción (#96): `Message` sin `@code` y el código en
 * `ShortText`, p. ej. `QUEUE SELECTED WAS EMPTY` o `CANNOT DO THIS IF OFF QUEUE`.
 */
export function hostError(text: string): string {
  return `<stl:Error type="BusinessLogic" timeStamp="2026-11-02T02:48:28Z"><stl:SystemSpecificResults><stl:Message>${text}</stl:Message><stl:ShortText>ERR.SWS.HOST.ERROR_IN_RESPONSE</stl:ShortText></stl:SystemSpecificResults></stl:Error>`;
}

export function fault(faultcode: string, faultstring: string, detail = ''): string {
  return `<soap-env:Fault><faultcode>${faultcode}</faultcode><faultstring>${faultstring}</faultstring>${detail === '' ? '' : `<detail>${detail}</detail>`}</soap-env:Fault>`;
}

export function xml(status: number, body: string, headers: Record<string, string> = {}): Response {
  return new Response(body, { status, headers: { 'Content-Type': 'text/xml;charset=UTF-8', ...headers } });
}

export function memoryLogger() {
  const calls: Array<[string, string, Record<string, unknown> | undefined]> = [];
  const make =
    (level: string) =>
    (message: string, context?: Record<string, unknown>): void => {
      calls.push([level, message, context]);
    };
  const logger: SabreLogger = { debug: make('debug'), info: make('info'), warn: make('warn'), error: make('error') };
  return { logger, calls };
}

export function setup(...responses: Array<Response | Error>) {
  const fetch = mockFetch(...responses);
  const { logger, calls } = memoryLogger();
  const sleep = vi.fn(async (_ms: number, _signal?: AbortSignal) => {});
  const transport = new SoapTransport(resolveConfig(config({ environment: 'production', fetch, logger })), {
    messageId: () => 'test-uuid',
    now: () => new Date('2026-10-31T18:00:00.123Z'),
    random: () => 0,
    sleep,
  });
  return { fetch, transport, calls, sleep };
}

export function request(overrides: Partial<SoapRequest> = {}): SoapRequest {
  return {
    service: 'queueAccess',
    action: 'QueueAccessLLSRQ',
    payload: '<QueueAccessRQ Version="2.1.1" xmlns="http://webservices.sabre.com/sabreXML/2011/10"/>',
    cpaId: 'ABCD',
    conversationId: 'conv-1',
    security: { binarySecurityToken: SESSION_TOKEN },
    idempotent: false,
    ...overrides,
  };
}

export async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('se esperaba que la promesa fallara');
}

/** `SessionCreateRS` aprobado, con el token de sesión en el header. */
export function sessionOpened(): Response {
  return xml(
    200,
    soap(
      '<SessionCreateRS xmlns="http://www.opentravel.org/OTA/2002/11" version="1" status="Approved"><ConversationId>conv</ConversationId></SessionCreateRS>',
      tokenHeader(SESSION_TOKEN),
    ),
  );
}

/** Un `SabreLegacy` de producción con PCC `T9PK`, sin reintentos por defecto y logger en memoria. */
export function legacyClient(fetch: typeof globalThis.fetch) {
  const { logger, calls } = memoryLogger();
  const client = new SabreLegacy({
    environment: 'production',
    authVersion: 'v2',
    credentials: { username: 'V1:7971:T9PK:AA', password: 'epr-pass' },
    fetch,
    logger,
    retry: { maxRetries: 0 },
  });
  return { client, calls };
}

/** El cuerpo de la llamada `call` al fetch mockeado. */
export function sentBody(fetch: ReturnType<typeof mockFetch>, call: number): string {
  return String(fetch.mock.calls[call]?.[1]?.body);
}

/** El texto de un elemento simple del sobre, p. ej. `eb:Action`. */
export function sentTag(envelope: string, name: string): string | undefined {
  return new RegExp(`<${name}>([^<]*)</${name}>`).exec(envelope)?.[1];
}

/** Responde, manda parte del cuerpo y se corta la conexión al leer el resto. */
export function cutXml(error: unknown, status = 200): Response {
  let chunks = 0;
  return new Response(
    new ReadableStream({
      pull(controller) {
        if (chunks++ === 0) controller.enqueue(new TextEncoder().encode('<soap-env:Envelope'));
        else controller.error(error);
      },
    }),
    { status, headers: { 'Content-Type': 'text/xml;charset=UTF-8' } },
  );
}
