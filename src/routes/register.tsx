import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { useState, type FormEvent, type ChangeEvent } from "react";
import { z } from "zod";
import { PageHeader, Section } from "@/components/layout/SiteChrome";
import { whatsappUrl } from "@/config/site";
import {
  registerOptions,
  tracks,
  TICKET_PRICE_PER_PARTICIPANT_INR,
  calculateTicketPrice,
  hackx1,
} from "@/content/site-content";
import { pageHead } from "@/lib/seo";
import { SpotlightCard } from "@/components/SpotlightCard";

export const Route = createFileRoute("/register")({
  staticData: { sitemap: true },
  head: () =>
    pageHead(
      "/register",
      "Register for HackX 1.0 | HackX",
      "Register for HackX 1.0 on 28 December 2026. Secure your ticket for ₹499 per participant.",
      { crumb: "Register" },
    ),
  component: RegisterPage,
});

export const registrationSchema = z.object({
  name: z.string().trim().min(1, "Enter your name").max(100),
  college: z.string().trim().min(1, "Enter your school or college").max(150),
  phone: z
    .string()
    .trim()
    .regex(/^[0-9+ ]{8,16}$/, "Enter a valid phone number"),
  email: z.string().trim().email("Enter a valid email").max(255),
  team_size: z.coerce.number().int().min(1).max(4),
  event_slug: z.enum(["hackx-1-0", "general"]),
  track: z.string().max(60).optional().default(""),
  team_members: z.array(z.string().trim()).optional().default([]),
  ticket_code: z.string().optional(),
  transaction_id: z.string().trim().min(3, "Enter your payment transaction or UTR ID").max(100),
  payment_screenshot: z.string().trim().min(10, "Please upload your payment screenshot"),
});

export type RegistrationData = z.infer<typeof registrationSchema>;

export interface ConfirmedTicket {
  ticketCode: string;
  name: string;
  college: string;
  phone: string;
  email: string;
  teamSize: number;
  teamMembers: string[];
  track: string;
  eventSlug: string;
  amount: number;
  transactionId: string;
  paymentStatus: string;
  createdAt: string;
}

