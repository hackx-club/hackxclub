import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { useState, useEffect, useMemo } from "react";
import { TICKET_PRICE_PER_PARTICIPANT_INR, tracks } from "@/content/site-content";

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
  payment_gateway?: "famgateway" | "razorpay" | "manual";
  payment_screenshot?: string | null;
  has_screenshot?: boolean;
  ocr_status?: "verified" | "review_needed" | "unverified";
  ocr_notes?: string | null;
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

function isValidAdminCredentials(user: string, pass: string): boolean {
  const expectedUser = (process.env["ADMIN_USER"] || "hackxclub").trim();
  const expectedPass = (process.env["ADMIN_PASSWORD"] || "hackxclub123").trim();
  return user.trim() === expectedUser && pass.trim() === expectedPass;
}

// 1. Batched Fetch: Cursor Registrations (without base64 screenshots) + MV Stats + Contact Messages
export const fetchAdminDataServerFn = createServerFn({ method: "POST" })
  .validator(
    (d: {
      user: string;
      pass: string;
      limit?: number;
      status?: string;
      track?: string;
      gateway?: string;
      search?: string;
    }) => d,
  )
  .handler(async ({ data }) => {
    if (!isValidAdminCredentials(data.user, data.pass)) {
      return { ok: false, authed: false, error: "Invalid username or password" };
    }

    try {
      const { fetchAdminDashboardBatch } = await import("@/lib/db.server");
      const batch = await fetchAdminDashboardBatch({
        limit: data.limit ?? 50,
        status: data.status,
        track: data.track,
        gateway: data.gateway,
        search: data.search,
      });

      return {
        ok: true,
        authed: true,
        registrations: batch.registrations,
        hasMoreRegistrations: batch.hasMoreRegistrations,
        nextCursor: batch.nextCursor,
        stats: batch.stats,
        messages: batch.messages,
        source: batch.source,
        warning: batch.warning,
      };
    } catch (err: unknown) {
      const { sanitizeErrorMessage } = await import("@/lib/security.server");
      console.warn("[Admin Server] Error fetching registrations:", err);
      return {
        ok: true,
        authed: true,
        registrations: [],
        hasMoreRegistrations: false,
        nextCursor: null,
        stats: null,
        messages: [],
        source: "Fallback",
        error: sanitizeErrorMessage(err, "Failed to load registrations"),
      };
    }
  });

// 1b. Cursor-Based Pagination: Load Next Page
export const fetchMoreRegistrationsServerFn = createServerFn({ method: "POST" })
  .validator(
    (d: {
      user: string;
      pass: string;
      cursorCreatedAt: string;
      cursorId: string;
      limit?: number;
      status?: string;
      track?: string;
      gateway?: string;
      search?: string;
    }) => d,
  )
  .handler(async ({ data }) => {
    if (!isValidAdminCredentials(data.user, data.pass)) {
      return { ok: false, error: "Unauthorized" };
    }

    try {
      const { fetchRegistrationsCursorPage } = await import("@/lib/db.server");
      const page = await fetchRegistrationsCursorPage({
        cursorCreatedAt: data.cursorCreatedAt,
        cursorId: data.cursorId,
        limit: data.limit ?? 50,
        status: data.status,
        track: data.track,
        gateway: data.gateway,
        search: data.search,
        includeScreenshots: false,
      });
      return { ok: true, ...page };
    } catch (err: unknown) {
      const { sanitizeErrorMessage } = await import("@/lib/security.server");
      return {
        ok: false,
        error: sanitizeErrorMessage(err, "Failed to load next page"),
      };
    }
  });

export const sendDailyReportNowServerFn = createServerFn({ method: "POST" })
  .validator((d: { user: string; pass: string }) => d)
  .handler(async ({ data }) => {
    if (!isValidAdminCredentials(data.user, data.pass)) {
      return { ok: false, error: "Unauthorized" };
    }
    try {
      const { sendDailyRegistrationReportEmail } = await import("@/lib/daily-report.server");
      return await sendDailyRegistrationReportEmail(24);
    } catch (err: unknown) {
      const { sanitizeErrorMessage } = await import("@/lib/security.server");
      return {
        ok: false,
        error: sanitizeErrorMessage(err, "Failed to send daily report"),
      };
    }
  });

