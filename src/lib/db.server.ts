import fs from "fs";
import path from "path";
import postgres from "postgres";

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
  payment_screenshot?: string;
  payment_status: "confirmed" | "pending_verification" | "failed" | "rejected";
  created_at: string;
}

const DATA_DIR = path.resolve(process.cwd(), "data");
const REGISTRATIONS_FILE = path.join(DATA_DIR, "registrations.json");
const CONFIRMED_PAYMENTS_FILE = path.join(DATA_DIR, "confirmed_payments.json");

function ensureDataFiles() {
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
  } catch (err) {
    console.warn("[DB Server] Failed to ensure data files:", err);
  }
}

ensureDataFiles();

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
    ensureDataFiles();
    fs.writeFileSync(REGISTRATIONS_FILE, JSON.stringify(regs, null, 2), "utf-8");
  } catch (err) {
    console.warn("[DB Server] Failed to write local registrations:", err);
  }
}

export function getConfirmedPayments(): Record<string, { utr?: string; amount?: number; timestamp: string }> {
  try {
    if (!fs.existsSync(CONFIRMED_PAYMENTS_FILE)) return {};
    const content = fs.readFileSync(CONFIRMED_PAYMENTS_FILE, "utf-8");
    return JSON.parse(content || "{}");
  } catch {
    return {};
  }
}

