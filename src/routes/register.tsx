import { createFileRoute, Link } from "@tanstack/react-router";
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
      "Register for HackX 1.0 | Student Hackathon in Coimbatore",
      `Register your team (1–4 members) for HackX 1.0 on 28 December 2026 in Coimbatore, Tamil Nadu. Secure your official entry pass for ₹${TICKET_PRICE_PER_PARTICIPANT_INR} per participant.`,
      {
        crumb: "Register",
        keywords:
          "HackX 1.0 Registration, Coimbatore Hackathon Ticket, Student Hackathon Registration Tamil Nadu, HackX Entry Pass",
      },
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
  famgateway_order_id: z.string().optional(),
  transaction_id: z.string().trim().min(6, "Enter your 12-digit UPI UTR number").max(100),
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
  famgatewayOrderId?: string;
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
      const fallbackUpi = `upi://pay?pa=santhoshp@yesfam&pn=HackX%20Club&am=${data.amount.toFixed(2)}&cu=INR&tn=HackX%20${data.ticketCode}`;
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
  .validator((d: { orderId: string; utr?: string }) => d)
  .handler(async ({ data }) => {
    try {
      const { checkFamGatewayOrderStatus } = await import("@/lib/famgateway.server");
      const { isOrderOrUtrConfirmed } = await import("@/lib/db.server");

      if (isOrderOrUtrConfirmed(data.orderId, data.utr)) {
        return { status: "success" as const, utr: data.utr };
      }

      return await checkFamGatewayOrderStatus(data.orderId);
    } catch {
      return { status: "pending" as const };
    }
  });

export const initiateRazorpayOrderServerFn = createServerFn({ method: "POST" })
  .validator((d: { amount: number; ticketCode: string; customerName: string }) => d)
  .handler(async ({ data }) => {
    const { createRazorpayOrder } = await import("@/lib/razorpay.server");
    return await createRazorpayOrder({
      amount: data.amount,
      receipt: data.ticketCode,
      notes: {
        ticket_code: data.ticketCode,
        customer_name: data.customerName,
      },
    });
  });

export const verifyRazorpayPaymentServerFn = createServerFn({ method: "POST" })
  .validator(
    (d: {
      razorpay_order_id: string;
      razorpay_payment_id: string;
      razorpay_signature: string;
      amount: number;
    }) => d,
  )
  .handler(async ({ data }) => {
    const { verifyRazorpayPaymentSignature } = await import("@/lib/razorpay.server");
    const valid = verifyRazorpayPaymentSignature(
      data.razorpay_order_id,
      data.razorpay_payment_id,
      data.razorpay_signature,
    );
    if (!valid) {
      return { ok: false as const, error: "Invalid Razorpay payment signature." };
    }
    const { saveConfirmedPayment } = await import("@/lib/db.server");
    saveConfirmedPayment(data.razorpay_order_id, data.razorpay_payment_id, data.amount);
    return { ok: true as const, paymentId: data.razorpay_payment_id };
  });

