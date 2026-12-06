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

  if (!Number.isFinite(amountInPaise) || amountInPaise <= 0) {
    return {
      ok: false,
      orderId: "",
      amount: params.amount,
      amountInPaise: 0,
      currency: "INR",
      keyId,
      error: "Invalid order amount.",
    };
  }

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
    const message =
      err instanceof Error
        ? err.name === "AbortError"
          ? "Razorpay request timed out. Please try again."
          : err.message
        : "Failed to connect to Razorpay";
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

function verifyHmacSha256Hex(payload: string, signature: string | null, secret: string): boolean {
  if (!secret || !signature) {
    return false;
  }

  try {
    const expected = crypto
      .createHmac("sha256", secret)
      .update(payload)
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
  if (!orderId || !paymentId) {
    return false;
  }
  return verifyHmacSha256Hex(`${orderId}|${paymentId}`, signature, secret);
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
  return verifyHmacSha256Hex(rawBody, signature, secret);
}

export interface RazorpayPaymentApiCheck {
  ok: boolean;
  status?: string;
  amountInPaise?: number;
  currency?: string;
  orderId?: string;
  paymentId?: string;
  error?: string;
}

/**
 * Queries Razorpay Payments API to confirm the payment belongs to the expected
 * order, matches the server-computed INR amount, and is captured.
 */
export async function verifyRazorpayPaymentWithApi(params: {
  orderId: string;
  paymentId: string;
  expectedAmountInr: number;
}): Promise<RazorpayPaymentApiCheck> {
  const keyId = getRazorpayKeyId();
  const keySecret = getRazorpayKeySecret();
  const expectedPaise = Math.round(params.expectedAmountInr * 100);

  if (!keyId || !keySecret) {
    return { ok: false, error: "Razorpay credentials are not configured." };
  }
  if (
    !params.orderId ||
    !params.paymentId ||
    !Number.isFinite(expectedPaise) ||
    expectedPaise <= 0
  ) {
    return { ok: false, error: "Invalid Razorpay payment verification parameters." };
  }

  const auth = Buffer.from(`${keyId}:${keySecret}`).toString("base64");
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);

  try {
    const res = await fetch(
      `https://api.razorpay.com/v1/payments/${encodeURIComponent(params.paymentId)}`,
      {
        headers: { Authorization: `Basic ${auth}` },
        signal: controller.signal,
      },
    );

    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      const errObj = data["error"] as Record<string, unknown> | undefined;
      return {
        ok: false,
        error: String(errObj?.["description"] || `Razorpay payment lookup failed (${res.status})`),
      };
    }

    const actualOrderId = String(data["order_id"] || "");
    const actualAmount = Number(data["amount"] || 0);
    const actualCurrency = String(data["currency"] || "").toUpperCase();
    let status = String(data["status"] || "").toLowerCase();

    if (actualOrderId !== params.orderId) {
      return {
        ok: false,
        orderId: actualOrderId,
        error: "Payment order ID mismatch.",
      };
    }

    if (actualCurrency !== "INR" || actualAmount !== expectedPaise) {
      return {
        ok: false,
        amountInPaise: actualAmount,
        currency: actualCurrency,
        error: `Paid amount (₹${(actualAmount / 100).toFixed(2)}) does not match expected ₹${params.expectedAmountInr}.`,
      };
    }

    // Auto-capture if Razorpay returned an authorized-only payment
    if (status === "authorized") {
      const capRes = await fetch(
        `https://api.razorpay.com/v1/payments/${encodeURIComponent(params.paymentId)}/capture`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Basic ${auth}`,
          },
          body: JSON.stringify({ amount: expectedPaise, currency: "INR" }),
          signal: controller.signal,
        },
      );
      const capData = (await capRes.json().catch(() => ({}))) as Record<string, unknown>;
      if (capRes.ok && String(capData["status"] || "").toLowerCase() === "captured") {
        status = "captured";
      }
    }

    if (status !== "captured") {
      return {
        ok: false,
        status,
        error: `Payment is not captured (current status: ${status || "unknown"}).`,
      };
    }

    return {
      ok: true,
      status,
      amountInPaise: actualAmount,
      currency: actualCurrency,
      orderId: actualOrderId,
      paymentId: String(data["id"] || params.paymentId),
    };
  } catch (err: unknown) {
    const message =
      err instanceof Error
        ? err.name === "AbortError"
          ? "Razorpay payment lookup timed out."
          : err.message
        : "Failed to verify payment with Razorpay API.";
    return { ok: false, error: message };
  } finally {
    clearTimeout(timeout);
  }
}
