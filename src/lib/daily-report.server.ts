import { fetchRegistrationsInWindow, type DbRegistration } from "./db.server";
import { getEmailTransporter } from "./email.server";
import { escapeCsvCell, escapeHtml, sanitizeErrorMessage } from "./security.server";

export const DEFAULT_REPORT_RECIPIENT = "clubhackx@gmail.com";
const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;

export interface DailyReportPayload {
  generatedAt: string;
  windowHours: number;
  recipient: string;
  totalRegistrations: number;
  confirmedCount: number;
  pendingCount: number;
  rejectedCount: number;
  confirmedRevenueInr: number;
  gatewayBreakdown: {
    famgateway: { count: number; confirmedCount: number; revenueInr: number };
    razorpay: { count: number; confirmedCount: number; revenueInr: number };
    manual: { count: number; confirmedCount: number; revenueInr: number };
  };
  registrations: DbRegistration[];
  csvFilename: string;
  csvContent: string;
  textBody: string;
  htmlBody: string;
}

function formatIstTimestamp(iso: string): string {
  try {
    return new Date(iso).toLocaleString("en-IN", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
      month: "short",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    });
  } catch {
    return iso;
  }
}

export function buildDailyReportFromRegistrations(
  registrations: DbRegistration[],
  windowHours = 24,
  recipient = process.env["REPORT_EMAIL_TO"] || DEFAULT_REPORT_RECIPIENT,
): DailyReportPayload {
  const generatedAt = new Date().toISOString();
  const dateTag = generatedAt.slice(0, 10);

  const gatewayBreakdown = {
    famgateway: { count: 0, confirmedCount: 0, revenueInr: 0 },
    razorpay: { count: 0, confirmedCount: 0, revenueInr: 0 },
    manual: { count: 0, confirmedCount: 0, revenueInr: 0 },
  };

  let confirmedCount = 0;
  let pendingCount = 0;
  let rejectedCount = 0;
  let confirmedRevenueInr = 0;

  for (const r of registrations) {
    const gw =
      r.payment_gateway || (r.transaction_id?.startsWith("pay_") ? "razorpay" : "famgateway");
    const amt = Number(r.amount || 0);
    gatewayBreakdown[gw].count += 1;

    if (r.payment_status === "confirmed") {
      confirmedCount += 1;
      confirmedRevenueInr += amt;
      gatewayBreakdown[gw].confirmedCount += 1;
      gatewayBreakdown[gw].revenueInr += amt;
    } else if (r.payment_status === "pending_verification") {
      pendingCount += 1;
    } else if (r.payment_status === "rejected") {
      rejectedCount += 1;
    }
  }

  // CSV Export (formula-injection safe)
  const csvHeaders = [
    "Registered At (IST)",
    "Registered At (ISO)",
    "Ticket Code",
    "Lead Name",
    "Email",
    "Phone",
    "College",
    "Team Size",
    "Team Members",
    "Track",
    "Amount (INR)",
    "Payment Gateway",
    "Transaction / UTR ID",
    "Gateway Order ID",
    "Payment Status",
    "OCR Status",
  ];
  const csvRows = registrations.map((r) =>
    [
      formatIstTimestamp(r.created_at),
      r.created_at,
      r.ticket_code,
      r.name,
      r.email,
      r.phone,
      r.college,
      r.team_size,
      r.team_members,
      r.track || "General",
      r.amount,
      r.payment_gateway || "famgateway",
      r.transaction_id,
      r.famgateway_order_id || "",
      r.payment_status,
      r.ocr_status || "unverified",
    ]
      .map(escapeCsvCell)
      .join(","),
  );
  const csvContent = [csvHeaders.map(escapeCsvCell).join(","), ...csvRows].join("\n");

  const textLines = [
    `HackX Club — ${windowHours}h Registration & Payment Report`,
    `Generated: ${formatIstTimestamp(generatedAt)} (${generatedAt})`,
    `--------------------------------------------------`,
    `Total Registrations (${windowHours}h): ${registrations.length}`,
    `Confirmed: ${confirmedCount} | Pending: ${pendingCount} | Rejected: ${rejectedCount}`,
    `Confirmed Revenue: ₹${confirmedRevenueInr}`,
    `FamGateway: ${gatewayBreakdown.famgateway.count} orders (${gatewayBreakdown.famgateway.confirmedCount} confirmed, ₹${gatewayBreakdown.famgateway.revenueInr})`,
    `Razorpay: ${gatewayBreakdown.razorpay.count} orders (${gatewayBreakdown.razorpay.confirmedCount} confirmed, ₹${gatewayBreakdown.razorpay.revenueInr})`,
    `--------------------------------------------------`,
    ...(registrations.length === 0
      ? ["No new registrations in this 24-hour window."]
      : registrations.map(
          (r, i) =>
            `${i + 1}. [${formatIstTimestamp(r.created_at)}] ${r.ticket_code} | ${r.name} (${r.email}, ${r.phone}) | ${r.college} | Team: ${r.team_size} | ₹${r.amount} via ${r.payment_gateway || "famgateway"} | Ref: ${r.transaction_id} | Status: ${r.payment_status} | OCR: ${r.ocr_status || "unverified"}`,
        )),
  ];
  const textBody = textLines.join("\n");

  const tableRowsHtml =
    registrations.length === 0
      ? `<tr><td colspan="7" style="padding:16px;text-align:center;color:#94a3b8;">No new registrations in the last ${windowHours} hours.</td></tr>`
      : registrations
          .map(
            (r) => `
          <tr style="border-bottom:1px solid #232533;">
            <td style="padding:8px 10px;font-size:12px;color:#cbd5e1;white-space:nowrap;">${escapeHtml(formatIstTimestamp(r.created_at))}</td>
            <td style="padding:8px 10px;font-family:monospace;font-size:12px;color:#60a5fa;">${escapeHtml(r.ticket_code || "-")}</td>
            <td style="padding:8px 10px;font-size:12px;color:#f8fafc;"><strong>${escapeHtml(r.name)}</strong><br/><span style="color:#94a3b8;">${escapeHtml(r.email)} · ${escapeHtml(r.phone)}</span><br/><span style="color:#94a3b8;">${escapeHtml(r.college)} (Team ${r.team_size})</span></td>
            <td style="padding:8px 10px;font-size:12px;color:#f8fafc;">${escapeHtml(r.track || "General")}</td>
            <td style="padding:8px 10px;font-size:12px;color:#34d399;font-weight:700;">₹${r.amount}</td>
            <td style="padding:8px 10px;font-size:12px;color:#e2e8f0;text-transform:uppercase;">${escapeHtml(r.payment_gateway || "famgateway")}<br/><span style="font-family:monospace;font-size:11px;color:#94a3b8;">${escapeHtml(r.transaction_id || "-")}</span></td>
            <td style="padding:8px 10px;font-size:12px;color:#f8fafc;">${escapeHtml(r.payment_status)}<br/><span style="font-size:11px;color:#94a3b8;">OCR: ${escapeHtml(r.ocr_status || "unverified")}</span></td>
          </tr>`,
          )
          .join("");

  const htmlBody = `
<!DOCTYPE html>
<html>
  <body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#0b0c10;color:#f8fafc;padding:24px;margin:0;">
    <div style="max-width:900px;margin:0 auto;background:#13141c;border:1px solid #232533;border-radius:12px;padding:28px;">
      <h2 style="margin:0 0 6px 0;color:#ffffff;">HackX ${windowHours}-Hour Registration Report</h2>
      <p style="margin:0 0 20px 0;font-size:13px;color:#94a3b8;">Generated ${escapeHtml(formatIstTimestamp(generatedAt))} IST · CSV attached</p>

      <table style="width:100%;border-collapse:collapse;margin-bottom:20px;">
        <tr>
          <td style="background:#1a1c26;padding:12px;border-radius:8px;border:1px solid #232533;">
            <div style="font-size:11px;color:#94a3b8;text-transform:uppercase;">Registrations (${windowHours}h)</div>
            <div style="font-size:22px;font-weight:700;margin-top:4px;">${registrations.length}</div>
          </td>
          <td style="width:10px;"></td>
          <td style="background:#1a1c26;padding:12px;border-radius:8px;border:1px solid #232533;">
            <div style="font-size:11px;color:#34d399;text-transform:uppercase;">Confirmed Revenue</div>
            <div style="font-size:22px;font-weight:700;color:#34d399;margin-top:4px;">₹${confirmedRevenueInr}</div>
          </td>
          <td style="width:10px;"></td>
          <td style="background:#1a1c26;padding:12px;border-radius:8px;border:1px solid #232533;">
            <div style="font-size:11px;color:#94a3b8;text-transform:uppercase;">FamGateway</div>
            <div style="font-size:16px;font-weight:700;margin-top:4px;">${gatewayBreakdown.famgateway.count} · ₹${gatewayBreakdown.famgateway.revenueInr}</div>
          </td>
          <td style="width:10px;"></td>
          <td style="background:#1a1c26;padding:12px;border-radius:8px;border:1px solid #232533;">
            <div style="font-size:11px;color:#60a5fa;text-transform:uppercase;">Razorpay</div>
            <div style="font-size:16px;font-weight:700;color:#60a5fa;margin-top:4px;">${gatewayBreakdown.razorpay.count} · ₹${gatewayBreakdown.razorpay.revenueInr}</div>
          </td>
        </tr>
      </table>

      <div style="overflow-x:auto;border:1px solid #232533;border-radius:8px;">
        <table style="width:100%;border-collapse:collapse;text-align:left;">
          <thead>
            <tr style="background:#1a1c26;border-bottom:1px solid #232533;font-size:11px;color:#94a3b8;text-transform:uppercase;">
              <th style="padding:10px;">Time (IST)</th>
              <th style="padding:10px;">Ticket</th>
              <th style="padding:10px;">Participant</th>
              <th style="padding:10px;">Track</th>
              <th style="padding:10px;">Amount</th>
              <th style="padding:10px;">Gateway &amp; Ref</th>
              <th style="padding:10px;">Status &amp; OCR</th>
            </tr>
          </thead>
          <tbody>
            ${tableRowsHtml}
          </tbody>
        </table>
      </div>
    </div>
  </body>
</html>`;

  return {
    generatedAt,
    windowHours,
    recipient,
    totalRegistrations: registrations.length,
    confirmedCount,
    pendingCount,
    rejectedCount,
    confirmedRevenueInr,
    gatewayBreakdown,
    registrations,
    csvFilename: `hackx_daily_report_${dateTag}.csv`,
    csvContent,
    textBody,
    htmlBody,
  };
}

