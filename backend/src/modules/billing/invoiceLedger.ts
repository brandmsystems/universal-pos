import type pg from 'pg';

/**
 * The invoice list the billing console opens on.
 *
 * ###########################################################################
 * IT READS THE SNAPSHOT, NEVER THE LIVE PARTY OR THE LIVE PRICE.
 *
 * `platform.invoice` carries `recipient_legal_name`, `recipient_gstin` and
 * `recipient_state_code` on the row on purpose -- "a tenant relocating from
 * Karnataka to Maharashtra must not retroactively convert two years of invoices
 * from CGST+SGST to IGST". A list that joined `platform.tenant_tax_profile` for
 * a nicer-looking name would undo that at the point of display: the screen and
 * the PDF would then disagree about who was invoiced, and the screen is what
 * somebody reads out on a support call.
 *
 * The tenant join is for `tenant.slug` alone -- an operator-facing handle that
 * is not part of the document -- and the tenant NAME shown is the recipient
 * name the invoice recorded.
 * ###########################################################################
 */

export const MAX_PAGE_SIZE = 200;
export const DEFAULT_PAGE_SIZE = 50;

export function boundedLimit(requested: number | undefined): number {
  if (requested === undefined || !Number.isFinite(requested) || requested < 1) {
    return DEFAULT_PAGE_SIZE;
  }
  return Math.min(Math.floor(requested), MAX_PAGE_SIZE);
}

export interface InvoiceListRow {
  readonly invoiceId: string;
  readonly tenantId: string;
  readonly tenantSlug: string;
  readonly number: string;
  readonly financialYear: string;
  readonly issueDate: string;
  readonly dueDate: string;
  readonly status: string;
  readonly currency: string;
  readonly subtotalMinor: number;
  readonly taxMinor: number;
  readonly roundOffMinor: number;
  readonly totalMinor: number;
  readonly taxTreatment: string;
  readonly placeOfSupplyStateCode: string;
  /** As recorded ON the invoice. See the header. */
  readonly recipientLegalName: string;
  readonly recipientGstin: string | null;
  /** Captured payments against this invoice, summed. Zero is not "unpaid". */
  readonly capturedMinor: number;
  readonly paidAt: string | null;
  /** True once due_date has passed and the invoice is still `issued`. */
  readonly overdue: boolean;
  /** Derived from the status and the captured payments; see `paymentStateOf`. */
  readonly paymentState: PaymentState;
}

export type PaymentState = 'paid' | 'partially_paid' | 'unpaid' | 'void';

/**
 * Where an invoice stands on payment, from what the records say and nothing else: a voided invoice is void,
 * a paid one is paid, and an issued one is partially paid when some captured money is against it, else unpaid.
 * (There is no draft state: an invoice exists only once it is issued.)
 */
export function paymentStateOf(status: string, totalMinor: number, capturedMinor: number): PaymentState {
  if (status === 'void') return 'void';
  if (status === 'paid') return 'paid';
  if (capturedMinor <= 0) return 'unpaid';
  return capturedMinor >= totalMinor ? 'paid' : 'partially_paid';
}

