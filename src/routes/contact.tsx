import { createFileRoute, Link } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { useState, type FormEvent } from "react";
import { z } from "zod";
import { Card, PageHeader, Section } from "@/components/layout/SiteChrome";
import { whatsappUrl, PHONE, PHONE_DISPLAY } from "@/config/site";
import { socials } from "@/content/site-content";
import { pageHead } from "@/lib/seo";
import { SpotlightCard } from "@/components/SpotlightCard";

export const Route = createFileRoute("/contact")({
  staticData: { sitemap: true },
  head: () =>
    pageHead(
      "/contact",
      "Contact HackX | Coimbatore Student Tech Club",
      "Connect with HackX in Coimbatore, Tamil Nadu. WhatsApp is our preferred mode of communication, or reach us by email, Instagram, or our contact form.",
      {
        crumb: "Contact",
        keywords:
          "Contact HackX, HackX WhatsApp, Coimbatore Hackathon Support, HackX Email, HackX Instagram",
      },
    ),
  component: ContactPage,
});

export const schema = z.object({
  name: z.string().trim().min(1, "Enter your name").max(100),
  email: z.string().trim().email("Enter a valid email").max(255),
  message: z.string().trim().min(1, "Write a message").max(1000),
});

export const submitContactMessageServerFn = createServerFn({ method: "POST" })
  .validator((d: z.infer<typeof schema>) => d)
  .handler(async ({ data }) => {
    let saved = false;
    const { getSql, ensurePostgresSchema, getSupabaseAdminClient } =
      await import("@/lib/db.server");

    // 1. Save to Postgres if available
    const sql = await getSql();
    if (sql) {
      try {
        await ensurePostgresSchema(sql);
        await sql`
          INSERT INTO public.contact_messages (name, email, message)
          VALUES (${data.name}, ${data.email}, ${data.message});
        `;
        await sql.end();
        saved = true;
      } catch (err: unknown) {
        console.warn("[Contact] Postgres insert error:", err);
        await sql.end().catch(() => {});
      }
    }

    // 2. Dual-write or fallback to Supabase (prefer service role, fallback to anon insert)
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
        // Supabase is optional in localdb mode
      }
    }

    if (saved) return { ok: true };
    return { ok: false, error: "Failed to send message" };
  });

const field =
  "w-full rounded-lg border border-input bg-background px-4 py-3 text-foreground outline-none focus:border-ring";

function ContactPage() {
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [status, setStatus] = useState<"idle" | "saving" | "done" | "error">("idle");
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const p = schema.safeParse(Object.fromEntries(new FormData(e.currentTarget)));
    if (!p.success)
      return setErrors(Object.fromEntries(p.error.issues.map((i) => [i.path[0], i.message])));
    setErrors({});
    setStatus("saving");
    try {
      const res = await submitContactMessageServerFn({ data: p.data });
      setStatus(res.ok ? "done" : "error");
    } catch {
      setStatus("error");
    }
  };
  const channels = [
    ["WhatsApp", PHONE_DISPLAY, whatsappUrl("Hi HackX")],
    ["Phone", PHONE_DISPLAY, `tel:+${PHONE}`],
    ["Email", socials.email, `mailto:${socials.email}`],
    ["Instagram", socials.instagram, `https://www.instagram.com/${socials.instagram}/`],
    ["LinkedIn", socials.linkedin, null],
  ] as const;
  return (
    <main>
      <PageHeader
        eyebrow="Contact"
        title="Talk to us."
        intro="WhatsApp is our preferred mode of communication for prompt responses."
      />
      <Section>
        <div className="grid gap-10 md:grid-cols-2">
          <div className="grid content-start gap-3">
            <Link to="/register" className="btn-silver justify-center">
              Register your team for HackX 1.0 <span className="arrow">→</span>
            </Link>
            {channels.map(([k, v, href]) => (
              <Card key={k}>
                <p className="eyebrow">{k}</p>
                {href ? (
                  <a
                    href={href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="mt-2 block text-xl font-semibold"
                  >
                    {v} <span className="arrow">→</span>
                  </a>
                ) : (
                  <p className="mt-2 text-xl font-semibold">{v}</p>
                )}
              </Card>
            ))}
          </div>
          {status === "done" ? (
            <SpotlightCard className="rounded-2xl p-8" role="status">
              <h2 className="text-2xl font-semibold">
                Thank you — your message has been received.
              </h2>
              <p className="mt-2 text-muted-foreground">
                Our team will review your inquiry and get back to you shortly. For time-sensitive
                questions, WhatsApp remains our preferred mode of communication.
              </p>
            </SpotlightCard>
          ) : (
            <form onSubmit={submit} noValidate className="grid content-start gap-4">
              {(
                [
                  { name: "name", label: "Your Name", placeholder: "Your full name", type: "text" },
                  {
                    name: "email",
                    label: "Your Email",
                    placeholder: "Your email address",
                    type: "email",
                  },
                ] as const
              ).map((item) => (
                <label key={item.name} className="grid gap-1.5 text-sm">
                  {item.label}
                  <input
                    name={item.name}
                    type={item.type}
                    placeholder={item.placeholder}
                    maxLength={item.name === "email" ? 255 : 100}
                    className={field}
                  />
                  {errors[item.name] && (
                    <span className="text-destructive">{errors[item.name]}</span>
                  )}
                </label>
              ))}
              <label className="grid gap-1.5 text-sm">
                Message
                <textarea
                  name="message"
                  rows={5}
                  maxLength={1000}
                  placeholder="Write your question or inquiry"
                  className={field}
                />
                {errors["message"] && <span className="text-destructive">{errors["message"]}</span>}
              </label>
              {status === "error" && (
                <p className="text-sm text-destructive">
                  Unable to send your message right now. Please contact us via WhatsApp, our
                  preferred mode of communication.
                </p>
              )}
              <button
                type="submit"
                disabled={status === "saving"}
                className="btn-silver justify-center"
              >
                {status === "saving" ? "Sending…" : "Send message"}
              </button>
            </form>
          )}
        </div>
      </Section>
    </main>
  );
}
