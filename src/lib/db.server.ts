import fs from "fs";
import path from "path";
import postgres from "postgres";

export type PaymentGatewayType = "famgateway" | "razorpay" | "manual";
export type OcrStatusType = "verified" | "review_needed" | "unverified";

export interface DbRegistration {
  id: string;
  name: string;
  college: string;
  phone: string;
  email: string;
  team_size: number;
  track: string;
  event_slug: string;
  ticket_code: string;
  team_members: string;
  amount: number;
  transaction_id: string;
  famgateway_order_id?: string;
  payment_gateway?: PaymentGatewayType;
  payment_screenshot?: string;
  has_screenshot?: boolean;
  ocr_status?: OcrStatusType;
  ocr_notes?: string;
  payment_status: "confirmed" | "pending_verification" | "failed" | "rejected";
  created_at: string;
}

export interface DbContactMessage {
  id: string;
  name: string;
  email: string;
  message: string;
  created_at: string;
}

export interface RegistrationStatsSummary {
  totalCount: number;
  confirmedCount: number;
  pendingCount: number;
  rejectedCount: number;
  totalRevenue: number;
  totalParticipants: number;
  source: "supabase" | "materialized_view" | "aggregate_query" | "local_ledger";
  byTrack: Array<{
    track: string;
    totalCount: number;
    confirmedCount: number;
    revenue: number;
  }>;
  byGateway: Array<{
    gateway: PaymentGatewayType;
    totalCount: number;
    confirmedCount: number;
    pendingCount: number;
    confirmedRevenue: number;
    totalAmount: number;
  }>;
}

export interface CursorPageResult<T> {
  items: T[];
  hasMore: boolean;
  nextCursor: { createdAt: string; id: string } | null;
  source: string;
  warning?: string;
}

export interface OffsetPageResult<T> {
  items: T[];
  totalCount: number;
  page: number;
  pageSize: number;
  totalPages: number;
  source: string;
  warning?: string;
}

export interface SlowQueryEntry {
  label: string;
  durationMs: number;
  timestamp: string;
  meta?: string;
}

const DATA_DIR = path.resolve(process.cwd(), "data");
const REGISTRATIONS_FILE = path.join(DATA_DIR, "registrations.json");
const CONFIRMED_PAYMENTS_FILE = path.join(DATA_DIR, "confirmed_payments.json");
const WEBHOOK_EVENTS_FILE = path.join(DATA_DIR, "webhook_events.json");

const SLOW_QUERY_THRESHOLD_MS = Number(process.env["DB_SLOW_QUERY_MS"] || 100);
const MAX_SLOW_QUERY_ENTRIES = 100;
const slowQueryBuffer: SlowQueryEntry[] = [];

// Local JSON ledger helpers
let dataFilesReady = false;

function ensureDataFiles(): boolean {
  if (dataFilesReady) return true;
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    if (!fs.existsSync(REGISTRATIONS_FILE)) {
      fs.writeFileSync(REGISTRATIONS_FILE, JSON.stringify([]), "utf-8");
    }
    if (!fs.existsSync(CONFIRMED_PAYMENTS_FILE)) {
      fs.writeFileSync(CONFIRMED_PAYMENTS_FILE, JSON.stringify({}), "utf-8");
    }
    if (!fs.existsSync(WEBHOOK_EVENTS_FILE)) {
      fs.writeFileSync(WEBHOOK_EVENTS_FILE, JSON.stringify({}), "utf-8");
    }
    dataFilesReady = true;
    return true;
  } catch (err) {
    console.warn("[DB Server] Local ledger unavailable:", err);
    return false;
  }
}

function readLocalRegistrations(): DbRegistration[] {
  try {
    if (!fs.existsSync(REGISTRATIONS_FILE)) return [];
    const content = fs.readFileSync(REGISTRATIONS_FILE, "utf-8");
    return JSON.parse(content || "[]");
  } catch {
    return [];
  }
}

function writeLocalRegistrations(regs: DbRegistration[]) {
  try {
    if (!ensureDataFiles()) return;
    fs.writeFileSync(REGISTRATIONS_FILE, JSON.stringify(regs, null, 2), "utf-8");
  } catch (err) {
    console.warn("[DB Server] Failed to write local registrations:", err);
  }
}

export function getConfirmedPayments(): Record<
  string,
  { utr?: string; amount?: number; gateway?: string; timestamp: string }
> {
  try {
    if (!fs.existsSync(CONFIRMED_PAYMENTS_FILE)) return {};
    const content = fs.readFileSync(CONFIRMED_PAYMENTS_FILE, "utf-8");
    return JSON.parse(content || "{}");
  } catch {
    return {};
  }
}

export function saveConfirmedPayment(
  orderId: string,
  utr?: string,
  amount?: number,
  gateway?: string,
) {
  try {
    if (!ensureDataFiles()) return;
    const payments = getConfirmedPayments();
    const entry = {
      utr: utr ? utr.trim() : undefined,
      amount,
      gateway,
      timestamp: new Date().toISOString(),
    };
    if (orderId && orderId.trim()) {
      payments[orderId.trim()] = entry;
    }
    if (utr && utr.trim()) {
      payments[utr.trim()] = entry;
    }
    fs.writeFileSync(CONFIRMED_PAYMENTS_FILE, JSON.stringify(payments, null, 2), "utf-8");
  } catch (err) {
    console.warn("[DB Server] Failed to save confirmed payment:", err);
  }
}

export function isOrderOrUtrConfirmed(orderId?: string, utr?: string): boolean {
  const payments = getConfirmedPayments();
  if (orderId && payments[orderId.trim()]) return true;
  if (utr && payments[utr.trim()]) return true;
  return false;
}

// Slow query instrumentation
export function recordSlowQuery(label: string, durationMs: number, meta?: string) {
  if (durationMs < SLOW_QUERY_THRESHOLD_MS) return;
  const entry: SlowQueryEntry = {
    label,
    durationMs: Number(durationMs.toFixed(2)),
    timestamp: new Date().toISOString(),
    meta,
  };
  slowQueryBuffer.unshift(entry);
  if (slowQueryBuffer.length > MAX_SLOW_QUERY_ENTRIES) {
    slowQueryBuffer.length = MAX_SLOW_QUERY_ENTRIES;
  }
  console.warn(`[DB Slow Query] ${label} took ${entry.durationMs}ms${meta ? ` (${meta})` : ""}`);
}

export function getSlowQueryBuffer(): SlowQueryEntry[] {
  return [...slowQueryBuffer];
}

export function clearSlowQueryBuffer() {
  slowQueryBuffer.length = 0;
}

export async function timedQuery<T>(
  label: string,
  fn: () => Promise<T>,
  meta?: string,
): Promise<T> {
  const start = performance.now();
  try {
    return await fn();
  } finally {
    const elapsed = performance.now() - start;
    recordSlowQuery(label, elapsed, meta);
  }
}

// Singleton connection pool & lifecycle hooks
let sharedPool: postgres.Sql | null = null;
let sharedPoolUrl: string | null = null;
let poolConnectingPromise: Promise<postgres.Sql | null> | null = null;
let schemaEnsured = false;
let schemaEnsurePromise: Promise<void> | null = null;
let lifecycleHooksRegistered = false;

function getCandidateDatabaseUrls(): string[] {
  const isVercel = Boolean(process.env["VERCEL"] || process.env["NOW_REGION"]);
  const configured = [process.env["DATABASE_URL"], process.env["LOVABLE_DB_MIGRATION_URL"]].filter(
    Boolean,
  ) as string[];

  if (configured.length > 0) return configured;
  if (!isVercel && process.env["NODE_ENV"] !== "production") {
    return [
      "postgresql://postgres:postgres@127.0.0.1:5432/hackxclub",
      "postgresql://postgres:postgres@localhost:5432/hackxclub",
    ];
  }
  return [];
}

function isLocalPgUrl(url: string): boolean {
  return (
    url.includes("localhost") ||
    url.includes("127.0.0.1") ||
    url.includes("172.") ||
    url.includes("@postgres:")
  );
}

/**
 * Returns a shared pooled postgres.js client. Callers must NOT call `.end()` on
 * the returned pool; use `closeDatabasePool()` only during process shutdown.
 */
export async function getPool(): Promise<postgres.Sql | null> {
  if (sharedPool) return sharedPool;
  if (poolConnectingPromise) return poolConnectingPromise;

  poolConnectingPromise = (async () => {
    const isVercel = Boolean(process.env["VERCEL"] || process.env["NOW_REGION"]);
    const candidates = getCandidateDatabaseUrls();
    const maxConnections = Number(process.env["DB_POOL_MAX"] || (isVercel ? 2 : 10));

    for (const url of candidates) {
      const pool = postgres(url, {
        max: maxConnections,
        idle_timeout: 20,
        connect_timeout: 5,
        max_lifetime: 60 * 30,
        ssl: isLocalPgUrl(url) ? false : "require",
        onnotice: () => {},
      });

      try {
        await timedQuery("pool.healthcheck", () => pool`SELECT 1 AS ok;`);
        sharedPool = pool;
        sharedPoolUrl = url;
        registerDbLifecycleHooks();
        return sharedPool;
      } catch {
        await pool.end({ timeout: 1 }).catch(() => {});
      }
    }

    return null;
  })().finally(() => {
    poolConnectingPromise = null;
  });

  return poolConnectingPromise;
}

export function getPoolInfo() {
  return {
    connected: Boolean(sharedPool),
    urlMasked: sharedPoolUrl ? sharedPoolUrl.replace(/:[^:@/]+@/, ":***@") : null,
    schemaEnsured,
  };
}

export async function closeDatabasePool(): Promise<void> {
  if (!sharedPool) return;
  const pool = sharedPool;
  sharedPool = null;
  sharedPoolUrl = null;
  schemaEnsured = false;
  await pool.end({ timeout: 5 }).catch(() => {});
}

