import crypto from "crypto";

function getBachsSecretKey(): string {
  const key = process.env.BACHS_SECRET_KEY;
  if (!key) {
    throw new Error("BACHS_SECRET_KEY is not configured");
  }
  return key;
}

export function getBachsBaseUrl(secretKey?: string): string {
  const key = secretKey ?? process.env.BACHS_SECRET_KEY ?? "";
  const env = process.env.BACHS_ENV;
  if (env === "sandbox" || key.startsWith("sk_sandbox_")) {
    return "https://sandbox-api.bachs.io";
  }
  return "https://api.bachs.io";
}

export class BachsApiError extends Error {
  status: number;
  errorCode?: string;
  detail?: string;

  constructor(status: number, message: string, errorCode?: string, detail?: string) {
    super(message);
    this.name = "BachsApiError";
    this.status = status;
    this.errorCode = errorCode;
    this.detail = detail;
  }
}

export interface BachsChargeSummary {
  payment_id?: string;
  status?: string;
  amount?: string | number;
  amount_paid?: string | number;
  currency?: string;
  payment_method?: string;
  fees?: {
    amount?: string | number;
    currency?: string;
  };
}

export interface BachsCheckoutSession {
  id: string;
  checkout_id?: string;
  object?: string;
  status: string;
  payment_status: string;
  currency: string;
  amount?: string | number;
  amount_total?: string | number;
  checkout_url: string;
  payment_method?: string | null;
  reference?: string | null;
  charge?: BachsChargeSummary | null;
  customer_details?: {
    email?: string;
    name?: string;
  };
  metadata?: Record<string, unknown>;
}

export interface BachsWebhookEventPayload {
  id?: string;
  type?: string;
  data?: {
    id?: string;
    checkout_id?: string;
    charge_id?: string;
    reference?: string;
    metadata?: { reference?: string; [key: string]: unknown };
    object?: {
      id?: string;
      checkout_id?: string;
      charge_id?: string;
      reference?: string;
      metadata?: { reference?: string; [key: string]: unknown };
    };
  };
}

function normalizeBachsSession(raw: Record<string, unknown>): BachsCheckoutSession {
  const obj = (raw?.data && typeof raw.data === "object" ? raw.data : raw) as Record<string, unknown>;
  const resolvedId = String(obj.checkout_id || obj.id || "");
  return {
    ...(obj as unknown as BachsCheckoutSession),
    id: resolvedId,
    checkout_id: resolvedId,
    amount_total: (obj.amount_total ?? obj.amount) as string | number | undefined,
  };
}

/**
 * Determines whether a Bachs Checkout Session has settled.
 * Live Bachs API returns `status: "completed"`, `payment_status: "succeeded"`, and/or `charge.status: "succeeded"`,
 * while sandbox/docs may also return `status: "complete"` or `payment_status: "paid"`.
 */
export function isBachsSessionPaid(session: Partial<BachsCheckoutSession>): boolean {
  const status = String(session.status ?? "").trim().toLowerCase();
  const paymentStatus = String(session.payment_status ?? "").trim().toLowerCase();
  const chargeStatus = String(session.charge?.status ?? "").trim().toLowerCase();

  return (
    paymentStatus === "paid" ||
    paymentStatus === "succeeded" ||
    status === "complete" ||
    status === "completed" ||
    chargeStatus === "succeeded" ||
    chargeStatus === "paid"
  );
}

export function getBachsChannel(session: Partial<BachsCheckoutSession>): string {
  const rawMethod = session.charge?.payment_method || session.payment_method;
  if (typeof rawMethod === "string" && rawMethod.trim()) {
    return rawMethod.trim().toLowerCase();
  }
  return "bachs_checkout";
}

export function getBachsFeeKobo(session: Partial<BachsCheckoutSession>): number {
  const feeAmount = session.charge?.fees?.amount;
  const feeCurrency = session.charge?.fees?.currency;
  if (feeAmount === undefined || feeAmount === null) return 0;
  if (feeCurrency && feeCurrency.toUpperCase() !== "NGN") return 0;
  const numeric = Number(feeAmount);
  return Number.isFinite(numeric) && numeric > 0 ? Math.round(numeric * 100) : 0;
}

export function extractBachsWebhookReference(event: BachsWebhookEventPayload): string | null {
  const obj = event.data?.object ?? event.data;
  if (!obj) return null;
  const candidate =
    obj.metadata?.reference ||
    obj.checkout_id ||
    obj.reference ||
    obj.id;
  return typeof candidate === "string" && candidate.trim() ? candidate.trim() : null;
}

