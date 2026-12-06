import crypto from "node:crypto";
import { createFileRoute } from "@tanstack/react-router";
import { sendDailyRegistrationReportEmail } from "@/lib/daily-report.server";
import { sanitizeErrorMessage } from "@/lib/security.server";

function isAuthorizedCronRequest(request: Request): boolean {
  const cronSecret = (process.env["CRON_SECRET"] || "").trim();
  const authHeader = request.headers.get("authorization") || "";
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  const headerSecret = (request.headers.get("x-cron-secret") || "").trim();
  const provided = token || headerSecret;

  if (!cronSecret || !provided) return false;
  if (provided.length !== cronSecret.length) return false;

  try {
    return crypto.timingSafeEqual(Buffer.from(provided, "utf-8"), Buffer.from(cronSecret, "utf-8"));
  } catch {
    return false;
  }
}

async function handleDailyReportCron(request: Request): Promise<Response> {
  if (!isAuthorizedCronRequest(request)) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    });
  }

  try {
    const result = await sendDailyRegistrationReportEmail(24);
    return new Response(JSON.stringify(result), {
      status: result.ok ? 200 : 500,
      headers: { "Content-Type": "application/json" },
    });
  } catch (err: unknown) {
    return new Response(JSON.stringify({ ok: false, error: sanitizeErrorMessage(err) }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
}

export const Route = createFileRoute("/api/cron/daily-report")({
  staticData: { sitemap: false },
  server: {
    handlers: {
      // Vercel Cron invokes GET with Authorization: Bearer $CRON_SECRET
      GET: async ({ request }) => handleDailyReportCron(request),
      POST: async ({ request }) => handleDailyReportCron(request),
    },
  },
});