export class InvoiceFilterInvalidError extends Error {
  readonly statusCode = 400;
  readonly code = 'invoice_filter_invalid';
  constructor(message: string) {
    super(message);
    this.name = 'InvoiceFilterInvalidError';
  }
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
function dayOf(name: string, value: string | undefined): string | null {
  if (value === undefined) return null;
  const parsed = DAY.test(value) ? new Date(`${value}T00:00:00Z`) : null;
  if (parsed === null || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new InvoiceFilterInvalidError(`${name} must be a date, YYYY-MM-DD.`);
  }
  return value;
}

export interface ListInvoicesParams {
  readonly tenantId?: string | undefined;
  readonly status?: string | undefined;
  /** Only invoices past their due date and still unpaid. */
  readonly overdueOnly?: boolean | undefined;
  readonly limit?: number | undefined;
  /** Issue date on or after this day, `YYYY-MM-DD`. */
  readonly from?: string | undefined;
  /** Issue date on or before this day, `YYYY-MM-DD`. */
  readonly to?: string | undefined;
  /** A Salesperson's own book: only restaurants that user provisioned. */
  readonly provisionedByPlatformUserId?: string | undefined;
}

export async function listInvoices(
  client: pg.ClientBase,
  params: ListInvoicesParams = {},
): Promise<readonly InvoiceListRow[]> {
  const from = dayOf('from', params.from);
  const to = dayOf('to', params.to);
  if (from !== null && to !== null && from > to) throw new InvoiceFilterInvalidError('from must not be after to.');
  const result = await client.query<{
    id: string; tenant_id: string; slug: string; number: string; financial_year: string;
    issue_date: string; due_date: string; status: string; currency: string;
    subtotal_minor: string; tax_minor: string; round_off_minor: string; total_minor: string;
    tax_treatment: string; place_of_supply_state_code: string;
    recipient_legal_name: string; recipient_gstin: string | null;
    captured_minor: string; paid_at: string | null; overdue: boolean;
  }>(
    `SELECT i.id, i.tenant_id, t.slug::text AS slug, i.number, i.financial_year,
            i.issue_date::text, i.due_date::text, i.status, i.currency,
            i.subtotal_minor::text, i.tax_minor::text, i.round_off_minor::text,
            i.total_minor::text,
            i.tax_treatment, i.place_of_supply_state_code,
            i.recipient_legal_name, i.recipient_gstin,
            COALESCE((SELECT sum(g.amount_minor) FROM platform.gateway_payment g
                       WHERE g.invoice_id = i.id AND g.status = 'captured'), 0)::text
              AS captured_minor,
            i.paid_at::text,
            (i.status = 'issued' AND i.due_date < CURRENT_DATE) AS overdue
       FROM platform.invoice i
       JOIN platform.tenant t ON t.id = i.tenant_id
      WHERE ($1::uuid IS NULL OR i.tenant_id = $1::uuid)
        AND ($2::text IS NULL OR i.status = $2::text)
        AND ($3::boolean IS NOT TRUE
             OR (i.status = 'issued' AND i.due_date < CURRENT_DATE))
        AND ($5::uuid IS NULL OR EXISTS (
              SELECT 1 FROM platform.provisioning_request pr
               WHERE pr.tenant_id = i.tenant_id AND pr.requested_by_platform_user_id = $5::uuid))
        AND ($6::date IS NULL OR i.issue_date >= $6::date)
        AND ($7::date IS NULL OR i.issue_date <= $7::date)
      ORDER BY i.issue_date DESC, i.number DESC
      LIMIT $4::int`,
    [
      params.tenantId ?? null,
      params.status ?? null,
      params.overdueOnly ?? false,
      boundedLimit(params.limit),
      params.provisionedByPlatformUserId ?? null,
      from,
      to,
    ],
  );

  return result.rows.map((row) => ({
    invoiceId: row.id,
    tenantId: row.tenant_id,
    tenantSlug: row.slug,
    number: row.number,
    financialYear: row.financial_year,
    issueDate: row.issue_date,
    dueDate: row.due_date,
    status: row.status,
    currency: row.currency,
    subtotalMinor: Number(row.subtotal_minor),
    taxMinor: Number(row.tax_minor),
    roundOffMinor: Number(row.round_off_minor),
    totalMinor: Number(row.total_minor),
    taxTreatment: row.tax_treatment,
    placeOfSupplyStateCode: row.place_of_supply_state_code,
    recipientLegalName: row.recipient_legal_name,
    recipientGstin: row.recipient_gstin,
    capturedMinor: Number(row.captured_minor),
    paidAt: row.paid_at,
    overdue: row.overdue,
    paymentState: paymentStateOf(row.status, Number(row.total_minor), Number(row.captured_minor)),
  }));
}

export class InvoiceUnknownError extends Error {
  readonly statusCode = 404;
  readonly code = 'invoice_unknown';
  constructor() {
    super('no invoice has that id, or it is not one you may see.');
    this.name = 'InvoiceUnknownError';
  }
}

export interface InvoiceDetail extends InvoiceListRow {
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly issuedAt: string;
  /** Who issued it and to whom, AS RECORDED ON THE INVOICE. */
  readonly supplier: { readonly legalName: string; readonly gstin: string; readonly stateCode: string };
  readonly recipient: { readonly legalName: string; readonly gstin: string | null; readonly stateCode: string; readonly address: string };
  readonly lines: readonly {
    readonly lineNo: number; readonly kind: string; readonly description: string; readonly sacCode: string | null;
    readonly quantity: number | null; readonly unitPriceMinor: number | null; readonly amountMinor: number;
    readonly periodFrom: string | null; readonly periodTo: string | null;
  }[];
  /** Tax by head (CGST, SGST, IGST) summed over the lines, with the rate. */
  readonly taxByHead: readonly { readonly name: string; readonly rateBps: number; readonly amountMinor: number }[];
  /** Money still to collect: the total less captured payments, never below zero; zero for a void invoice. */
  readonly outstandingMinor: number;
  /** Null when this role may not read payments (`platform.payment.view`): not "none". */
  readonly payments: readonly {
    readonly paymentId: string; readonly gateway: string; readonly status: string; readonly amountMinor: number;
    readonly currency: string; readonly failureCode: string | null; readonly methodBrand: string | null;
    readonly methodLast4: string | null; readonly capturedAt: string | null; readonly createdAt: string;
  }[] | null;
}

/**
 * One invoice with its lines, tax by head and (for a role that may see them) its payments.
 *
 * It reads the SNAPSHOT on the invoice, like the list: the parties and amounts as issued. Payment rows show
 * the brand and last four digits the gateway returned for display; the gateway token is never selected.
 * A Salesperson reaches only invoices of businesses they provisioned; "not yours" is the same answer as "not found".
 */
export async function invoiceDetail(
  client: pg.ClientBase, invoiceId: string,
  options: { provisionedByPlatformUserId?: string | undefined; includePayments: boolean },
): Promise<InvoiceDetail> {
  const head = (await listInvoicesById(client, invoiceId, options.provisionedByPlatformUserId))[0];
  if (!head) throw new InvoiceUnknownError();
  const [meta, lines, tax, pays] = [
    await client.query<{
      period_start: string; period_end: string; issued_at: string; supplier_legal_name: string; supplier_gstin: string;
      supplier_state_code: string; recipient_legal_name: string; recipient_gstin: string | null; recipient_state_code: string;
      recipient_address: string;
    }>(`SELECT period_start::text, period_end::text, issued_at::text, supplier_legal_name, supplier_gstin, supplier_state_code,
               recipient_legal_name, recipient_gstin, recipient_state_code, recipient_address
          FROM platform.invoice WHERE id = $1`, [invoiceId]),
    await client.query<{
      line_no: number; kind: string; description: string; sac_code: string | null; quantity: number | null;
      unit_price_minor: string | null; amount_minor: string; period_from: string | null; period_to: string | null;
    }>(`SELECT line_no, kind, description, sac_code, quantity, unit_price_minor::text, amount_minor::text,
               period_from::text, period_to::text
          FROM platform.invoice_line WHERE invoice_id = $1 ORDER BY line_no`, [invoiceId]),
    await client.query<{ name: string; rate_bps: number; amount_minor: string }>(
      `SELECT name, rate_bps, sum(amount_minor)::text AS amount_minor
         FROM platform.invoice_tax_component WHERE invoice_id = $1 GROUP BY name, rate_bps ORDER BY name`, [invoiceId]),
    options.includePayments
      ? await client.query<{
        id: string; gateway: string; status: string; amount_minor: string; currency: string; failure_code: string | null;
        method_brand: string | null; method_last4: string | null; captured_at: string | null; created_at: string;
      }>(`SELECT id, gateway, status, amount_minor::text, currency, failure_code, method_brand, method_last4,
                 captured_at::text, created_at::text
            FROM platform.gateway_payment WHERE invoice_id = $1 ORDER BY created_at DESC, id`, [invoiceId])
      : null,
  ];
  const m = meta.rows[0]!;
  return {
    ...head,
    periodStart: m.period_start, periodEnd: m.period_end, issuedAt: m.issued_at,
    supplier: { legalName: m.supplier_legal_name, gstin: m.supplier_gstin, stateCode: m.supplier_state_code },
    recipient: { legalName: m.recipient_legal_name, gstin: m.recipient_gstin, stateCode: m.recipient_state_code, address: m.recipient_address },
    lines: lines.rows.map((l) => ({
      lineNo: l.line_no, kind: l.kind, description: l.description, sacCode: l.sac_code, quantity: l.quantity,
      unitPriceMinor: l.unit_price_minor === null ? null : Number(l.unit_price_minor), amountMinor: Number(l.amount_minor),
      periodFrom: l.period_from, periodTo: l.period_to,
    })),
    taxByHead: tax.rows.map((t) => ({ name: t.name, rateBps: t.rate_bps, amountMinor: Number(t.amount_minor) })),
    outstandingMinor: head.status === 'void' ? 0 : Math.max(head.totalMinor - head.capturedMinor, 0),
    payments: pays === null ? null : pays.rows.map((p) => ({
      paymentId: p.id, gateway: p.gateway, status: p.status, amountMinor: Number(p.amount_minor), currency: p.currency,
      failureCode: p.failure_code, methodBrand: p.method_brand, methodLast4: p.method_last4,
      capturedAt: p.captured_at, createdAt: p.created_at,
    })),
  };
}

/** The list query for exactly one invoice id, so the detail's header is the list's row and cannot drift from it. */
async function listInvoicesById(
  client: pg.ClientBase, invoiceId: string, provisionedBy: string | undefined,
): Promise<readonly InvoiceListRow[]> {
  const all = await client.query<{ tenant_id: string }>(
    `SELECT i.tenant_id FROM platform.invoice i WHERE i.id = $1
        AND ($2::uuid IS NULL OR EXISTS (SELECT 1 FROM platform.provisioning_request pr
                                          WHERE pr.tenant_id = i.tenant_id AND pr.requested_by_platform_user_id = $2::uuid))`,
    [invoiceId, provisionedBy ?? null]);
  if (all.rowCount === 0) return [];
  const rows = await listInvoices(client, { tenantId: all.rows[0]!.tenant_id, limit: MAX_PAGE_SIZE });
  return rows.filter((r) => r.invoiceId === invoiceId);
}