// 1c. Selective Column Fetch: Single Payment Screenshot on Demand
export const fetchRegistrationScreenshotServerFn = createServerFn({ method: "POST" })
  .validator((d: { user: string; pass: string; id: string }) => d)
  .handler(async ({ data }) => {
    if (!isValidAdminCredentials(data.user, data.pass)) {
      return { ok: false, error: "Unauthorized" };
    }

    try {
      const { fetchRegistrationScreenshotById } = await import("@/lib/db.server");
      const screenshot = await fetchRegistrationScreenshotById(data.id);
      return { ok: true, screenshot };
    } catch (err: unknown) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "Failed to load screenshot",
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
    if (!isValidAdminCredentials(data.user, data.pass)) {
      return { ok: false, error: "Unauthorized" };
    }

    try {
      const { updateRegistrationStatus } = await import("@/lib/db.server");
      const success = await updateRegistrationStatus(
        { id: data.id, ticketCode: data.ticketCode },
        data.status,
      );

      return { ok: success };
    } catch (err: unknown) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "Failed to update payment status",
      };
    }
  });

// 2b. Bulk Payment Status Update
export const bulkUpdatePaymentStatusServerFn = createServerFn({ method: "POST" })
  .validator(
    (d: {
      user: string;
      pass: string;
      ids: string[];
      status: "confirmed" | "pending_verification" | "rejected";
    }) => d,
  )
  .handler(async ({ data }) => {
    if (!isValidAdminCredentials(data.user, data.pass)) {
      return { ok: false, error: "Unauthorized" };
    }

    try {
      const { updateRegistrationsStatusBulk } = await import("@/lib/db.server");
      return await updateRegistrationsStatusBulk(
        data.ids.map((id) => ({ id, status: data.status })),
      );
    } catch (err: unknown) {
      return {
        ok: false,
        updatedCount: 0,
        error: err instanceof Error ? err.message : "Bulk status update failed",
      };
    }
  });

