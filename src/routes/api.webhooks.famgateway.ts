import { createFileRoute } from "@tanstack/react-router";
import {
  verifyFamGatewayWebhookSignature,
  getFamGatewayApiKey,
  type FamGatewayWebhookPayload,
} from "@/lib/famgateway.server";
import {
  recordPaymentConfirmation,
  recordWebhookEventIdempotent,
  updateRegistrationStatus,
} from "@/lib/db.server";

export const Route = createFileRoute("/api/webhooks/famgateway")({
  staticData: { sitemap: false },
  server: {
    handlers: {
      GET: async () => {
        return new Response(
          JSON.stringify({
            status: "active",
            service: "HackX FamGateway Webhook Receiver",
            version: "2.0",
            timestamp: new Date().toISOString(),
          }),
          {
            headers: {
              "Content-Type": "application/json",
            },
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
          request.headers.get("x-famgateway-signature") ||
          request.headers.get("X-FamGateway-Signature");
        const headerApiKey =
          request.headers.get("x-api-key") ||
          request.headers.get("X-Api-Key") ||
          request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");

        const merchantApiKey = getFamGatewayApiKey();

        // Parse payload (supports JSON and form-urlencoded)
        let payload: FamGatewayWebhookPayload = { status: "" };
        try {
          payload = JSON.parse(rawBody);
        } catch {
          try {
            const urlParams = new URLSearchParams(rawBody);
            const obj: Record<string, unknown> = {};
            urlParams.forEach((v, k) => {
              obj[k] = v;
            });
            payload = obj as unknown as FamGatewayWebhookPayload;
          } catch {
            return new Response(JSON.stringify({ error: "Invalid payload format" }), {
              status: 400,
              headers: { "Content-Type": "application/json" },
            });
          }
        }

        // Authentication:
        // 1. Valid HMAC-SHA256 signature
        // 2. Direct matching X-Api-Key header
        // 3. Payload api_key matching
        const hasValidSignature = verifyFamGatewayWebhookSignature(rawBody, signature);
        const hasValidHeaderKey = !!(headerApiKey && headerApiKey.trim() === merchantApiKey);
        const payloadApiKey = String(payload["api_key"] || payload["key"] || "");
        const hasValidPayloadKey = !!(payloadApiKey && payloadApiKey.trim() === merchantApiKey);

        const isAuthorized = hasValidSignature || hasValidHeaderKey || hasValidPayloadKey;

        if (!isAuthorized) {
          console.warn(
            "[FamGateway Webhook] Rejected incoming webhook: Invalid signature or API key credentials.",
            {
              hasSignature: !!signature,
              hasHeaderKey: !!headerApiKey,
              hasPayloadKey: !!payloadApiKey,
            },
          );
          return new Response(
            JSON.stringify({
              error: "Unauthorized webhook payload",
              help: "Ensure payload is signed with X-FamGateway-Signature or includes X-Api-Key",
            }),
            {
              status: 401,
              headers: { "Content-Type": "application/json" },
            },
          );
        }

        // Extract order identifier
        const orderId = String(
          payload.order_id ||
            payload.orderId ||
            payload.data?.order_id ||
            payload.data?.orderId ||
            payload["id"] ||
            "",
        ).trim();

        // Extract status
        const rawStatus = String(
          payload.status || payload.event || payload.data?.status || "",
        ).toLowerCase();

        // Extract UTR / Transaction ID (only when actually provided by gateway)
        const utr = String(
          payload.utr ||
            payload.transaction_id ||
            payload.data?.utr ||
            payload.data?.transaction_id ||
            "",
        ).trim();

        const amount = Number(payload.amount || payload.data?.amount || 0);

        if (!orderId) {
          return new Response(JSON.stringify({ error: "Missing order_id in webhook payload" }), {
            status: 400,
            headers: { "Content-Type": "application/json" },
          });
        }

        console.info(
          `[FamGateway Webhook] Processing verified notification: order=${orderId}, status=${rawStatus}, utr=${utr}`,
        );

        const isSuccessful =
          rawStatus === "success" ||
          rawStatus === "paid" ||
          rawStatus === "confirmed" ||
          rawStatus === "order.completed" ||
          rawStatus === "payment.success";

        if (isSuccessful) {
          const eventId = (
            request.headers.get("x-famgateway-event-id") ||
            `fam:${orderId}:${utr || rawStatus}`
          ).trim();
          try {
            const isFirstDelivery = await recordWebhookEventIdempotent({
              eventId,
              gateway: "famgateway",
              eventType: rawStatus,
              orderId,
            });
            if (!isFirstDelivery) {
              return new Response(
                JSON.stringify({
                  received: true,
                  deduplicated: true,
                  order_id: orderId,
                }),
                {
                  status: 200,
                  headers: { "Content-Type": "application/json" },
                },
              );
            }

            // 1. Record in DB-backed confirmed payments ledger + local backup
            await recordPaymentConfirmation({
              orderId,
              paymentRef: utr || undefined,
              gateway: "famgateway",
              amount,
              status: "confirmed",
              eventId,
            });

            // 2. Reconcile database registrations (Postgres, Supabase service role, & local ledger)
            await updateRegistrationStatus(
              {
                famgatewayOrderId: orderId,
                ticketCode: orderId,
                transactionId: orderId,
              },
              "confirmed",
              utr || undefined,
            );
          } catch (err: unknown) {
            console.error("[FamGateway Webhook] Failed to reconcile payment:", err);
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
            order_id: orderId,
            payment_status: isSuccessful ? "confirmed" : rawStatus,
            reconciled: true,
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