export async function generateDailyRegistrationReport(
  windowHours = 24,
): Promise<DailyReportPayload> {
  const registrations = await fetchRegistrationsInWindow(windowHours);
  const recipient = (process.env["REPORT_EMAIL_TO"] || DEFAULT_REPORT_RECIPIENT).trim();
  return buildDailyReportFromRegistrations(registrations, windowHours, recipient);
}

export async function sendDailyRegistrationReportEmail(windowHours = 24): Promise<{
  ok: boolean;
  recipient: string;
  totalRegistrations: number;
  confirmedRevenueInr: number;
  messageId?: string;
  error?: string;
}> {
  const report = await generateDailyRegistrationReport(windowHours);
  const transporter = getEmailTransporter();
  if (!transporter) {
    return {
      ok: false,
      recipient: report.recipient,
      totalRegistrations: report.totalRegistrations,
      confirmedRevenueInr: report.confirmedRevenueInr,
      error: "SMTP is not configured.",
    };
  }

  const fromAddress = process.env["EMAIL_FROM"] || "HackX Club <clubhackx@gmail.com>";

  try {
    const info = await transporter.sendMail({
      from: fromAddress,
      to: report.recipient,
      subject: `[HackX ${windowHours}h Report] ${report.totalRegistrations} Registration(s) · ₹${report.confirmedRevenueInr} Confirmed`,
      text: report.textBody,
      html: report.htmlBody,
      attachments: [
        {
          filename: report.csvFilename,
          content: report.csvContent,
          contentType: "text/csv; charset=utf-8",
        },
      ],
    });

    return {
      ok: true,
      recipient: report.recipient,
      totalRegistrations: report.totalRegistrations,
      confirmedRevenueInr: report.confirmedRevenueInr,
      messageId: info.messageId,
    };
  } catch (err: unknown) {
    return {
      ok: false,
      recipient: report.recipient,
      totalRegistrations: report.totalRegistrations,
      confirmedRevenueInr: report.confirmedRevenueInr,
      error: sanitizeErrorMessage(err, "Failed to send daily report email."),
    };
  }
}

let schedulerTimer: ReturnType<typeof setInterval> | null = null;

/**
 * Starts the 24-hour recurring daily email report job on long-running Node servers.
 * Automatically skipped in Vitest and Vercel serverless environments.
 */
export function startDailyReportScheduler() {
  if (schedulerTimer) return;
  if (
    process.env["NODE_ENV"] === "test" ||
    process.env["VITEST"] ||
    process.env["VERCEL"] ||
    process.env["NOW_REGION"] ||
    process.env["DISABLE_DAILY_REPORT_SCHEDULER"] === "true"
  ) {
    return;
  }

  schedulerTimer = setInterval(() => {
    void sendDailyRegistrationReportEmail(24).then((res) => {
      if (res.ok) {
        console.info(
          `[Daily Report] Sent 24h report to ${res.recipient} (${res.totalRegistrations} registrations, ₹${res.confirmedRevenueInr}).`,
        );
      } else {
        console.warn("[Daily Report] Scheduled email failed:", res.error);
      }
    });
  }, TWENTY_FOUR_HOURS_MS);

  schedulerTimer.unref?.();
}

export function stopDailyReportScheduler() {
  if (schedulerTimer) {
    clearInterval(schedulerTimer);
    schedulerTimer = null;
  }
}
