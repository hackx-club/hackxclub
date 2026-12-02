import { createFileRoute, Link } from "@tanstack/react-router";
import { Card, PageHeader, Section } from "@/components/layout/SiteChrome";
import { whatsappUrl } from "@/config/site";
import { pageHead } from "@/lib/seo";

export const Route = createFileRoute("/partner")({
  staticData: { sitemap: true },
  head: () =>
    pageHead(
      "/partner",
      "Partner with HackX | Sponsors, Mentors & Campus Communities in Coimbatore",
      "Sponsor prizes, mentor student teams, or collaborate as a campus partner at HackX 1.0 in Coimbatore, Tamil Nadu.",
      {
        crumb: "Partner",
        keywords:
          "Sponsor Student Hackathon Coimbatore, Mentor Hackathon Tamil Nadu, HackX Partners, Campus Tech Community Collaboration",
      },
    ),
  component: PartnerPage,
});

function PartnerPage() {
  return (
    <main>
      <PageHeader
        eyebrow="Partner"
        title="Sponsors, mentors & community partners"
        intro="Support student builders in Coimbatore and across Tamil Nadu while connecting your brand or expertise directly with emerging talent."
      />
      <Section>
        <div className="grid gap-4 md:grid-cols-3">
          <Card>
            <h2 className="text-xl font-semibold">Event Sponsors</h2>
            <p className="mt-2 text-muted-foreground">
              Support prize pools, participant meals, developer credits, or merchandise for HackX
              1.0. Sponsorship tiers are currently open.
            </p>
            <a
              href={whatsappUrl("Hi HackX, I'd like to sponsor HackX 1.0")}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-silver btn-sm mt-6"
            >
              Become a sponsor on WhatsApp
            </a>
          </Card>
          <Card>
            <h2 className="text-xl font-semibold">Industry Mentors</h2>
            <p className="mt-2 text-muted-foreground">
              Guide student teams during mentor rounds on product scoping, engineering architecture,
              and pitching.
            </p>
            <a
              href={whatsappUrl("Hi HackX, I'd like to mentor at HackX 1.0")}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-silver btn-sm mt-6"
            >
              Apply to mentor on WhatsApp
            </a>
          </Card>
          <Card>
            <h2 className="text-xl font-semibold">Campus &amp; Community Partners</h2>
            <p className="mt-2 text-muted-foreground">
              College tech clubs, developer communities, and student chapters can co-promote HackX
              1.0 and be featured across our event outreach.
            </p>
            <a
              href={whatsappUrl("Hi HackX, we'd like to collaborate as a community partner")}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-silver btn-sm mt-6"
            >
              Partner as a community
            </a>
          </Card>
        </div>
        <div className="mt-10 flex flex-wrap gap-6 text-sm text-muted-foreground">
          <Link to="/events/hackx-1-0" className="text-foreground underline underline-offset-4">
            Explore HackX 1.0 event details →
          </Link>
          <Link to="/about" className="text-foreground underline underline-offset-4">
            Read the HackX story &amp; meet our mentors →
          </Link>
          <Link to="/contact" className="text-foreground underline underline-offset-4">
            Contact the HackX organizing team →
          </Link>
        </div>
      </Section>
    </main>
  );
}
