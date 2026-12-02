import { createFileRoute, Link } from "@tanstack/react-router";
import { Card, PageHeader, Section } from "@/components/layout/SiteChrome";
import { socials } from "@/content/site-content";
import { pageHead } from "@/lib/seo";

export const Route = createFileRoute("/privacy")({
  staticData: { sitemap: true },
  head: () =>
    pageHead(
      "/privacy",
      "Privacy Policy | HackX Club",
      "How HackX collects, secures, and uses participant registration details, payment proofs, and contact inquiries.",
      { crumb: "Privacy Policy" },
    ),
  component: PrivacyPage,
});

const sections = [
  {
    title: "1. Information we collect",
    body: "When you register for an event or reach out through our website, we collect only the details needed to organize HackX programs: your full name, school or college name, email address, phone number, team size, team member names, selected innovation track, UPI transaction reference (UTR), payment confirmation screenshot, and any message you submit via our contact form or WhatsApp.",
  },
  {
    title: "2. How we use your information",
    body: "Your information is used strictly to verify ticket payments, issue digital entry passes, send registration confirmation emails, coordinate check-in and event logistics, share critical schedule updates, and respond to support or partnership inquiries.",
  },
  {
    title: "3. Data privacy & insert-only protection",
    body: "Visitor registrations and contact submissions are insert-only—participant details, phone numbers, emails, and payment proofs are never publicly readable or displayed on the site. We do not sell, rent, or trade your personal information to advertisers or unrelated third parties.",
  },
  {
    title: "4. Payment & third-party services",
    body: "UPI checkout orders and status checks may be processed through FamGateway, and confirmation emails are delivered over encrypted SMTP. Only essential order identifiers and confirmation details are exchanged to reconcile your registration.",
  },
  {
    title: "5. Retention, updates & contact",
    body: "We retain registration records only as long as required for event operations, verification, and post-event follow-ups. To request corrections or deletion of your personal data, contact our team at ",
    hasContactLink: true,
  },
] as const;

function PrivacyPage() {
  return (
    <main>
      <PageHeader
        eyebrow="Legal"
        title="Privacy Policy"
        intro="Effective for HackX Club and HackX 1.0 registrations, contact inquiries, and website visitors."
      />
      <Section>
        <div className="grid max-w-3xl gap-4">
          {sections.map((section) => (
            <Card key={section.title}>
              <h2 className="text-lg font-semibold text-foreground">{section.title}</h2>
              <p className="mt-2 leading-relaxed text-muted-foreground">
                {section.body}
                {"hasContactLink" in section && section.hasContactLink && (
                  <>
                    <a
                      href={`mailto:${socials.email}`}
                      className="text-foreground underline underline-offset-4 hover:text-primary"
                    >
                      {socials.email}
                    </a>{" "}
                    or visit our{" "}
                    <Link
                      to="/contact"
                      className="text-foreground underline underline-offset-4 hover:text-primary"
                    >
                      Contact page
                    </Link>
                    .
                  </>
                )}
              </p>
            </Card>
          ))}
        </div>
        <p className="mt-8 text-sm text-muted-foreground">
          Also review our{" "}
          <Link to="/terms" className="text-foreground underline underline-offset-4">
            Terms and Conditions of Use
          </Link>{" "}
          or return to{" "}
          <Link to="/register" className="text-foreground underline underline-offset-4">
            HackX 1.0 Registration
          </Link>
          .
        </p>
      </Section>
    </main>
  );
}
