import { createFileRoute } from "@tanstack/react-router";
import {
  verifyFamGatewayWebhookSignature,
  type FamGatewayWebhookPayload,
} from "@/lib/famgateway.server";

export const Route = createFileRoute("/api/webhooks/famgateway")({
  staticData: { sitemap: false },
  server: {
    handlers: {
      GET: async () => {
        return new Response(
          JSON.stringify({
            status: "active",
            service: "HackX FamGateway Webhook Receiver",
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

        // Verify HMAC-SHA256 signature
        const isValid = verifyFamGatewayWebhookSignature(rawBody, signature);
        if (!isValid) {
          console.warn(
            "[FamGateway Webhook] Rejected incoming webhook: Invalid or missing X-FamGateway-Signature",
          );
          return new Response(
            JSON.stringify({
              error: "Invalid webhook signature",
              help: "Ensure payload is signed with your merchant FAMGATEWAY_API_KEY",
            }),
            {
              status: 401,
              headers: { "Content-Type": "application/json" },
            },
          );
        }

        let payload: FamGatewayWebhookPayload;
        try {
          payload = JSON.parse(rawBody);
        } catch {
          return new Response(JSON.stringify({ error: "Invalid JSON format" }), {
            status: 400,
            headers: { "Content-Type": "application/json" },
          });
        }

        const orderId = String(payload.order_id || "").trim();
        const status = String(payload.status || "").toLowerCase();
        const utr = String(payload.utr || orderId);

        if (!orderId) {
          return new Response(JSON.stringify({ error: "Missing order_id in webhook payload" }), {
            status: 400,
            headers: { "Content-Type": "application/json" },
          });
        }

        console.info(
          `[FamGateway Webhook] Received verified notification for order: ${orderId}, status: ${status}`,
        );

        if (status === "success" || status === "paid") {
          // Reconcile and update database
          const dbUrl = process.env["DATABASE_URL"] || process.env["LOVABLE_DB_MIGRATION_URL"];
          if (dbUrl) {
            try {
              const postgres = (await import("postgres")).default;
              const isLocal =
                dbUrl.includes("localhost") ||
                dbUrl.includes("127.0.0.1") ||
                dbUrl.includes("@postgres:");
              const sql = postgres(dbUrl, {
                max: 1,
                idle_timeout: 5,
                connect_timeout: 5,
                ssl: isLocal ? false : "require",
              });

              await sql`
                UPDATE public.registrations
                SET payment_status = 'confirmed',
                    transaction_id = COALESCE(${utr}, transaction_id)
                WHERE transaction_id = ${orderId} 
                   OR ticket_code = ${orderId};
              `;
              await sql.end();
            } catch (dbErr) {
              console.warn("[FamGateway Webhook] Direct Postgres reconciliation error:", dbErr);
            }
          }

          // Also reconcile Supabase
          try {
            const { supabase } = await import("@/integrations/supabase/client");
            await supabase
              .from("registrations")
              .update({
                payment_status: "confirmed",
                transaction_id: utr,
              })
              .or(`ticket_code.eq.${orderId},transaction_id.eq.${orderId}`);
          } catch (supaErr) {
            console.warn("[FamGateway Webhook] Supabase reconciliation error:", supaErr);
          }
        }

        return new Response(
          JSON.stringify({
            received: true,
            order_id: orderId,
            status: "processed",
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