export function saveConfirmedPayment(orderId: string, utr?: string, amount?: number) {
  try {
    ensureDataFiles();
    const payments = getConfirmedPayments();
    payments[orderId.trim()] = {
      utr: utr ? utr.trim() : undefined,
      amount,
      timestamp: new Date().toISOString(),
    };
    if (utr && utr.trim()) {
      payments[utr.trim()] = {
        utr: utr.trim(),
        amount,
        timestamp: new Date().toISOString(),
      };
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

export async function getSql() {
  const candidates = [
    process.env["DATABASE_URL"],
    process.env["LOVABLE_DB_MIGRATION_URL"],
    "postgresql://postgres:postgres@172.22.0.2:5432/hackxclub",
    "postgresql://postgres:postgres@127.0.0.1:5432/hackxclub",
    "postgresql://postgres:postgres@localhost:5432/hackxclub",
  ].filter(Boolean) as string[];

  for (const url of candidates) {
    try {
      const isLocal =
        url.includes("localhost") ||
        url.includes("127.0.0.1") ||
        url.includes("172.") ||
        url.includes("@postgres:");
      const client = postgres(url, {
        max: 1,
        idle_timeout: 5,
        connect_timeout: 3,
        ssl: isLocal ? false : "require",
      });

      // Probe connection
      await client`SELECT 1 as test;`;
      return client;
    } catch {
      continue;
    }
  }

  return null;
}

export async function ensurePostgresSchema(sql: postgres.Sql) {
  try {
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
        payment_screenshot text,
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
        ADD COLUMN IF NOT EXISTS payment_screenshot text,
        ADD COLUMN IF NOT EXISTS payment_status text NOT NULL DEFAULT 'pending_verification';
    `.catch(() => {});

    await sql`
      CREATE TABLE IF NOT EXISTS public.contact_messages (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        name text NOT NULL,
        email text NOT NULL,
        message text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
    `;
  } catch (err) {
    console.warn("[DB Server] Ensure schema error:", err);
  }
}

export async function checkUtrAlreadyUsed(utr: string, excludeTicketCode?: string): Promise<boolean> {
  const cleanUtr = utr.trim().toLowerCase();
  if (!cleanUtr || cleanUtr === "placeholder" || cleanUtr.length < 5) {
    return false;
  }

  // Check file backup
  const locals = readLocalRegistrations();
  const fileMatch = locals.find(
    (r) =>
      r.transaction_id?.trim().toLowerCase() === cleanUtr &&
      r.ticket_code !== excludeTicketCode,
  );
  if (fileMatch) return true;

  // Check Postgres
  const sql = await getSql();
  if (sql) {
    try {
      const rows = await sql`
        SELECT id, ticket_code FROM public.registrations
        WHERE LOWER(TRIM(transaction_id)) = ${cleanUtr}
          AND (${excludeTicketCode ? sql`ticket_code != ${excludeTicketCode}` : sql`true`})
        LIMIT 1;
      `;
      await sql.end();
      return rows.length > 0;
    } catch {
      await sql.end().catch(() => {});
    }
  }

  return false;
}

export async function insertRegistrationRecord(
  reg: Omit<DbRegistration, "id" | "created_at">,
): Promise<{ ok: boolean; registration: DbRegistration; error?: string }> {
  const id = `reg_${Date.now().toString(36)}_${Math.random().toString(36).substring(2, 7)}`;
  const created_at = new Date().toISOString();
  const fullRecord: DbRegistration = {
    ...reg,
    id,
    created_at,
  };

  // 1. Save to local persistent storage first
  const locals = readLocalRegistrations();
  const existingIdx = locals.findIndex(
    (r) => r.ticket_code === reg.ticket_code || (reg.famgateway_order_id && r.famgateway_order_id === reg.famgateway_order_id),
  );
  if (existingIdx >= 0) {
    locals[existingIdx] = fullRecord;
  } else {
    locals.unshift(fullRecord);
  }
  writeLocalRegistrations(locals);

  // 2. Dual write to Postgres
  let postgresSaved = false;
  const sql = await getSql();
  if (sql) {
    try {
      await ensurePostgresSchema(sql);
      await sql`
        INSERT INTO public.registrations (
          name, college, phone, email, team_size, track, event_slug,
          ticket_code, team_members, amount, transaction_id, famgateway_order_id,
          payment_screenshot, payment_status
        )
        VALUES (
          ${reg.name}, ${reg.college}, ${reg.phone}, ${reg.email}, ${reg.team_size},
          ${reg.track || ""}, ${reg.event_slug}, ${reg.ticket_code}, ${reg.team_members || ""},
          ${reg.amount}, ${reg.transaction_id || ""}, ${reg.famgateway_order_id || ""},
          ${reg.payment_screenshot || ""}, ${reg.payment_status}
        );
      `;
      postgresSaved = true;
      await sql.end();
    } catch (dbErr) {
      console.warn("[DB Server] Postgres insert error:", dbErr);
      await sql.end().catch(() => {});
    }
  }

  return { ok: true, registration: fullRecord };
}

export async function updateRegistrationStatus(
  identifier: { ticketCode?: string; famgatewayOrderId?: string; transactionId?: string; id?: string },
  status: "confirmed" | "pending_verification" | "failed" | "rejected",
  confirmedUtr?: string,
): Promise<boolean> {
  let updated = false;

  // 1. Update local file
  const locals = readLocalRegistrations();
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
      updated = true;
    }
  }
  if (updated) {
    writeLocalRegistrations(locals);
  }

  // 2. Update Postgres
  const sql = await getSql();
  if (sql) {
    try {
      const rows = await sql`
        UPDATE public.registrations
        SET payment_status = ${status},
            transaction_id = COALESCE(NULLIF(${confirmedUtr || ""}, ''), transaction_id)
        WHERE (${identifier.id ? sql`id = ${identifier.id}` : sql`false`})
           OR (${identifier.ticketCode ? sql`ticket_code = ${identifier.ticketCode}` : sql`false`})
           OR (${identifier.famgatewayOrderId ? sql`famgateway_order_id = ${identifier.famgatewayOrderId}` : sql`false`})
           OR (${identifier.transactionId ? sql`transaction_id = ${identifier.transactionId}` : sql`false`})
        RETURNING id;
      `;
      if (rows.length > 0) updated = true;
      await sql.end();
    } catch (err) {
      console.warn("[DB Server] Postgres update error:", err);
      await sql.end().catch(() => {});
    }
  }

  return updated;
}

export async function fetchAllRegistrations(): Promise<DbRegistration[]> {
  const sql = await getSql();
  if (sql) {
    try {
      await ensurePostgresSchema(sql);
      const rows = await sql`
        SELECT id, name, college, phone, email, team_size, track, event_slug,
               COALESCE(ticket_code, '') as ticket_code,
               COALESCE(team_members, '') as team_members,
               COALESCE(amount, team_size * 1) as amount,
               COALESCE(transaction_id, '') as transaction_id,
               COALESCE(famgateway_order_id, '') as famgateway_order_id,
               COALESCE(payment_screenshot, '') as payment_screenshot,
               COALESCE(payment_status, 'pending_verification') as payment_status,
               created_at
        FROM public.registrations
        ORDER BY created_at DESC;
      `;
      await sql.end();
      if (rows && rows.length > 0) {
        // Merge with local records
        const localMap = new Map<string, DbRegistration>();
        for (const loc of readLocalRegistrations()) {
          localMap.set(loc.ticket_code, loc);
        }
        return rows.map((r) => {
          const loc = localMap.get(r["ticket_code"]);
          return {
            id: String(r["id"]),
            name: String(r["name"] || ""),
            college: String(r["college"] || ""),
            phone: String(r["phone"] || ""),
            email: String(r["email"] || ""),
            team_size: Number(r["team_size"] || 1),
            track: String(r["track"] || ""),
            event_slug: String(r["event_slug"] || "hackx-1-0"),
            ticket_code: String(r["ticket_code"] || loc?.ticket_code || ""),
            team_members: String(r["team_members"] || loc?.team_members || ""),
            amount: Number(r["amount"] || 1),
            transaction_id: String(r["transaction_id"] || loc?.transaction_id || ""),
            famgateway_order_id: String(r["famgateway_order_id"] || loc?.famgateway_order_id || ""),
            payment_screenshot: String(r["payment_screenshot"] || loc?.payment_screenshot || ""),
            payment_status: (r["payment_status"] as DbRegistration["payment_status"]) || "pending_verification",
            created_at: new Date(r["created_at"]).toISOString(),
          };
        });
      }
    } catch (err) {
      console.warn("[DB Server] Postgres fetch error, using local fallback:", err);
      await sql.end().catch(() => {});
    }
  }

  return readLocalRegistrations();
}
