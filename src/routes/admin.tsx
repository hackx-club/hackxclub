import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { useState, useEffect, useMemo } from "react";
import { TICKET_PRICE_PER_PARTICIPANT_INR } from "@/content/site-content";

export interface Registration {
  id: string;
  name: string;
  college: string;
  phone: string;
  email: string;
  team_size: number;
  track: string;
  event_slug: string;
  ticket_code: string;
  team_members?: string | null;
  amount: number;
  transaction_id: string;
  famgateway_order_id?: string | null;
  payment_screenshot?: string | null;
  payment_status: "confirmed" | "pending_verification" | "failed" | "rejected";
  created_at: string;
}

export interface ContactMessage {
  id: string;
  name: string;
  email: string;
  message: string;
  created_at: string;
}

// 1. Fetch Registrations & Contact Messages
export const fetchAdminDataServerFn = createServerFn({ method: "POST" })
  .validator((d: { user: string; pass: string }) => d)
  .handler(async ({ data }) => {
    const expectedUser = (process.env["ADMIN_USER"] || "hackxclub").trim();
    const expectedPass = (process.env["ADMIN_PASSWORD"] || "hackxclub123").trim();
    if (data.user.trim() !== expectedUser || data.pass.trim() !== expectedPass) {
      return { ok: false, authed: false, error: "Invalid username or password" };
    }

    try {
      const { fetchAllRegistrationsWithMeta, getSql, getSupabaseAdminClient } =
        await import("@/lib/db.server");
      const { registrations, source, warning } = await fetchAllRegistrationsWithMeta();

      let messages: ContactMessage[] = [];
      const sql = await getSql();
      if (sql) {
        try {
          const msgRows = await sql`
            SELECT id, name, email, message, created_at 
            FROM public.contact_messages 
            ORDER BY created_at DESC;
          `;
          messages = msgRows as unknown as ContactMessage[];
          await sql.end();
        } catch {
          await sql.end().catch(() => {});
        }
      } else {
        const supa = await getSupabaseAdminClient();
        if (supa) {
          try {
            const { data: msgRows } = await supa
              .from("contact_messages")
              .select("*")
              .order("created_at", { ascending: false });
            if (msgRows) {
              messages = msgRows as unknown as ContactMessage[];
            }
          } catch {
            // ignore
          }
        }
      }

      return {
        ok: true,
        authed: true,
        registrations,
        messages,
        source,
        warning,
      };
    } catch (err: unknown) {
      console.warn("[Admin Server] Error fetching registrations:", err);
      return {
        ok: true,
        authed: true,
        registrations: [],
        messages: [],
        source: "Fallback",
        error: err instanceof Error ? err.message : "Failed to load registrations",
      };
    }
  });

// 2. Update Payment Status (Admin Action: Approve / Reject / Re-verify)
export const updatePaymentStatusServerFn = createServerFn({ method: "POST" })
  .validator(
    (d: {
      user: string;
      pass: string;
      id: string;
      ticketCode?: string;
      status: "confirmed" | "pending_verification" | "rejected";
    }) => d,
  )
  .handler(async ({ data }) => {
    const expectedUser = (process.env["ADMIN_USER"] || "hackxclub").trim();
    const expectedPass = (process.env["ADMIN_PASSWORD"] || "hackxclub123").trim();
    if (data.user.trim() !== expectedUser || data.pass.trim() !== expectedPass) {
      return { ok: false, error: "Unauthorized" };
    }

    try {
      const { updateRegistrationStatus } = await import("@/lib/db.server");
      const success = await updateRegistrationStatus(
        { id: data.id, ticketCode: data.ticketCode },
        data.status,
      );

      // Also reconcile Supabase if configured
      try {
        const { supabase } = await import("@/integrations/supabase/client");
        if (data.ticketCode) {
          await supabase
            .from("registrations")
            .update({ payment_status: data.status })
            .eq("ticket_code", data.ticketCode);
        }
      } catch (supaErr) {
        console.warn("[Admin Server] Supabase update warning:", supaErr);
      }

      return { ok: success };
    } catch (err: unknown) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "Failed to update payment status",
      };
    }
  });

