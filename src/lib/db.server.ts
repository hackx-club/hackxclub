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
  { utr?: string; amount?: number; timestamp: string }
> {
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
    if (!ensureDataFiles()) return;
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

let schemaEnsured = false;

export async function getSql() {
  const isVercel = Boolean(process.env["VERCEL"] || process.env["NOW_REGION"]);
  const configured = [process.env["DATABASE_URL"], process.env["LOVABLE_DB_MIGRATION_URL"]].filter(
    Boolean,
  ) as string[];
  const candidates =
    configured.length > 0
      ? configured
      : !isVercel && process.env["NODE_ENV"] !== "production"
        ? [
            "postgresql://postgres:postgres@127.0.0.1:5432/hackxclub",
            "postgresql://postgres:postgres@localhost:5432/hackxclub",
          ]
        : [];

  for (const url of candidates) {
    const isLocal =
      url.includes("localhost") ||
      url.includes("127.0.0.1") ||
      url.includes("172.") ||
      url.includes("@postgres:");
    const client = postgres(url, {
      max: 1,
      idle_timeout: 5,
      connect_timeout: 2,
      ssl: isLocal ? false : "require",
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

export async function ensurePostgresSchema(sql: postgres.Sql) {
  if (schemaEnsured) return;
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

    // Run each index statement separately because postgres.js prepared queries disallow multi-command strings.
    await sql`CREATE INDEX IF NOT EXISTS idx_registrations_ticket_code ON public.registrations (ticket_code);`.catch(
      () => {},
    );
    await sql`CREATE INDEX IF NOT EXISTS idx_registrations_fam_order_id ON public.registrations (famgateway_order_id);`.catch(
      () => {},
    );
    await sql`CREATE INDEX IF NOT EXISTS idx_registrations_transaction_id ON public.registrations (transaction_id);`.catch(
      () => {},
    );

    await sql`
      CREATE TABLE IF NOT EXISTS public.contact_messages (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        name text NOT NULL,
        email text NOT NULL,
        message text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
    `.catch(() => {});
    schemaEnsured = true;
  } catch (err) {
    console.warn("[DB Server] ensurePostgresSchema notice:", err);
  }
}

export async function checkUtrAlreadyUsed(
  utr: string,
  excludeTicketCode?: string,
): Promise<boolean> {
  const cleanUtr = utr.trim().toLowerCase();
  if (!cleanUtr) return false;

  // Check file backup
  const locals = readLocalRegistrations();
  const fileMatch = locals.find(
    (r) =>
      r.transaction_id?.trim().toLowerCase() === cleanUtr && r.ticket_code !== excludeTicketCode,
  );
  if (fileMatch) return true;

  // Check Postgres
  const sql = await getSql();
  if (sql) {
    try {
      const rows = await sql`
        SELECT id, ticket_code FROM public.registrations
        WHERE LOWER(TRIM(transaction_id)) = ${cleanUtr}
          AND (${excludeTicketCode ? sql`ticket_code IS DISTINCT FROM ${excludeTicketCode}` : sql`true`})
        LIMIT 1;
      `;
      await sql.end();
      return rows.length > 0;
    } catch {
      await sql.end().catch(() => {});
    }
  }

  // Check Supabase Service Role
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
      // ignore
    }
  }

  return false;
}

export async function insertRegistrationRecord(
  reg: Omit<DbRegistration, "id" | "created_at">,
): Promise<{
  ok: boolean;
  registration: DbRegistration;
  supabaseSynced?: boolean;
  error?: string;
}> {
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

  // 2. Dual write to Postgres if available
  const sql = await getSql();
  if (sql) {
    try {
      await ensurePostgresSchema(sql);
      await sql`
        INSERT INTO public.registrations (
          name, college, phone, email, team_size, track, event_slug,
          ticket_code, team_members, amount, transaction_id, famgateway_order_id,
          payment_screenshot, payment_status
        ) VALUES (
          ${reg.name}, ${reg.college}, ${reg.phone}, ${reg.email},
          ${reg.team_size}, ${reg.track}, ${reg.event_slug},
          ${reg.ticket_code}, ${reg.team_members}, ${reg.amount},
          ${reg.transaction_id}, ${reg.famgateway_order_id || null},
          ${reg.payment_screenshot || ""}, ${reg.payment_status}
        );
      `;
      await sql.end();
    } catch (dbErr) {
      console.warn("[DB Server] Postgres insert error:", dbErr);
      await sql.end().catch(() => {});
    }
  }

  // 3. Write to Supabase with Service Role if available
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
        payment_screenshot: reg.payment_screenshot,
        payment_status: reg.payment_status,
      };
      const { error: fullError } = await supa.from("registrations").insert(fullPayload);
      if (!fullError) {
        supabaseSynced = true;
      } else {
        console.warn("[DB Server] Full insert notice, trying core fields:", fullError.message);
        if (
          fullError.code === "PGRST204" ||
          fullError.code === "42703" ||
          fullError.message?.includes("column")
        ) {
          const { famgateway_order_id: _ignored, ...withoutGatewayOrder } = fullPayload;
          const { error: fallbackErr } = await supa
            .from("registrations")
            .insert(withoutGatewayOrder);
          if (!fallbackErr) {
            supabaseSynced = true;
          } else {
            const { error: coreErr } = await supa.from("registrations").insert({
              name: reg.name,
              college: reg.college,
              phone: reg.phone,
              email: reg.email,
              team_size: reg.team_size,
              track: reg.track || "",
              event_slug: reg.event_slug,
            });
            if (!coreErr) supabaseSynced = true;
          }
        }
      }
    } catch (supaErr) {
      console.warn("[DB Server] Supabase service role insert error:", supaErr);
    }
  }

  return { ok: true, registration: fullRecord, supabaseSynced };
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

  // 3. Update Supabase Service Role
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
      if (identifier.famgatewayOrderId) {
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
      console.warn("[DB Server] Supabase service role update error:", supaErr);
    }
  }

  return updated;
}

