import { describe, expect, it } from "vitest";
import crypto from "crypto";
import {
  verifyFamGatewayWebhookSignature,
  createFamGatewayOrder,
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
    const validSignature = crypto
      .createHmac("sha256", testKey)
      .update(rawBody)
      .digest("hex");

    const result = verifyFamGatewayWebhookSignature(rawBody, validSignature, testKey);
    expect(result).toBe(true);
  });

  it("rejects an invalid signature (tampered payload)", () => {
    const validSignature = crypto
      .createHmac("sha256", testKey)
      .update(rawBody)
      .digest("hex");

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

  it("creates order response with valid parameters and fallback support", async () => {
    const order = await createFamGatewayOrder({
      amount: 998,
      customerName: "Asha Test",
      customerPhone: "9876543210",
      orderId: "HX-TEST-998",
    });

    expect(order.ok).toBe(true);
    expect(order.amount).toBe(998);
    expect(order.qrUrl).toBeDefined();
    expect(order.upiIntent).toContain("998");
  });
});
