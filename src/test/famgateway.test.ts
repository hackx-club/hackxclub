import { describe, expect, it, vi } from "vitest";
import crypto from "crypto";
import {
  verifyFamGatewayWebhookSignature,
  createFamGatewayOrder,
  validateUtrFormat,
} from "@/lib/famgateway.server";

describe("FamGateway Integration & Webhook Security", () => {
  const testKey = "fam_test_key_1234567890abcdef";
  const rawBody = JSON.stringify({
    event: "payment.success",
    status: "success",
    order_id: "fam_test_order_123",
    amount: 499.0,
    utr: "423891048291",
  });

  it("verifies valid HMAC-SHA256 signature correctly", () => {
    const validSignature = crypto.createHmac("sha256", testKey).update(rawBody).digest("hex");

    const result = verifyFamGatewayWebhookSignature(rawBody, validSignature, testKey);
    expect(result).toBe(true);
  });

  it("verifies valid HMAC-SHA256 signature with sha256= prefix", () => {
    const validSignature =
      "sha256=" + crypto.createHmac("sha256", testKey).update(rawBody).digest("hex");

    const result = verifyFamGatewayWebhookSignature(rawBody, validSignature, testKey);
    expect(result).toBe(true);
  });

  it("rejects an invalid signature (tampered payload)", () => {
    const validSignature = crypto.createHmac("sha256", testKey).update(rawBody).digest("hex");

    const tamperedBody = JSON.stringify({
      event: "payment.success",
      status: "success",
      order_id: "fam_tampered_order",
      amount: 499.0,
    });

    const result = verifyFamGatewayWebhookSignature(tamperedBody, validSignature, testKey);
    expect(result).toBe(false);
  });

  it("rejects missing signature or empty key", () => {
    expect(verifyFamGatewayWebhookSignature(rawBody, null, testKey)).toBe(false);
    expect(verifyFamGatewayWebhookSignature(rawBody, "", testKey)).toBe(false);
    expect(verifyFamGatewayWebhookSignature(rawBody, "some_signature", "")).toBe(false);
  });

  it("rejects different length signature safely", () => {
    expect(verifyFamGatewayWebhookSignature(rawBody, "short_sig", testKey)).toBe(false);
  });

  it("validates 12-digit UTR and Razorpay pay_ IDs correctly", () => {
    expect(validateUtrFormat("432109876543").valid).toBe(true);
    expect(validateUtrFormat("pay_29QQoUBi66xm2f").valid).toBe(true);
    expect(validateUtrFormat(" 432109876543 ").normalized).toBe("432109876543");
    expect(validateUtrFormat("4321-0987-6543").normalized).toBe("432109876543");
    expect(validateUtrFormat("123").valid).toBe(false);
    expect(validateUtrFormat("").valid).toBe(false);
  });

  it("creates order response with valid parameters via API", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        status: "success",
        data: {
          order_id: "fam_test_123",
          amount: "998.00",
          payable_amount: "998.00",
          qr_url: "https://famgateway.in/qr/test.png",
          upi_intent: "upi://pay?pa=test@fam&am=998.00",
        },
      }),
    } as unknown as Response);

    const order = await createFamGatewayOrder({
      amount: 998,
      customerName: "Asha Test",
      customerPhone: "9876543210",
      orderId: "HX-TEST-998",
    });

    expect(order.ok).toBe(true);
    expect(order.amount).toBe(998);
    expect(order.qrUrl).toBe("https://famgateway.in/qr/test.png");
    expect(order.upiIntent).toContain("998");

    globalThis.fetch = originalFetch;
  });

  it("gracefully returns fallback order when gateway is unreachable", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn().mockRejectedValue(new Error("Network offline"));

    const fallback = await createFamGatewayOrder({
      amount: 499,
      customerName: "Solo Builder",
      customerPhone: "9876543210",
      orderId: "HX-OFFLINE-499",
    });

    expect(fallback.ok).toBe(true);
    expect(fallback.amount).toBe(499);
    expect(fallback.qrUrl).toBeDefined();
    expect(decodeURIComponent(fallback.upiIntent || "")).toMatch(
      /santhoshp@yesfam|clubhackx@gmail\.com/,
    );

    globalThis.fetch = originalFetch;
  });
});