export function registerDbLifecycleHooks() {
  if (lifecycleHooksRegistered || typeof process === "undefined") return;
  lifecycleHooksRegistered = true;

  const shutdown = () => {
    void closeDatabasePool();
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}

/**
 * Legacy helper returning a short-lived dedicated SQL client (safe if caller invokes `.end()`).
 * Prefer `getPool()` or `withTransaction()` for pooled queries.
 */
export async function getSql(): Promise<postgres.Sql | null> {
  const candidates = getCandidateDatabaseUrls();
  for (const url of candidates) {
    const client = postgres(url, {
      max: 1,
      idle_timeout: 5,
      connect_timeout: 2,
      ssl: isLocalPgUrl(url) ? false : "require",
    });

    try {
      await client`SELECT 1 as test;`;
      return client;
    } catch {
      await client.end().catch(() => {});
    }
  }
  return null;
}

export async function getSupabaseAdminClient() {
  const serviceRoleKey = process.env["SUPABASE_SERVICE_ROLE_KEY"];
  const supabaseUrl = process.env["SUPABASE_URL"] || process.env["VITE_SUPABASE_URL"];
  if (serviceRoleKey && supabaseUrl) {
    try {
      const { createClient } = await import("@supabase/supabase-js");
      return createClient(supabaseUrl, serviceRoleKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Executes a callback inside an ACID PostgreSQL transaction using the shared pool.
 */
export async function withTransaction<T>(
  label: string,
  fn: (tx: postgres.TransactionSql) => Promise<T>,
): Promise<T | null> {
  const pool = await getPool();
  if (!pool) return null;

  await ensurePostgresSchema(pool);
  return timedQuery(`tx:${label}`, async () => {
    return (await pool.begin(async (tx) => fn(tx))) as T;
  });
}

/**
 * Executes multiple independent read/write queries concurrently on the connection pool.
 */
export async function executeBatch<T extends readonly unknown[]>(
  label: string,
  tasks: { [K in keyof T]: (sql: postgres.Sql) => Promise<T[K]> },
): Promise<T | null> {
  const pool = await getPool();
  if (!pool) return null;

  await ensurePostgresSchema(pool);
  return timedQuery(
    `batch:${label}`,
    () => Promise.all(tasks.map((task) => task(pool))) as unknown as Promise<T>,
  );
}

/**
 * Ensures tables, constraints, optimized composite/covering/partial unique indexes,
 * materialized views, and migration ledger exist idempotently.
 */
export async function ensurePostgresSchema(sql: postgres.Sql) {
  if (schemaEnsured) return;
  if (schemaEnsurePromise) return schemaEnsurePromise;

  schemaEnsurePromise = (async () => {
    try {
      await sql`
        CREATE TABLE IF NOT EXISTS public.schema_migrations (
          version text PRIMARY KEY,
          description text NOT NULL,
          applied_at timestamptz NOT NULL DEFAULT now()
        );
      `;

      await sql`
        CREATE TABLE IF NOT EXISTS public.registrations (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          name text NOT NULL,
          college text NOT NULL,
          phone text NOT NULL,
          email text NOT NULL,
          team_size int NOT NULL DEFAULT 1,
          track text NOT NULL DEFAULT '',
          event_slug text NOT NULL DEFAULT 'hackx-1-0',
          ticket_code text,
          team_members text,
          amount integer NOT NULL DEFAULT 1,
          transaction_id text,
          famgateway_order_id text,
          payment_gateway text NOT NULL DEFAULT 'famgateway',
          payment_screenshot text,
          ocr_status text NOT NULL DEFAULT 'unverified',
          ocr_notes text,
          payment_status text NOT NULL DEFAULT 'pending_verification',
          created_at timestamptz NOT NULL DEFAULT now()
        );
      `;

      await sql`
        ALTER TABLE public.registrations
          ADD COLUMN IF NOT EXISTS ticket_code text,
          ADD COLUMN IF NOT EXISTS team_members text,
          ADD COLUMN IF NOT EXISTS amount integer NOT NULL DEFAULT 1,
          ADD COLUMN IF NOT EXISTS transaction_id text,
          ADD COLUMN IF NOT EXISTS famgateway_order_id text,
          ADD COLUMN IF NOT EXISTS payment_gateway text NOT NULL DEFAULT 'famgateway',
          ADD COLUMN IF NOT EXISTS payment_screenshot text,
          ADD COLUMN IF NOT EXISTS ocr_status text NOT NULL DEFAULT 'unverified',
          ADD COLUMN IF NOT EXISTS ocr_notes text,
          ADD COLUMN IF NOT EXISTS payment_status text NOT NULL DEFAULT 'pending_verification';
      `.catch(() => {});

      await sql`
        DO $$ BEGIN
          ALTER TABLE public.registrations
            ADD CONSTRAINT chk_registrations_payment_gateway
            CHECK (payment_gateway IN ('famgateway', 'razorpay', 'manual'));
        EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      `.catch(() => {});

      await sql`
        DO $$ BEGIN
          ALTER TABLE public.registrations
            ADD CONSTRAINT chk_registrations_ocr_status
            CHECK (ocr_status IN ('verified', 'review_needed', 'unverified'));
        EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      `.catch(() => {});

      // Constraint optimization (idempotent via duplicate_object guard)
      await sql`
        DO $$ BEGIN
          ALTER TABLE public.registrations
            ADD CONSTRAINT chk_registrations_team_size CHECK (team_size BETWEEN 1 AND 4);
        EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      `.catch(() => {});

      await sql`
        DO $$ BEGIN
          ALTER TABLE public.registrations
            ADD CONSTRAINT chk_registrations_amount_nonneg CHECK (amount >= 0);
        EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      `.catch(() => {});

      await sql`
        DO $$ BEGIN
          ALTER TABLE public.registrations
            ADD CONSTRAINT chk_registrations_payment_status
            CHECK (payment_status IN ('confirmed', 'pending_verification', 'failed', 'rejected'));
        EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      `.catch(() => {});

      // Database-backed payment confirmations & webhook idempotency tables
      await sql`
        CREATE TABLE IF NOT EXISTS public.payment_confirmations (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          order_id text NOT NULL,
          payment_ref text,
          gateway text NOT NULL DEFAULT 'unknown',
          amount integer NOT NULL DEFAULT 0,
          status text NOT NULL DEFAULT 'confirmed',
          raw_event_id text,
          confirmed_at timestamptz NOT NULL DEFAULT now(),
          CONSTRAINT chk_payment_confirmations_amount_nonneg CHECK (amount >= 0)
        );
      `.catch(() => {});

      await sql`
        CREATE TABLE IF NOT EXISTS public.webhook_events (
          event_id text PRIMARY KEY,
          gateway text NOT NULL,
          event_type text NOT NULL,
          order_id text,
          processed_at timestamptz NOT NULL DEFAULT now()
        );
      `.catch(() => {});

      await sql`
        CREATE TABLE IF NOT EXISTS public.contact_messages (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          name text NOT NULL,
          email text NOT NULL,
          message text NOT NULL,
          created_at timestamptz NOT NULL DEFAULT now()
        );
      `.catch(() => {});

      // Index optimization: partial unique indexes, composite keyset pagination index, covering index
      const indexStatements = [
        sql`CREATE INDEX IF NOT EXISTS idx_registrations_ticket_code ON public.registrations (ticket_code);`,
        sql`CREATE INDEX IF NOT EXISTS idx_registrations_fam_order_id ON public.registrations (famgateway_order_id);`,
        sql`CREATE INDEX IF NOT EXISTS idx_registrations_transaction_id ON public.registrations (transaction_id);`,
        sql`CREATE INDEX IF NOT EXISTS idx_registrations_created_id_desc ON public.registrations (created_at DESC, id DESC);`,
        sql`CREATE INDEX IF NOT EXISTS idx_registrations_status_track_created ON public.registrations (payment_status, track, created_at DESC);`,
        sql`CREATE INDEX IF NOT EXISTS idx_registrations_gateway_status ON public.registrations (payment_gateway, payment_status, created_at DESC);`,
        sql`CREATE INDEX IF NOT EXISTS idx_registrations_status_cover ON public.registrations (payment_status) INCLUDE (amount, team_size, track, payment_gateway);`,
        sql`CREATE INDEX IF NOT EXISTS idx_registrations_email_lower ON public.registrations (LOWER(TRIM(email)));`,
        sql`CREATE INDEX IF NOT EXISTS idx_contact_messages_created_id_desc ON public.contact_messages (created_at DESC, id DESC);`,
        sql`CREATE INDEX IF NOT EXISTS idx_webhook_events_processed_at ON public.webhook_events (processed_at);`,
        sql`CREATE UNIQUE INDEX IF NOT EXISTS ux_payment_confirmations_order_id ON public.payment_confirmations (order_id);`,
        sql`CREATE UNIQUE INDEX IF NOT EXISTS ux_payment_confirmations_payment_ref ON public.payment_confirmations (LOWER(TRIM(payment_ref))) WHERE payment_ref IS NOT NULL AND TRIM(payment_ref) <> '';`,
        sql`CREATE UNIQUE INDEX IF NOT EXISTS ux_registrations_ticket_code ON public.registrations (ticket_code) WHERE ticket_code IS NOT NULL AND TRIM(ticket_code) <> '';`,
        sql`CREATE UNIQUE INDEX IF NOT EXISTS ux_registrations_transaction_id_norm ON public.registrations (LOWER(TRIM(transaction_id))) WHERE transaction_id IS NOT NULL AND TRIM(transaction_id) <> '';`,
        sql`CREATE UNIQUE INDEX IF NOT EXISTS ux_registrations_fam_order_id ON public.registrations (famgateway_order_id) WHERE famgateway_order_id IS NOT NULL AND TRIM(famgateway_order_id) <> '';`,
      ];

      for (const stmt of indexStatements) {
        await stmt.catch(() => {});
      }

      // Materialized view for single-pass aggregate dashboard stats
      await sql`
        CREATE MATERIALIZED VIEW IF NOT EXISTS public.mv_registration_stats AS
        SELECT
          COALESCE(NULLIF(TRIM(event_slug), ''), 'hackx-1-0') AS event_slug,
          COALESCE(NULLIF(TRIM(track), ''), 'General') AS track,
          COUNT(*)::int AS total_count,
          COUNT(*) FILTER (WHERE payment_status = 'confirmed')::int AS confirmed_count,
          COUNT(*) FILTER (WHERE payment_status = 'pending_verification')::int AS pending_count,
          COUNT(*) FILTER (WHERE payment_status = 'rejected')::int AS rejected_count,
          COALESCE(SUM(amount) FILTER (WHERE payment_status = 'confirmed'), 0)::bigint AS confirmed_revenue,
          COALESCE(SUM(team_size), 0)::bigint AS total_participants
        FROM public.registrations
        GROUP BY 1, 2;
      `.catch(() => {});

      await sql`
        CREATE UNIQUE INDEX IF NOT EXISTS ux_mv_registration_stats_key
        ON public.mv_registration_stats (event_slug, track);
      `.catch(() => {});

      await sql`
        CREATE MATERIALIZED VIEW IF NOT EXISTS public.mv_gateway_stats AS
        SELECT
          COALESCE(NULLIF(TRIM(payment_gateway), ''), 'famgateway') AS payment_gateway,
          COUNT(*)::int AS total_count,
          COUNT(*) FILTER (WHERE payment_status = 'confirmed')::int AS confirmed_count,
          COUNT(*) FILTER (WHERE payment_status = 'pending_verification')::int AS pending_count,
          COALESCE(SUM(amount) FILTER (WHERE payment_status = 'confirmed'), 0)::bigint AS confirmed_revenue,
          COALESCE(SUM(amount), 0)::bigint AS total_amount
        FROM public.registrations
        GROUP BY 1;
      `.catch(() => {});

      await sql`
        CREATE UNIQUE INDEX IF NOT EXISTS ux_mv_gateway_stats_key
        ON public.mv_gateway_stats (payment_gateway);
      `.catch(() => {});

      await sql`
        INSERT INTO public.schema_migrations (version, description)
        VALUES
          ('2026_12_06_001', 'Pooling, unique idempotency constraints, composite/covering indexes, and mv_registration_stats'),
          ('2026_12_06_002', 'Add payment_gateway, ocr_status, ocr_notes tracking and mv_gateway_stats')
        ON CONFLICT (version) DO NOTHING;
      `.catch(() => {});

      schemaEnsured = true;
    } catch (err) {
      console.warn("[DB Server] ensurePostgresSchema notice:", err);
    } finally {
      schemaEnsurePromise = null;
    }
  })();

  return schemaEnsurePromise;
}

export async function refreshRegistrationStatsView(concurrent = true): Promise<boolean> {
  const pool = await getPool();
  if (!pool) return false;
  try {
    await ensurePostgresSchema(pool);
    await timedQuery("mv.refresh_registration_stats", async () => {
      if (concurrent) {
        try {
          await pool`REFRESH MATERIALIZED VIEW CONCURRENTLY public.mv_registration_stats;`;
          await pool`REFRESH MATERIALIZED VIEW CONCURRENTLY public.mv_gateway_stats;`.catch(
            () => {},
          );
          return;
        } catch {
          // Concurrent refresh requires populated view / unique index; fall back once
        }
      }
      await pool`REFRESH MATERIALIZED VIEW public.mv_registration_stats;`;
      await pool`REFRESH MATERIALIZED VIEW public.mv_gateway_stats;`.catch(() => {});
    });
    return true;
  } catch (err) {
    console.warn("[DB Server] Materialized view refresh notice:", err);
    return false;
  }
}

// DB-backed Payment Confirmations & Webhook Deduplication
export async function recordPaymentConfirmation(params: {
  orderId: string;
  paymentRef?: string;
  gateway: "razorpay" | "famgateway" | "manual";
  amount: number;
  status?: string;
  eventId?: string;
}): Promise<boolean> {
  const cleanOrderId = params.orderId.trim();
  const cleanRef = params.paymentRef?.trim() || "";
  const safeAmount = Math.max(0, Math.round(params.amount || 0));

  // Local fallback ledger
  saveConfirmedPayment(cleanOrderId, cleanRef || undefined, safeAmount, params.gateway);

  const pool = await getPool();
  if (pool) {
    try {
      await ensurePostgresSchema(pool);
      await timedQuery(
        "payment_confirmations.upsert",
        () =>
          pool`
          INSERT INTO public.payment_confirmations (order_id, payment_ref, gateway, amount, status, raw_event_id)
          VALUES (
            ${cleanOrderId},
            ${cleanRef || null},
            ${params.gateway},
            ${safeAmount},
            ${params.status || "confirmed"},
            ${params.eventId || null}
          )
          ON CONFLICT (order_id) DO UPDATE SET
            payment_ref = COALESCE(EXCLUDED.payment_ref, public.payment_confirmations.payment_ref),
            gateway = EXCLUDED.gateway,
            amount = GREATEST(public.payment_confirmations.amount, EXCLUDED.amount),
            status = EXCLUDED.status,
            raw_event_id = COALESCE(EXCLUDED.raw_event_id, public.payment_confirmations.raw_event_id),
            confirmed_at = now();
        `,
      );
      return true;
    } catch (err) {
      console.warn("[DB Server] Postgres payment_confirmations upsert notice:", err);
    }
  }

  return true;
}

export async function checkPaymentConfirmation(params: {
  orderId?: string;
  paymentRef?: string;
  expectedAmount?: number;
}): Promise<{ confirmed: boolean; confirmedAmount?: number; gateway?: string }> {
  const cleanOrder = params.orderId?.trim() || "";
  const cleanRef = params.paymentRef?.trim() || "";
  const minAmount = Math.max(0, Math.round(params.expectedAmount || 0));

  const pool = await getPool();
  if (pool && (cleanOrder || cleanRef)) {
    try {
      await ensurePostgresSchema(pool);
      const rows = await timedQuery(
        "payment_confirmations.lookup",
        () =>
          pool`
          SELECT order_id, payment_ref, gateway, amount, status
          FROM public.payment_confirmations
          WHERE status = 'confirmed'
            AND (
              (${cleanOrder ? pool`order_id = ${cleanOrder}` : pool`false`})
              OR (${cleanRef ? pool`LOWER(TRIM(payment_ref)) = ${cleanRef.toLowerCase()}` : pool`false`})
            )
          LIMIT 1;
        `,
      );
      if (rows.length > 0) {
        const row = rows[0]!;
        const amt = Number(row["amount"] || 0);
        if (minAmount > 0 && amt > 0 && amt < minAmount) {
          return { confirmed: false, confirmedAmount: amt, gateway: String(row["gateway"] || "") };
        }
        return { confirmed: true, confirmedAmount: amt, gateway: String(row["gateway"] || "") };
      }
    } catch (err) {
      console.warn("[DB Server] payment_confirmations lookup error:", err);
    }
  }

  // Fallback to local JSON ledger
  const payments = getConfirmedPayments();
  const match = (cleanOrder && payments[cleanOrder]) || (cleanRef && payments[cleanRef]);
  if (match) {
    const amt = Number(match.amount || 0);
    if (minAmount > 0 && amt > 0 && amt < minAmount) {
      return { confirmed: false, confirmedAmount: amt, gateway: match.gateway };
    }
    return { confirmed: true, confirmedAmount: amt, gateway: match.gateway };
  }

  return { confirmed: false };
}

/**
 * Idempotent webhook event guard. Returns `true` if this is the first time seeing `eventId`,
 * or `false` if this webhook event was already processed.
 */
export async function recordWebhookEventIdempotent(params: {
  eventId: string;
  gateway: "razorpay" | "famgateway";
  eventType: string;
  orderId?: string;
}): Promise<boolean> {
  const cleanEventId = params.eventId.trim();
  if (!cleanEventId) return true;

  const pool = await getPool();
  if (pool) {
    try {
      await ensurePostgresSchema(pool);
      const rows = await timedQuery(
        "webhook_events.dedup",
        () =>
          pool`
          INSERT INTO public.webhook_events (event_id, gateway, event_type, order_id)
          VALUES (${cleanEventId}, ${params.gateway}, ${params.eventType}, ${params.orderId || null})
          ON CONFLICT (event_id) DO NOTHING
          RETURNING event_id;
        `,
      );
      return rows.length > 0;
    } catch (err) {
      console.warn("[DB Server] webhook_events dedup notice:", err);
    }
  }

  // Local fallback dedup
  try {
    if (ensureDataFiles()) {
      const content = fs.readFileSync(WEBHOOK_EVENTS_FILE, "utf-8");
      const map = JSON.parse(content || "{}") as Record<string, string>;
      if (map[cleanEventId]) return false;
      map[cleanEventId] = new Date().toISOString();
      fs.writeFileSync(WEBHOOK_EVENTS_FILE, JSON.stringify(map), "utf-8");
    }
  } catch {
    // ignore local dedup errors
  }

  return true;
}

const SUPA_EXTENDED_COLS =
  "id, name, college, phone, email, team_size, track, event_slug, ticket_code, team_members, amount, transaction_id, famgateway_order_id, payment_gateway, ocr_status, ocr_notes, payment_status, created_at";
const SUPA_BASE_COLS =
  "id, name, college, phone, email, team_size, track, event_slug, ticket_code, team_members, amount, transaction_id, payment_status, created_at";
let supaExtendedColsSupported = true;

function getSupaSelectCols(includeScreenshots = false): string {
  const base = supaExtendedColsSupported ? SUPA_EXTENDED_COLS : SUPA_BASE_COLS;
  return includeScreenshots ? `${base}, payment_screenshot` : base;
}

function isSupaMissingColumnError(err: { code?: string; message?: string } | null): boolean {
  if (!err) return false;
  return (
    err.code === "PGRST204" ||
    err.code === "42703" ||
    Boolean(err.message?.includes("column")) ||
    Boolean(err.message?.includes("Could not find"))
  );
}

function mapSupaRegistrationRow(
  r: Record<string, unknown>,
  includeScreenshot = false,
): DbRegistration {
  return {
    id: String(r["id"] || ""),
    name: String(r["name"] || ""),
    college: String(r["college"] || ""),
    phone: String(r["phone"] || ""),
    email: String(r["email"] || ""),
    team_size: Number(r["team_size"] || 1),
    track: String(r["track"] || ""),
    event_slug: String(r["event_slug"] || "hackx-1-0"),
    ticket_code: String(r["ticket_code"] || ""),
    team_members:
      typeof r["team_members"] === "string"
        ? r["team_members"]
        : JSON.stringify(r["team_members"] || []),
    amount: Number(r["amount"] || 1),
    transaction_id: String(r["transaction_id"] || ""),
    famgateway_order_id: String(r["famgateway_order_id"] || ""),
    payment_gateway: inferGateway(r),
    payment_screenshot: includeScreenshot ? String(r["payment_screenshot"] || "") : "",
    has_screenshot:
      typeof r["payment_screenshot"] === "string"
        ? Boolean(r["payment_screenshot"])
        : Boolean(r["transaction_id"] || r["ticket_code"]),
    ocr_status: (r["ocr_status"] || "unverified") as OcrStatusType,
    ocr_notes: String(r["ocr_notes"] || ""),
    payment_status:
      (r["payment_status"] as DbRegistration["payment_status"]) || "pending_verification",
    created_at: new Date(String(r["created_at"] || Date.now())).toISOString(),
  };
}

export async function checkUtrAlreadyUsed(
  utr: string,
  excludeTicketCode?: string,
): Promise<boolean> {
  const cleanUtr = utr.trim().toLowerCase();
  if (!cleanUtr) return false;

  // 1. Check Supabase Primary
  const supa = await getSupabaseAdminClient();
  if (supa) {
    try {
      const { data } = await supa
        .from("registrations")
        .select("id, ticket_code")
        .ilike("transaction_id", cleanUtr)
        .limit(1);
      if (data && data.length > 0) {
        if (!excludeTicketCode || data[0]?.ticket_code !== excludeTicketCode) {
          return true;
        }
      }
    } catch {
      // fall through
    }
  }

  // 2. Check Secondary Local Postgres
  const pool = await getPool();
  if (pool) {
    try {
      await ensurePostgresSchema(pool);
      const rows = await timedQuery(
        "registrations.check_utr",
        () =>
          pool`
          SELECT id, ticket_code FROM public.registrations
          WHERE LOWER(TRIM(transaction_id)) = ${cleanUtr}
            AND (${excludeTicketCode ? pool`ticket_code IS DISTINCT FROM ${excludeTicketCode}` : pool`true`})
          LIMIT 1;
        `,
      );
      if (rows.length > 0) return true;
    } catch {
      // fall through
    }
  }

  // 3. Check Local JSON backup
  const locals = readLocalRegistrations();
  const fileMatch = locals.find(
    (r) =>
      r.transaction_id?.trim().toLowerCase() === cleanUtr && r.ticket_code !== excludeTicketCode,
  );
  return Boolean(fileMatch);
}

function inferGateway(r: Record<string, unknown>, loc?: DbRegistration): PaymentGatewayType {
  const explicit = String(r["payment_gateway"] || loc?.payment_gateway || "")
    .trim()
    .toLowerCase();
  if (explicit === "razorpay" || explicit === "famgateway" || explicit === "manual") {
    return explicit;
  }
  const txn = String(r["transaction_id"] || loc?.transaction_id || "");
  const orderId = String(r["famgateway_order_id"] || loc?.famgateway_order_id || "");
  if (txn.startsWith("pay_") || orderId.startsWith("order_")) {
    return "razorpay";
  }
  return "famgateway";
}

function mapPgRegistrationRow(
  r: Record<string, unknown>,
  localMap?: Map<string, DbRegistration>,
  includeScreenshot = true,
): DbRegistration {
  const ticketCode = String(r["ticket_code"] || "");
  const loc = localMap?.get(ticketCode);
  const hasScreenshot =
    typeof r["has_screenshot"] === "boolean"
      ? r["has_screenshot"]
      : Boolean(r["payment_screenshot"] || loc?.payment_screenshot);

  return {
    id: String(r["id"]),
    name: String(r["name"] || ""),
    college: String(r["college"] || ""),
    phone: String(r["phone"] || ""),
    email: String(r["email"] || ""),
    team_size: Number(r["team_size"] || 1),
    track: String(r["track"] || ""),
    event_slug: String(r["event_slug"] || "hackx-1-0"),
    ticket_code: String(ticketCode || loc?.ticket_code || ""),
    team_members: String(r["team_members"] || loc?.team_members || ""),
    amount: Number(r["amount"] || 1),
    transaction_id: String(r["transaction_id"] || loc?.transaction_id || ""),
    famgateway_order_id: String(r["famgateway_order_id"] || loc?.famgateway_order_id || ""),
    payment_gateway: inferGateway(r, loc),
    payment_screenshot: includeScreenshot
      ? String(r["payment_screenshot"] || loc?.payment_screenshot || "")
      : "",
    has_screenshot: hasScreenshot,
    ocr_status: (r["ocr_status"] || loc?.ocr_status || "unverified") as OcrStatusType,
    ocr_notes: String(r["ocr_notes"] || loc?.ocr_notes || ""),
    payment_status:
      (r["payment_status"] as DbRegistration["payment_status"]) || "pending_verification",
    created_at: new Date(String(r["created_at"] || Date.now())).toISOString(),
  };
}

export async function findExistingRegistration(params: {
  ticketCode?: string;
  transactionId?: string;
}): Promise<DbRegistration | null> {
  const cleanTicket = params.ticketCode?.trim() || "";
  const cleanUtr = params.transactionId?.trim().toLowerCase() || "";
  if (!cleanTicket && !cleanUtr) return null;

  // 1. Check Supabase Primary
  const supa = await getSupabaseAdminClient();
  if (supa) {
    try {
      let query = supa.from("registrations").select(getSupaSelectCols(false)).limit(1);
      if (cleanTicket) query = query.eq("ticket_code", cleanTicket);
      if (cleanUtr) query = query.ilike("transaction_id", cleanUtr);
      let { data, error } = await query;
      if (error && isSupaMissingColumnError(error)) {
        supaExtendedColsSupported = false;
        let retry = supa.from("registrations").select(SUPA_BASE_COLS).limit(1);
        if (cleanTicket) retry = retry.eq("ticket_code", cleanTicket);
        if (cleanUtr) retry = retry.ilike("transaction_id", cleanUtr);
        const res = await retry;
        data = res.data as unknown as typeof data;
        error = res.error;
      }
      if (!error && data && data.length > 0) {
        return mapSupaRegistrationRow(data[0] as unknown as Record<string, unknown>, false);
      }
    } catch {
      // fall through to Secondary LocalDB
    }
  }

  // 2. Check Secondary Local Postgres
  const pool = await getPool();
  if (pool) {
    try {
      await ensurePostgresSchema(pool);
      const rows = await timedQuery(
        "registrations.find_existing",
        () =>
          pool`
          SELECT id, name, college, phone, email, team_size, track, event_slug,
                 COALESCE(ticket_code, '') AS ticket_code,
                 COALESCE(team_members, '') AS team_members,
                 COALESCE(amount, team_size * 1) AS amount,
                 COALESCE(transaction_id, '') AS transaction_id,
                 COALESCE(famgateway_order_id, '') AS famgateway_order_id,
                 COALESCE(payment_gateway, 'famgateway') AS payment_gateway,
                 (COALESCE(payment_screenshot, '') <> '') AS has_screenshot,
                 COALESCE(ocr_status, 'unverified') AS ocr_status,
                 COALESCE(ocr_notes, '') AS ocr_notes,
                 COALESCE(payment_status, 'pending_verification') AS payment_status,
                 created_at
          FROM public.registrations
          WHERE (${cleanTicket ? pool`ticket_code = ${cleanTicket}` : pool`false`})
            AND (${cleanUtr ? pool`LOWER(TRIM(transaction_id)) = ${cleanUtr}` : pool`true`})
          LIMIT 1;
        `,
      );
      if (rows.length > 0) {
        return mapPgRegistrationRow(rows[0]!, undefined, false);
      }
    } catch {
      // fall through
    }
  }

  // 3. Check Local JSON backup
  const locals = readLocalRegistrations();
  const found = locals.find(
    (r) =>
      (!cleanTicket || r.ticket_code === cleanTicket) &&
      (!cleanUtr || r.transaction_id?.trim().toLowerCase() === cleanUtr),
  );
  return found || null;
}

export async function insertRegistrationRecord(
  reg: Omit<DbRegistration, "id" | "created_at">,
): Promise<{
  ok: boolean;
  registration: DbRegistration;
  supabaseSynced?: boolean;
  idempotent?: boolean;
  error?: string;
}> {
  // Idempotent return if this exact ticket + UTR was already persisted
  const existing = await findExistingRegistration({
    ticketCode: reg.ticket_code,
    transactionId: reg.transaction_id,
  });
  if (existing) {
    return {
      ok: true,
      registration: existing,
      idempotent: true,
    };
  }

  const resolvedGateway: PaymentGatewayType =
    reg.payment_gateway ||
    (reg.transaction_id?.startsWith("pay_") || reg.famgateway_order_id?.startsWith("order_")
      ? "razorpay"
      : "famgateway");

  const resolvedOcrStatus: OcrStatusType = reg.ocr_status || "unverified";
  const resolvedOcrNotes: string = reg.ocr_notes || "";

  const id = `reg_${Date.now().toString(36)}_${Math.random().toString(36).substring(2, 7)}`;
  const created_at = new Date().toISOString();
  const fullRecord: DbRegistration = {
    ...reg,
    payment_gateway: resolvedGateway,
    ocr_status: resolvedOcrStatus,
    ocr_notes: resolvedOcrNotes,
    has_screenshot: Boolean(reg.payment_screenshot),
    id,
    created_at,
  };

  // 1. PRIMARY WRITE: Supabase Cloud Database (Service Role)
  let supabaseSynced = false;
  const supa = await getSupabaseAdminClient();
  if (supa) {
    try {
      const fullPayload = {
        name: reg.name,
        college: reg.college,
        phone: reg.phone,
        email: reg.email,
        team_size: reg.team_size,
        track: reg.track,
        event_slug: reg.event_slug,
        ticket_code: reg.ticket_code,
        team_members: reg.team_members,
        amount: reg.amount,
        transaction_id: reg.transaction_id,
        famgateway_order_id: reg.famgateway_order_id || null,
        payment_gateway: resolvedGateway,
        payment_screenshot: reg.payment_screenshot,
        ocr_status: resolvedOcrStatus,
        ocr_notes: resolvedOcrNotes,
        payment_status: reg.payment_status,
      };
      const { data: insertedSupa, error: fullError } = await supa
        .from("registrations")
        .insert(fullPayload)
        .select("id, created_at")
        .single();
      if (!fullError) {
        supabaseSynced = true;
        if (insertedSupa?.id) fullRecord.id = String(insertedSupa.id);
        if (insertedSupa?.created_at) {
          fullRecord.created_at = new Date(String(insertedSupa.created_at)).toISOString();
        }
      } else {
        console.warn("[DB Server] Supabase primary insert notice:", fullError.message);
        if (isSupaMissingColumnError(fullError)) {
          supaExtendedColsSupported = false;
          const {
            famgateway_order_id: _ignored,
            payment_gateway: _ignoredGw,
            ocr_status: _ignoredOcr,
            ocr_notes: _ignoredNotes,
            ...withoutExtendedCols
          } = fullPayload;
          const { data: fallbackData, error: fallbackErr } = await supa
            .from("registrations")
            .insert(withoutExtendedCols)
            .select("id, created_at")
            .single();
          if (!fallbackErr) {
            supabaseSynced = true;
            if (fallbackData?.id) fullRecord.id = String(fallbackData.id);
            if (fallbackData?.created_at) {
              fullRecord.created_at = new Date(String(fallbackData.created_at)).toISOString();
            }
          } else {
            const { data: coreData, error: coreErr } = await supa
              .from("registrations")
              .insert({
                name: reg.name,
                college: reg.college,
                phone: reg.phone,
                email: reg.email,
                team_size: reg.team_size,
                track: reg.track || "",
                event_slug: reg.event_slug,
              })
              .select("id, created_at")
              .single();
            if (!coreErr) {
              supabaseSynced = true;
              if (coreData?.id) fullRecord.id = String(coreData.id);
              if (coreData?.created_at) {
                fullRecord.created_at = new Date(String(coreData.created_at)).toISOString();
              }
            }
          }
        }
      }
    } catch (supaErr) {
      console.warn("[DB Server] Supabase primary insert error:", supaErr);
    }
  }

  // 2. SECONDARY DUAL-WRITE: Local PostgreSQL (Transactional)
  let pgInserted = false;
  const pool = await getPool();
  if (pool) {
    try {
      const txResult = await withTransaction("insert_registration", async (tx) => {
        const inserted = await tx`
          INSERT INTO public.registrations (
            name, college, phone, email, team_size, track, event_slug,
            ticket_code, team_members, amount, transaction_id, famgateway_order_id,
            payment_gateway, payment_screenshot, ocr_status, ocr_notes, payment_status
          ) VALUES (
            ${reg.name}, ${reg.college}, ${reg.phone}, ${reg.email},
            ${reg.team_size}, ${reg.track}, ${reg.event_slug},
            ${reg.ticket_code}, ${reg.team_members}, ${reg.amount},
            ${reg.transaction_id}, ${reg.famgateway_order_id || null},
            ${resolvedGateway}, ${reg.payment_screenshot || ""},
            ${resolvedOcrStatus}, ${resolvedOcrNotes}, ${reg.payment_status}
          )
          RETURNING id, created_at;
        `;

        if (reg.payment_status === "confirmed" && (reg.famgateway_order_id || reg.transaction_id)) {
          const orderKey = (
            reg.famgateway_order_id ||
            reg.ticket_code ||
            reg.transaction_id
          ).trim();
          await tx`
            INSERT INTO public.payment_confirmations (order_id, payment_ref, gateway, amount, status)
            VALUES (
              ${orderKey},
              ${reg.transaction_id || null},
              ${resolvedGateway},
              ${reg.amount},
              'confirmed'
            )
            ON CONFLICT (order_id) DO NOTHING;
          `.catch(() => {});
        }

        return inserted[0];
      });

      if (txResult) {
        if (!supabaseSynced) {
          fullRecord.id = String(txResult["id"] || fullRecord.id);
          fullRecord.created_at = new Date(
            String(txResult["created_at"] || fullRecord.created_at),
          ).toISOString();
        }
        pgInserted = true;
      }
    } catch (dbErr: unknown) {
      const pgCode = (dbErr as { code?: string })?.code;
      if (pgCode === "23505" && !supabaseSynced) {
        const raced = await findExistingRegistration({
          ticketCode: reg.ticket_code,
          transactionId: reg.transaction_id,
        });
        if (raced) {
          return { ok: true, registration: raced, idempotent: true };
        }
        return {
          ok: false,
          registration: fullRecord,
          error:
            "This transaction ID or ticket code has already been registered. Please verify your payment details.",
        };
      }
      console.warn("[DB Server] Local Postgres dual-write error:", dbErr);
    }
  }

  // 3. SECONDARY DUAL-WRITE: Local JSON ledger backup
  const locals = readLocalRegistrations();
  const existingIdx = locals.findIndex(
    (r) =>
      r.ticket_code === reg.ticket_code ||
      (reg.famgateway_order_id && r.famgateway_order_id === reg.famgateway_order_id),
  );
  if (existingIdx >= 0) {
    locals[existingIdx] = fullRecord;
  } else {
    locals.unshift(fullRecord);
  }
  writeLocalRegistrations(locals);

  if (pgInserted) {
    void refreshRegistrationStatsView(true);
  }

  return { ok: true, registration: fullRecord, supabaseSynced };
}

/**
 * Bulk inserts multiple registration records inside a single multi-row transaction.
 */
export async function insertRegistrationsBulk(
  records: Array<Omit<DbRegistration, "id" | "created_at">>,
): Promise<{ ok: boolean; insertedCount: number; skippedCount: number }> {
  if (records.length === 0) return { ok: true, insertedCount: 0, skippedCount: 0 };

  let insertedCount = 0;
  const pool = await getPool();
  if (pool) {
    try {
      const rows = await withTransaction("bulk_insert_registrations", async (tx) => {
        const payload = records.map((r) => ({
          name: r.name,
          college: r.college,
          phone: r.phone,
          email: r.email,
          team_size: r.team_size,
          track: r.track || "",
          event_slug: r.event_slug,
          ticket_code: r.ticket_code || null,
          team_members: r.team_members || null,
          amount: r.amount,
          transaction_id: r.transaction_id || null,
          famgateway_order_id: r.famgateway_order_id || null,
          payment_gateway:
            r.payment_gateway ||
            (r.transaction_id?.startsWith("pay_") || r.famgateway_order_id?.startsWith("order_")
              ? "razorpay"
              : "famgateway"),
          payment_screenshot: r.payment_screenshot || "",
          ocr_status: r.ocr_status || "unverified",
          ocr_notes: r.ocr_notes || "",
          payment_status: r.payment_status,
        }));
        return await tx`
          INSERT INTO public.registrations ${tx(payload)}
          ON CONFLICT DO NOTHING
          RETURNING id;
        `;
      });
      insertedCount = rows?.length || 0;
      if (insertedCount > 0) {
        void refreshRegistrationStatsView(true);
      }
      return {
        ok: true,
        insertedCount,
        skippedCount: records.length - insertedCount,
      };
    } catch (err) {
      console.warn("[DB Server] Bulk insert error:", err);
    }
  }

  // Local fallback bulk insert
  const locals = readLocalRegistrations();
  const seenTickets = new Set(locals.map((l) => l.ticket_code));
  for (const r of records) {
    if (r.ticket_code && seenTickets.has(r.ticket_code)) continue;
    seenTickets.add(r.ticket_code);
    locals.unshift({
      ...r,
      has_screenshot: Boolean(r.payment_screenshot),
      id: `reg_${Date.now().toString(36)}_${Math.random().toString(36).substring(2, 7)}`,
      created_at: new Date().toISOString(),
    });
    insertedCount++;
  }
  writeLocalRegistrations(locals);
  return { ok: true, insertedCount, skippedCount: records.length - insertedCount };
}

export async function updateRegistrationStatus(
  identifier: {
    ticketCode?: string;
    famgatewayOrderId?: string;
    transactionId?: string;
    id?: string;
  },
  status: "confirmed" | "pending_verification" | "failed" | "rejected",
  confirmedUtr?: string,
): Promise<boolean> {
  let updated = false;

  // 1. PRIMARY UPDATE: Supabase Cloud Database
  const supa = await getSupabaseAdminClient();
  if (supa) {
    try {
      const updateData: {
        payment_status: DbRegistration["payment_status"];
        transaction_id?: string;
      } = {
        payment_status: status,
      };
      if (confirmedUtr && confirmedUtr.trim()) {
        updateData.transaction_id = confirmedUtr.trim();
      }
      const filters: Array<[string, string]> = [];
      if (identifier.id) filters.push(["id", identifier.id]);
      if (identifier.ticketCode) filters.push(["ticket_code", identifier.ticketCode]);
      if (identifier.famgatewayOrderId && supaExtendedColsSupported) {
        filters.push(["famgateway_order_id", identifier.famgatewayOrderId]);
      }
      if (identifier.transactionId) filters.push(["transaction_id", identifier.transactionId]);

      for (const [col, val] of filters) {
        const { data: updatedRows, error: updErr } = await supa
          .from("registrations")
          .update(updateData)
          .eq(col, val)
          .select("id");
        if (!updErr && updatedRows && updatedRows.length > 0) {
          updated = true;
          break;
        }
      }
    } catch (supaErr) {
      console.warn("[DB Server] Supabase primary update error:", supaErr);
    }
  }

  // 2. SECONDARY DUAL-WRITE: Local PostgreSQL
  const pool = await getPool();
  if (pool) {
    try {
      const rows = await withTransaction("update_registration_status", async (tx) => {
        return await tx`
          UPDATE public.registrations
          SET payment_status = ${status},
              transaction_id = COALESCE(NULLIF(${confirmedUtr || ""}, ''), transaction_id)
          WHERE (${identifier.id ? tx`id::text = ${identifier.id}` : tx`false`})
             OR (${identifier.ticketCode ? tx`ticket_code = ${identifier.ticketCode}` : tx`false`})
             OR (${identifier.famgatewayOrderId ? tx`famgateway_order_id = ${identifier.famgatewayOrderId}` : tx`false`})
             OR (${identifier.transactionId ? tx`transaction_id = ${identifier.transactionId}` : tx`false`})
          RETURNING id;
        `;
      });
      if (rows && rows.length > 0) {
        updated = true;
        void refreshRegistrationStatsView(true);
      }
    } catch (err) {
      console.warn("[DB Server] Local Postgres dual-write update error:", err);
    }
  }

  // 3. SECONDARY DUAL-WRITE: Local JSON ledger
  const locals = readLocalRegistrations();
  let localChanged = false;
  for (const r of locals) {
    const match =
      (identifier.id && r.id === identifier.id) ||
      (identifier.ticketCode && r.ticket_code === identifier.ticketCode) ||
      (identifier.famgatewayOrderId && r.famgateway_order_id === identifier.famgatewayOrderId) ||
      (identifier.transactionId && r.transaction_id === identifier.transactionId);

    if (match) {
      r.payment_status = status;
      if (confirmedUtr && confirmedUtr.trim()) {
        r.transaction_id = confirmedUtr.trim();
      }
      localChanged = true;
      updated = true;
    }
  }
  if (localChanged) {
    writeLocalRegistrations(locals);
  }

  return updated;
}

/**
 * Bulk status update: Supabase Primary + batched SQL VALUES join in Secondary LocalDB.
 */
export async function updateRegistrationsStatusBulk(
  updates: Array<{
    id: string;
    status: "confirmed" | "pending_verification" | "failed" | "rejected";
  }>,
): Promise<{ ok: boolean; updatedCount: number }> {
  if (updates.length === 0) return { ok: true, updatedCount: 0 };

  let updatedCount = 0;

  // 1. PRIMARY BULK UPDATE: Supabase grouped by target status
  const supa = await getSupabaseAdminClient();
  if (supa) {
    try {
      const byStatus = new Map<string, string[]>();
      for (const u of updates) {
        const list = byStatus.get(u.status) || [];
        list.push(u.id);
        byStatus.set(u.status, list);
      }
      const results = await Promise.all(
        Array.from(byStatus.entries()).map(([status, ids]) =>
          supa.from("registrations").update({ payment_status: status }).in("id", ids).select("id"),
        ),
      );
      for (const res of results) {
        if (!res.error && res.data) {
          updatedCount += res.data.length;
        }
      }
    } catch (supaErr) {
      console.warn("[DB Server] Supabase bulk update error:", supaErr);
    }
  }

  // 2. SECONDARY DUAL-WRITE: Local PostgreSQL batched VALUES update
  const pool = await getPool();
  if (pool) {
    try {
      const tuples = updates.map((u) => [u.id, u.status]);
      const rows = await withTransaction("bulk_update_registrations_status", async (tx) => {
        return await tx`
          UPDATE public.registrations AS r
          SET payment_status = v.status
          FROM (VALUES ${tx(tuples)}) AS v(id, status)
          WHERE r.id::text = v.id
          RETURNING r.id;
        `;
      });
      if (rows) {
        updatedCount = Math.max(updatedCount, rows.length);
        if (rows.length > 0) void refreshRegistrationStatsView(true);
      }
    } catch (err) {
      console.warn("[DB Server] Local Postgres bulk update error:", err);
    }
  }

  // 3. SECONDARY DUAL-WRITE: Local JSON ledger
  const updateMap = new Map(updates.map((u) => [u.id, u.status]));
  const locals = readLocalRegistrations();
  let localChanged = false;
  let localUpdated = 0;
  for (const r of locals) {
    const next = updateMap.get(r.id);
    if (next) {
      r.payment_status = next;
      localChanged = true;
      localUpdated++;
    }
  }
  if (localChanged) writeLocalRegistrations(locals);

  return { ok: true, updatedCount: Math.max(updatedCount, localUpdated) };
}

/**
 * Selective column fetch for a single payment screenshot (Supabase Primary -> LocalDB Secondary).
 */
export async function fetchRegistrationScreenshotById(id: string): Promise<string> {
  if (!id) return "";

  const supa = await getSupabaseAdminClient();
  if (supa) {
    try {
      const { data } = await supa
        .from("registrations")
        .select("payment_screenshot")
        .eq("id", id)
        .limit(1);
      if (data && data[0]?.payment_screenshot) {
        return String(data[0].payment_screenshot);
      }
    } catch {
      // fall through
    }
  }

  const pool = await getPool();
  if (pool) {
    try {
      await ensurePostgresSchema(pool);
      const rows = await timedQuery(
        "registrations.fetch_screenshot",
        () =>
          pool`
          SELECT payment_screenshot
          FROM public.registrations
          WHERE id::text = ${id}
          LIMIT 1;
        `,
      );
      if (rows.length > 0 && rows[0]?.["payment_screenshot"]) {
        return String(rows[0]["payment_screenshot"]);
      }
    } catch {
      // fall through
    }
  }

  const locals = readLocalRegistrations();
  return locals.find((r) => r.id === id)?.payment_screenshot || "";
}

function buildFilteredLocalRegistrations(opts: {
  status?: string;
  track?: string;
  gateway?: string;
  search?: string;
  includeScreenshots?: boolean;
}): DbRegistration[] {
  const q = (opts.search || "").toLowerCase().trim();
  return readLocalRegistrations()
    .filter((r) => {
      const gw = inferGateway(r as unknown as Record<string, unknown>);
      const matchesStatus =
        !opts.status ||
        opts.status === "all" ||
        r.payment_status === opts.status ||
        (opts.status === "pending" && r.payment_status === "pending_verification");
      const matchesTrack = !opts.track || opts.track === "all" || r.track === opts.track;
      const matchesGateway = !opts.gateway || opts.gateway === "all" || gw === opts.gateway;
      const matchesSearch =
        !q ||
        r.name?.toLowerCase().includes(q) ||
        r.college?.toLowerCase().includes(q) ||
        r.email?.toLowerCase().includes(q) ||
        r.phone?.includes(q) ||
        r.ticket_code?.toLowerCase().includes(q) ||
        r.transaction_id?.toLowerCase().includes(q) ||
        (r.famgateway_order_id && r.famgateway_order_id.toLowerCase().includes(q));
      return matchesStatus && matchesTrack && matchesGateway && matchesSearch;
    })
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
    .map((r) => ({
      ...r,
      payment_gateway: inferGateway(r as unknown as Record<string, unknown>),
      ocr_status: r.ocr_status || "unverified",
      ocr_notes: r.ocr_notes || "",
      has_screenshot: Boolean(r.payment_screenshot),
      payment_screenshot: opts.includeScreenshots ? r.payment_screenshot || "" : "",
    }));
}

/**
 * Keyset / cursor-based pagination over registrations with selective column projection.
 * Uses composite index `(created_at DESC, id DESC)` for O(log N) seeks regardless of page depth.
 */
export async function fetchRegistrationsCursorPage(opts?: {
  cursorCreatedAt?: string | null;
  cursorId?: string | null;
  limit?: number;
  status?: string;
  track?: string;
  gateway?: string;
  search?: string;
  includeScreenshots?: boolean;
}): Promise<CursorPageResult<DbRegistration>> {
  const limit = Math.max(1, Math.min(200, opts?.limit ?? 50));
  const includeScreenshots = opts?.includeScreenshots ?? false;
  const statusFilter =
    opts?.status === "pending"
      ? "pending_verification"
      : opts?.status && opts.status !== "all"
        ? opts.status
        : null;
  const trackFilter = opts?.track && opts.track !== "all" ? opts.track : null;
  const gatewayFilter = opts?.gateway && opts.gateway !== "all" ? opts.gateway : null;
  const searchTerm = opts?.search?.trim() ? `%${opts.search.trim()}%` : null;

  // 1. PRIMARY READ: Supabase Cloud Database (selective projection + keyset cursor)
  const supa = await getSupabaseAdminClient();
  if (supa) {
    try {
      const runSupaCursor = async (cols: string) => {
        let q = supa
          .from("registrations")
          .select(cols)
          .order("created_at", { ascending: false })
          .order("id", { ascending: false })
          .limit(limit + 1);
        if (statusFilter) q = q.eq("payment_status", statusFilter);
        if (trackFilter) q = q.eq("track", trackFilter);
        if (gatewayFilter && supaExtendedColsSupported) q = q.eq("payment_gateway", gatewayFilter);
        if (searchTerm) {
          q = q.or(
            `name.ilike.${searchTerm},college.ilike.${searchTerm},email.ilike.${searchTerm},phone.ilike.${searchTerm},ticket_code.ilike.${searchTerm},transaction_id.ilike.${searchTerm}`,
          );
        }
        if (opts?.cursorCreatedAt && opts?.cursorId) {
          q = q.or(
            `created_at.lt.${opts.cursorCreatedAt},and(created_at.eq.${opts.cursorCreatedAt},id.lt.${opts.cursorId})`,
          );
        }
        return await q;
      };

      let { data, error } = await runSupaCursor(getSupaSelectCols(includeScreenshots));
      if (error && isSupaMissingColumnError(error)) {
        supaExtendedColsSupported = false;
        const retry = await runSupaCursor(
          includeScreenshots ? `${SUPA_BASE_COLS}, payment_screenshot` : SUPA_BASE_COLS,
        );
        data = retry.data as unknown as typeof data;
        error = retry.error;
      }

      if (!error && data) {
        const rawList = data as unknown as Array<Record<string, unknown>>;
        const hasMore = rawList.length > limit;
        const slice = hasMore ? rawList.slice(0, limit) : rawList;
        let items = slice.map((r) => mapSupaRegistrationRow(r, includeScreenshots));
        if (gatewayFilter && !supaExtendedColsSupported) {
          items = items.filter((r) => r.payment_gateway === gatewayFilter);
        }
        const last = items[items.length - 1];
        return {
          items,
          hasMore,
          nextCursor: hasMore && last ? { createdAt: last.created_at, id: last.id } : null,
          source: "Supabase Cloud Database (Primary · Cursor)",
        };
      }
    } catch (supaErr) {
      console.warn("[DB Server] Supabase cursor pagination error:", supaErr);
    }
  }

  // 2. SECONDARY FALLBACK: Local PostgreSQL
  const pool = await getPool();
  if (pool) {
    try {
      await ensurePostgresSchema(pool);
      const rows = await timedQuery(
        "registrations.cursor_page",
        () =>
          pool`
          SELECT id, name, college, phone, email, team_size, track, event_slug,
                 COALESCE(ticket_code, '') AS ticket_code,
                 COALESCE(team_members, '') AS team_members,
                 COALESCE(amount, team_size * 1) AS amount,
                 COALESCE(transaction_id, '') AS transaction_id,
                 COALESCE(famgateway_order_id, '') AS famgateway_order_id,
                 COALESCE(payment_gateway, 'famgateway') AS payment_gateway,
                 ${includeScreenshots ? pool`COALESCE(payment_screenshot, '') AS payment_screenshot,` : pool`'' AS payment_screenshot,`}
                 (COALESCE(payment_screenshot, '') <> '') AS has_screenshot,
                 COALESCE(ocr_status, 'unverified') AS ocr_status,
                 COALESCE(ocr_notes, '') AS ocr_notes,
                 COALESCE(payment_status, 'pending_verification') AS payment_status,
                 created_at
          FROM public.registrations
          WHERE (${statusFilter ? pool`payment_status = ${statusFilter}` : pool`true`})
            AND (${trackFilter ? pool`track = ${trackFilter}` : pool`true`})
            AND (${gatewayFilter ? pool`payment_gateway = ${gatewayFilter}` : pool`true`})
            AND (${
              searchTerm
                ? pool`(name ILIKE ${searchTerm} OR college ILIKE ${searchTerm} OR email ILIKE ${searchTerm} OR phone ILIKE ${searchTerm} OR ticket_code ILIKE ${searchTerm} OR transaction_id ILIKE ${searchTerm} OR famgateway_order_id ILIKE ${searchTerm})`
                : pool`true`
            })
            AND (${
              opts?.cursorCreatedAt && opts?.cursorId
                ? pool`(created_at, id) < (${opts.cursorCreatedAt}::timestamptz, ${opts.cursorId}::uuid)`
                : pool`true`
            })
          ORDER BY created_at DESC, id DESC
          LIMIT ${limit + 1};
        `,
      );

      const hasMore = rows.length > limit;
      const slice = hasMore ? rows.slice(0, limit) : rows;
      const items = slice.map((r) => mapPgRegistrationRow(r, undefined, includeScreenshots));
      const last = items[items.length - 1];

      return {
        items,
        hasMore,
        nextCursor: hasMore && last ? { createdAt: last.created_at, id: last.id } : null,
        source: "PostgreSQL Database (Pooled · Cursor)",
      };
    } catch (err) {
      console.warn("[DB Server] Postgres cursor pagination error:", err);
    }
  }

  // Fallback to local ledger cursor slice
  const filtered = buildFilteredLocalRegistrations({
    status: opts?.status,
    track: opts?.track,
    gateway: opts?.gateway,
    search: opts?.search,
    includeScreenshots,
  });
  let startIdx = 0;
  if (opts?.cursorCreatedAt && opts?.cursorId) {
    const idx = filtered.findIndex(
      (r) => r.created_at === opts.cursorCreatedAt && r.id === opts.cursorId,
    );
    if (idx >= 0) startIdx = idx + 1;
  }
  const slice = filtered.slice(startIdx, startIdx + limit);
  const hasMore = startIdx + limit < filtered.length;
  const last = slice[slice.length - 1];

  return {
    items: slice,
    hasMore,
    nextCursor: hasMore && last ? { createdAt: last.created_at, id: last.id } : null,
    source: "Local Persistent Ledger",
  };
}

/**
 * Offset pagination using single-pass `COUNT(*) OVER()` window function (avoids separate count query).
 */
export async function fetchRegistrationsOffsetPage(opts?: {
  page?: number;
  pageSize?: number;
  status?: string;
  track?: string;
  search?: string;
  includeScreenshots?: boolean;
}): Promise<OffsetPageResult<DbRegistration>> {
  const page = Math.max(1, Math.floor(opts?.page ?? 1));
  const pageSize = Math.max(1, Math.min(200, Math.floor(opts?.pageSize ?? 25)));
  const offset = (page - 1) * pageSize;
  const includeScreenshots = opts?.includeScreenshots ?? false;
  const statusFilter =
    opts?.status === "pending"
      ? "pending_verification"
      : opts?.status && opts.status !== "all"
        ? opts.status
        : null;
  const trackFilter = opts?.track && opts.track !== "all" ? opts.track : null;
  const searchTerm = opts?.search?.trim() ? `%${opts.search.trim()}%` : null;

  // 1. PRIMARY READ: Supabase Cloud Database
  const supa = await getSupabaseAdminClient();
  if (supa) {
    try {
      const runSupaOffset = async (cols: string) => {
        let q = supa
          .from("registrations")
          .select(cols, { count: "exact" })
          .order("created_at", { ascending: false })
          .order("id", { ascending: false })
          .range(offset, offset + pageSize - 1);
        if (statusFilter) q = q.eq("payment_status", statusFilter);
        if (trackFilter) q = q.eq("track", trackFilter);
        if (searchTerm) {
          q = q.or(
            `name.ilike.${searchTerm},college.ilike.${searchTerm},email.ilike.${searchTerm},phone.ilike.${searchTerm},ticket_code.ilike.${searchTerm},transaction_id.ilike.${searchTerm}`,
          );
        }
        return await q;
      };

      let { data, count, error } = await runSupaOffset(getSupaSelectCols(includeScreenshots));
      if (error && isSupaMissingColumnError(error)) {
        supaExtendedColsSupported = false;
        const retry = await runSupaOffset(
          includeScreenshots ? `${SUPA_BASE_COLS}, payment_screenshot` : SUPA_BASE_COLS,
        );
        data = retry.data as unknown as typeof data;
        count = retry.count;
        error = retry.error;
      }

      if (!error && data) {
        const totalCount = Number(count ?? data.length);
        const items = (data as unknown as Array<Record<string, unknown>>).map((r) =>
          mapSupaRegistrationRow(r, includeScreenshots),
        );
        return {
          items,
          totalCount,
          page,
          pageSize,
          totalPages: Math.max(1, Math.ceil(totalCount / pageSize)),
          source: "Supabase Cloud Database (Primary · Offset)",
        };
      }
    } catch (supaErr) {
      console.warn("[DB Server] Supabase offset pagination error:", supaErr);
    }
  }

  // 2. SECONDARY FALLBACK: Local PostgreSQL
  const pool = await getPool();
  if (pool) {
    try {
      await ensurePostgresSchema(pool);
      const rows = await timedQuery(
        "registrations.offset_page",
        () =>
          pool`
          SELECT id, name, college, phone, email, team_size, track, event_slug,
                 COALESCE(ticket_code, '') AS ticket_code,
                 COALESCE(team_members, '') AS team_members,
                 COALESCE(amount, team_size * 1) AS amount,
                 COALESCE(transaction_id, '') AS transaction_id,
                 COALESCE(famgateway_order_id, '') AS famgateway_order_id,
                 COALESCE(payment_gateway, 'famgateway') AS payment_gateway,
                 ${includeScreenshots ? pool`COALESCE(payment_screenshot, '') AS payment_screenshot,` : pool`'' AS payment_screenshot,`}
                 (COALESCE(payment_screenshot, '') <> '') AS has_screenshot,
                 COALESCE(ocr_status, 'unverified') AS ocr_status,
                 COALESCE(ocr_notes, '') AS ocr_notes,
                 COALESCE(payment_status, 'pending_verification') AS payment_status,
                 created_at,
                 COUNT(*) OVER()::int AS _total_count
          FROM public.registrations
          WHERE (${statusFilter ? pool`payment_status = ${statusFilter}` : pool`true`})
            AND (${trackFilter ? pool`track = ${trackFilter}` : pool`true`})
            AND (${
              searchTerm
                ? pool`(name ILIKE ${searchTerm} OR college ILIKE ${searchTerm} OR email ILIKE ${searchTerm} OR phone ILIKE ${searchTerm} OR ticket_code ILIKE ${searchTerm} OR transaction_id ILIKE ${searchTerm})`
                : pool`true`
            })
          ORDER BY created_at DESC, id DESC
          LIMIT ${pageSize} OFFSET ${offset};
        `,
      );

      const totalCount = rows.length > 0 ? Number(rows[0]!["_total_count"] || 0) : 0;
      const items = rows.map((r) => mapPgRegistrationRow(r, undefined, includeScreenshots));
      return {
        items,
        totalCount,
        page,
        pageSize,
        totalPages: Math.max(1, Math.ceil(totalCount / pageSize)),
        source: "PostgreSQL Database (Pooled · Offset)",
      };
    } catch (err) {
      console.warn("[DB Server] Postgres offset pagination error:", err);
    }
  }

  const filtered = buildFilteredLocalRegistrations({
    status: opts?.status,
    track: opts?.track,
    search: opts?.search,
    includeScreenshots,
  });
  const totalCount = filtered.length;
  return {
    items: filtered.slice(offset, offset + pageSize),
    totalCount,
    page,
    pageSize,
    totalPages: Math.max(1, Math.ceil(totalCount / pageSize)),
    source: "Local Persistent Ledger",
  };
}

function summarizeRegistrationsRows(
  rows: Array<Record<string, unknown>>,
  source: RegistrationStatsSummary["source"],
): RegistrationStatsSummary {
  const byTrackMap = new Map<
    string,
    { track: string; totalCount: number; confirmedCount: number; revenue: number }
  >();
  const byGatewayMap = new Map<
    PaymentGatewayType,
    {
      gateway: PaymentGatewayType;
      totalCount: number;
      confirmedCount: number;
      pendingCount: number;
      confirmedRevenue: number;
      totalAmount: number;
    }
  >();
  let confirmedCount = 0;
  let pendingCount = 0;
  let rejectedCount = 0;
  let totalRevenue = 0;
  let totalParticipants = 0;

  for (const r of rows) {
    const tr = String(r["track"] || "") || "General";
    const gw = inferGateway(r);
    const amt = Number(r["amount"] || 0);
    const status = String(r["payment_status"] || "");

    const entry = byTrackMap.get(tr) || {
      track: tr,
      totalCount: 0,
      confirmedCount: 0,
      revenue: 0,
    };
    const gwEntry = byGatewayMap.get(gw) || {
      gateway: gw,
      totalCount: 0,
      confirmedCount: 0,
      pendingCount: 0,
      confirmedRevenue: 0,
      totalAmount: 0,
    };

    entry.totalCount++;
    gwEntry.totalCount++;
    gwEntry.totalAmount += amt;
    totalParticipants += Number(r["team_size"] || 1);

    if (status === "confirmed") {
      confirmedCount++;
      entry.confirmedCount++;
      gwEntry.confirmedCount++;
      totalRevenue += amt;
      entry.revenue += amt;
      gwEntry.confirmedRevenue += amt;
    } else if (status === "pending_verification") {
      pendingCount++;
      gwEntry.pendingCount++;
    } else if (status === "rejected") {
      rejectedCount++;
    }
    byTrackMap.set(tr, entry);
    byGatewayMap.set(gw, gwEntry);
  }

  return {
    totalCount: rows.length,
    confirmedCount,
    pendingCount,
    rejectedCount,
    totalRevenue,
    totalParticipants,
    source,
    byTrack: Array.from(byTrackMap.values()),
    byGateway: Array.from(byGatewayMap.values()),
  };
}

/**
 * Aggregate KPI query: Supabase Primary -> Local Postgres MV / single-pass FILTER -> Local JSON.
 */
export async function getRegistrationAggregateStats(): Promise<RegistrationStatsSummary> {
  // 1. PRIMARY READ: Supabase Cloud Database (lightweight column projection, no screenshot blobs)
  const supa = await getSupabaseAdminClient();
  if (supa) {
    try {
      const cols = supaExtendedColsSupported
        ? "track, amount, team_size, payment_status, transaction_id, famgateway_order_id, payment_gateway"
        : "track, amount, team_size, payment_status, transaction_id";
      let { data, error } = await supa.from("registrations").select(cols);
      if (error && isSupaMissingColumnError(error)) {
        supaExtendedColsSupported = false;
        const retry = await supa
          .from("registrations")
          .select("track, amount, team_size, payment_status, transaction_id");
        data = retry.data as unknown as typeof data;
        error = retry.error;
      }
      if (!error && data) {
        return summarizeRegistrationsRows(
          data as unknown as Array<Record<string, unknown>>,
          "supabase",
        );
      }
    } catch (supaErr) {
      console.warn("[DB Server] Supabase aggregate stats error:", supaErr);
    }
  }

  // 2. SECONDARY FALLBACK: Local PostgreSQL Materialized Views
  const pool = await getPool();
  if (pool) {
    try {
      await ensurePostgresSchema(pool);
      const [mvRows, gwMvRows] = await Promise.all([
        timedQuery(
          "stats.materialized_view",
          () =>
            pool`
            SELECT track, total_count, confirmed_count, pending_count, rejected_count,
                   confirmed_revenue, total_participants
            FROM public.mv_registration_stats;
          `,
        ),
        timedQuery(
          "stats.gateway_materialized_view",
          () =>
            pool`
            SELECT payment_gateway, total_count, confirmed_count, pending_count,
                   confirmed_revenue, total_amount
            FROM public.mv_gateway_stats;
          `,
        ).catch(() => []),
      ]);

      const byGateway = (gwMvRows || []).map((g) => ({
        gateway: inferGateway(g),
        totalCount: Number(g["total_count"] || 0),
        confirmedCount: Number(g["confirmed_count"] || 0),
        pendingCount: Number(g["pending_count"] || 0),
        confirmedRevenue: Number(g["confirmed_revenue"] || 0),
        totalAmount: Number(g["total_amount"] || 0),
      }));

      if (mvRows.length > 0) {
        let totalCount = 0;
        let confirmedCount = 0;
        let pendingCount = 0;
        let rejectedCount = 0;
        let totalRevenue = 0;
        let totalParticipants = 0;
        const byTrackMap = new Map<
          string,
          { track: string; totalCount: number; confirmedCount: number; revenue: number }
        >();

        for (const r of mvRows) {
          const tc = Number(r["total_count"] || 0);
          const cc = Number(r["confirmed_count"] || 0);
          const pc = Number(r["pending_count"] || 0);
          const rc = Number(r["rejected_count"] || 0);
          const rev = Number(r["confirmed_revenue"] || 0);
          const part = Number(r["total_participants"] || 0);
          const tr = String(r["track"] || "General");

          totalCount += tc;
          confirmedCount += cc;
          pendingCount += pc;
          rejectedCount += rc;
          totalRevenue += rev;
          totalParticipants += part;

          const existing = byTrackMap.get(tr) || {
            track: tr,
            totalCount: 0,
            confirmedCount: 0,
            revenue: 0,
          };
          existing.totalCount += tc;
          existing.confirmedCount += cc;
          existing.revenue += rev;
          byTrackMap.set(tr, existing);
        }

        return {
          totalCount,
          confirmedCount,
          pendingCount,
          rejectedCount,
          totalRevenue,
          totalParticipants,
          source: "materialized_view",
          byTrack: Array.from(byTrackMap.values()),
          byGateway,
        };
      }

      // Single-pass FILTER aggregate fallback if MV has not been refreshed yet
      const [aggRows, gwRows] = await Promise.all([
        timedQuery(
          "stats.single_pass_aggregate",
          () =>
            pool`
            SELECT
              COUNT(*)::int AS total_count,
              COUNT(*) FILTER (WHERE payment_status = 'confirmed')::int AS confirmed_count,
              COUNT(*) FILTER (WHERE payment_status = 'pending_verification')::int AS pending_count,
              COUNT(*) FILTER (WHERE payment_status = 'rejected')::int AS rejected_count,
              COALESCE(SUM(amount) FILTER (WHERE payment_status = 'confirmed'), 0)::bigint AS confirmed_revenue,
              COALESCE(SUM(team_size), 0)::bigint AS total_participants
            FROM public.registrations;
          `,
        ),
        timedQuery(
          "stats.gateway_aggregate",
          () =>
            pool`
            SELECT
              COALESCE(NULLIF(TRIM(payment_gateway), ''), 'famgateway') AS payment_gateway,
              COUNT(*)::int AS total_count,
              COUNT(*) FILTER (WHERE payment_status = 'confirmed')::int AS confirmed_count,
              COUNT(*) FILTER (WHERE payment_status = 'pending_verification')::int AS pending_count,
              COALESCE(SUM(amount) FILTER (WHERE payment_status = 'confirmed'), 0)::bigint AS confirmed_revenue,
              COALESCE(SUM(amount), 0)::bigint AS total_amount
            FROM public.registrations
            GROUP BY 1;
          `,
        ).catch(() => []),
      ]);
      const agg = aggRows[0] || {};
      return {
        totalCount: Number(agg["total_count"] || 0),
        confirmedCount: Number(agg["confirmed_count"] || 0),
        pendingCount: Number(agg["pending_count"] || 0),
        rejectedCount: Number(agg["rejected_count"] || 0),
        totalRevenue: Number(agg["confirmed_revenue"] || 0),
        totalParticipants: Number(agg["total_participants"] || 0),
        source: "aggregate_query",
        byTrack: [],
        byGateway: (gwRows || []).map((g) => ({
          gateway: inferGateway(g),
          totalCount: Number(g["total_count"] || 0),
          confirmedCount: Number(g["confirmed_count"] || 0),
          pendingCount: Number(g["pending_count"] || 0),
          confirmedRevenue: Number(g["confirmed_revenue"] || 0),
          totalAmount: Number(g["total_amount"] || 0),
        })),
      };
    } catch (err) {
      console.warn("[DB Server] Aggregate stats query error:", err);
    }
  }

  const locals = readLocalRegistrations();
  return summarizeRegistrationsRows(
    locals as unknown as Array<Record<string, unknown>>,
    "local_ledger",
  );
}

export async function insertContactMessage(data: {
  name: string;
  email: string;
  message: string;
}): Promise<boolean> {
  let saved = false;

  // 1. PRIMARY WRITE: Supabase (Service Role -> anon fallback)
  let supaSaved = false;
  const supaAdmin = await getSupabaseAdminClient();
  if (supaAdmin) {
    try {
      const { error } = await supaAdmin.from("contact_messages").insert(data);
      if (!error) {
        saved = true;
        supaSaved = true;
      }
    } catch {
      // ignore
    }
  }

  if (!supaSaved) {
    try {
      const { supabase } = await import("@/integrations/supabase/client");
      const { error } = await supabase.from("contact_messages").insert(data);
      if (!error) saved = true;
    } catch {
      // optional
    }
  }

  // 2. SECONDARY DUAL-WRITE: Local PostgreSQL
  const pool = await getPool();
  if (pool) {
    try {
      await ensurePostgresSchema(pool);
      await timedQuery(
        "contact_messages.insert",
        () =>
          pool`
          INSERT INTO public.contact_messages (name, email, message)
          VALUES (${data.name}, ${data.email}, ${data.message});
        `,
      );
      saved = true;
    } catch (err) {
      console.warn("[Contact] Local Postgres dual-write error:", err);
    }
  }

  return saved;
}

export async function fetchContactMessagesPage(opts?: {
  limit?: number;
  cursorCreatedAt?: string | null;
  cursorId?: string | null;
}): Promise<{ items: DbContactMessage[]; hasMore: boolean }> {
  const limit = Math.max(1, Math.min(200, opts?.limit ?? 100));

  // 1. PRIMARY READ: Supabase
  const supa = await getSupabaseAdminClient();
  if (supa) {
    try {
      let q = supa
        .from("contact_messages")
        .select("id, name, email, message, created_at")
        .order("created_at", { ascending: false })
        .limit(limit + 1);
      if (opts?.cursorCreatedAt) {
        q = q.lt("created_at", opts.cursorCreatedAt);
      }
      const { data, error } = await q;
      if (!error && data) {
        const hasMore = data.length > limit;
        const slice = hasMore ? data.slice(0, limit) : data;
        return {
          items: slice as unknown as DbContactMessage[],
          hasMore,
        };
      }
    } catch {
      // fall through
    }
  }

  // 2. SECONDARY FALLBACK: Local PostgreSQL
  const pool = await getPool();
  if (pool) {
    try {
      await ensurePostgresSchema(pool);
      const rows = await timedQuery(
        "contact_messages.cursor_page",
        () =>
          pool`
          SELECT id, name, email, message, created_at
          FROM public.contact_messages
          WHERE (${
            opts?.cursorCreatedAt && opts?.cursorId
              ? pool`(created_at, id) < (${opts.cursorCreatedAt}::timestamptz, ${opts.cursorId}::uuid)`
              : pool`true`
          })
          ORDER BY created_at DESC, id DESC
          LIMIT ${limit + 1};
        `,
      );
      const hasMore = rows.length > limit;
      const items = (hasMore ? rows.slice(0, limit) : rows).map((r) => ({
        id: String(r["id"]),
        name: String(r["name"] || ""),
        email: String(r["email"] || ""),
        message: String(r["message"] || ""),
        created_at: new Date(String(r["created_at"] || Date.now())).toISOString(),
      }));
      return { items, hasMore };
    } catch (err) {
      console.warn("[DB Server] Contact messages query error:", err);
    }
  }

  return { items: [], hasMore: false };
}

/**
 * Single batched fetch for the Admin Portal: runs cursor registrations + aggregate KPIs +
 * contact messages concurrently over the shared pool (eliminates N+1 and sequential round-trips).
 */
export async function fetchAdminDashboardBatch(opts?: {
  limit?: number;
  cursorCreatedAt?: string | null;
  cursorId?: string | null;
  status?: string;
  track?: string;
  gateway?: string;
  search?: string;
}) {
  const [regPage, stats, msgPage] = await Promise.all([
    fetchRegistrationsCursorPage({
      limit: opts?.limit ?? 50,
      cursorCreatedAt: opts?.cursorCreatedAt,
      cursorId: opts?.cursorId,
      status: opts?.status,
      track: opts?.track,
      gateway: opts?.gateway,
      search: opts?.search,
      includeScreenshots: false,
    }),
    getRegistrationAggregateStats(),
    fetchContactMessagesPage({ limit: 100 }),
  ]);

  return {
    registrations: regPage.items,
    hasMoreRegistrations: regPage.hasMore,
    nextCursor: regPage.nextCursor,
    stats,
    messages: msgPage.items,
    source: regPage.source,
    warning: regPage.warning,
  };
}

/**
 * Fetches registrations created within the trailing `hours` window (default 24h) for daily reports.
 */
export async function fetchRegistrationsInWindow(hours = 24): Promise<DbRegistration[]> {
  const safeHours = Math.max(1, Math.min(720, Math.floor(hours)));
  const cutoffIso = new Date(Date.now() - safeHours * 60 * 60 * 1000).toISOString();

  // 1. PRIMARY READ: Supabase
  const supa = await getSupabaseAdminClient();
  if (supa) {
    try {
      let { data, error } = await supa
        .from("registrations")
        .select(getSupaSelectCols(false))
        .gte("created_at", cutoffIso)
        .order("created_at", { ascending: false });
      if (error && isSupaMissingColumnError(error)) {
        supaExtendedColsSupported = false;
        const retry = await supa
          .from("registrations")
          .select(SUPA_BASE_COLS)
          .gte("created_at", cutoffIso)
          .order("created_at", { ascending: false });
        data = retry.data as unknown as typeof data;
        error = retry.error;
      }
      if (!error && data) {
        return (data as unknown as Array<Record<string, unknown>>).map((r) =>
          mapSupaRegistrationRow(r, false),
        );
      }
    } catch (supaErr) {
      console.warn("[DB Server] Supabase window query error:", supaErr);
    }
  }

  // 2. SECONDARY FALLBACK: Local PostgreSQL
  const pool = await getPool();
  if (pool) {
    try {
      await ensurePostgresSchema(pool);
      const rows = await timedQuery(
        "registrations.window_24h",
        () =>
          pool`
          SELECT id, name, college, phone, email, team_size, track, event_slug,
                 COALESCE(ticket_code, '') AS ticket_code,
                 COALESCE(team_members, '') AS team_members,
                 COALESCE(amount, team_size * 1) AS amount,
                 COALESCE(transaction_id, '') AS transaction_id,
                 COALESCE(famgateway_order_id, '') AS famgateway_order_id,
                 COALESCE(payment_gateway, 'famgateway') AS payment_gateway,
                 '' AS payment_screenshot,
                 (COALESCE(payment_screenshot, '') <> '') AS has_screenshot,
                 COALESCE(ocr_status, 'unverified') AS ocr_status,
                 COALESCE(ocr_notes, '') AS ocr_notes,
                 COALESCE(payment_status, 'pending_verification') AS payment_status,
                 created_at
          FROM public.registrations
          WHERE created_at >= ${cutoffIso}::timestamptz
          ORDER BY created_at DESC, id DESC;
        `,
      );
      return rows.map((r) => mapPgRegistrationRow(r, undefined, false));
    } catch (err) {
      console.warn("[DB Server] Window query error:", err);
    }
  }

  const cutoffMs = Date.now() - safeHours * 60 * 60 * 1000;
  return readLocalRegistrations()
    .filter((r) => new Date(r.created_at).getTime() >= cutoffMs)
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
    .map((r) => ({
      ...r,
      payment_gateway: inferGateway(r as unknown as Record<string, unknown>),
      ocr_status: r.ocr_status || "unverified",
      ocr_notes: r.ocr_notes || "",
      has_screenshot: Boolean(r.payment_screenshot),
      payment_screenshot: "",
    }));
}

export async function fetchAllRegistrationsWithMeta(opts?: {
  includeScreenshots?: boolean;
}): Promise<{
  registrations: DbRegistration[];
  source: string;
  warning?: string;
}> {
  const includeScreenshots = opts?.includeScreenshots ?? true;

  // 1. PRIMARY READ: Supabase Cloud Database (Service Role Key)
  const supa = await getSupabaseAdminClient();
  if (supa) {
    try {
      let { data, error } = await supa
        .from("registrations")
        .select(getSupaSelectCols(includeScreenshots))
        .order("created_at", { ascending: false });
      if (error && isSupaMissingColumnError(error)) {
        supaExtendedColsSupported = false;
        const retry = await supa
          .from("registrations")
          .select(includeScreenshots ? `${SUPA_BASE_COLS}, payment_screenshot` : SUPA_BASE_COLS)
          .order("created_at", { ascending: false });
        data = retry.data as unknown as typeof data;
        error = retry.error;
      }
      if (!error && data) {
        const mapped = (data as unknown as Array<Record<string, unknown>>).map((r) =>
          mapSupaRegistrationRow(r, includeScreenshots),
        );
        return { registrations: mapped, source: "Supabase Cloud Database (Primary)" };
      }
    } catch (supaErr) {
      console.warn("[DB Server] Supabase query error:", supaErr);
    }
  }

  // 2. SECONDARY FALLBACK: Local PostgreSQL
  const pool = await getPool();
  if (pool) {
    try {
      await ensurePostgresSchema(pool);
      const rows = await timedQuery(
        "registrations.fetch_all",
        () =>
          pool`
          SELECT id, name, college, phone, email, team_size, track, event_slug,
                 COALESCE(ticket_code, '') as ticket_code,
                 COALESCE(team_members, '') as team_members,
                 COALESCE(amount, team_size * 1) as amount,
                 COALESCE(transaction_id, '') as transaction_id,
                 COALESCE(famgateway_order_id, '') as famgateway_order_id,
                 COALESCE(payment_gateway, 'famgateway') as payment_gateway,
                 ${includeScreenshots ? pool`COALESCE(payment_screenshot, '') as payment_screenshot,` : pool`'' as payment_screenshot,`}
                 (COALESCE(payment_screenshot, '') <> '') as has_screenshot,
                 COALESCE(ocr_status, 'unverified') as ocr_status,
                 COALESCE(ocr_notes, '') as ocr_notes,
                 COALESCE(payment_status, 'pending_verification') as payment_status,
                 created_at
          FROM public.registrations
          ORDER BY created_at DESC, id DESC;
        `,
      );
      if (rows) {
        const localMap = new Map<string, DbRegistration>();
        for (const loc of readLocalRegistrations()) {
          localMap.set(loc.ticket_code, loc);
        }
        const mapped = rows.map((r) => mapPgRegistrationRow(r, localMap, includeScreenshots));
        return { registrations: mapped, source: "PostgreSQL Database (Secondary)" };
      }
    } catch (err) {
      console.warn("[DB Server] Postgres fetch error:", err);
    }
  }

  // 3. Fallback to Local Ephemeral Ledger
  const locals = readLocalRegistrations().map((r) => ({
    ...r,
    has_screenshot: Boolean(r.payment_screenshot),
    payment_screenshot: includeScreenshots ? r.payment_screenshot || "" : "",
  }));
  const isVercel = Boolean(process.env["VERCEL"] || process.env["NOW_REGION"]);
  return {
    registrations: locals,
    source: isVercel ? "Vercel Ephemeral (No Cloud DB Connected)" : "Local Persistent Ledger",
    warning: isVercel
      ? "No persistent database is connected to your Vercel deployment. Registrations on Vercel cannot persist across serverless restarts without DATABASE_URL or SUPABASE_SERVICE_ROLE_KEY configured in your Vercel Project Settings > Environment Variables."
      : undefined,
  };
}

export async function fetchAllRegistrations(): Promise<DbRegistration[]> {
  const result = await fetchAllRegistrationsWithMeta();
  return result.registrations;
}