export function generateTicketCode(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let random = "";
  for (let i = 0; i < 6; i++) {
    random += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return `HX-${random}`;
}

export const initiateFamGatewayOrderServerFn = createServerFn({ method: "POST" })
  .validator(
    (d: { amount: number; customerName: string; customerPhone: string; ticketCode: string }) => d,
  )
  .handler(async ({ data }) => {
    try {
      const { createFamGatewayOrder } = await import("@/lib/famgateway.server");
      return await createFamGatewayOrder({
        amount: data.amount,
        customerName: data.customerName,
        customerPhone: data.customerPhone,
        orderId: data.ticketCode,
      });
    } catch (err) {
      console.warn("[Register] Failed to initialize FamGateway order:", err);
      const fallbackUpi = `upi://pay?pa=clubhackx@gmail.com&pn=HackX%20Club&am=${data.amount.toFixed(2)}&cu=INR&tn=HackX%20${data.ticketCode}`;
      return {
        ok: true,
        orderId: data.ticketCode,
        amount: data.amount,
        payableAmount: data.amount,
        upiIntent: fallbackUpi,
        qrUrl: `https://api.qrserver.com/v1/create-qr-code/?size=250x250&data=${encodeURIComponent(fallbackUpi)}`,
      };
    }
  });

export const checkFamGatewayStatusServerFn = createServerFn({ method: "POST" })
  .validator((d: { orderId: string }) => d)
  .handler(async ({ data }) => {
    try {
      const { checkFamGatewayOrderStatus } = await import("@/lib/famgateway.server");
      return await checkFamGatewayOrderStatus(data.orderId);
    } catch {
      return { status: "pending" as const };
    }
  });

export const submitRegistrationServerFn = createServerFn({ method: "POST" })
  .validator((d: RegistrationData) => d)
  .handler(async ({ data }) => {
    let saved = false;
    const reasons: string[] = [];
    const ticketCode = data.ticket_code || generateTicketCode();
    const amount = calculateTicketPrice(data.team_size);
    const cleanMembers = (data.team_members || []).map((m) => m.trim()).filter(Boolean);
    const teamMembersJson = JSON.stringify(cleanMembers);

    // 1. Try local/direct Postgres first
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

        // Ensure columns exist on database
        await sql`
          ALTER TABLE public.registrations
            ADD COLUMN IF NOT EXISTS ticket_code text,
            ADD COLUMN IF NOT EXISTS team_members text,
            ADD COLUMN IF NOT EXISTS amount integer NOT NULL DEFAULT 499,
            ADD COLUMN IF NOT EXISTS transaction_id text,
            ADD COLUMN IF NOT EXISTS payment_screenshot text,
            ADD COLUMN IF NOT EXISTS payment_status text NOT NULL DEFAULT 'pending_verification';
        `.catch(() => {});

        await sql`
          INSERT INTO public.registrations (
            name,
            college,
            phone,
            email,
            team_size,
            track,
            event_slug,
            ticket_code,
            team_members,
            amount,
            transaction_id,
            payment_screenshot,
            payment_status
          )
          VALUES (
            ${data.name},
            ${data.college},
            ${data.phone},
            ${data.email},
            ${data.team_size},
            ${data.track || ""},
            ${data.event_slug},
            ${ticketCode},
            ${teamMembersJson},
            ${amount},
            ${data.transaction_id},
            ${data.payment_screenshot},
            ${"pending_verification"}
          );
        `;
        await sql.end();
        saved = true;
      } catch (err: unknown) {
        console.warn("[Register] Postgres insert error:", err);
        reasons.push(err instanceof Error ? `Database: ${err.message}` : "Database insert failed");
      }
    }

    // 2. Dual-write or fallback to Supabase if configured
    try {
      const { supabase } = await import("@/integrations/supabase/client");
      const fullRecord = {
        name: data.name,
        college: data.college,
        phone: data.phone,
        email: data.email,
        team_size: data.team_size,
        track: data.track || "",
        event_slug: data.event_slug,
        ticket_code: ticketCode,
        team_members: teamMembersJson,
        amount,
        transaction_id: data.transaction_id,
        payment_screenshot: data.payment_screenshot,
        payment_status: "pending_verification",
      };
      const { error } = await supabase.from("registrations").insert(fullRecord);
      if (!error) {
        saved = true;
      } else {
        // If Supabase rejected because of missing schema columns (e.g., amount or payment fields),
        // fallback to inserting the core registration fields so the submission is never lost.
        const isColumnMismatch =
          error.message?.includes("column") ||
          error.message?.includes("schema cache") ||
          error.code === "PGRST204" ||
          error.code === "42703";

        if (isColumnMismatch) {
          console.warn(
            "[Register] Supabase schema cache missing payment columns, retrying with core fields:",
            error.message,
          );
          const coreRecord = {
            name: data.name,
            college: data.college,
            phone: data.phone,
            email: data.email,
            team_size: data.team_size,
            track: data.track || "",
            event_slug: data.event_slug,
          };
          const { error: coreError } = await supabase.from("registrations").insert(coreRecord);
          if (!coreError) {
            saved = true;
          } else {
            reasons.push(`Supabase: ${coreError.message}`);
          }
        } else {
          reasons.push(`Supabase: ${error.message}`);
        }
      }
    } catch (err: unknown) {
      reasons.push(err instanceof Error ? `Supabase: ${err.message}` : "Supabase insert failed");
    }

    if (saved) {
      let emailSent = false;
      try {
        const { completeRegistrationConfirmation } =
          await import("@/lib/registration-confirmation.server");
        const res = await completeRegistrationConfirmation({
          to: data.email,
          name: data.name,
          college: data.college,
          teamSize: data.team_size,
          track: data.track,
          eventSlug: data.event_slug,
          ticketCode,
          amount,
          transactionId: data.transaction_id,
          teamMembers: cleanMembers,
        });
        emailSent = res.emailSent;
      } catch (err) {
        console.warn("[Register] Could not send confirmation email:", err);
      }

      return {
        ok: true,
        emailSent,
        ticket: {
          ticketCode,
          name: data.name,
          college: data.college,
          phone: data.phone,
          email: data.email,
          teamSize: data.team_size,
          teamMembers: cleanMembers,
          track: data.track || "General Track",
          eventSlug: data.event_slug,
          amount,
          transactionId: data.transaction_id,
          paymentStatus: "pending_verification",
          createdAt: new Date().toISOString(),
        },
      };
    }

    return {
      ok: false,
      error: reasons.length
        ? reasons.join(" · ")
        : "Failed to record registration (no database reachable)",
    };
  });

const field =
  "w-full rounded-lg border border-input bg-background px-4 py-3 text-foreground outline-none transition focus:border-ring";

