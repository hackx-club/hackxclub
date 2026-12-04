import crypto from "crypto";
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  createRazorpayOrder,
  verifyRazorpayPaymentSignature,
  verifyRazorpayWebhookSignature,
} from "@/lib/razorpay.server";

describe("Razorpay Integration & Signature Verification", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("verifies valid Razorpay checkout payment signature", () => {
    const secret = "test_secret_123";
    const orderId = "order_Test123";
    const paymentId = "pay_Test456";
    const sig = crypto
      .createHmac("sha256", secret)
      .update(`${orderId}|${paymentId}`)
      .digest("hex");

    expect(verifyRazorpayPaymentSignature(orderId, paymentId, sig, secret)).toBe(true);
    expect(verifyRazorpayPaymentSignature(orderId, paymentId, "invalid_sig", secret)).toBe(false);
  });

  it("verifies valid Razorpay webhook signature", () => {
    const secret = "webhook_secret_123";
    const body = JSON.stringify({ event: "payment.captured" });
    const sig = crypto.createHmac("sha256", secret).update(body).digest("hex");

    expect(verifyRazorpayWebhookSignature(body, sig, secret)).toBe(true);
    expect(verifyRazorpayWebhookSignature(body, "wrong_sig", secret)).toBe(false);
    expect(verifyRazorpayWebhookSignature(body, null, secret)).toBe(false);
  });

  it("creates a Razorpay order successfully when API responds 200", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          id: "order_RzpMock001",
          amount: 29900,
          currency: "INR",
        }),
      }),
    );

    const res = await createRazorpayOrder({ amount: 299, receipt: "HX-TEST1" });
    expect(res.ok).toBe(true);
    expect(res.orderId).toBe("order_RzpMock001");
    expect(res.amountInPaise).toBe(29900);
    expect(res.currency).toBe("INR");
  });

  it("returns ok: false when Razorpay API fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 401,
        json: async () => ({ error: { description: "Authentication failed" } }),
      }),
    );

    const res = await createRazorpayOrder({ amount: 299, receipt: "HX-TEST2" });
    expect(res.ok).toBe(false);
    expect(res.error).toContain("Authentication failed");
  });
});
