import crypto from "crypto";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  createRazorpayOrder,
  verifyRazorpayPaymentSignature,
  verifyRazorpayWebhookSignature,
  verifyRazorpayPaymentWithApi,
} from "@/lib/razorpay.server";

describe("Razorpay Integration & Signature Verification", () => {
  const origKeyId = process.env["RAZORPAY_KEY_ID"];
  const origKeySecret = process.env["RAZORPAY_KEY_SECRET"];

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    if (origKeyId === undefined) delete process.env["RAZORPAY_KEY_ID"];
    else process.env["RAZORPAY_KEY_ID"] = origKeyId;

    if (origKeySecret === undefined) delete process.env["RAZORPAY_KEY_SECRET"];
    else process.env["RAZORPAY_KEY_SECRET"] = origKeySecret;
  });

  it("verifies valid Razorpay checkout payment signature", () => {
    const secret = "test_secret_123";
    const orderId = "order_Test123";
    const paymentId = "pay_Test456";
    const sig = crypto.createHmac("sha256", secret).update(`${orderId}|${paymentId}`).digest("hex");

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

  it("verifies captured Razorpay payment amount and order_id via Payments API", async () => {
    process.env["RAZORPAY_KEY_ID"] = "rzp_test_mock";
    process.env["RAZORPAY_KEY_SECRET"] = "secret_mock";

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          id: "pay_ABC1234567",
          order_id: "order_XYZ987",
          amount: 99800,
          currency: "INR",
          status: "captured",
        }),
      }),
    );

    const okRes = await verifyRazorpayPaymentWithApi({
      orderId: "order_XYZ987",
      paymentId: "pay_ABC1234567",
      expectedAmountInr: 998,
    });
    expect(okRes.ok).toBe(true);
    expect(okRes.status).toBe("captured");

    const mismatchRes = await verifyRazorpayPaymentWithApi({
      orderId: "order_XYZ987",
      paymentId: "pay_ABC1234567",
      expectedAmountInr: 1996,
    });
    expect(mismatchRes.ok).toBe(false);
    expect(mismatchRes.error).toContain("does not match");
  });

  it("auto-captures authorized Razorpay payments during API verification", async () => {
    process.env["RAZORPAY_KEY_ID"] = "rzp_test_mock";
    process.env["RAZORPAY_KEY_SECRET"] = "secret_mock";

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          id: "pay_AUTH123",
          order_id: "order_AUTH123",
          amount: 49900,
          currency: "INR",
          status: "authorized",
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          id: "pay_AUTH123",
          status: "captured",
        }),
      });
    vi.stubGlobal("fetch", fetchMock);

    const res = await verifyRazorpayPaymentWithApi({
      orderId: "order_AUTH123",
      paymentId: "pay_AUTH123",
      expectedAmountInr: 499,
    });
    expect(res.ok).toBe(true);
    expect(res.status).toBe("captured");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
