import fs from "fs";
import path from "path";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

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

import {
  checkPaymentConfirmation,
  clearSlowQueryBuffer,
  closeDatabasePool,
  fetchRegistrationsCursorPage,
  fetchRegistrationsOffsetPage,
  getRegistrationAggregateStats,
  getSlowQueryBuffer,
  insertRegistrationRecord,
  insertRegistrationsBulk,
  recordPaymentConfirmation,
  recordSlowQuery,
  recordWebhookEventIdempotent,
  timedQuery,
  updateRegistrationsStatusBulk,
} from "@/lib/db.server";
import {
  analyzeQueryExecution,
  getDatabaseHealthSummary,
  getIndexUsageStats,
  getSlowQueryReport,
  runDatabaseMaintenance,
} from "@/lib/db-lifecycle.server";

describe("DB Optimization, Idempotency & Monitoring (Local Ledger Mode)", () => {
  const dataDir = path.resolve(process.cwd(), "data");
  let origRegistrations: string | null = null;
  let origPayments: string | null = null;
  let origWebhookEvents: string | null = null;
  const origDbUrl = process.env["DATABASE_URL"];
  const origMigrationUrl = process.env["LOVABLE_DB_MIGRATION_URL"];
  const origSupaKey = process.env["SUPABASE_SERVICE_ROLE_KEY"];
  const origSupaUrl = process.env["SUPABASE_URL"];

  beforeEach(async () => {
    vi.clearAllMocks();
    await closeDatabasePool();
    clearSlowQueryBuffer();

    // Force pool and Supabase offline so tests exercise isolated local ledger cleanly
    mockPgSql.mockRejectedValue(new Error("DB mocked offline"));
    delete process.env["DATABASE_URL"];
    delete process.env["LOVABLE_DB_MIGRATION_URL"];
    delete process.env["SUPABASE_SERVICE_ROLE_KEY"];
    delete process.env["SUPABASE_URL"];

    const regPath = path.join(dataDir, "registrations.json");
    const payPath = path.join(dataDir, "confirmed_payments.json");
    const whPath = path.join(dataDir, "webhook_events.json");

    origRegistrations = fs.existsSync(regPath) ? fs.readFileSync(regPath, "utf-8") : null;
    origPayments = fs.existsSync(payPath) ? fs.readFileSync(payPath, "utf-8") : null;
    origWebhookEvents = fs.existsSync(whPath) ? fs.readFileSync(whPath, "utf-8") : null;

    if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(regPath, "[]", "utf-8");
    fs.writeFileSync(payPath, "{}", "utf-8");
    fs.writeFileSync(whPath, "{}", "utf-8");
  });

  afterEach(async () => {
    await closeDatabasePool();
    if (origDbUrl !== undefined) process.env["DATABASE_URL"] = origDbUrl;
    if (origMigrationUrl !== undefined) process.env["LOVABLE_DB_MIGRATION_URL"] = origMigrationUrl;
    if (origSupaKey !== undefined) process.env["SUPABASE_SERVICE_ROLE_KEY"] = origSupaKey;
    if (origSupaUrl !== undefined) process.env["SUPABASE_URL"] = origSupaUrl;

    const regPath = path.join(dataDir, "registrations.json");
    const payPath = path.join(dataDir, "confirmed_payments.json");
    const whPath = path.join(dataDir, "webhook_events.json");

    if (origRegistrations !== null) fs.writeFileSync(regPath, origRegistrations, "utf-8");
    if (origPayments !== null) fs.writeFileSync(payPath, origPayments, "utf-8");
    if (origWebhookEvents !== null) fs.writeFileSync(whPath, origWebhookEvents, "utf-8");
  });

  it("enforces amount check in checkPaymentConfirmation", async () => {
    await recordPaymentConfirmation({
      orderId: "order_PARTIAL_1",
      paymentRef: "pay_PARTIAL_1",
      gateway: "razorpay",
      amount: 499,
      status: "confirmed",
    });

    const okCheck = await checkPaymentConfirmation({
      orderId: "order_PARTIAL_1",
      expectedAmount: 499,
    });
    expect(okCheck.confirmed).toBe(true);

    const underpaidCheck = await checkPaymentConfirmation({
      orderId: "order_PARTIAL_1",
      expectedAmount: 1996,
    });
    expect(underpaidCheck.confirmed).toBe(false);
    expect(underpaidCheck.confirmedAmount).toBe(499);
  });

  it("deduplicates webhook events idempotently", async () => {
    const first = await recordWebhookEventIdempotent({
      eventId: "evt_unique_001",
      gateway: "razorpay",
      eventType: "payment.captured",
      orderId: "order_1",
    });
    const second = await recordWebhookEventIdempotent({
      eventId: "evt_unique_001",
      gateway: "razorpay",
      eventType: "payment.captured",
      orderId: "order_1",
    });

    expect(first).toBe(true);
    expect(second).toBe(false);
  });

  it("handles idempotent re-submission of the same ticket + UTR", async () => {
    const payload = {
      name: "Asha",
      college: "PSG",
      phone: "9876543210",
      email: "asha@example.com",
      team_size: 1,
      track: "AI & Automation",
      event_slug: "hackx-1-0",
      ticket_code: "HX-IDEMP1",
      team_members: "[]",
      amount: 499,
      transaction_id: "pay_IdempTest123",
      famgateway_order_id: "order_IdempTest123",
      payment_screenshot: "data:image/png;base64,AAAA",
      payment_status: "confirmed" as const,
    };

    const first = await insertRegistrationRecord(payload);
    const second = await insertRegistrationRecord(payload);

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(second.idempotent).toBe(true);
  });

  it("supports bulk inserts, bulk updates, selective projection, cursor pagination, and aggregate stats", async () => {
    const bulkRes = await insertRegistrationsBulk([
      {
        name: "Team Alpha",
        college: "CIT",
        phone: "9000000001",
        email: "alpha@example.com",
        team_size: 2,
        track: "AI & Automation",
        event_slug: "hackx-1-0",
        ticket_code: "HX-BULK01",
        team_members: '["Member 2"]',
        amount: 998,
        transaction_id: "400000000001",
        payment_screenshot: "data:image/png;base64,SECRET_BIG_BLOB",
        payment_status: "pending_verification",
      },
      {
        name: "Team Beta",
        college: "KCT",
        phone: "9000000002",
        email: "beta@example.com",
        team_size: 1,
        track: "Open Track",
        event_slug: "hackx-1-0",
        ticket_code: "HX-BULK02",
        team_members: "[]",
        amount: 499,
        transaction_id: "400000000002",
        payment_screenshot: "data:image/png;base64,SECRET_BIG_BLOB_2",
        payment_status: "confirmed",
      },
    ]);
    expect(bulkRes.insertedCount).toBe(2);

    const page1 = await fetchRegistrationsCursorPage({ limit: 1, includeScreenshots: false });
    expect(page1.items.length).toBe(1);
    expect(page1.hasMore).toBe(true);
    expect(page1.items[0]?.payment_screenshot).toBe("");
    expect(page1.items[0]?.has_screenshot).toBe(true);

    const page2 = await fetchRegistrationsCursorPage({
      limit: 1,
      cursorCreatedAt: page1.nextCursor?.createdAt,
      cursorId: page1.nextCursor?.id,
      includeScreenshots: false,
    });
    expect(page2.items.length).toBe(1);
    expect(page2.hasMore).toBe(false);

    const offsetPage = await fetchRegistrationsOffsetPage({ page: 1, pageSize: 10 });
    expect(offsetPage.totalCount).toBe(2);

    const pendingItem = [page1.items[0], page2.items[0]].find(
      (i) => i?.ticket_code === "HX-BULK01",
    );
    expect(pendingItem).toBeDefined();
    const bulkUpd = await updateRegistrationsStatusBulk([
      { id: pendingItem!.id, status: "confirmed" },
    ]);
    expect(bulkUpd.updatedCount).toBeGreaterThanOrEqual(1);

    const stats = await getRegistrationAggregateStats();
    expect(stats.confirmedCount).toBe(2);
    expect(stats.totalRevenue).toBe(1497);
  });

  it("records slow queries exceeding threshold and runs lifecycle diagnostics cleanly", async () => {
    recordSlowQuery("test.slow_op", 250, "table=registrations");
    await timedQuery("test.fast_op", async () => "ok");

    const log = getSlowQueryBuffer();
    expect(log.some((entry) => entry.label === "test.slow_op" && entry.durationMs === 250)).toBe(
      true,
    );

    const slowReport = await getSlowQueryReport();
    expect(slowReport.inAppSlowQueries.length).toBeGreaterThanOrEqual(1);

    const health = await getDatabaseHealthSummary();
    expect(health.pool.connected).toBe(false);

    const explainOffline = await analyzeQueryExecution("registrations_cursor");
    expect(explainOffline.ok).toBe(false);

    const idxOffline = await getIndexUsageStats();
    expect(idxOffline.ok).toBe(false);

    const maintOffline = await runDatabaseMaintenance();
    expect(maintOffline.ok).toBe(false);
  });
});
