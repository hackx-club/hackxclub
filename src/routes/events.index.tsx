import { createFileRoute, Link } from "@tanstack/react-router";
import { Card, PageHeader, Section } from "@/components/layout/SiteChrome";
import { hackx1 } from "@/content/site-content";
import { pageHead } from "@/lib/seo";

export const Route = createFileRoute("/events/")({
  staticData: { sitemap: true },
  head: () =>
    pageHead(
      "/events",
      "Hackathons & Events | HackX Coimbatore, India",
      "Explore upcoming and past HackX student hackathons and founder meetups in Coimbatore, Tamil Nadu. Next up: HackX 1.0 on 28 December 2026.",
      {
        crumb: "Events",
        keywords:
          "HackX Events, Student Hackathons Coimbatore, Tamil Nadu Tech Events 2026, HackX 1.0 Schedule",
      },
    ),
  component: EventsPage,
});

function EventsPage() {
  return (
    <main>
      <PageHeader
        eyebrow="Events"
        title="All events"
        intro="Upcoming and past HackX student hackathons and builder meetups in India."
      />
      <Section title="Upcoming">
        <Link to="/events/hackx-1-0" className="block transition-transform hover:-translate-y-0.5">
          <Card>
            <p className="eyebrow">
              {hackx1.date} · {hackx1.duration} · Coimbatore
            </p>
            <h3 className="mt-3 text-2xl font-semibold">{hackx1.name}</h3>
            <p className="mt-2 text-muted-foreground">
              {hackx1.prize} prize pool · {hackx1.food} · Venue {hackx1.venue}
            </p>
            <p className="mt-4 text-sm underline underline-offset-4">
              Explore HackX 1.0 schedule, tracks, and registration →
            </p>
          </Card>
        </Link>
      </Section>
      <Section title="Past">
        <p className="text-muted-foreground">
          No past events yet—HackX 1.0 is our inaugural hackathon.{" "}
          <Link to="/about" className="text-foreground underline underline-offset-4">
            Read why we started HackX
          </Link>{" "}
          or{" "}
          <Link to="/register" className="text-foreground underline underline-offset-4">
            register your team now
          </Link>
          .
        </p>
      </Section>
    </main>
  );
}
