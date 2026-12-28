// Los reportes dentro de una sesión SOAP: hoy, las ventas del día (ADR-030).
import type { SoapResponse } from '../http/soap-transport.js';
import type { SessionRequest } from '../session/session.js';
import {
  type DailySalesSummaryOptions,
  type DailySalesSummaryRequest,
  type DailySalesSummaryResult,
  dailySalesSummaryRequest,
  parseDailySalesSummaryResponse,
  validateDailySalesSummaryRequest,
} from './daily-sales-summary.js';

/** @internal Lo que `SessionReporting` necesita de la sesión. */
export interface ReportingContext {
  send(request: SessionRequest): Promise<SoapResponse>;
  /** El PCC de la sesión: el `pcc` del resultado si Sabre no lo trae. */
  pcc: string;
}

export class SessionReporting {
  readonly #context: ReportingContext;

  /** @internal Lo construye `SabreSession`. */
  constructor(context: ReportingContext) {
    this.#context = context;
  }

  /**
   * Sales of the day: the DQB "Summary" (`TKT_TravelAgencyReportsRQ` / `DailySalesSummaryRQ`
   * 1.2.2). One transaction per movement of the PCC in the day: sales, refunds, voids, EMDs and
   * MCOs, with no limit. Without `date`, it returns the current day, up to minutes before the call
   * (production). **It carries passenger data** (`passengerName`).
   *
   * - Dates and times (`transactionDateTime`, `reportDate`) come **exactly as they arrive, without
   *   a zone**. In production they come in the PCC's local time; the SDK does not convert them.
   * - Only `status: 'complete'` is the whole day. `incomplete` has `failedDocuments`, and
   *   `deferred` means that Sabre left it in cache or it is still running: request it again. The
   *   SDK does not request `CachedReportRQ`.
   * - Amounts are strings.
   *
   * Another PCC needs Branch Access: without it, Sabre answers `45100` and the SDK throws
   * `SabreBusinessError` (`service: 'dailySalesSummary'`, `code: '45100'`). The same goes for
   * `21212` (version) and any other error in the response. A gateway authorization failure
   * (`USG_AUTHORIZATION_FAILED`) comes like the others of the session. A filter with the wrong
   * shape throws `TypeError` without reaching the network.
   *
   * It is a read: it is retried on transport failures, but not on business errors.
   */
  async dailySalesSummary(request: DailySalesSummaryRequest = {}, options: DailySalesSummaryOptions = {}): Promise<DailySalesSummaryResult> {
    validateDailySalesSummaryRequest(request);
    const response = await this.#context.send(dailySalesSummaryRequest(request, options));
    return parseDailySalesSummaryResponse(response, request.pcc ?? this.#context.pcc);
  }
}