export const submitRegistrationServerFn = createServerFn({ method: "POST" })
  .validator((d: RegistrationData) => d)
  .handler(async ({ data }) => {
    const ticketCode = data.ticket_code || generateTicketCode();
    const amount = calculateTicketPrice(data.team_size);
    const cleanMembers = (data.team_members || []).map((m) => m.trim()).filter(Boolean);
    const teamMembersJson = JSON.stringify(cleanMembers);

    // 1. Validate UTR format
    const { validateUtrFormat } = await import("@/lib/famgateway.server");
    const utrCheck = validateUtrFormat(data.transaction_id);
    if (!utrCheck.valid) {
      return {
        ok: false,
        error: utrCheck.error || "Please enter a valid 12-digit UTR number from your UPI receipt.",
      };
    }
    const cleanUtr = utrCheck.normalized;

    // 2. Prevent duplicate UTR usage across registrations
    const { checkUtrAlreadyUsed, isOrderOrUtrConfirmed, insertRegistrationRecord } =
      await import("@/lib/db.server");
    const isDup = await checkUtrAlreadyUsed(cleanUtr, ticketCode);
    if (isDup) {
      return {
        ok: false,
        error:
          "This 12-digit UTR has already been registered for an existing ticket. Please check your transaction details.",
      };
    }

    // 3. Determine real payment status
    const gatewayOrderId = data.famgateway_order_id || "";
    let paymentStatus: "confirmed" | "pending_verification" = "pending_verification";

    if (isOrderOrUtrConfirmed(gatewayOrderId, cleanUtr)) {
      paymentStatus = "confirmed";
    } else if (gatewayOrderId) {
      try {
        const { checkFamGatewayOrderStatus } = await import("@/lib/famgateway.server");
        const statusCheck = await checkFamGatewayOrderStatus(gatewayOrderId);
        if (statusCheck.status === "success") {
          paymentStatus = "confirmed";
        }
      } catch {
        // Fall back to pending verification
      }
    }

    // 4. Save registration (PostgreSQL with persistent local storage redundancy)
    const dbResult = await insertRegistrationRecord({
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
      transaction_id: cleanUtr,
      famgateway_order_id: gatewayOrderId,
      payment_screenshot: data.payment_screenshot,
      payment_status: paymentStatus,
    });

    if (!dbResult.ok) {
      return {
        ok: false,
        error: dbResult.error || "Failed to record registration.",
      };
    }

    // 5. Fallback to anon Supabase client only if service-role insert did not already sync
    if (!dbResult.supabaseSynced) {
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
          transaction_id: cleanUtr,
          payment_screenshot: data.payment_screenshot,
          payment_status: paymentStatus,
        };
        const { error } = await supabase.from("registrations").insert(fullRecord);
        if (error) {
          console.warn("[Register] Full record insert notice:", error.message);
          if (error.code === "PGRST204" || error.message?.includes("column")) {
            // Fallback to core fields if payment columns don't exist yet in Supabase
            const coreRecord = {
              name: data.name,
              college: data.college,
              phone: data.phone,
              email: data.email,
              team_size: data.team_size,
              track: data.track || "",
              event_slug: data.event_slug,
            };
            await supabase.from("registrations").insert(coreRecord);
          }
        }
      } catch (supaErr) {
        console.warn("[Register] Supabase sync notice:", supaErr);
      }
    }

    // 6. Send confirmation email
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
        transactionId: cleanUtr,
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
        transactionId: cleanUtr,
        famgatewayOrderId: gatewayOrderId,
        paymentStatus,
        createdAt: new Date().toISOString(),
      },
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
  const [paymentMethod, setPaymentMethod] = useState<"famgateway" | "razorpay">("famgateway");
  const [loadingRazorpay, setLoadingRazorpay] = useState(false);

  const totalAmount = calculateTicketPrice(teamSize);

  const loadRazorpayScript = (): Promise<boolean> => {
    if (typeof window === "undefined") return Promise.resolve(false);
    if ((window as unknown as { Razorpay?: unknown }).Razorpay) return Promise.resolve(true);
    return new Promise((resolve) => {
      const script = document.createElement("script");
      script.src = "https://checkout.razorpay.com/v1/checkout.js";
      script.async = true;
      script.onload = () => resolve(true);
      script.onerror = () => resolve(false);
      document.body.appendChild(script);
    });
  };

  const handleRazorpayCheckout = async () => {
    setErrors({});
    setLoadingRazorpay(true);
    try {
      const loaded = await loadRazorpayScript();
      if (!loaded) {
        setErrors({ submit: "Unable to load Razorpay Checkout. Please check your connection." });
        return;
      }

      const orderRes = await initiateRazorpayOrderServerFn({
        data: {
          amount: totalAmount,
          ticketCode,
          customerName: name.trim(),
        },
      });

      if (!orderRes.ok || !orderRes.orderId) {
        setErrors({ submit: orderRes.error || "Failed to create Razorpay order." });
        return;
      }

      const RazorpayCtor = (
        window as unknown as {
          Razorpay: new (opts: Record<string, unknown>) => { open: () => void };
        }
      ).Razorpay;

      const rzp = new RazorpayCtor({
        key: orderRes.keyId,
        amount: orderRes.amountInPaise,
        currency: orderRes.currency,
        name: "HackX Club",
        description: `HackX Registration (${ticketCode})`,
        order_id: orderRes.orderId,
        prefill: {
          name: name.trim(),
          email: email.trim(),
          contact: phone.trim(),
        },
        theme: { color: "#10b981" },
        handler: async (response: {
          razorpay_order_id: string;
          razorpay_payment_id: string;
          razorpay_signature: string;
        }) => {
          const verifyRes = await verifyRazorpayPaymentServerFn({
            data: {
              razorpay_order_id: response.razorpay_order_id,
              razorpay_payment_id: response.razorpay_payment_id,
              razorpay_signature: response.razorpay_signature,
              amount: totalAmount,
            },
          });

          if (verifyRes.ok) {
            setGatewayOrder({
              orderId: response.razorpay_order_id,
              payableAmount: totalAmount,
            });
            setTransactionId(response.razorpay_payment_id);
            setStatusMessage("✓ Razorpay payment verified! Click Complete Registration below.");
          } else {
            setErrors({ submit: verifyRes.error || "Payment verification failed." });
          }
        },
      });

      rzp.open();
    } catch (err) {
      setErrors({ submit: err instanceof Error ? err.message : "Razorpay checkout failed." });
    } finally {
      setLoadingRazorpay(false);
    }
  };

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
      const res = await checkFamGatewayStatusServerFn({
        data: { orderId: targetOrderId, utr: transactionId.trim() },
      });
      if (res.status === "success") {
        setStatusMessage("✓ Payment confirmed by FamGateway!");
        if (res.utr) {
          setTransactionId(res.utr);
        }
      } else if (res.status === "expired") {
        setStatusMessage(
          "Gateway timer expired. If you transferred ₹" +
            totalAmount +
            ", enter your 12-digit UTR below.",
        );
      } else {
        setStatusMessage("Payment pending. Please complete UPI transfer and check again.");
      }
    } catch {
      setStatusMessage(
        "Could not verify status automatically. Please enter your 12-digit UTR number below.",
      );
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
      famgateway_order_id: gatewayOrder?.orderId || ticketCode,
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
        intro={`₹${TICKET_PRICE_PER_PARTICIPANT_INR} per participant. Secure your spot in minutes.`}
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
                <div
                  className={`inline-flex items-center gap-2 rounded-full border px-3.5 py-1 text-xs font-medium ${
                    confirmedTicket.paymentStatus === "confirmed"
                      ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-400"
                      : "border-amber-500/30 bg-amber-500/10 text-amber-300"
                  }`}
                >
                  <span
                    className={`h-2 w-2 rounded-full ${
                      confirmedTicket.paymentStatus === "confirmed"
                        ? "bg-emerald-400"
                        : "bg-amber-400 animate-pulse"
                    }`}
                  />
                  {confirmedTicket.paymentStatus === "confirmed"
                    ? "✓ Payment Verified & Confirmed"
                    : "Payment Verification Pending"}
                </div>
              </div>

              {/* Identifiable Ticket Code Banner */}
              <div className="my-6 rounded-xl border border-primary/20 bg-primary/5 p-4 sm:p-5">
                <span className="text-xs font-medium text-muted-foreground uppercase tracking-wider">
                  Ticket Reference ID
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
                {confirmedTicket.paymentStatus === "confirmed" ? (
                  <p className="text-emerald-400 font-medium">
                    ✓ Your payment has been verified and confirmed! Your official entry pass is
                    active.
                  </p>
                ) : (
                  <p className="text-foreground">
                    Your ticket registration has been recorded with transaction reference:{" "}
                    <code className="font-mono text-primary font-bold">
                      {confirmedTicket.transactionId}
                    </code>
                    .
                  </p>
                )}
                {emailSent ? (
                  <p className="mt-1 text-foreground">
                    ✓ A confirmation email with your ticket pass details has been delivered to{" "}
                    <strong>{confirmedTicket.email}</strong>.
                  </p>
                ) : (
                  <p className="mt-1">
                    Please save or screenshot this digital ticket pass for event check-in on{" "}
                    <strong>{hackx1.date}</strong>.
                  </p>
                )}
                {confirmedTicket.paymentStatus !== "confirmed" && (
                  <p className="mt-1 text-muted-foreground">
                    Our operations team is verifying your 12-digit UTR with the banking ledger.
                  </p>
                )}
              </div>

              {/* Action Buttons */}
              <div className="mt-6 flex flex-col sm:flex-row gap-3">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="btn-silver flex-1 justify-center py-3.5 text-sm font-medium"
                >
                  Print or Save Ticket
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
                    Your Name (Team Lead)
                    <input
                      name="name"
                      type="text"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="Your full name"
                      className={field}
                      maxLength={100}
                    />
                    {errors["name"] && (
                      <span className="text-xs text-destructive">{errors["name"]}</span>
                    )}
                  </label>

                  <label className="grid gap-1.5 text-sm font-medium">
                    Your School or College
                    <input
                      name="college"
                      type="text"
                      value={college}
                      onChange={(e) => setCollege(e.target.value)}
                      placeholder="Your school or college name"
                      className={field}
                      maxLength={150}
                    />
                    {errors["college"] && (
                      <span className="text-xs text-destructive">{errors["college"]}</span>
                    )}
                  </label>

                  <div className="grid gap-4 sm:grid-cols-2">
                    <label className="grid gap-1.5 text-sm font-medium">
                      Your Phone Number
                      <input
                        name="phone"
                        type="tel"
                        value={phone}
                        onChange={(e) => setPhone(e.target.value)}
                        placeholder="Your phone number"
                        className={field}
                      />
                      {errors["phone"] && (
                        <span className="text-xs text-destructive">{errors["phone"]}</span>
                      )}
                    </label>

                    <label className="grid gap-1.5 text-sm font-medium">
                      Your Email Address
                      <input
                        name="email"
                        type="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="Your email address"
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
                            placeholder={`Member ${i + 2}'s full name`}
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

                <p className="text-center text-xs text-muted-foreground">
                  Review{" "}
                  <Link
                    to="/events/hackx-1-0"
                    className="text-foreground underline underline-offset-4"
                  >
                    HackX 1.0 schedule &amp; tracks
                  </Link>{" "}
                  · Subject to our{" "}
                  <Link to="/terms" className="text-foreground underline underline-offset-4">
                    Terms &amp; Conditions
                  </Link>{" "}
                  and{" "}
                  <Link to="/privacy" className="text-foreground underline underline-offset-4">
                    Privacy Policy
                  </Link>
                  .
                </p>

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

                {/* Payment Gateway Selector */}
                <div className="grid grid-cols-2 gap-2 rounded-xl border border-border bg-background/60 p-1.5">
                  <button
                    type="button"
                    onClick={() => setPaymentMethod("famgateway")}
                    className={`rounded-lg px-3 py-2 text-xs font-semibold transition ${
                      paymentMethod === "famgateway"
                        ? "bg-primary text-primary-foreground shadow-sm"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    UPI / FamGateway
                  </button>
                  <button
                    type="button"
                    onClick={() => setPaymentMethod("razorpay")}
                    className={`rounded-lg px-3 py-2 text-xs font-semibold transition ${
                      paymentMethod === "razorpay"
                        ? "bg-primary text-primary-foreground shadow-sm"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    Razorpay (Cards / UPI)
                  </button>
                </div>

                {paymentMethod === "razorpay" && (
                  <SpotlightCard className="rounded-xl border border-border p-5">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <span className="h-2 w-2 rounded-full bg-sky-400 animate-pulse" />
                        <h4 className="text-sm font-semibold text-foreground">
                          Razorpay Secure Checkout
                        </h4>
                      </div>
                      <span className="rounded-full bg-secondary px-2.5 py-0.5 text-[10px] font-semibold text-muted-foreground">
                        Cards · UPI · NetBanking
                      </span>
                    </div>

                    <p className="mt-2 text-xs text-muted-foreground leading-relaxed">
                      Pay <strong className="text-foreground">₹{totalAmount}</strong> securely via
                      Razorpay. Your payment ID will be auto-filled once verified.
                    </p>

                    <button
                      type="button"
                      onClick={handleRazorpayCheckout}
                      disabled={loadingRazorpay}
                      className="btn-silver mt-4 inline-flex w-full justify-center py-2.5 text-xs font-semibold disabled:opacity-60"
                    >
                      {loadingRazorpay
                        ? "Opening Razorpay Checkout…"
                        : `Pay ₹${totalAmount} with Razorpay`}
                    </button>

                    {statusMessage && (
                      <p className="mt-3 text-xs font-medium text-emerald-400">{statusMessage}</p>
                    )}

                    {errors["submit"] && (
                      <p className="mt-3 text-xs font-medium text-destructive">
                        {errors["submit"]}
                      </p>
                    )}
                  </SpotlightCard>
                )}

                {paymentMethod === "famgateway" && (
                  /* FamGateway Dynamic UPI Payment Card */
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
                )}

                {/* Payment Verification Form Fields (Required) */}
                <div className="space-y-4 rounded-xl border border-border/80 bg-card p-5">
                  <h4 className="text-sm font-semibold text-foreground">
                    Payment Verification Details
                  </h4>

                  {/* Transaction ID */}
                  <label className="grid gap-1.5 text-xs font-medium">
                    <span>
                      12-Digit Transaction UTR / Bank Reference Number{" "}
                      <span className="text-destructive">*</span>
                    </span>
                    <input
                      name="transaction_id"
                      type="text"
                      value={transactionId}
                      onChange={(e) => setTransactionId(e.target.value)}
                      placeholder="Your 12-digit UTR or transaction ID"
                      maxLength={32}
                      className={field}
                      required
                    />
                    <span className="text-[11px] text-muted-foreground">
                      Found in your UPI payment receipt (Google Pay, PhonePe, Paytm, or FamApp
                      12-digit UTR or transaction ID).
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
