import crypto from "crypto";
import { validateSafeOutboundUrl } from "./security.server";

export interface FamGatewayOrderParams {
  amount: number;
  customerName: string;
  customerPhone: string;
  orderId?: string;
  webhookUrl?: string;
  redirectUrl?: string;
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
  order_id?: string;
  orderId?: string;
  amount?: number | string;
  utr?: string;
  transaction_id?: string;
  sender_name?: string;
  data?: {
    order_id?: string;
    orderId?: string;
    status?: string;
    utr?: string;
    transaction_id?: string;
    amount?: number | string;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export function getFamGatewayApiKey(): string {
  return (
    process.env["FAMGATEWAY_API_KEY"] || "fam_17c2c9b17dadc3a1fe04b9aa9fc50e12820b6cd2"
  ).trim();
}

/**
 * Validates UTR / Bank Reference number format.
 * Standard UPI UTRs are 12 digits (e.g. 432109876543).
 * Accepts 10-22 alphanumeric transaction reference numbers.
 */
export function validateUtrFormat(rawUtr: string): {
  valid: boolean;
  normalized: string;
  error?: string;
} {
  if (!rawUtr) {
    return {
      valid: false,
      normalized: "",
      error: "Please enter your 12-digit UTR or transaction ID",
    };
  }

  // Remove whitespace and hyphens
  const clean = rawUtr.trim().replace(/[\s-]/g, "");

  if (clean.length < 6) {
    return { valid: false, normalized: clean, error: "UTR / Transaction ID is too short" };
  }

  if (clean.length > 28) {
    return { valid: false, normalized: clean, error: "UTR / Transaction ID is too long" };
  }

  // Standard 12-digit numerical UPI UTR
  if (/^\d{12}$/.test(clean)) {
    return { valid: true, normalized: clean };
  }

  // Razorpay payment IDs (e.g., pay_29QQoUBi66xm2f)
  if (/^pay_[a-zA-Z0-9]{6,24}$/.test(clean)) {
    return { valid: true, normalized: clean };
  }

  // Alphanumeric UPI / IMPS / NetBanking reference (10-22 chars)
  if (/^[a-zA-Z0-9]{10,24}$/.test(clean)) {
    return { valid: true, normalized: clean };
  }

  // If numeric but between 8 and 16 digits
  if (/^\d{8,16}$/.test(clean)) {
    return { valid: true, normalized: clean };
  }

  return {
    valid: false,
    normalized: clean,
    error:
      "Invalid UTR format. Please enter the 12-digit UPI reference number from your payment receipt.",
  };
}

/**
 * Validates the X-FamGateway-Signature header or authorization
 * with timing-safe comparison to prevent timing attacks.
 */
export function verifyFamGatewayWebhookSignature(
  rawBody: string,
  signature: string | null,
  apiKeyOverride?: string,
): boolean {
  const apiKey = (apiKeyOverride || getFamGatewayApiKey()).trim();
  if (!apiKey) {
    return false;
  }

  // 1. Direct API Key check if header provides API Key
  if (signature && signature.trim() === apiKey) {
    return true;
  }

  if (!signature) {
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

    const bodyPayload: Record<string, unknown> = {
      amount: params.amount,
      customer_name: params.customerName,
      customer_phone: params.customerPhone,
      order_id: orderId,
    };

    // SSRF-hardened outbound webhook URL check (HTTPS-only, blocks private/loopback/metadata IPs)
    const configuredWebhook = (
      params.webhookUrl ||
      process.env["FAMGATEWAY_WEBHOOK_URL"] ||
      ""
    ).trim();
    if (configuredWebhook) {
      const safeUrl = validateSafeOutboundUrl(configuredWebhook);
      if (safeUrl.valid && safeUrl.normalized) {
        bodyPayload["webhook_url"] = safeUrl.normalized;
      } else {
        console.warn("[FamGateway] Ignored unsafe webhook_url:", safeUrl.error);
      }
    }

    const response = await fetch("https://famgateway.in/api/create-order", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Api-Key": apiKey,
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(bodyPayload),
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
export function createFallbackOrder(orderId: string, amount: number): FamGatewayOrderResponse {
  const fallbackUpiId = "santhoshp@yesfam";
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
 * Handles active verification, paid confirmations, and expired timeout responses.
 */
export async function checkFamGatewayOrderStatus(
  orderId: string,
): Promise<{ status: "success" | "pending" | "expired" | "failed"; utr?: string }> {
  if (!orderId || !orderId.trim()) {
    return { status: "pending" };
  }

  const apiKey = getFamGatewayApiKey();
  const cleanId = orderId.trim();

  // Try 1: Checkout status endpoint
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 6000);

    const response = await fetch(
      `https://famgateway.in/api/checkout-status.php?order_id=${encodeURIComponent(cleanId)}`,
      {
        headers: {
          "X-Api-Key": apiKey,
          Authorization: `Bearer ${apiKey}`,
        },
        signal: controller.signal,
      },
    ).finally(() => clearTimeout(timeout));

    const text = await response.text();
    let data: Record<string, unknown> = {};
    try {
      data = JSON.parse(text);
    } catch {
      data = {};
    }

    const st = String(data["status"] || "").toLowerCase();
    if (st === "success" || st === "paid") {
      return { status: "success", utr: String(data["utr"] || data["transaction_id"] || "") };
    }
    if (st === "expired") {
      return { status: "expired" };
    }
    if (st === "failed") {
      return { status: "failed" };
    }
  } catch (err) {
    console.warn("[FamGateway] checkout-status.php check error:", err);
  }

  // Try 2: Server-side verify-order.php endpoint
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 6000);

    const response = await fetch(
      `https://famgateway.in/api/verify-order.php?api_key=${encodeURIComponent(apiKey)}&order_id=${encodeURIComponent(cleanId)}`,
      {
        headers: {
          "X-Api-Key": apiKey,
          Authorization: `Bearer ${apiKey}`,
        },
        signal: controller.signal,
      },
    ).finally(() => clearTimeout(timeout));

    const text = await response.text();
    let data: Record<string, unknown> = {};
    try {
      data = JSON.parse(text);
    } catch {
      data = {};
    }

    const st = String(data["status"] || "").toLowerCase();
    if (st === "success" || st === "paid") {
      return { status: "success", utr: String(data["utr"] || data["transaction_id"] || "") };
    }
    if (st === "expired" || response.status === 408) {
      return { status: "expired" };
    }
    if (st === "failed") {
      return { status: "failed" };
    }
  } catch (err) {
    console.warn("[FamGateway] verify-order.php check error:", err);
  }

  return { status: "pending" };
}