export async function createBachsCheckoutSession(params: {
  amountKobo: number;
  email: string;
  name?: string;
  reference: string;
  successUrl: string;
  cancelUrl: string;
  metadata?: Record<string, string>;
}): Promise<BachsCheckoutSession> {
  const secretKey = getBachsSecretKey();
  const baseUrl = getBachsBaseUrl(secretKey);
  const amountNairaStr = (params.amountKobo / 100).toFixed(2);

  const response = await fetch(`${baseUrl}/v1/checkout-sessions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${secretKey}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      pricing: {
        amount: amountNairaStr,
        currency: "NGN",
      },
      customer: {
        email: params.email,
        ...(params.name ? { name: params.name } : {}),
      },
      metadata: {
        reference: params.reference,
        ...(params.metadata ?? {}),
      },
      success_url: params.successUrl,
      cancel_url: params.cancelUrl,
    }),
  });

  const json = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    const detail =
      (typeof json?.detail === "string" && json.detail) ||
      (typeof json?.message === "string" && json.message) ||
      (typeof json?.error === "string" && json.error) ||
      `Payment provider returned HTTP ${response.status}`;
    const errorCode = typeof json?.error_code === "string" ? json.error_code : undefined;

    console.error("[Bachs createCheckoutSession error]", {
      httpStatus: response.status,
      errorCode,
      detail,
      successUrl: params.successUrl,
    });

    throw new BachsApiError(response.status, detail, errorCode, detail);
  }

  const normalized = normalizeBachsSession(json);
  if (!normalized.id || !normalized.checkout_url) {
    throw new BachsApiError(502, "Payment provider returned an incomplete checkout session.");
  }
  return normalized;
}

export async function retrieveBachsCheckoutSession(
  checkoutSessionId: string
): Promise<BachsCheckoutSession> {
  const secretKey = getBachsSecretKey();
  const baseUrl = getBachsBaseUrl(secretKey);

  const response = await fetch(
    `${baseUrl}/v1/checkout-sessions/${encodeURIComponent(checkoutSessionId)}`,
    {
      method: "GET",
      headers: {
        Authorization: `Bearer ${secretKey}`,
        Accept: "application/json",
      },
      cache: "no-store",
    }
  );

  const json = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    const detail =
      (typeof json?.detail === "string" && json.detail) ||
      (typeof json?.message === "string" && json.message) ||
      `Payment verification returned HTTP ${response.status}`;
    throw new BachsApiError(response.status, detail);
  }

  return normalizeBachsSession(json);
}

/**
 * Verifies Bachs.io webhook deliveries using X-Bachs-Timestamp + "." + rawBody with HMAC-SHA256
 * (or X-Bachs-Signature-V2 formatted as "t=<ts>,v1=<sig>") and a 300-second replay-protection window.
 */
export function verifyBachsWebhookSignature(
  rawBody: string,
  signatureHeader: string | null,
  timestampHeader: string | null,
  secretOverride?: string,
  nowSecondsOverride?: number,
  signatureV2Header?: string | null
): boolean {
  const secret = secretOverride ?? process.env.BACHS_WEBHOOK_SECRET ?? "";
  if (!secret) return false;

  let resolvedTs = timestampHeader?.trim() || "";
  let resolvedSig = signatureHeader?.trim() || "";

  if ((!resolvedSig || !resolvedTs) && signatureV2Header) {
    const parts = signatureV2Header.split(",").map((p) => p.trim());
    const tPart = parts.find((p) => p.startsWith("t="));
    const v1Part = parts.find((p) => p.startsWith("v1="));
    if (tPart && v1Part) {
      resolvedTs = tPart.slice(2).trim();
      resolvedSig = v1Part.slice(3).trim();
    }
  }

  if (!resolvedSig || !resolvedTs) return false;
  if (resolvedSig.toLowerCase().startsWith("sha256=")) {
    resolvedSig = resolvedSig.slice(7).trim();
  }
  resolvedSig = resolvedSig.toLowerCase();

  const ts = Number.parseInt(resolvedTs, 10);
  if (!Number.isFinite(ts)) return false;

  const currentSec = nowSecondsOverride ?? Math.floor(Date.now() / 1000);
  if (Math.abs(currentSec - ts) > 300) return false;

  const signedPayload = `${resolvedTs}.${rawBody}`;
  const expectedHex = crypto.createHmac("sha256", secret).update(signedPayload).digest("hex").toLowerCase();

  const expectedBuf = Buffer.from(expectedHex, "utf8");
  const actualBuf = Buffer.from(resolvedSig, "utf8");
  if (expectedBuf.length !== actualBuf.length) return false;

  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}