// 3. Live Check FamGateway Order Status
export const checkFamGatewayOrderLiveServerFn = createServerFn({ method: "POST" })
  .validator((d: { user: string; pass: string; orderId: string }) => d)
  .handler(async ({ data }) => {
    if (!isValidAdminCredentials(data.user, data.pass)) {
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

// 4. DB Diagnostics: Index Usage, Slow Query Monitoring, Health, EXPLAIN & Maintenance
export const fetchDbDiagnosticsServerFn = createServerFn({ method: "POST" })
  .validator((d: { user: string; pass: string }) => d)
  .handler(async ({ data }) => {
    if (!isValidAdminCredentials(data.user, data.pass)) {
      return { ok: false, error: "Unauthorized" };
    }
    try {
      const { getDatabaseHealthSummary, getIndexUsageStats, getSlowQueryReport } =
        await import("@/lib/db-lifecycle.server");
      const [health, indexStats, slowQueries] = await Promise.all([
        getDatabaseHealthSummary(),
        getIndexUsageStats(),
        getSlowQueryReport(),
      ]);
      return { ok: true, health, indexStats, slowQueries };
    } catch (err: unknown) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "Failed to fetch DB diagnostics",
      };
    }
  });

export const runDbExplainServerFn = createServerFn({ method: "POST" })
  .validator(
    (d: {
      user: string;
      pass: string;
      preset: "registrations_cursor" | "registrations_status" | "stats_aggregate";
    }) => d,
  )
  .handler(async ({ data }) => {
    if (!isValidAdminCredentials(data.user, data.pass)) {
      return { ok: false, error: "Unauthorized" };
    }
    const { analyzeQueryExecution } = await import("@/lib/db-lifecycle.server");
    return await analyzeQueryExecution(data.preset);
  });

export const runDbMaintenanceServerFn = createServerFn({ method: "POST" })
  .validator((d: { user: string; pass: string }) => d)
  .handler(async ({ data }) => {
    if (!isValidAdminCredentials(data.user, data.pass)) {
      return { ok: false, error: "Unauthorized" };
    }
    const { runDatabaseMaintenance } = await import("@/lib/db-lifecycle.server");
    return await runDatabaseMaintenance({
      pruneWebhookEventsOlderThanDays: 30,
      refreshStats: true,
      analyzeTables: true,
    });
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

  const [activeTab, setActiveTab] = useState<"registrations" | "messages" | "diagnostics">(
    "registrations",
  );
  const [registrations, setRegistrations] = useState<Registration[]>([]);
  const [hasMoreRegistrations, setHasMoreRegistrations] = useState(false);
  const [nextCursor, setNextCursor] = useState<{ createdAt: string; id: string } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [aggregateStats, setAggregateStats] = useState<{
    totalCount: number;
    confirmedCount: number;
    pendingCount: number;
    totalRevenue: number;
    source: string;
    byTrack?: Array<{
      track: string;
      totalCount: number;
      confirmedCount: number;
      revenue: number;
    }>;
    byGateway?: Array<{
      gateway: "famgateway" | "razorpay" | "manual";
      totalCount: number;
      confirmedCount: number;
      pendingCount: number;
      confirmedRevenue: number;
      totalAmount: number;
    }>;
  } | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [messages, setMessages] = useState<ContactMessage[]>([]);
  const [dataSource, setDataSource] = useState<string>("");
  const [dataError, setDataError] = useState<string>("");
  const [dbWarning, setDbWarning] = useState<string | null>(null);
  const [dbDiagnostics, setDbDiagnostics] = useState<Record<string, unknown> | null>(null);
  const [explainOutput, setExplainOutput] = useState<Record<string, unknown> | null>(null);
  const [maintenanceResult, setMaintenanceResult] = useState<string>("");
  const [sendingReport, setSendingReport] = useState(false);
  const [reportBanner, setReportBanner] = useState<string>("");

  const [searchQuery, setSearchQuery] = useState("");
  const [selectedTrack, setSelectedTrack] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [gatewayFilter, setGatewayFilter] = useState("all");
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
        setHasMoreRegistrations(Boolean(res.hasMoreRegistrations));
        setNextCursor(res.nextCursor || null);
        setAggregateStats(res.stats || null);
        setSelectedIds([]);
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

  const handleLoadMore = async () => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const res = await fetchMoreRegistrationsServerFn({
        data: {
          user: username,
          pass: password,
          cursorCreatedAt: nextCursor.createdAt,
          cursorId: nextCursor.id,
          limit: 50,
          status: statusFilter,
          track: selectedTrack,
          gateway: gatewayFilter,
          search: searchQuery,
        },
      });
      if (res.ok && "items" in res) {
        setRegistrations((prev) => [...prev, ...(res.items as Registration[])]);
        setHasMoreRegistrations(Boolean(res.hasMore));
        setNextCursor(res.nextCursor || null);
      }
    } finally {
      setLoadingMore(false);
    }
  };

  const handleViewScreenshot = async (r: Registration) => {
    if (r.payment_screenshot) {
      setPreviewProof({
        name: r.name,
        url: r.payment_screenshot,
        utr: r.transaction_id || "",
      });
      return;
    }
    setActionInProgress(r.id);
    try {
      const res = await fetchRegistrationScreenshotServerFn({
        data: { user: username, pass: password, id: r.id },
      });
      if (res.ok && "screenshot" in res && res.screenshot) {
        setRegistrations((prev) =>
          prev.map((item) =>
            item.id === r.id ? { ...item, payment_screenshot: res.screenshot } : item,
          ),
        );
        setPreviewProof({
          name: r.name,
          url: res.screenshot,
          utr: r.transaction_id || "",
        });
      } else {
        alert("No payment screenshot attached to this registration.");
      }
    } finally {
      setActionInProgress(null);
    }
  };

  const handleBulkUpdate = async (status: "confirmed" | "rejected") => {
    if (selectedIds.length === 0) return;
    setActionInProgress("bulk");
    try {
      const res = await bulkUpdatePaymentStatusServerFn({
        data: { user: username, pass: password, ids: selectedIds, status },
      });
      if (res.ok) {
        const selectedSet = new Set(selectedIds);
        setRegistrations((prev) =>
          prev.map((r) => (selectedSet.has(r.id) ? { ...r, payment_status: status } : r)),
        );
        setSelectedIds([]);
      } else {
        alert("error" in res ? res.error : "Bulk update failed");
      }
    } finally {
      setActionInProgress(null);
    }
  };

  const loadDbDiagnostics = async () => {
    const res = await fetchDbDiagnosticsServerFn({ data: { user: username, pass: password } });
    if (res.ok) {
      setDbDiagnostics(res as unknown as Record<string, unknown>);
    }
  };

  const handleRunExplain = async (
    preset: "registrations_cursor" | "registrations_status" | "stats_aggregate",
  ) => {
    const res = await runDbExplainServerFn({ data: { user: username, pass: password, preset } });
    setExplainOutput(res as unknown as Record<string, unknown>);
  };

  const handleRunMaintenance = async () => {
    setMaintenanceResult("Running maintenance…");
    const res = await runDbMaintenanceServerFn({ data: { user: username, pass: password } });
    if (res.ok) {
      setMaintenanceResult(
        `Done: MV refreshed=${String(res.refreshedMaterializedView)}, pruned=${res.prunedWebhookEvents}, analyzed=${res.analyzedTables.join(", ")}`,
      );
      await loadDbDiagnostics();
    } else {
      setMaintenanceResult(`Notice: ${res.error || "Maintenance unavailable"}`);
    }
  };

  const handleSendDailyReport = async () => {
    setSendingReport(true);
    setReportBanner("");
    try {
      const res = await sendDailyReportNowServerFn({ data: { user: username, pass: password } });
      if (res.ok && "recipient" in res) {
        setReportBanner(
          `✓ 24h report sent to ${res.recipient} (${res.totalRegistrations} registration(s), ₹${res.confirmedRevenueInr} confirmed).`,
        );
      } else {
        setReportBanner(`Report notice: ${"error" in res ? res.error : "Could not send email"}`);
      }
    } catch (err: unknown) {
      setReportBanner(
        `Report error: ${err instanceof Error ? err.message : "Failed to send report"}`,
      );
    } finally {
      setSendingReport(false);
    }
  };

  const copyText = (val: string, id: string) => {
    try {
      void navigator.clipboard?.writeText(val)?.catch(() => {});
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 2000);
    } catch {
      // Clipboard API unavailable
    }
  };

  const exportCSV = () => {
    if (!registrations.length) return;
    const safeCell = (val: unknown) => {
      const raw = String(val ?? "").replace(/\0/g, "");
      const neutralized = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
      return `"${neutralized.replace(/"/g, '""')}"`;
    };
    const headers = [
      "Ticket Code",
      "Payment Status",
      "Payment Gateway",
      "OCR Status",
      "Lead Name",
      "Team Members",
      "College",
      "Email",
      "Phone",
      "Team Size",
      "Amount (INR)",
      "12-Digit UTR / Payment ID",
      "Gateway Order ID",
      "Innovation Track",
      "Event",
      "Submitted At",
    ];
    const rows = registrations.map((r) => [
      safeCell(r.ticket_code),
      safeCell(r.payment_status || "pending_verification"),
      safeCell(
        r.payment_gateway || (r.transaction_id?.startsWith("pay_") ? "razorpay" : "famgateway"),
      ),
      safeCell(r.ocr_status || "unverified"),
      safeCell(r.name),
      safeCell(r.team_members),
      safeCell(r.college),
      safeCell(r.email),
      safeCell(r.phone),
      r.team_size || 1,
      r.amount || (r.team_size || 1) * TICKET_PRICE_PER_PARTICIPANT_INR,
      safeCell(r.transaction_id),
      safeCell(r.famgateway_order_id),
      safeCell(r.track),
      safeCell(r.event_slug),
      safeCell(r.created_at),
    ]);
    const csvContent =
      "data:text/csv;charset=utf-8," +
      [headers.map(safeCell).join(","), ...rows.map((e) => e.join(","))].join("\n");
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
      const gw =
        r.payment_gateway ||
        (r.transaction_id?.startsWith("pay_") || r.famgateway_order_id?.startsWith("order_")
          ? "razorpay"
          : "famgateway");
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
      const matchesGateway = gatewayFilter === "all" || gw === gatewayFilter;
      const matchesStatus =
        statusFilter === "all" ||
        (statusFilter === "confirmed" && r.payment_status === "confirmed") ||
        (statusFilter === "pending" && r.payment_status === "pending_verification") ||
        (statusFilter === "rejected" && r.payment_status === "rejected");

      return matchesSearch && matchesTrack && matchesGateway && matchesStatus;
    });
  }, [registrations, searchQuery, selectedTrack, gatewayFilter, statusFilter]);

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

  const gatewayBreakdown = useMemo(() => {
    if (aggregateStats?.byGateway && aggregateStats.byGateway.length > 0) {
      const fam = aggregateStats.byGateway.find((g) => g.gateway === "famgateway");
      const rzp = aggregateStats.byGateway.find((g) => g.gateway === "razorpay");
      return {
        famCount: fam?.totalCount ?? 0,
        famConfirmed: fam?.confirmedCount ?? 0,
        famRevenue: fam?.confirmedRevenue ?? 0,
        rzpCount: rzp?.totalCount ?? 0,
        rzpConfirmed: rzp?.confirmedCount ?? 0,
        rzpRevenue: rzp?.confirmedRevenue ?? 0,
      };
    }
    let famCount = 0,
      famConfirmed = 0,
      famRevenue = 0,
      rzpCount = 0,
      rzpConfirmed = 0,
      rzpRevenue = 0;
    for (const r of registrations) {
      const gw =
        r.payment_gateway ||
        (r.transaction_id?.startsWith("pay_") || r.famgateway_order_id?.startsWith("order_")
          ? "razorpay"
          : "famgateway");
      const amt = Number(r.amount || r.team_size * TICKET_PRICE_PER_PARTICIPANT_INR);
      if (gw === "razorpay") {
        rzpCount++;
        if (r.payment_status === "confirmed") {
          rzpConfirmed++;
          rzpRevenue += amt;
        }
      } else {
        famCount++;
        if (r.payment_status === "confirmed") {
          famConfirmed++;
          famRevenue += amt;
        }
      }
    }
    return { famCount, famConfirmed, famRevenue, rzpCount, rzpConfirmed, rzpRevenue };
  }, [aggregateStats, registrations]);

  const trackBreakdown = useMemo(() => {
    if (aggregateStats?.byTrack && aggregateStats.byTrack.length > 0) {
      return aggregateStats.byTrack;
    }
    const map = new Map<
      string,
      { track: string; totalCount: number; confirmedCount: number; revenue: number }
    >();
    for (const r of registrations) {
      const key = r.track || "General";
      const cur = map.get(key) || { track: key, totalCount: 0, confirmedCount: 0, revenue: 0 };
      cur.totalCount++;
      if (r.payment_status === "confirmed") {
        cur.confirmedCount++;
        cur.revenue += Number(r.amount || r.team_size * TICKET_PRICE_PER_PARTICIPANT_INR);
      }
      map.set(key, cur);
    }
    return Array.from(map.values());
  }, [aggregateStats, registrations]);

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

  // Summary Metrics (prefer Materialized View / Single-Pass Aggregate KPIs when available)
  const totalCount = aggregateStats?.totalCount ?? registrations.length;
  const confirmedCount =
    aggregateStats?.confirmedCount ??
    registrations.filter((r) => r.payment_status === "confirmed").length;
  const pendingCount =
    aggregateStats?.pendingCount ??
    registrations.filter((r) => r.payment_status === "pending_verification").length;
  const totalRevenue =
    aggregateStats?.totalRevenue ??
    registrations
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

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            onClick={() => void handleSendDailyReport()}
            disabled={sendingReport}
            className="rounded-lg border border-sky-500/30 bg-sky-500/10 px-3 py-1.5 text-xs font-medium text-sky-300 hover:bg-sky-500/20 transition cursor-pointer disabled:opacity-50"
          >
            {sendingReport ? "Sending Report…" : "✉ Send 24h Report"}
          </button>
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

      {reportBanner && (
        <div className="mt-4 rounded-xl border border-sky-500/30 bg-sky-500/10 p-3 text-xs text-sky-200">
          {reportBanner}
        </div>
      )}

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
          <p className="mt-2 text-2xl font-bold text-foreground">{totalCount}</p>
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

      {/* Payment Gateway & Track Visualizations */}
      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-border bg-card p-5">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Gateway Revenue Split
            </h3>
            <span className="text-xs text-muted-foreground">
              Confirmation Rate:{" "}
              <strong className="text-foreground">
                {totalCount > 0 ? Math.round((confirmedCount / totalCount) * 100) : 0}%
              </strong>
            </span>
          </div>
          <div className="mt-4 grid grid-cols-2 gap-3">
            <div className="rounded-lg border border-emerald-500/20 bg-emerald-500/5 p-3">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-emerald-400">FamGateway UPI</span>
                <span className="text-muted-foreground">{gatewayBreakdown.famCount} orders</span>
              </div>
              <p className="mt-1.5 text-xl font-bold text-foreground">
                ₹{gatewayBreakdown.famRevenue}
              </p>
              <p className="text-[11px] text-muted-foreground">
                {gatewayBreakdown.famConfirmed} confirmed
              </p>
            </div>
            <div className="rounded-lg border border-sky-500/20 bg-sky-500/5 p-3">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-sky-400">Razorpay</span>
                <span className="text-muted-foreground">{gatewayBreakdown.rzpCount} orders</span>
              </div>
              <p className="mt-1.5 text-xl font-bold text-foreground">
                ₹{gatewayBreakdown.rzpRevenue}
              </p>
              <p className="text-[11px] text-muted-foreground">
                {gatewayBreakdown.rzpConfirmed} confirmed
              </p>
            </div>
          </div>
          {/* Visual Split Bar */}
          {gatewayBreakdown.famRevenue + gatewayBreakdown.rzpRevenue > 0 && (
            <div className="mt-3">
              <div className="flex h-2 w-full overflow-hidden rounded-full bg-muted">
                <div
                  className="bg-emerald-400 transition-all"
                  style={{
                    width: `${Math.round(
                      (gatewayBreakdown.famRevenue /
                        (gatewayBreakdown.famRevenue + gatewayBreakdown.rzpRevenue)) *
                        100,
                    )}%`,
                  }}
                />
                <div
                  className="bg-sky-400 transition-all"
                  style={{
                    width: `${Math.round(
                      (gatewayBreakdown.rzpRevenue /
                        (gatewayBreakdown.famRevenue + gatewayBreakdown.rzpRevenue)) *
                        100,
                    )}%`,
                  }}
                />
              </div>
            </div>
          )}
        </div>

        <div className="rounded-xl border border-border bg-card p-5">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Track Breakdown
          </h3>
          <div className="mt-3 space-y-2.5">
            {trackBreakdown.length === 0 ? (
              <p className="text-xs text-muted-foreground">No track data recorded yet.</p>
            ) : (
              trackBreakdown.map((t) => {
                const pct = totalCount > 0 ? Math.round((t.totalCount / totalCount) * 100) : 0;
                return (
                  <div key={t.track} className="space-y-1 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="truncate font-medium text-foreground">{t.track}</span>
                      <span className="font-mono text-muted-foreground">
                        {t.totalCount} ({t.confirmedCount} paid · ₹{t.revenue})
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                      <div
                        className="h-full rounded-full bg-primary transition-all"
                        style={{ width: `${Math.max(4, pct)}%` }}
                      />
                    </div>
                  </div>
                );
              })
            )}
          </div>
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
        <button
          onClick={() => {
            setActiveTab("diagnostics");
            void loadDbDiagnostics();
          }}
          className={`border-b-2 px-4 py-2.5 text-sm font-semibold transition-colors cursor-pointer ${
            activeTab === "diagnostics"
              ? "border-primary text-foreground"
              : "border-transparent text-muted-foreground hover:text-foreground"
          }`}
        >
          DB Lifecycle &amp; Monitoring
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
              <span className="text-xs text-muted-foreground">Gateway:</span>
              <select
                value={gatewayFilter}
                onChange={(e) => setGatewayFilter(e.target.value)}
                className="rounded-lg border border-input bg-background px-3 py-1.5 text-xs text-foreground outline-none focus:border-ring cursor-pointer"
              >
                <option value="all">All Gateways</option>
                <option value="famgateway">FamGateway UPI</option>
                <option value="razorpay">Razorpay</option>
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
                {tracks.map((trackName) => (
                  <option key={trackName} value={trackName}>
                    {trackName}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}
      </div>

      {/* Tab 1: Registrations Table */}
      {activeTab === "registrations" && (
        <div className="mt-6 space-y-4">
          {selectedIds.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-primary/30 bg-primary/5 px-4 py-2.5 text-xs">
              <span className="font-semibold text-foreground">
                {selectedIds.length} registration(s) selected
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={actionInProgress === "bulk"}
                  onClick={() => void handleBulkUpdate("confirmed")}
                  className="rounded bg-emerald-500/20 px-3 py-1 font-semibold text-emerald-400 hover:bg-emerald-500/30 cursor-pointer"
                >
                  ✓ Bulk Confirm
                </button>
                <button
                  type="button"
                  disabled={actionInProgress === "bulk"}
                  onClick={() => void handleBulkUpdate("rejected")}
                  className="rounded border border-destructive/40 px-3 py-1 font-semibold text-destructive hover:bg-destructive/10 cursor-pointer"
                >
                  ✕ Bulk Reject
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedIds([])}
                  className="text-muted-foreground hover:text-foreground"
                >
                  Clear
                </button>
              </div>
            </div>
          )}
          <div className="overflow-x-auto rounded-xl border border-border bg-card shadow-lg">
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
                    <th className="px-3 py-3">
                      <input
                        type="checkbox"
                        aria-label="Select all visible registrations"
                        checked={
                          filteredRegistrations.length > 0 &&
                          filteredRegistrations.every((r) => selectedIds.includes(r.id))
                        }
                        onChange={(e) => {
                          if (e.target.checked) {
                            setSelectedIds(filteredRegistrations.map((r) => r.id));
                          } else {
                            setSelectedIds([]);
                          }
                        }}
                      />
                    </th>
                    <th className="px-4 py-3">Ticket ID</th>
                    <th className="px-4 py-3">Participant</th>
                    <th className="px-4 py-3">Contact</th>
                    <th className="px-4 py-3">Amount</th>
                    <th className="px-4 py-3">Gateway &amp; OCR</th>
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
                        <td className="px-3 py-3">
                          <input
                            type="checkbox"
                            aria-label={`Select ${r.ticket_code || r.name}`}
                            checked={selectedIds.includes(r.id)}
                            onChange={(e) => {
                              setSelectedIds((prev) =>
                                e.target.checked
                                  ? [...prev, r.id]
                                  : prev.filter((id) => id !== r.id),
                              );
                            }}
                          />
                        </td>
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

                        {/* Gateway & OCR Validation Badge */}
                        <td className="px-4 py-3 text-xs">
                          {(() => {
                            const gw =
                              r.payment_gateway ||
                              (r.transaction_id?.startsWith("pay_") ||
                              r.famgateway_order_id?.startsWith("order_")
                                ? "razorpay"
                                : "famgateway");
                            return (
                              <span
                                className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase ${
                                  gw === "razorpay"
                                    ? "border-sky-500/30 bg-sky-500/10 text-sky-400"
                                    : "border-emerald-500/30 bg-emerald-500/10 text-emerald-400"
                                }`}
                              >
                                {gw}
                              </span>
                            );
                          })()}
                          <div className="mt-1">
                            <span
                              title={r.ocr_notes || ""}
                              className={`inline-flex rounded px-1.5 py-0.5 text-[10px] font-medium ${
                                r.ocr_status === "verified"
                                  ? "bg-emerald-500/10 text-emerald-400"
                                  : r.ocr_status === "review_needed"
                                    ? "bg-amber-500/10 text-amber-300"
                                    : "bg-muted text-muted-foreground"
                              }`}
                            >
                              {r.ocr_status === "verified"
                                ? "OCR Verified"
                                : r.ocr_status === "review_needed"
                                  ? "OCR Review"
                                  : "OCR Pending"}
                            </span>
                          </div>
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
                          {(r.has_screenshot || r.payment_screenshot) && (
                            <button
                              type="button"
                              onClick={() => void handleViewScreenshot(r)}
                              className="mt-1 block text-[11px] font-medium text-primary hover:underline cursor-pointer"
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
          {hasMoreRegistrations && (
            <div className="flex justify-center">
              <button
                type="button"
                disabled={loadingMore}
                onClick={() => void handleLoadMore()}
                className="btn-ghost px-5 py-2 text-xs font-semibold cursor-pointer"
              >
                {loadingMore ? "Loading next page…" : "Load More (Cursor Pagination)"}
              </button>
            </div>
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

      {/* Tab 3: DB Lifecycle & Monitoring */}
      {activeTab === "diagnostics" && (
        <div className="mt-6 space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-5">
            <div>
              <h3 className="text-base font-semibold text-foreground">
                Database Maintenance &amp; Query Analysis
              </h3>
              <p className="text-xs text-muted-foreground">
                Refresh materialized views, prune expired webhook events, run ANALYZE, and inspect
                EXPLAIN (ANALYZE, BUFFERS) plans.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void handleRunMaintenance()}
                className="btn-silver px-3 py-1.5 text-xs font-semibold cursor-pointer"
              >
                Run Maintenance
              </button>
              <button
                type="button"
                onClick={() => void handleRunExplain("registrations_cursor")}
                className="btn-ghost px-3 py-1.5 text-xs cursor-pointer"
              >
                EXPLAIN Cursor Query
              </button>
              <button
                type="button"
                onClick={() => void handleRunExplain("stats_aggregate")}
                className="btn-ghost px-3 py-1.5 text-xs cursor-pointer"
              >
                EXPLAIN MV Stats
              </button>
            </div>
          </div>

          {maintenanceResult && (
            <div className="rounded-xl border border-primary/30 bg-primary/5 p-3 text-xs text-foreground">
              {maintenanceResult}
            </div>
          )}

          {explainOutput && (
            <div className="rounded-xl border border-border bg-card p-4">
              <h4 className="mb-2 text-xs font-semibold uppercase text-muted-foreground">
                Query Execution Analysis (EXPLAIN ANALYZE)
              </h4>
              <pre className="max-h-64 overflow-auto text-[11px] text-foreground">
                {JSON.stringify(explainOutput, null, 2)}
              </pre>
            </div>
          )}

          {dbDiagnostics && (
            <div className="rounded-xl border border-border bg-card p-4">
              <h4 className="mb-2 text-xs font-semibold uppercase text-muted-foreground">
                Pool Health, Index Usage (pg_stat_user_indexes) &amp; Slow Query Monitor
              </h4>
              <pre className="max-h-96 overflow-auto text-[11px] text-foreground">
                {JSON.stringify(dbDiagnostics, null, 2)}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
