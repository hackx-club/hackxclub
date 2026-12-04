import crypto from "crypto";

export interface RazorpayOrderParams {
  amount: number; // in INR (rupees)
  receipt?: string;
  notes?: Record<string, string>;
}

export interface RazorpayOrderResponse {
  ok: boolean;
  orderId: string;
  amount: number; // in INR
  amountInPaise: number;
  currency: string;
  keyId: string;
  error?: string;
}

export interface RazorpayWebhookPayload {
  event?: string;
  payload?: {
    payment?: {
      entity?: {
        id?: string;
        order_id?: string;
        amount?: number;
        status?: string;
        method?: string;
        [key: string]: unknown;
      };
    };
    order?: {
      entity?: {
        id?: string;
        amount?: number;
        status?: string;
        [key: string]: unknown;
      };
    };
  };
  [key: string]: unknown;
}

export function getRazorpayKeyId(): string {
  return (process.env["RAZORPAY_KEY_ID"] || "").trim();
}

export function getRazorpayKeySecret(): string {
  return (process.env["RAZORPAY_KEY_SECRET"] || "").trim();
}

export function getRazorpayWebhookSecret(): string {
  return (process.env["RAZORPAY_WEBHOOK_SECRET"] || getRazorpayKeySecret()).trim();
}

/**
 * Creates a Razorpay Order via the Orders API.
 * Amount is passed in INR and converted to paise (INR * 100).
 */
export async function createRazorpayOrder(
  params: RazorpayOrderParams,
): Promise<RazorpayOrderResponse> {
  const keyId = getRazorpayKeyId();
  const keySecret = getRazorpayKeySecret();
  const amountInPaise = Math.round(params.amount * 100);
  const receipt =
    params.receipt ||
    `rcpt_${Date.now().toString(36)}_${Math.random().toString(36).substring(2, 6)}`;

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);

    const auth = Buffer.from(`${keyId}:${keySecret}`).toString("base64");
    const response = await fetch("https://api.razorpay.com/v1/orders", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Basic ${auth}`,
      },
      body: JSON.stringify({
        amount: amountInPaise,
        currency: "INR",
        receipt,
        notes: params.notes || {},
      }),
      signal: controller.signal,
    }).finally(() => clearTimeout(timeout));

    const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;

    if (!response.ok || !data["id"]) {
      const errObj = data["error"] as Record<string, unknown> | undefined;
      const errMsg = String(errObj?.["description"] || `Razorpay API error (${response.status})`);
      console.warn("[Razorpay] Order creation failed:", errMsg);
      return {
        ok: false,
        orderId: "",
        amount: params.amount,
        amountInPaise,
        currency: "INR",
        keyId,
        error: errMsg,
      };
    }

    return {
      ok: true,
      orderId: String(data["id"]),
      amount: params.amount,
      amountInPaise: Number(data["amount"]) || amountInPaise,
      currency: String(data["currency"] || "INR"),
      keyId,
    };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Failed to connect to Razorpay";
    console.warn("[Razorpay] Order creation error:", message);
    return {
      ok: false,
      orderId: "",
      amount: params.amount,
      amountInPaise,
      currency: "INR",
      keyId,
      error: message,
    };
  }
}

/**
 * Verifies the Razorpay Checkout payment signature:
 * HMAC-SHA256(razorpay_order_id + "|" + razorpay_payment_id, key_secret)
 */
export function verifyRazorpayPaymentSignature(
  orderId: string,
  paymentId: string,
  signature: string,
  keySecretOverride?: string,
): boolean {
  const secret = (keySecretOverride || getRazorpayKeySecret()).trim();
  if (!secret || !orderId || !paymentId || !signature) {
    return false;
  }

  try {
    const expected = crypto
      .createHmac("sha256", secret)
      .update(`${orderId}|${paymentId}`)
      .digest("hex")
      .toLowerCase();
    const cleanSig = signature.trim().toLowerCase();

    if (cleanSig.length !== expected.length) {
      return false;
    }

    return crypto.timingSafeEqual(Buffer.from(cleanSig, "utf-8"), Buffer.from(expected, "utf-8"));
  } catch {
    return false;
  }
}

/**
 * Verifies the X-Razorpay-Signature header on incoming webhooks.
 */
export function verifyRazorpayWebhookSignature(
  rawBody: string,
  signature: string | null,
  webhookSecretOverride?: string,
): boolean {
  const secret = (webhookSecretOverride || getRazorpayWebhookSecret()).trim();
  if (!secret || !signature) {
    return false;
  }

  try {
    const expected = crypto
      .createHmac("sha256", secret)
      .update(rawBody)
      .digest("hex")
      .toLowerCase();
    const cleanSig = signature.trim().toLowerCase();

    if (cleanSig.length !== expected.length) {
      return false;
    }

    return crypto.timingSafeEqual(Buffer.from(cleanSig, "utf-8"), Buffer.from(expected, "utf-8"));
  } catch {
    return false;
  }
}