export async function fetchAllRegistrationsWithMeta(): Promise<{
  registrations: DbRegistration[];
  source: string;
  warning?: string;
}> {
  // 1. Try Postgres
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
      if (rows) {
        const localMap = new Map<string, DbRegistration>();
        for (const loc of readLocalRegistrations()) {
          localMap.set(loc.ticket_code, loc);
        }
        const mapped = rows.map((r) => {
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
            payment_status:
              (r["payment_status"] as DbRegistration["payment_status"]) || "pending_verification",
            created_at: new Date(r["created_at"]).toISOString(),
          };
        });
        return { registrations: mapped, source: "PostgreSQL Database" };
      }
    } catch (err) {
      console.warn("[DB Server] Postgres fetch error:", err);
      await sql.end().catch(() => {});
    }
  }

  // 2. Try Supabase with Service Role Key
  const supa = await getSupabaseAdminClient();
  if (supa) {
    try {
      const { data, error } = await supa
        .from("registrations")
        .select("*")
        .order("created_at", { ascending: false });
      if (!error && data) {
        const mapped: DbRegistration[] = (data as Array<Record<string, unknown>>).map((r) => ({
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
          payment_screenshot: String(r["payment_screenshot"] || ""),
          payment_status:
            (r["payment_status"] as DbRegistration["payment_status"]) || "pending_verification",
          created_at: new Date(String(r["created_at"] || Date.now())).toISOString(),
        }));
        return { registrations: mapped, source: "Supabase Cloud Database (HTTPS)" };
      }
    } catch (supaErr) {
      console.warn("[DB Server] Supabase query error:", supaErr);
    }
  }

  // 3. Fallback to Local Ephemeral Ledger
  const locals = readLocalRegistrations();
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
