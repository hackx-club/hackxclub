import { createFileRoute } from "@tanstack/react-router";
import { verifyRazorpayWebhookSignature, type RazorpayWebhookPayload } from "@/lib/razorpay.server";
import {
  recordPaymentConfirmation,
  recordWebhookEventIdempotent,
  updateRegistrationStatus,
} from "@/lib/db.server";

export const Route = createFileRoute("/api/webhooks/razorpay")({
  staticData: { sitemap: false },
  server: {
    handlers: {
      GET: async () => {
        return new Response(
          JSON.stringify({
            status: "active",
            service: "HackX Razorpay Webhook Receiver",
            version: "1.0",
            timestamp: new Date().toISOString(),
          }),
          {
            headers: { "Content-Type": "application/json" },
          },
        );
      },
      POST: async ({ request }) => {
        let rawBody = "";
        try {
          rawBody = await request.text();
        } catch {
          return new Response(JSON.stringify({ error: "Unable to read request payload" }), {
            status: 400,
            headers: { "Content-Type": "application/json" },
          });
        }

        const signature =
          request.headers.get("x-razorpay-signature") ||
          request.headers.get("X-Razorpay-Signature");

        if (!verifyRazorpayWebhookSignature(rawBody, signature)) {
          console.warn("[Razorpay Webhook] Rejected incoming webhook: Invalid signature.");
          return new Response(JSON.stringify({ error: "Unauthorized webhook signature" }), {
            status: 401,
            headers: { "Content-Type": "application/json" },
          });
        }

        let payload: RazorpayWebhookPayload = {};
        try {
          payload = JSON.parse(rawBody) as RazorpayWebhookPayload;
        } catch {
          return new Response(JSON.stringify({ error: "Invalid JSON payload" }), {
            status: 400,
            headers: { "Content-Type": "application/json" },
          });
        }

        const event = String(payload.event || "").toLowerCase();
        const paymentEntity = payload.payload?.payment?.entity;
        const orderEntity = payload.payload?.order?.entity;

        const orderId = String(paymentEntity?.order_id || orderEntity?.id || "").trim();
        const paymentId = String(paymentEntity?.id || "").trim();
        const amountInPaise = Number(paymentEntity?.amount || orderEntity?.amount || 0);
        const amount = amountInPaise > 0 ? amountInPaise / 100 : 0;

        if (!orderId) {
          return new Response(JSON.stringify({ error: "Missing order_id in webhook payload" }), {
            status: 400,
            headers: { "Content-Type": "application/json" },
          });
        }

        const isSuccessful = event === "payment.captured" || event === "order.paid";
        const receiptCode = String(
          (orderEntity as Record<string, unknown> | undefined)?.["receipt"] ||
            (paymentEntity?.["notes"] as Record<string, unknown> | undefined)?.["ticket_code"] ||
            "",
        ).trim();

        if (isSuccessful) {
          const eventId = (
            request.headers.get("x-razorpay-event-id") ||
            `rzp:${event}:${orderId}:${paymentId}`
          ).trim();
          try {
            const isFirstDelivery = await recordWebhookEventIdempotent({
              eventId,
              gateway: "razorpay",
              eventType: event,
              orderId,
            });
            if (!isFirstDelivery) {
              return new Response(
                JSON.stringify({
                  received: true,
                  deduplicated: true,
                  event,
                  order_id: orderId,
                }),
                {
                  status: 200,
                  headers: { "Content-Type": "application/json" },
                },
              );
            }

            await recordPaymentConfirmation({
              orderId,
              paymentRef: paymentId || undefined,
              gateway: "razorpay",
              amount,
              status: "confirmed",
              eventId,
            });
            await updateRegistrationStatus(
              {
                famgatewayOrderId: orderId,
                ticketCode: receiptCode || undefined,
                transactionId: paymentId || orderId,
              },
              "confirmed",
              paymentId || undefined,
            );
          } catch (err: unknown) {
            console.error("[Razorpay Webhook] Failed to reconcile payment:", err);
            return new Response(
              JSON.stringify({ error: "Failed to persist webhook payment state" }),
              {
                status: 500,
                headers: { "Content-Type": "application/json" },
              },
            );
          }
        }

        return new Response(
          JSON.stringify({
            received: true,
            event,
            order_id: orderId,
            payment_status: isSuccessful ? "confirmed" : event,
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          },
        );
      },
    },
  },
});
