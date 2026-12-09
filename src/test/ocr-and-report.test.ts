import fs from "fs";
import path from "path";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import nodemailer from "nodemailer";

const { mockPgSql } = vi.hoisted(() => {
  const fn = vi.fn<(...args: unknown[]) => Promise<unknown[]>>(async () => []);
  return { mockPgSql: fn };
});

vi.mock("postgres", () => ({
  default: vi.fn(() => {
    const sqlFn = Object.assign((...args: unknown[]) => mockPgSql(...args), {
      begin: async (cb: (tx: unknown) => Promise<unknown>) => cb(sqlFn),
      end: vi.fn(async () => {}),
    });
    return sqlFn;
  }),
}));

vi.mock("nodemailer");

import { analyzePaymentScreenshot } from "@/lib/screenshot-ocr.server";
import {
  buildDailyReportFromRegistrations,
  sendDailyRegistrationReportEmail,
} from "@/lib/daily-report.server";
import {
  closeDatabasePool,
  getRegistrationAggregateStats,
  insertRegistrationRecord,
  type DbRegistration,
} from "@/lib/db.server";

const VALID_1X1_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

describe("Payment Screenshot OCR, Gateway Tracking & 24h Daily Report", () => {
  const dataDir = path.resolve(process.cwd(), "data");
  let origRegistrations: string | null = null;
  const origSupaKey = process.env["SUPABASE_SERVICE_ROLE_KEY"];
  const origSupaUrl = process.env["SUPABASE_URL"];

  beforeEach(async () => {
    vi.clearAllMocks();
    await closeDatabasePool();
    mockPgSql.mockRejectedValue(new Error("DB mocked offline"));
    delete process.env["DATABASE_URL"];
    delete process.env["LOVABLE_DB_MIGRATION_URL"];
    delete process.env["SUPABASE_SERVICE_ROLE_KEY"];
    delete process.env["SUPABASE_URL"];
    process.env["DISABLE_TESSERACT_OCR"] = "true";
    process.env["SMTP_USER"] = "clubhackx@gmail.com";
    process.env["SMTP_PASS"] = "mockpass1234";

    const regPath = path.join(dataDir, "registrations.json");
    origRegistrations = fs.existsSync(regPath) ? fs.readFileSync(regPath, "utf-8") : null;
    if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(regPath, "[]", "utf-8");
  });

  afterEach(async () => {
    await closeDatabasePool();
    if (origSupaKey !== undefined) process.env["SUPABASE_SERVICE_ROLE_KEY"] = origSupaKey;
    if (origSupaUrl !== undefined) process.env["SUPABASE_URL"] = origSupaUrl;
    const regPath = path.join(dataDir, "registrations.json");
    if (origRegistrations !== null) fs.writeFileSync(regPath, origRegistrations, "utf-8");
  });

  it("verifies FamGateway screenshot OCR when UTR and payment terms are detected", async () => {
    const res = await analyzePaymentScreenshot({
      dataUrl: VALID_1X1_PNG,
      expectedUtr: "432109876543",
      expectedAmount: 499,
      gateway: "famgateway",
      ocrTextOverride: "Google Pay UPI Payment Successful ₹499 UTR 432109876543 to HackX",
    });

    expect(res.fileValid).toBe(true);
    expect(res.ocrStatus).toBe("verified");
    expect(res.utrMatched).toBe(true);
    expect(res.amountMatched).toBe(true);
  });

  it("flags suspicious non-payment FamGateway screenshot as review_needed (non-strict)", async () => {
    const res = await analyzePaymentScreenshot({
      dataUrl: VALID_1X1_PNG,
      expectedUtr: "432109876543",
      expectedAmount: 499,
      gateway: "famgateway",
      ocrTextOverride: "Random selfie caption hello world",
    });

    expect(res.fileValid).toBe(true);
    expect(res.ocrStatus).toBe("review_needed");
  });

  it("rejects invalid non-image screenshot payloads strictly", async () => {
    const res = await analyzePaymentScreenshot({
      dataUrl: "data:text/plain;base64,SGVsbG8=",
      expectedUtr: "432109876543",
      expectedAmount: 499,
      gateway: "famgateway",
    });

    expect(res.fileValid).toBe(false);
    expect(res.error).toBeDefined();
  });

  it("tracks payment_gateway revenue separately for FamGateway and Razorpay", async () => {
    await insertRegistrationRecord({
      name: "Fam User",
      college: "PSG",
      phone: "9876543210",
      email: "fam@example.com",
      team_size: 1,
      track: "AI & Automation",
      event_slug: "hackx-1-0",
      ticket_code: "HX-GW0001",
      team_members: "[]",
      amount: 499,
      transaction_id: "432109876543",
      payment_gateway: "famgateway",
      payment_screenshot: VALID_1X1_PNG,
      ocr_status: "verified",
      payment_status: "confirmed",
    });

    await insertRegistrationRecord({
      name: "Rzp User",
      college: "CIT",
      phone: "9876543211",
      email: "rzp@example.com",
      team_size: 2,
      track: "Open Track",
      event_slug: "hackx-1-0",
      ticket_code: "HX-GW0002",
      team_members: '["Member 2"]',
      amount: 998,
      transaction_id: "pay_TestRzp12345",
      famgateway_order_id: "order_TestRzp12345",
      payment_gateway: "razorpay",
      payment_screenshot: VALID_1X1_PNG,
      ocr_status: "verified",
      payment_status: "confirmed",
    });

    const stats = await getRegistrationAggregateStats();
    const fam = stats.byGateway.find((g) => g.gateway === "famgateway");
    const rzp = stats.byGateway.find((g) => g.gateway === "razorpay");

    expect(fam?.confirmedCount).toBe(1);
    expect(fam?.confirmedRevenue).toBe(499);
    expect(rzp?.confirmedCount).toBe(1);
    expect(rzp?.confirmedRevenue).toBe(998);
  });

  it("builds and emails 24h daily report with gateway totals and safe CSV attachment", async () => {
    const sampleRegs: DbRegistration[] = [
      {
        id: "r1",
        name: '=HYPERLINK("evil")',
        college: "KCT",
        phone: "9876543210",
        email: "user@example.com",
        team_size: 2,
        track: "AI & Automation",
        event_slug: "hackx-1-0",
        ticket_code: "HX-REP001",
        team_members: '["Sam"]',
        amount: 998,
        transaction_id: "pay_RzpRep001",
        payment_gateway: "razorpay",
        ocr_status: "verified",
        payment_status: "confirmed",
        created_at: new Date().toISOString(),
      },
    ];

    const report = buildDailyReportFromRegistrations(sampleRegs, 24, "clubhackx@gmail.com");
    expect(report.totalRegistrations).toBe(1);
    expect(report.confirmedRevenueInr).toBe(998);
    expect(report.gatewayBreakdown.razorpay.revenueInr).toBe(998);
    expect(report.csvContent).toContain(`"'=HYPERLINK`);

    const sendMailMock = vi.fn().mockResolvedValue({ messageId: "daily-rpt-1" });
    vi.spyOn(nodemailer, "createTransport").mockReturnValue({
      sendMail: sendMailMock,
    } as unknown as ReturnType<typeof nodemailer.createTransport>);

    const emailRes = await sendDailyRegistrationReportEmail(24);
    expect(emailRes.ok).toBe(true);
    expect(emailRes.recipient).toBe("clubhackx@gmail.com");
    expect(sendMailMock).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "clubhackx@gmail.com",
        attachments: expect.arrayContaining([
          expect.objectContaining({ contentType: "text/csv; charset=utf-8" }),
        ]),
      }),
    );
  });
});