// 3. Live Check FamGateway Order Status
export const checkFamGatewayOrderLiveServerFn = createServerFn({ method: "POST" })
  .validator((d: { user: string; pass: string; orderId: string }) => d)
  .handler(async ({ data }) => {
    const expectedUser = (process.env["ADMIN_USER"] || "hackxclub").trim();
    const expectedPass = (process.env["ADMIN_PASSWORD"] || "hackxclub123").trim();
    if (data.user.trim() !== expectedUser || data.pass.trim() !== expectedPass) {
      return { ok: false, error: "Unauthorized" };
    }

    try {
      const { checkFamGatewayOrderStatus } = await import("@/lib/famgateway.server");
      const res = await checkFamGatewayOrderStatus(data.orderId);
      return { ok: true, status: res.status, utr: res.utr };
    } catch (err: unknown) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "Gateway check failed",
      };
    }
  });

export const Route = createFileRoute("/admin")({
  staticData: { sitemap: false },
  head: () => ({
    meta: [
      { title: "Admin Portal | HackX" },
      { name: "description", content: "Private HackX registration and contact administration." },
      { property: "og:title", content: "Admin Portal | HackX" },
      {
        property: "og:description",
        content: "Private HackX registration and contact administration.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "robots", content: "noindex, nofollow" },
    ],
  }),
  component: AdminPage,
});

function AdminPage() {
  const [authed, setAuthed] = useState<boolean>(false);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [authError, setAuthError] = useState("");
  const [loading, setLoading] = useState(false);

  const [activeTab, setActiveTab] = useState<"registrations" | "messages">("registrations");
  const [registrations, setRegistrations] = useState<Registration[]>([]);
  const [messages, setMessages] = useState<ContactMessage[]>([]);
  const [dataSource, setDataSource] = useState<string>("");
  const [dataError, setDataError] = useState<string>("");
  const [dbWarning, setDbWarning] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState("");
  const [selectedTrack, setSelectedTrack] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Selected screenshot preview modal
  const [previewProof, setPreviewProof] = useState<{
    name: string;
    url: string;
    utr: string;
  } | null>(null);
  const [actionInProgress, setActionInProgress] = useState<string | null>(null);

  // Check existing session
  useEffect(() => {
    const savedAuth = sessionStorage.getItem("hx_admin_auth");
    const savedUser = sessionStorage.getItem("hx_admin_user");
    const savedPass = sessionStorage.getItem("hx_admin_pass");
    if (savedAuth === "true" && savedUser && savedPass) {
      setUsername(savedUser);
      setPassword(savedPass);
      loadData(savedUser, savedPass);
    }
  }, []);

  const loadData = async (user: string, pass: string) => {
    setLoading(true);
    setAuthError("");
    setDataError("");
    try {
      const res = await fetchAdminDataServerFn({ data: { user, pass } });
      if (res.authed) {
        setAuthed(true);
        setRegistrations((res.registrations as Registration[]) || []);
        setMessages((res.messages as ContactMessage[]) || []);
        setDataSource(res.source || "Database");
        setDbWarning(res.warning || null);
        if (res.error) setDataError(res.error);
        sessionStorage.setItem("hx_admin_auth", "true");
        sessionStorage.setItem("hx_admin_user", user);
        sessionStorage.setItem("hx_admin_pass", pass);
      } else {
        setAuthError(res.error || "Invalid username or password");
        setAuthed(false);
      }
    } catch (err: unknown) {
      const errMessage = err instanceof Error ? err.message : "Failed to load admin data";
      setAuthError(errMessage);
    } finally {
      setLoading(false);
    }
  };

  const handleLogin = (e: React.FormEvent) => {
    e.preventDefault();
    loadData(username.trim().toLowerCase(), password.trim());
  };

  const handleLogout = () => {
    sessionStorage.removeItem("hx_admin_auth");
    sessionStorage.removeItem("hx_admin_user");
    sessionStorage.removeItem("hx_admin_pass");
    setAuthed(false);
    setUsername("");
    setPassword("");
    setRegistrations([]);
    setMessages([]);
  };

  const handleUpdateStatus = async (
    reg: Registration,
    newStatus: "confirmed" | "pending_verification" | "rejected",
  ) => {
    setActionInProgress(reg.id);
    try {
      const res = await updatePaymentStatusServerFn({
        data: {
          user: username,
          pass: password,
          id: reg.id,
          ticketCode: reg.ticket_code,
          status: newStatus,
        },
      });
      if (res.ok) {
        setRegistrations((prev) =>
          prev.map((r) => (r.id === reg.id ? { ...r, payment_status: newStatus } : r)),
        );
      } else {
        alert(res.error || "Failed to update payment status");
      }
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : "Network error updating status");
    } finally {
      setActionInProgress(null);
    }
  };

  const handleCheckGatewayLive = async (reg: Registration) => {
    const targetOrder = reg.famgateway_order_id || reg.ticket_code;
    if (!targetOrder) {
      alert("No FamGateway order reference available for this entry.");
      return;
    }

    setActionInProgress(reg.id);
    try {
      const res = await checkFamGatewayOrderLiveServerFn({
        data: {
          user: username,
          pass: password,
          orderId: targetOrder,
        },
      });

      if (res.ok) {
        if (res.status === "success") {
          alert(
            `✓ Gateway verified payment as SUCCESS!\nUTR: ${res.utr || "Verified on bank ledger"}`,
          );
          await handleUpdateStatus(reg, "confirmed");
        } else if (res.status === "expired") {
          alert(
            `Gateway Status: EXPIRED (${targetOrder})\nThe checkout timer ended. Please verify the 12-digit UTR against your bank statements before confirming.`,
          );
        } else {
          alert(
            `Gateway Status: ${res.status?.toUpperCase() || "PENDING"}\nPayment not detected automatically yet.`,
          );
        }
      } else {
        alert(`Gateway check notice: ${res.error || "Unable to reach gateway"}`);
      }
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : "Error contacting FamGateway");
    } finally {
      setActionInProgress(null);
    }
  };

  const copyText = (val: string, id: string) => {
    navigator.clipboard.writeText(val);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 2000);
  };

  const exportCSV = () => {
    if (!registrations.length) return;
    const headers = [
      "Ticket Code",
      "Payment Status",
      "Lead Name",
      "Team Members",
      "College",
      "Email",
      "Phone",
      "Team Size",
      "Amount (INR)",
      "12-Digit UTR",
      "Gateway Order ID",
      "Innovation Track",
      "Event",
      "Submitted At",
    ];
    const rows = registrations.map((r) => [
      `"${(r.ticket_code || "").replace(/"/g, '""')}"`,
      `"${(r.payment_status || "pending_verification").replace(/"/g, '""')}"`,
      `"${(r.name || "").replace(/"/g, '""')}"`,
      `"${(r.team_members || "").replace(/"/g, '""')}"`,
      `"${(r.college || "").replace(/"/g, '""')}"`,
      `"${(r.email || "").replace(/"/g, '""')}"`,
      `"${(r.phone || "").replace(/"/g, '""')}"`,
      r.team_size || 1,
      r.amount || (r.team_size || 1) * TICKET_PRICE_PER_PARTICIPANT_INR,
      `"${(r.transaction_id || "").replace(/"/g, '""')}"`,
      `"${(r.famgateway_order_id || "").replace(/"/g, '""')}"`,
      `"${(r.track || "").replace(/"/g, '""')}"`,
      `"${(r.event_slug || "").replace(/"/g, '""')}"`,
      `"${r.created_at || ""}"`,
    ]);
    const csvContent =
      "data:text/csv;charset=utf-8," +
      [headers.join(","), ...rows.map((e) => e.join(","))].join("\n");
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement("a");
    link.setAttribute("href", encodedUri);
    link.setAttribute(
      "download",
      `hackx_registrations_${new Date().toISOString().slice(0, 10)}.csv`,
    );
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const filteredRegistrations = useMemo(() => {
    return registrations.filter((r) => {
      const q = searchQuery.toLowerCase().trim();
      const matchesSearch =
        q === "" ||
        r.name?.toLowerCase().includes(q) ||
        r.college?.toLowerCase().includes(q) ||
        r.email?.toLowerCase().includes(q) ||
        r.phone?.includes(q) ||
        r.ticket_code?.toLowerCase().includes(q) ||
        r.transaction_id?.toLowerCase().includes(q) ||
        (r.famgateway_order_id && r.famgateway_order_id.toLowerCase().includes(q));

      const matchesTrack = selectedTrack === "all" || r.track === selectedTrack;
      const matchesStatus =
        statusFilter === "all" ||
        (statusFilter === "confirmed" && r.payment_status === "confirmed") ||
        (statusFilter === "pending" && r.payment_status === "pending_verification") ||
        (statusFilter === "rejected" && r.payment_status === "rejected");

      return matchesSearch && matchesTrack && matchesStatus;
    });
  }, [registrations, searchQuery, selectedTrack, statusFilter]);

  const filteredMessages = useMemo(() => {
    return messages.filter((m) => {
      const q = searchQuery.toLowerCase().trim();
      return (
        q === "" ||
        m.name?.toLowerCase().includes(q) ||
        m.email?.toLowerCase().includes(q) ||
        m.message?.toLowerCase().includes(q)
      );
    });
  }, [messages, searchQuery]);

  // LOGIN SCREEN
  if (!authed) {
    return (
      <div className="flex min-h-[90vh] items-center justify-center px-4 py-16">
        <div className="w-full max-w-md rounded-2xl border border-border/80 bg-card p-8 shadow-2xl">
          <div className="text-center">
            <span className="inline-block rounded-full border border-border px-3 py-1 text-xs uppercase tracking-widest text-muted-foreground">
              Internal Portal
            </span>
            <h1 className="mt-4 text-3xl font-bold tracking-tight text-foreground">HackX Admin</h1>
            <p className="mt-2 text-sm text-muted-foreground">
              Enter credentials to view submitted registrations and verify UPI payments.
            </p>
          </div>

          <form onSubmit={handleLogin} className="mt-8 space-y-4">
            {authError && (
              <div className="rounded-lg border border-destructive/50 bg-destructive/10 p-3 text-sm text-destructive">
                {authError}
              </div>
            )}

            <div>
              <label className="block text-xs font-medium uppercase tracking-wider text-muted-foreground">
                Username
              </label>
              <input
                type="text"
                autoFocus
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                className="mt-1.5 w-full rounded-lg border border-input bg-background px-4 py-2.5 text-foreground outline-none transition-colors focus:border-ring"
                placeholder="hackxclub"
              />
            </div>

            <div>
              <label className="block text-xs font-medium uppercase tracking-wider text-muted-foreground">
                Password
              </label>
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="mt-1.5 w-full rounded-lg border border-input bg-background px-4 py-2.5 text-foreground outline-none transition-colors focus:border-ring"
                placeholder="••••••••••••"
              />
            </div>

            <button
              type="submit"
              disabled={loading}
              className="btn-silver w-full justify-center py-3 text-base cursor-pointer disabled:opacity-50"
            >
              {loading ? "Verifying..." : "Sign In to Admin"}
            </button>
          </form>
        </div>
      </div>
    );
  }

  // Summary Metrics
  const confirmedCount = registrations.filter((r) => r.payment_status === "confirmed").length;
  const pendingCount = registrations.filter(
    (r) => r.payment_status === "pending_verification",
  ).length;
  const totalRevenue = registrations
    .filter((r) => r.payment_status === "confirmed")
    .reduce((acc, r) => acc + (r.amount || r.team_size * TICKET_PRICE_PER_PARTICIPANT_INR), 0);

  // AUTHENTICATED DASHBOARD
  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
      {/* Proof Modal */}
      {previewProof && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm">
          <div className="relative max-h-[90vh] max-w-2xl overflow-hidden rounded-2xl border border-border bg-card p-6 shadow-2xl">
            <div className="flex items-center justify-between border-b border-border pb-4">
              <div>
                <h3 className="text-lg font-bold text-foreground">
                  Payment Proof · {previewProof.name}
                </h3>
                <p className="font-mono text-xs text-muted-foreground">UTR: {previewProof.utr}</p>
              </div>
              <button
                type="button"
                onClick={() => setPreviewProof(null)}
                className="rounded-lg border border-border px-3 py-1 text-xs hover:bg-muted"
              >
                ✕ Close
              </button>
            </div>
            <div className="mt-4 flex max-h-[70vh] items-center justify-center overflow-auto rounded-lg bg-black/40 p-2">
              <img
                src={previewProof.url}
                alt="Payment screenshot proof"
                className="max-h-[65vh] w-auto rounded object-contain"
              />
            </div>
          </div>
        </div>
      )}

      {/* Top Header */}
      <div className="flex flex-col gap-4 border-b border-border pb-6 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="text-3xl font-bold tracking-tight">HackX Admin Portal</h1>
            <span className="rounded-full border border-primary/30 bg-primary/10 px-2.5 py-0.5 text-xs font-medium text-primary">
              Active ({dataSource})
            </span>
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            Management console for registration verification, ticket IDs, and UPI reconciliation.
          </p>
        </div>

        <div className="flex items-center gap-3">
          <button
            onClick={() => loadData(username, password)}
            disabled={loading}
            className="btn-ghost btn-sm text-xs cursor-pointer"
          >
            {loading ? "Refreshing..." : "↻ Refresh"}
          </button>
          {activeTab === "registrations" && (
            <button onClick={exportCSV} className="btn-silver btn-sm text-xs cursor-pointer">
              ↓ Export CSV
            </button>
          )}
          <button
            onClick={handleLogout}
            className="rounded-lg border border-border px-3 py-1.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground transition-colors cursor-pointer"
          >
            Sign Out
          </button>
        </div>
      </div>

      {dataError && (
        <div className="mt-4 rounded-xl border border-destructive/50 bg-destructive/10 p-3 text-xs text-destructive">
          {dataError}
        </div>
      )}

      {dbWarning && (
        <div className="mt-4 rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-xs text-amber-200">
          <div className="flex items-start gap-2.5">
            <span className="text-base leading-none">⚠️</span>
            <div>
              <p className="font-semibold text-amber-300">Database Persistence Notice</p>
              <p className="mt-1 leading-relaxed text-amber-200/90">{dbWarning}</p>
            </div>
          </div>
        </div>
      )}

      {/* KPI Stats Cards */}
      <div className="mt-6 grid grid-cols-2 gap-4 sm:grid-cols-4">
        <div className="rounded-xl border border-border bg-card p-4">
          <p className="text-xs font-medium text-muted-foreground uppercase">Total Registrations</p>
          <p className="mt-2 text-2xl font-bold text-foreground">{registrations.length}</p>
        </div>
        <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/5 p-4">
          <p className="text-xs font-medium text-emerald-400 uppercase">Confirmed Payments</p>
          <p className="mt-2 text-2xl font-bold text-emerald-400">{confirmedCount}</p>
        </div>
        <div className="rounded-xl border border-amber-500/20 bg-amber-500/5 p-4">
          <p className="text-xs font-medium text-amber-300 uppercase">Pending Verification</p>
          <p className="mt-2 text-2xl font-bold text-amber-300">{pendingCount}</p>
        </div>
        <div className="rounded-xl border border-border bg-card p-4">
          <p className="text-xs font-medium text-muted-foreground uppercase">Total Revenue (₹)</p>
          <p className="mt-2 text-2xl font-bold text-foreground">₹{totalRevenue}</p>
        </div>
      </div>

      {/* Tabs */}
      <div className="mt-8 flex gap-2 border-b border-border pb-px">
        <button
          onClick={() => setActiveTab("registrations")}
          className={`border-b-2 px-4 py-2.5 text-sm font-semibold transition-colors cursor-pointer ${
            activeTab === "registrations"
              ? "border-primary text-foreground"
              : "border-transparent text-muted-foreground hover:text-foreground"
          }`}
        >
          Registrations ({filteredRegistrations.length})
        </button>
        <button
          onClick={() => setActiveTab("messages")}
          className={`border-b-2 px-4 py-2.5 text-sm font-semibold transition-colors cursor-pointer ${
            activeTab === "messages"
              ? "border-primary text-foreground"
              : "border-transparent text-muted-foreground hover:text-foreground"
          }`}
        >
          Contact Messages ({filteredMessages.length})
        </button>
      </div>

      {/* Search & Filter Bar */}
      <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative flex-1 max-w-md">
          <input
            type="text"
            placeholder={
              activeTab === "registrations"
                ? "Search by ticket ID, UTR, name, email..."
                : "Search messages..."
            }
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full rounded-lg border border-input bg-background px-4 py-2 text-sm text-foreground outline-none focus:border-ring"
          />
        </div>

        {activeTab === "registrations" && (
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-1.5">
              <span className="text-xs text-muted-foreground">Status:</span>
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="rounded-lg border border-input bg-background px-3 py-1.5 text-xs text-foreground outline-none focus:border-ring cursor-pointer"
              >
                <option value="all">All Statuses</option>
                <option value="confirmed">✓ Confirmed</option>
                <option value="pending">⏳ Pending</option>
                <option value="rejected">✕ Rejected</option>
              </select>
            </div>

            <div className="flex items-center gap-1.5">
              <span className="text-xs text-muted-foreground">Track:</span>
              <select
                value={selectedTrack}
                onChange={(e) => setSelectedTrack(e.target.value)}
                className="rounded-lg border border-input bg-background px-3 py-1.5 text-xs text-foreground outline-none focus:border-ring cursor-pointer"
              >
                <option value="all">All Tracks</option>
                <option value="AI & Automation">AI & Automation</option>
                <option value="Industry & Supply Chain (Industry 5.0)">
                  Industry & Supply Chain
                </option>
                <option value="Climate & Agritech">Climate & Agritech</option>
                <option value="Open Track">Open Track</option>
              </select>
            </div>
          </div>
        )}
      </div>

      {/* Tab 1: Registrations Table */}
      {activeTab === "registrations" && (
        <div className="mt-6 overflow-x-auto rounded-xl border border-border bg-card shadow-lg">
          {filteredRegistrations.length === 0 ? (
            <div className="p-12 text-center text-sm text-muted-foreground">
              {registrations.length === 0
                ? "No registrations recorded yet."
                : "No matching registrations found."}
            </div>
          ) : (
            <table className="w-full text-left text-sm">
              <thead className="border-b border-border bg-muted/40 text-xs uppercase text-muted-foreground">
                <tr>
                  <th className="px-4 py-3">Ticket ID</th>
                  <th className="px-4 py-3">Participant</th>
                  <th className="px-4 py-3">Contact</th>
                  <th className="px-4 py-3">Amount</th>
                  <th className="px-4 py-3">Payment Status</th>
                  <th className="px-4 py-3">UTR / Transaction ID</th>
                  <th className="px-4 py-3">Admin Actions</th>
                  <th className="px-4 py-3">Track</th>
                  <th className="px-4 py-3">Date</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {filteredRegistrations.map((r) => {
                  let parsedMembers: string[] = [];
                  if (r.team_members) {
                    try {
                      parsedMembers = JSON.parse(r.team_members);
                    } catch {
                      parsedMembers = [];
                    }
                  }

                  const isPending = r.payment_status === "pending_verification";
                  const isConfirmed = r.payment_status === "confirmed";
                  const isRejected = r.payment_status === "rejected";

                  return (
                    <tr key={r.id} className="hover:bg-muted/20 transition-colors">
                      {/* Ticket ID */}
                      <td className="px-4 py-3 font-mono text-xs">
                        <div className="flex items-center gap-1.5">
                          <span className="font-bold text-primary">
                            {r.ticket_code || "HX-PENDING"}
                          </span>
                          {r.ticket_code && (
                            <button
                              type="button"
                              onClick={() => copyText(r.ticket_code, `tc_${r.id}`)}
                              className="text-[10px] text-muted-foreground hover:text-foreground"
                              title="Copy Ticket ID"
                            >
                              {copiedId === `tc_${r.id}` ? "✓" : "📋"}
                            </button>
                          )}
                        </div>
                      </td>

                      {/* Participant Details */}
                      <td className="px-4 py-3">
                        <div className="font-medium text-foreground">{r.name}</div>
                        <div className="text-xs text-muted-foreground">{r.college}</div>
                        {parsedMembers.length > 0 && (
                          <div className="mt-0.5 text-[11px] text-muted-foreground">
                            +{parsedMembers.join(", ")}
                          </div>
                        )}
                      </td>

                      {/* Contact */}
                      <td className="px-4 py-3 text-xs">
                        <div>{r.email}</div>
                        <div className="font-mono text-muted-foreground">{r.phone}</div>
                      </td>

                      {/* Amount & Team Size */}
                      <td className="px-4 py-3 text-xs">
                        <div className="font-bold text-emerald-400">
                          ₹{r.amount ?? r.team_size * TICKET_PRICE_PER_PARTICIPANT_INR}
                        </div>
                        <span className="text-[10px] text-muted-foreground">
                          {r.team_size} {r.team_size === 1 ? "pers" : "members"}
                        </span>
                      </td>

                      {/* Payment Status Badge */}
                      <td className="px-4 py-3 text-xs">
                        {isConfirmed && (
                          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 font-semibold text-emerald-400 text-[11px]">
                            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                            Confirmed
                          </span>
                        )}
                        {isPending && (
                          <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-0.5 font-semibold text-amber-300 text-[11px]">
                            <span className="h-1.5 w-1.5 rounded-full bg-amber-400 animate-pulse" />
                            Pending Verification
                          </span>
                        )}
                        {isRejected && (
                          <span className="inline-flex items-center gap-1.5 rounded-full border border-destructive/30 bg-destructive/10 px-2.5 py-0.5 font-semibold text-destructive text-[11px]">
                            <span className="h-1.5 w-1.5 rounded-full bg-destructive" />
                            Rejected
                          </span>
                        )}
                      </td>

                      {/* UTR & Transaction Reference */}
                      <td className="px-4 py-3 text-xs">
                        <div className="flex items-center gap-1 font-mono font-medium text-foreground">
                          <span>{r.transaction_id || "—"}</span>
                          {r.transaction_id && (
                            <button
                              type="button"
                              onClick={() => copyText(r.transaction_id || "", `utr_${r.id}`)}
                              className="text-[10px] text-muted-foreground hover:text-foreground"
                              title="Copy UTR"
                            >
                              {copiedId === `utr_${r.id}` ? "✓" : "📋"}
                            </button>
                          )}
                        </div>
                        {r.famgateway_order_id && (
                          <div className="font-mono text-[10px] text-muted-foreground">
                            GW Ref: {r.famgateway_order_id}
                          </div>
                        )}
                        {r.payment_screenshot && (
                          <button
                            type="button"
                            onClick={() =>
                              setPreviewProof({
                                name: r.name,
                                url: r.payment_screenshot || "",
                                utr: r.transaction_id || "",
                              })
                            }
                            className="mt-1 block text-[11px] font-medium text-primary hover:underline"
                          >
                            🖼 View Screenshot Proof
                          </button>
                        )}
                      </td>

                      {/* Admin Actions */}
                      <td className="px-4 py-3 text-xs whitespace-nowrap">
                        <div className="flex flex-col gap-1.5">
                          {isPending && (
                            <button
                              type="button"
                              disabled={actionInProgress === r.id}
                              onClick={() => handleUpdateStatus(r, "confirmed")}
                              className="rounded bg-emerald-500/20 px-2 py-1 text-[11px] font-semibold text-emerald-400 hover:bg-emerald-500/30 transition cursor-pointer"
                            >
                              ✓ Verify & Confirm
                            </button>
                          )}
                          {isConfirmed && (
                            <button
                              type="button"
                              disabled={actionInProgress === r.id}
                              onClick={() => handleUpdateStatus(r, "pending_verification")}
                              className="rounded border border-border px-2 py-0.5 text-[10px] text-muted-foreground hover:bg-muted transition cursor-pointer"
                            >
                              Mark Pending
                            </button>
                          )}
                          {!isRejected && (
                            <button
                              type="button"
                              disabled={actionInProgress === r.id}
                              onClick={() => handleUpdateStatus(r, "rejected")}
                              className="rounded border border-destructive/30 px-2 py-0.5 text-[10px] text-destructive hover:bg-destructive/10 transition cursor-pointer"
                            >
                              ✕ Reject
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={actionInProgress === r.id}
                            onClick={() => handleCheckGatewayLive(r)}
                            className="rounded border border-input bg-secondary px-2 py-0.5 text-[10px] text-foreground hover:bg-accent transition cursor-pointer"
                          >
                            🔄 Live Gateway Check
                          </button>
                        </div>
                      </td>

                      {/* Track */}
                      <td className="px-4 py-3 text-xs">
                        <span className="rounded-full bg-secondary px-2.5 py-1 text-secondary-foreground">
                          {r.track || "General"}
                        </span>
                      </td>

                      {/* Date */}
                      <td className="px-4 py-3 text-xs text-muted-foreground whitespace-nowrap">
                        {new Date(r.created_at).toLocaleDateString()}{" "}
                        {new Date(r.created_at).toLocaleTimeString([], {
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      )}

      {/* Tab 2: Contact Messages Table */}
      {activeTab === "messages" && (
        <div className="mt-6 overflow-x-auto rounded-xl border border-border bg-card">
          {filteredMessages.length === 0 ? (
            <div className="p-12 text-center text-sm text-muted-foreground">
              {messages.length === 0
                ? "No contact inquiries received yet."
                : "No matching inquiries found."}
            </div>
          ) : (
            <table className="w-full text-left text-sm">
              <thead className="border-b border-border bg-muted/40 text-xs uppercase text-muted-foreground">
                <tr>
                  <th className="px-4 py-3">Sender</th>
                  <th className="px-4 py-3">Email</th>
                  <th className="px-4 py-3">Message</th>
                  <th className="px-4 py-3">Received At</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {filteredMessages.map((m) => (
                  <tr key={m.id} className="hover:bg-muted/20 transition-colors">
                    <td className="px-4 py-3 font-medium text-foreground whitespace-nowrap">
                      {m.name}
                    </td>
                    <td className="px-4 py-3">
                      <a
                        href={`mailto:${m.email}`}
                        className="text-primary hover:underline text-xs"
                      >
                        {m.email}
                      </a>
                    </td>
                    <td className="px-4 py-3 text-muted-foreground max-w-md">{m.message}</td>
                    <td className="px-4 py-3 text-xs text-muted-foreground whitespace-nowrap">
                      {new Date(m.created_at).toLocaleDateString()}{" "}
                      {new Date(m.created_at).toLocaleTimeString([], {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
}
