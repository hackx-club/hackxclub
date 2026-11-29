import crypto from "crypto";

export interface FamGatewayOrderParams {
  amount: number;
  customerName: string;
  customerPhone: string;
  orderId?: string;
}

export interface FamGatewayOrderResponse {
  ok: boolean;
  orderId: string;
  amount: number;
  payableAmount: number;
  qrUrl?: string;
  checkoutUrl?: string;
  upiIntent?: string;
  error?: string;
}

export interface FamGatewayWebhookPayload {
  event?: string;
  status: string;
  order_id: string;
  amount?: number | string;
  utr?: string;
  sender_name?: string;
  [key: string]: unknown;
}

export function getFamGatewayApiKey(): string {
  return (
    process.env["FAMGATEWAY_API_KEY"] || "fam_17c2c9b17dadc3a1fe04b9aa9fc50e12820b6cd2"
  ).trim();
}

/**
 * Validates the X-FamGateway-Signature header using HMAC-SHA256
 * with timing-safe comparison to prevent timing attacks.
 */
export function verifyFamGatewayWebhookSignature(
  rawBody: string,
  signature: string | null,
  apiKeyOverride?: string,
): boolean {
  if (!signature) {
    return false;
  }

  const apiKey = (apiKeyOverride || getFamGatewayApiKey()).trim();
  if (!apiKey) {
    return false;
  }

  try {
    const expectedSignature = crypto.createHmac("sha256", apiKey).update(rawBody).digest("hex");

    const cleanSignature = signature
      .trim()
      .replace(/^sha256=/i, "")
      .toLowerCase();
    const cleanExpected = expectedSignature.toLowerCase();

    // Constant-time comparison
    if (cleanSignature.length !== cleanExpected.length) {
      return false;
    }

    return crypto.timingSafeEqual(
      Buffer.from(cleanSignature, "utf-8"),
      Buffer.from(cleanExpected, "utf-8"),
    );
  } catch (err) {
    console.warn("[FamGateway] Webhook signature verification error:", err);
    return false;
  }
}

/**
 * Creates a dynamic payment order with FamGateway.
 */
export async function createFamGatewayOrder(
  params: FamGatewayOrderParams,
): Promise<FamGatewayOrderResponse> {
  const apiKey = getFamGatewayApiKey();
  const orderId =
    params.orderId ||
    `fam_${Date.now().toString(36)}_${Math.random().toString(36).substring(2, 6)}`;

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);

    const response = await fetch("https://famgateway.in/api/create-order", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Api-Key": apiKey,
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        amount: params.amount,
        customer_name: params.customerName,
        customer_phone: params.customerPhone,
        order_id: orderId,
      }),
      signal: controller.signal,
    }).finally(() => clearTimeout(timeout));

    if (!response.ok) {
      const errText = await response.text().catch(() => "");
      console.warn(`[FamGateway] API responded with ${response.status}: ${errText}`);
      return createFallbackOrder(orderId, params.amount);
    }

    const json = await response.json();
    if (json.status === "success" && json.data) {
      return {
        ok: true,
        orderId: json.data.order_id || orderId,
        amount: Number(json.data.amount) || params.amount,
        payableAmount: Number(json.data.payable_amount) || params.amount,
        qrUrl: json.data.qr_url,
        checkoutUrl: json.data.checkout_url,
        upiIntent: json.data.upi_intent,
      };
    }

    // Return fallback if gateway returned an unsuccessful status
    console.warn("[FamGateway] API response unsuccessful:", json);
    return createFallbackOrder(orderId, params.amount);
  } catch (err: unknown) {
    console.warn(
      "[FamGateway] Failed to connect to gateway, using fallback UPI:",
      err instanceof Error ? err.message : err,
    );
    return createFallbackOrder(orderId, params.amount);
  }
}

/**
 * Generates dynamic fallback UPI intent and QR parameters when FamGateway API
 * is offline or under network timeout, keeping checkout seamless.
 */
function createFallbackOrder(orderId: string, amount: number): FamGatewayOrderResponse {
  const fallbackUpiId = "clubhackx@gmail.com";
  const upiIntent = `upi://pay?pa=${encodeURIComponent(fallbackUpiId)}&pn=HackX%20Club&am=${amount.toFixed(2)}&cu=INR&tn=HackX%20${orderId}`;
  const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=250x250&data=${encodeURIComponent(upiIntent)}`;

  return {
    ok: true,
    orderId,
    amount,
    payableAmount: amount,
    qrUrl,
    checkoutUrl: undefined,
    upiIntent,
  };
}

/**
 * Polls the current status of an order from FamGateway.
 */
export async function checkFamGatewayOrderStatus(
  orderId: string,
): Promise<{ status: "success" | "pending" | "failed"; utr?: string }> {
  const apiKey = getFamGatewayApiKey();

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);

    const response = await fetch(
      `https://famgateway.in/api/checkout-status.php?order_id=${encodeURIComponent(orderId)}`,
      {
        headers: {
          "X-Api-Key": apiKey,
        },
        signal: controller.signal,
      },
    ).finally(() => clearTimeout(timeout));

    if (!response.ok) {
      return { status: "pending" };
    }

    const data = await response.json();
    if (data.status === "success" || data.status === "paid") {
      return { status: "success", utr: data.utr || data.transaction_id };
    }
    if (data.status === "expired" || data.status === "failed") {
      return { status: "failed" };
    }

    return { status: "pending" };
  } catch {
    return { status: "pending" };
  }
}