function RegisterPage() {
  const [step, setStep] = useState<"details" | "checkout" | "ticket">("details");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [status, setStatus] = useState<"idle" | "saving" | "done" | "error">("idle");
  const [saveError, setSaveError] = useState("");
  const [emailSent, setEmailSent] = useState(false);
  const [confirmedTicket, setConfirmedTicket] = useState<ConfirmedTicket | null>(null);
  const [copied, setCopied] = useState(false);

  // Form State
  const [event, setEvent] = useState<"hackx-1-0" | "general">("hackx-1-0");
  const [name, setName] = useState("");
  const [college, setCollege] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [teamSize, setTeamSize] = useState(1);
  const [track, setTrack] = useState("");
  const [teamMembers, setTeamMembers] = useState<string[]>(["", "", ""]);
  const [transactionId, setTransactionId] = useState("");
  const [paymentScreenshot, setPaymentScreenshot] = useState<string>("");
  const [screenshotFileName, setScreenshotFileName] = useState<string>("");

  // FamGateway Dynamic State
  const [ticketCode] = useState(() => generateTicketCode());
  const [gatewayOrder, setGatewayOrder] = useState<{
    qrUrl?: string;
    upiIntent?: string;
    checkoutUrl?: string;
    orderId?: string;
    payableAmount?: number;
  } | null>(null);
  const [loadingGateway, setLoadingGateway] = useState(false);
  const [checkingStatus, setCheckingStatus] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");

  const totalAmount = calculateTicketPrice(teamSize);

  // Handle member name change
  const handleMemberChange = (index: number, val: string) => {
    setTeamMembers((prev) => {
      const copy = [...prev];
      copy[index] = val;
      return copy;
    });
  };

  // Handle image upload to base64
  const handleScreenshotChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!file.type.startsWith("image/")) {
      setErrors((prev) => ({
        ...prev,
        ["payment_screenshot"]: "Please select an image file (PNG, JPG, or WEBP)",
      }));
      return;
    }

    if (file.size > 5 * 1024 * 1024) {
      setErrors((prev) => ({
        ...prev,
        ["payment_screenshot"]: "Image must be under 5MB",
      }));
      return;
    }

    setScreenshotFileName(file.name);
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result as string;
      setPaymentScreenshot(result);
      setErrors((prev) => {
        const copy = { ...prev };
        delete copy["payment_screenshot"];
        return copy;
      });
    };
    reader.readAsDataURL(file);
  };

  // Step 1 Validation -> Proceed to Checkout with FamGateway Init
  const handleProceedToCheckout = () => {
    const activeMembers = teamMembers.slice(0, teamSize - 1);
    const partialData = {
      name,
      college,
      phone,
      email,
      team_size: teamSize,
      event_slug: event,
      track: event === "hackx-1-0" ? track : "",
      team_members: activeMembers,
      transaction_id: "placeholder",
      payment_screenshot: "placeholder-placeholder",
    };

    const res = registrationSchema.safeParse(partialData);
    if (!res.success) {
      const errMap: Record<string, string> = {};
      for (const issue of res.error.issues) {
        const path = String(issue.path[0]);
        if (path !== "transaction_id" && path !== "payment_screenshot") {
          errMap[path] = issue.message;
        }
      }
      if (Object.keys(errMap).length > 0) {
        setErrors(errMap);
        return;
      }
    }

    // Ensure additional members have names entered
    if (teamSize > 1) {
      const missingIdx = activeMembers.findIndex((m) => !m.trim());
      if (missingIdx !== -1) {
        setErrors({
          [`member_${missingIdx + 2}`]: `Enter Member ${missingIdx + 2}'s name`,
        });
        return;
      }
    }

    setErrors({});
    setStep("checkout");
    window.scrollTo({ top: 120, behavior: "smooth" });

    // Initialize FamGateway Order
    setLoadingGateway(true);
    setStatusMessage("");
    initiateFamGatewayOrderServerFn({
      data: {
        amount: totalAmount,
        customerName: name.trim(),
        customerPhone: phone.trim(),
        ticketCode,
      },
    })
      .then((order) => {
        if (order.ok) {
          setGatewayOrder(order);
        }
      })
      .catch((err) => {
        console.warn("[Register] FamGateway init error:", err);
      })
      .finally(() => {
        setLoadingGateway(false);
      });
  };

  // Live status check from FamGateway API
  const handleCheckStatus = async () => {
    const targetOrderId = gatewayOrder?.orderId || ticketCode;
    setCheckingStatus(true);
    setStatusMessage("");
    try {
      const res = await checkFamGatewayStatusServerFn({ data: { orderId: targetOrderId } });
      if (res.status === "success") {
        setStatusMessage("✓ Payment confirmed by FamGateway!");
        if (res.utr) {
          setTransactionId(res.utr);
        }
      } else {
        setStatusMessage("Payment pending. Please complete UPI transfer and check again.");
      }
    } catch {
      setStatusMessage("Could not verify status automatically. Please enter your UTR number.");
    } finally {
      setCheckingStatus(false);
    }
  };

  // Final Form Submission
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();

    const activeMembers = teamMembers.slice(0, teamSize - 1);
    const fullData: RegistrationData = {
      name: name.trim(),
      college: college.trim(),
      phone: phone.trim(),
      email: email.trim(),
      team_size: teamSize,
      event_slug: event,
      track: event === "hackx-1-0" ? track : "",
      team_members: activeMembers,
      ticket_code: ticketCode,
      transaction_id: transactionId.trim(),
      payment_screenshot: paymentScreenshot,
    };

    const parsed = registrationSchema.safeParse(fullData);
    if (!parsed.success) {
      const errs: Record<string, string> = {};
      parsed.error.issues.forEach((i) => {
        errs[String(i.path[0])] = i.message;
      });
      setErrors(errs);
      return;
    }

    setErrors({});
    setSaveError("");
    setStatus("saving");

    try {
      const res = await submitRegistrationServerFn({ data: parsed.data });
      if (res.ok) {
        setEmailSent(res.emailSent);
        setConfirmedTicket(res.ticket || null);
        setStatus("done");
        setStep("ticket");
        window.scrollTo({ top: 80, behavior: "smooth" });
      } else {
        setSaveError(res.error || "Unknown error occurred while processing registration.");
        setStatus("error");
      }
    } catch (err: unknown) {
      setSaveError(err instanceof Error ? err.message : "Network or server connection failed");
      setStatus("error");
    }
  };

  const copyTicketId = (id: string) => {
    navigator.clipboard.writeText(id);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const wa = (
    <a
      href={whatsappUrl()}
      target="_blank"
      rel="noopener noreferrer"
      className="btn-ghost w-full justify-center py-4 text-base"
    >
      Join Official WhatsApp Group
    </a>
  );

  return (
    <main className="pb-16">
      <PageHeader
        eyebrow="HackX 1.0 · 28 Dec 2026"
        title="Register & Get Ticket"
        intro="₹499 per participant. Secure your spot in minutes."
      />

      <Section>
        {/* STEP 3: CONFIRMED DIGITAL TICKET VIEW */}
        {step === "ticket" && confirmedTicket ? (
          <div className="mx-auto max-w-2xl space-y-6">
            <SpotlightCard className="overflow-hidden rounded-2xl border border-border/80 bg-card p-6 sm:p-8 shadow-2xl">
              {/* Ticket Header */}
              <div className="flex flex-wrap items-center justify-between gap-4 border-b border-border/60 pb-6">
                <div>
                  <span className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                    Official Entry Pass
                  </span>
                  <h2 className="text-2xl font-bold tracking-tight text-foreground sm:text-3xl">
                    HackX 1.0 Ticket
                  </h2>
                </div>
                <div className="inline-flex items-center gap-2 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-1 text-xs font-medium text-emerald-400">
                  <span className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse" />
                  Payment Verification Pending
                </div>
              </div>

              {/* Identifiable Ticket Code Banner */}
              <div className="my-6 rounded-xl border border-primary/20 bg-primary/5 p-4 sm:p-5">
                <span className="text-xs font-medium text-muted-foreground uppercase tracking-wider">
                  Ticket Identifiable ID
                </span>
                <div className="mt-1.5 flex flex-wrap items-center justify-between gap-3">
                  <span className="font-mono text-2xl font-black tracking-widest text-primary sm:text-3xl">
                    {confirmedTicket.ticketCode}
                  </span>
                  <button
                    type="button"
                    onClick={() => copyTicketId(confirmedTicket.ticketCode)}
                    className="rounded-md border border-input bg-background/80 px-3 py-1.5 text-xs font-medium text-foreground hover:bg-accent transition"
                  >
                    {copied ? "Copied!" : "Copy ID"}
                  </button>
                </div>
              </div>

              {/* Ticket Breakdown Grid */}
              <div className="grid gap-4 sm:grid-cols-2 text-sm">
                <div>
                  <span className="text-muted-foreground text-xs uppercase font-medium">
                    Lead Participant
                  </span>
                  <p className="mt-0.5 font-semibold text-foreground text-base">
                    {confirmedTicket.name}
                  </p>
                  <p className="text-xs text-muted-foreground">{confirmedTicket.email}</p>
                </div>

                <div>
                  <span className="text-muted-foreground text-xs uppercase font-medium">
                    Institution / College
                  </span>
                  <p className="mt-0.5 font-semibold text-foreground text-base">
                    {confirmedTicket.college}
                  </p>
                </div>

                <div>
                  <span className="text-muted-foreground text-xs uppercase font-medium">
                    Team Size & Ticket Pricing
                  </span>
                  <p className="mt-0.5 font-semibold text-foreground">
                    {confirmedTicket.teamSize} Member{confirmedTicket.teamSize > 1 ? "s" : ""} ·{" "}
                    <span className="text-emerald-400">₹{confirmedTicket.amount}</span>{" "}
                    <span className="text-xs text-muted-foreground">
                      (₹{TICKET_PRICE_PER_PARTICIPANT_INR} × {confirmedTicket.teamSize})
                    </span>
                  </p>
                </div>

                <div>
                  <span className="text-muted-foreground text-xs uppercase font-medium">
                    Innovation Track
                  </span>
                  <p className="mt-0.5 font-semibold text-foreground">
                    {confirmedTicket.track || "General"}
                  </p>
                </div>
              </div>

              {/* Team Members List */}
              <div className="mt-6 border-t border-border/60 pt-4">
                <span className="text-xs font-medium text-muted-foreground uppercase tracking-wider">
                  Registered Team Members
                </span>
                <ul className="mt-2 divide-y divide-border/40 rounded-lg border border-border/50 bg-background/50">
                  <li className="flex items-center justify-between px-4 py-2.5 text-sm font-medium">
                    <span className="flex items-center gap-2">
                      <span className="flex h-5 w-5 items-center justify-center rounded-full bg-primary/20 text-[10px] font-bold text-primary">
                        1
                      </span>
                      {confirmedTicket.name}
                    </span>
                    <span className="text-xs text-muted-foreground">Team Lead</span>
                  </li>
                  {confirmedTicket.teamMembers.map((member, idx) => (
                    <li
                      key={idx}
                      className="flex items-center justify-between px-4 py-2.5 text-sm font-medium"
                    >
                      <span className="flex items-center gap-2">
                        <span className="flex h-5 w-5 items-center justify-center rounded-full bg-secondary text-[10px] font-bold text-muted-foreground">
                          {idx + 2}
                        </span>
                        {member}
                      </span>
                      <span className="text-xs text-muted-foreground">Member {idx + 2}</span>
                    </li>
                  ))}
                </ul>
              </div>

              {/* Transaction & Proof Info */}
              <div className="mt-5 rounded-lg border border-border/60 bg-muted/20 px-4 py-3 text-xs flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="text-muted-foreground">Transaction ID / UTR: </span>
                  <span className="font-mono font-medium text-foreground">
                    {confirmedTicket.transactionId}
                  </span>
                </div>
                <div className="text-muted-foreground">
                  Event Date: <span className="text-foreground font-medium">{hackx1.date}</span>
                </div>
              </div>

              {/* Status Message */}
              <div className="mt-6 rounded-lg bg-accent/40 p-4 text-xs text-muted-foreground leading-relaxed">
                {emailSent ? (
                  <p className="text-foreground">
                    ✓ A confirmation email with your ticket details has been sent to{" "}
                    <strong>{confirmedTicket.email}</strong>.
                  </p>
                ) : (
                  <p>
                    Your ticket registration has been recorded successfully. Please save or
                    screenshot this ticket for your check-in records.
                  </p>
                )}
                <p className="mt-1">
                  Our operations team is cross-checking your transaction ID. You will receive final
                  event check-in details prior to December 28, 2026.
                </p>
              </div>

              {/* Action Buttons */}
              <div className="mt-6 flex flex-col sm:flex-row gap-3">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="btn-silver flex-1 justify-center py-3.5 text-sm font-medium"
                >
                  Print / Save Ticket Pass
                </button>
                <div className="flex-1">{wa}</div>
              </div>
            </SpotlightCard>

            <div className="text-center">
              <button
                type="button"
                onClick={() => {
                  setStep("details");
                  setStatus("idle");
                  setConfirmedTicket(null);
                  setTransactionId("");
                  setPaymentScreenshot("");
                  setScreenshotFileName("");
                  setGatewayOrder(null);
                }}
                className="text-xs text-muted-foreground hover:text-foreground underline underline-offset-4"
              >
                ← Register another participant or team
              </button>
            </div>
          </div>
        ) : (
          <div className="mx-auto max-w-xl">
            {/* Step Progress Bar */}
            <div className="mb-6 flex items-center justify-between text-xs text-muted-foreground">
              <span
                className={`font-semibold ${step === "details" ? "text-primary" : "text-foreground"}`}
              >
                1. Team Details
              </span>
              <span className="h-px flex-1 bg-border/60 mx-4" />
              <span
                className={`font-semibold ${step === "checkout" ? "text-primary" : "text-muted-foreground"}`}
              >
                2. FamGateway UPI Checkout
              </span>
            </div>

            {/* STEP 1: PARTICIPANT & TEAM DETAILS */}
            {step === "details" && (
              <div className="grid gap-5">
                <fieldset className="grid gap-2 text-sm">
                  <legend className="mb-1 text-sm font-medium">Select Registration Event</legend>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {registerOptions.map((o, i) => (
                      <label
                        key={o.value}
                        className="flex cursor-pointer items-center gap-3 rounded-lg border border-input px-4 py-3 text-sm has-[:checked]:border-primary has-[:checked]:bg-accent transition"
                      >
                        <input
                          type="radio"
                          name="event_slug"
                          value={o.value}
                          defaultChecked={i === 0}
                          onChange={() => setEvent(o.value as "hackx-1-0" | "general")}
                        />
                        {o.label}
                      </label>
                    ))}
                  </div>
                </fieldset>

                {/* Primary Registrant Fields */}
                <div className="grid gap-4">
                  <label className="grid gap-1.5 text-sm font-medium">
                    Lead Participant / Full Name
                    <input
                      name="name"
                      type="text"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="e.g. Santhosh Kumar"
                      className={field}
                      maxLength={100}
                    />
                    {errors["name"] && (
                      <span className="text-xs text-destructive">{errors["name"]}</span>
                    )}
                  </label>

                  <label className="grid gap-1.5 text-sm font-medium">
                    School or College Name
                    <input
                      name="college"
                      type="text"
                      value={college}
                      onChange={(e) => setCollege(e.target.value)}
                      placeholder="e.g. PSG College of Technology"
                      className={field}
                      maxLength={150}
                    />
                    {errors["college"] && (
                      <span className="text-xs text-destructive">{errors["college"]}</span>
                    )}
                  </label>

                  <div className="grid gap-4 sm:grid-cols-2">
                    <label className="grid gap-1.5 text-sm font-medium">
                      Phone Number
                      <input
                        name="phone"
                        type="tel"
                        value={phone}
                        onChange={(e) => setPhone(e.target.value)}
                        placeholder="e.g. 9876543210"
                        className={field}
                      />
                      {errors["phone"] && (
                        <span className="text-xs text-destructive">{errors["phone"]}</span>
                      )}
                    </label>

                    <label className="grid gap-1.5 text-sm font-medium">
                      Email Address
                      <input
                        name="email"
                        type="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="e.g. developer@hackx.club"
                        className={field}
                        maxLength={255}
                      />
                      {errors["email"] && (
                        <span className="text-xs text-destructive">{errors["email"]}</span>
                      )}
                    </label>
                  </div>

                  {/* Team Size & Pricing Calculator */}
                  <div className="rounded-xl border border-input bg-card/60 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label htmlFor="team_size_select" className="text-sm font-medium">
                        Team Size (Max 4 Members)
                      </label>
                      <select
                        id="team_size_select"
                        name="team_size"
                        className="rounded-lg border border-input bg-background px-3 py-1.5 text-sm font-semibold outline-none focus:border-ring"
                        value={teamSize}
                        onChange={(e) => setTeamSize(Number(e.target.value))}
                      >
                        <option value={1}>1 Participant (Solo)</option>
                        <option value={2}>2 Participants (Duo)</option>
                        <option value={3}>3 Participants (Trio)</option>
                        <option value={4}>4 Participants (Quad)</option>
                      </select>
                    </div>

                    {/* Dynamic Pricing Callout */}
                    <div className="mt-3 flex items-center justify-between border-t border-border/50 pt-3 text-sm">
                      <span className="text-muted-foreground text-xs">
                        ₹{TICKET_PRICE_PER_PARTICIPANT_INR} × {teamSize} participant
                        {teamSize > 1 ? "s" : ""}
                      </span>
                      <span className="font-bold text-foreground">
                        Total: <span className="text-primary text-base">₹{totalAmount}</span>
                      </span>
                    </div>
                  </div>

                  {/* Additional Team Member Fields if teamSize > 1 */}
                  {teamSize > 1 && (
                    <div className="space-y-3 rounded-xl border border-border/80 bg-accent/20 p-4">
                      <h3 className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                        Team Members Information
                      </h3>
                      <p className="text-xs text-muted-foreground">
                        Names will be listed on the official HackX ticket pass.
                      </p>
                      {Array.from({ length: teamSize - 1 }).map((_, i) => (
                        <label key={i} className="grid gap-1.5 text-xs font-medium">
                          Member {i + 2} Full Name
                          <input
                            type="text"
                            value={teamMembers[i]}
                            onChange={(e) => handleMemberChange(i, e.target.value)}
                            placeholder={`e.g. Member ${i + 2} Name`}
                            className={field}
                            maxLength={100}
                          />
                          {errors[`member_${i + 2}`] && (
                            <span className="text-destructive">{errors[`member_${i + 2}`]}</span>
                          )}
                        </label>
                      ))}
                    </div>
                  )}

                  {/* Track Selection */}
                  {event === "hackx-1-0" && (
                    <label className="grid gap-1.5 text-sm font-medium">
                      Innovation Track Interest
                      <select
                        name="track"
                        className={field}
                        value={track}
                        onChange={(e) => setTrack(e.target.value)}
                      >
                        <option value="">Not sure yet / Open</option>
                        {tracks.map((t) => (
                          <option key={t} value={t}>
                            {t}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>

                <button
                  type="button"
                  onClick={handleProceedToCheckout}
                  className="btn-silver mt-2 justify-center py-4 text-base font-semibold"
                >
                  Proceed to Checkout · Pay ₹{totalAmount} →
                </button>

                <p className="text-center text-xs text-muted-foreground">or</p>
                {wa}
              </div>
            )}

            {/* STEP 2: CHECKOUT & PAYMENT PROOF */}
            {step === "checkout" && (
              <form onSubmit={submit} className="grid gap-5">
                {/* Summary Box */}
                <div className="rounded-xl border border-primary/20 bg-primary/5 p-4 sm:p-5">
                  <div className="flex items-center justify-between border-b border-border/60 pb-3">
                    <div>
                      <span className="text-xs font-medium text-muted-foreground uppercase">
                        Ticket Checkout Summary
                      </span>
                      <h3 className="font-bold text-foreground text-lg">HackX 1.0 Registration</h3>
                    </div>
                    <div className="text-right">
                      <span className="text-xs text-muted-foreground">Total Payable</span>
                      <p className="text-xl font-black text-primary">₹{totalAmount}</p>
                    </div>
                  </div>

                  <div className="mt-3 space-y-1.5 text-xs text-muted-foreground">
                    <div className="flex justify-between">
                      <span>Primary Participant:</span>
                      <span className="font-medium text-foreground">{name}</span>
                    </div>
                    <div className="flex justify-between">
                      <span>Team Size:</span>
                      <span className="font-medium text-foreground">
                        {teamSize} Member{teamSize > 1 ? "s" : ""} (₹
                        {TICKET_PRICE_PER_PARTICIPANT_INR} each)
                      </span>
                    </div>
                    {teamSize > 1 && (
                      <div className="flex justify-between">
                        <span>Members:</span>
                        <span className="font-medium text-foreground">
                          {teamMembers
                            .slice(0, teamSize - 1)
                            .filter(Boolean)
                            .join(", ")}
                        </span>
                      </div>
                    )}
                    <div className="flex justify-between">
                      <span>Institution:</span>
                      <span className="font-medium text-foreground">{college}</span>
                    </div>
                  </div>
                </div>

                {/* FamGateway Dynamic UPI Payment Card */}
                <SpotlightCard className="rounded-xl border border-border p-5">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse" />
                      <h4 className="text-sm font-semibold text-foreground">
                        FamGateway Dynamic UPI Payment
                      </h4>
                    </div>
                    <span className="rounded-full bg-secondary px-2.5 py-0.5 text-[10px] font-semibold text-muted-foreground">
                      0% Fees · Instant Settlement
                    </span>
                  </div>

                  <p className="mt-2 text-xs text-muted-foreground leading-relaxed">
                    Scan with Google Pay, PhonePe, Paytm, FamApp, or any UPI app to transfer{" "}
                    <strong className="text-foreground">
                      ₹{gatewayOrder?.payableAmount || totalAmount}
                    </strong>{" "}
                    directly.
                  </p>

                  {/* QR Code Container */}
                  <div className="mt-4 flex flex-col items-center justify-center rounded-xl border border-border/80 bg-background/60 p-4">
                    {loadingGateway ? (
                      <div className="flex h-48 w-48 flex-col items-center justify-center gap-2 text-xs text-muted-foreground">
                        <span className="h-5 w-5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
                        Generating dynamic UPI QR…
                      </div>
                    ) : gatewayOrder?.qrUrl ? (
                      <div className="text-center">
                        <img
                          src={gatewayOrder.qrUrl}
                          alt="FamGateway Dynamic UPI QR Code"
                          className="mx-auto h-48 w-48 rounded-lg border border-border bg-white p-2 shadow-sm"
                        />
                        <span className="mt-2 block font-mono text-[11px] text-muted-foreground">
                          Order Ref: {gatewayOrder.orderId || ticketCode}
                        </span>
                      </div>
                    ) : (
                      <div className="flex h-48 w-48 flex-col items-center justify-center text-xs text-muted-foreground">
                        Scan with your UPI App
                      </div>
                    )}
                  </div>

                  {/* 1-Tap Mobile Intent Link */}
                  {gatewayOrder?.upiIntent && (
                    <a
                      href={gatewayOrder.upiIntent}
                      className="btn-silver mt-3 inline-flex w-full justify-center py-2.5 text-xs font-semibold"
                    >
                      📱 Tap here to pay on Mobile UPI (PhonePe / GPay / FamApp)
                    </a>
                  )}

                  {/* Hosted Checkout URL if provided */}
                  {gatewayOrder?.checkoutUrl && (
                    <div className="mt-2 text-center">
                      <a
                        href={gatewayOrder.checkoutUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-[11px] text-primary hover:underline"
                      >
                        Open FamGateway hosted checkout page →
                      </a>
                    </div>
                  )}

                  {/* Manual UPI Backup Box */}
                  <div className="mt-3 flex items-center justify-between rounded-lg border border-input bg-background/80 px-3.5 py-2">
                    <div>
                      <span className="text-[10px] font-medium text-muted-foreground uppercase">
                        Backup Club UPI ID
                      </span>
                      <p className="font-mono text-xs font-bold text-foreground">
                        clubhackx@gmail.com
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard.writeText("clubhackx@gmail.com");
                        setCopied(true);
                        setTimeout(() => setCopied(false), 2000);
                      }}
                      className="rounded border border-input px-2 py-1 text-xs font-medium text-foreground hover:bg-accent transition"
                    >
                      {copied ? "Copied!" : "Copy UPI"}
                    </button>
                  </div>

                  {/* Live Status Check Button */}
                  <div className="mt-4 border-t border-border/60 pt-3 flex flex-wrap items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={handleCheckStatus}
                      disabled={checkingStatus}
                      className="rounded-lg border border-input bg-secondary px-3 py-1.5 text-xs font-medium text-foreground hover:bg-accent transition cursor-pointer"
                    >
                      {checkingStatus ? "Checking status…" : "🔄 Check Live Payment Status"}
                    </button>
                    {statusMessage && (
                      <span
                        className={`text-xs ${
                          statusMessage.startsWith("✓")
                            ? "text-emerald-400 font-semibold"
                            : "text-amber-300"
                        }`}
                      >
                        {statusMessage}
                      </span>
                    )}
                  </div>
                </SpotlightCard>

                {/* Payment Verification Form Fields (Required) */}
                <div className="space-y-4 rounded-xl border border-border/80 bg-card p-5">
                  <h4 className="text-sm font-semibold text-foreground">
                    Payment Verification Details
                  </h4>

                  {/* Transaction ID */}
                  <label className="grid gap-1.5 text-xs font-medium">
                    <span>
                      Transaction ID / UTR Number <span className="text-destructive">*</span>
                    </span>
                    <input
                      name="transaction_id"
                      type="text"
                      value={transactionId}
                      onChange={(e) => setTransactionId(e.target.value)}
                      placeholder="e.g. 432109876543 or test ID TEST-TXN-499X"
                      className={field}
                      required
                    />
                    <span className="text-[11px] text-muted-foreground">
                      Found in your UPI payment receipt. For local testing, use{" "}
                      <code className="text-foreground font-mono bg-muted px-1 rounded">
                        TEST-TXN-499X
                      </code>
                    </span>
                    {errors["transaction_id"] && (
                      <span className="text-destructive">{errors["transaction_id"]}</span>
                    )}
                  </label>

                  {/* Payment Screenshot Upload */}
                  <label className="grid gap-1.5 text-xs font-medium">
                    <span>
                      Upload Payment Screenshot <span className="text-destructive">*</span>
                    </span>
                    <input
                      type="file"
                      accept="image/*"
                      onChange={handleScreenshotChange}
                      className="w-full text-xs text-muted-foreground file:mr-3 file:rounded-md file:border-0 file:bg-secondary file:px-3 file:py-2 file:text-xs file:font-medium file:text-foreground hover:file:bg-accent cursor-pointer"
                      required={!paymentScreenshot}
                    />
                    {screenshotFileName && (
                      <span className="text-[11px] text-emerald-400">
                        Selected: {screenshotFileName}
                      </span>
                    )}
                    {paymentScreenshot && (
                      <div className="mt-2 h-24 w-36 overflow-hidden rounded border border-border">
                        <img
                          src={paymentScreenshot}
                          alt="Screenshot preview"
                          className="h-full w-full object-cover"
                        />
                      </div>
                    )}
                    {errors["payment_screenshot"] && (
                      <span className="text-destructive">{errors["payment_screenshot"]}</span>
                    )}
                  </label>
                </div>

                {status === "error" && (
                  <p className="text-sm text-destructive" role="alert">
                    Couldn't save: {saveError}. Please try again or reach out on WhatsApp.
                  </p>
                )}

                <div className="flex gap-3">
                  <button
                    type="button"
                    onClick={() => setStep("details")}
                    className="btn-ghost justify-center py-3.5 text-sm cursor-pointer"
                  >
                    ← Edit Details
                  </button>
                  <button
                    type="submit"
                    disabled={status === "saving"}
                    className="btn-silver flex-1 justify-center py-3.5 text-sm font-semibold cursor-pointer"
                  >
                    {status === "saving"
                      ? "Verifying & Generating Ticket…"
                      : "Confirm Payment & Get Ticket"}
                  </button>
                </div>
              </form>
            )}
          </div>
        )}
      </Section>
    </main>
  );
}
