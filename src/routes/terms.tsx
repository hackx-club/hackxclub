import { createFileRoute, Link } from "@tanstack/react-router";
import { Card, PageHeader, Section } from "@/components/layout/SiteChrome";
import { socials } from "@/content/site-content";
import { pageHead } from "@/lib/seo";

export const Route = createFileRoute("/terms")({
  staticData: { sitemap: true },
  head: () =>
    pageHead(
      "/terms",
      "Terms & Conditions | HackX Club",
      "Terms and conditions subject to use for hackx.club, HackX 1.0 registration, ticket verification, code of conduct, and project ownership.",
      { crumb: "Terms & Conditions" },
    ),
  component: TermsPage,
});

const clauses = [
  {
    title: "1. Acceptance & subject to use",
    body: "By accessing hackx.club, submitting a registration, or participating in HackX 1.0 or any HackX community meetup, you agree to abide by these Terms and Conditions, our Code of Conduct, and all safety instructions issued by event organizers.",
  },
  {
    title: "2. Registration accuracy & eligibility",
    body: "Participants must submit accurate personal, team, and institution details. Duplicate, fabricated, or misleading registration entries—or reused UPI transaction IDs—may be rejected or cancelled without pass issuance.",
  },
  {
    title: "3. Ticket pricing, payments & verification",
    body: "Registration is confirmed only after your UPI payment and 12-digit UTR reference are verified against our payment ledger. Passes are tied to the registered team and are non-transferable unless explicitly approved by organizers prior to check-in.",
  },
  {
    title: "4. Code of conduct",
    body: "HackX is committed to a respectful, collaborative, and harassment-free environment. Plagiarism, sabotage, disruptive behavior, or violation of venue rules will result in immediate disqualification and removal from the event.",
  },
  {
    title: "5. Intellectual property ownership",
    body: "All code, hardware prototypes, designs, and projects built by participants during HackX events remain 100% the intellectual property of the creating team. By presenting at HackX, you grant organizers permission to showcase project summaries and event photography for community highlights.",
  },
  {
    title: "6. Schedule updates & organizer discretion",
    body: "Event timings, venue details, tracks, judging criteria, and rules remain subject to adjustment by HackX organizers. Confirmed participants are notified of updates via email and WhatsApp. For questions, email ",
    hasContactLink: true,
  },
] as const;

function TermsPage() {
  return (
    <main>
      <PageHeader
        eyebrow="Legal"
        title="Terms & Conditions"
        intro="Subject to use for hackx.club, event registrations, and HackX community programs."
      />
      <Section>
        <div className="grid max-w-3xl gap-4">
          {clauses.map((clause) => (
            <Card key={clause.title}>
              <h2 className="text-lg font-semibold text-foreground">{clause.title}</h2>
              <p className="mt-2 leading-relaxed text-muted-foreground">
                {clause.body}
                {"hasContactLink" in clause && clause.hasContactLink && (
                  <>
                    <a
                      href={`mailto:${socials.email}`}
                      className="text-foreground underline underline-offset-4 hover:text-primary"
                    >
                      {socials.email}
                    </a>{" "}
                    or reach us via the{" "}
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
          See how we safeguard your data in our{" "}
          <Link to="/privacy" className="text-foreground underline underline-offset-4">
            Privacy Policy
          </Link>{" "}
          or view{" "}
          <Link to="/events/hackx-1-0" className="text-foreground underline underline-offset-4">
            HackX 1.0 event details
          </Link>
          .
        </p>
      </Section>
    </main>
  );
}
