// All editable site content lives here. Use [TO BE ANNOUNCED] for unknowns; don't invent facts.
export const TBA = "[TO BE ANNOUNCED]";

export const homeStory = {
  heroTitle: "HackX. Big ideas start here.",
  heroIntro:
    "A student-led community in India connecting young builders with founders to turn early ideas into real-world products.",
  title: "We stopped waiting for the right room. We built it.",
  chapters: [
    {
      number: "01",
      title: "An idea with nowhere to take it.",
      body: "Students are constantly told to prepare for the future, yet few spaces help them take an early concept from a notebook sketch to a working product.",
    },
    {
      number: "02",
      title: "A community built from the ground up.",
      body: "HackX brings student innovators, engineers, and startup founders into one room—a focused environment to collaborate, experiment, and ship alongside peers.",
    },
    {
      number: "03",
      title: "Your idea belongs in the next chapter.",
      body: "Bring it to HackX 1.0: ten focused hours to turn a bold question into a working prototype.",
    },
  ],
  pillarsTitle: "Meet. Make. Move forward.",
  eventEyebrow: "The next chapter",
  ctaTitle: "Every great product starts with day one.",
  ctaBody: "28 December 2026 · 10 hours in Coimbatore. Begin with HackX 1.0.",
};

export const registerOptions = [
  { value: "hackx-1-0", label: "HackX 1.0 · 28 Dec 2026" },
  { value: "general", label: "No specific event, keep me posted" },
];

export const TICKET_PRICE_PER_PARTICIPANT_INR = 499;

export function calculateTicketPrice(teamSize: number): number {
  const boundedSize = Math.max(1, Math.min(4, Math.floor(teamSize || 1)));
  return boundedSize * TICKET_PRICE_PER_PARTICIPANT_INR;
}

// HackX 1.0 tracks. Edit or add a track here; icon is one of: ai, industry, climate, open.
export const trackList = [
  {
    title: "AI & Automation",
    icon: "ai",
    body: "Design intelligent systems that learn, reason, and take repetitive work off people's hands.",
  },
  {
    title: "Industry & Supply Chain (Industry 5.0)",
    icon: "industry",
    body: "Make factories, logistics, and supply chains faster, smarter, and more human-centric.",
  },
  {
    title: "Climate & Agritech",
    icon: "climate",
    body: "Solve real-world challenges in agriculture, clean energy, and environmental sustainability.",
  },
  {
    title: "Open Track",
    icon: "open",
    body: "Have an unconventional idea outside these themes? Build and pitch it here.",
  },
] as const;
export const tracks = trackList.map((t) => t.title);

export const numbers = [
  { value: 0, suffix: "+", label: "Builders " + TBA },
  { value: 0, suffix: "", label: "Events " + TBA },
  { value: 0, suffix: "+", label: "Colleges " + TBA },
  { value: 4.5, prefix: "₹", suffix: " lakhs", label: "HackX 1.0 prize pool" },
];

export const pillars = [
  {
    title: "Hackathons",
    body: "Focused, time-boxed engineering sprints where student teams take ideas from concept to live demo.",
  },
  {
    title: "Founder meetups",
    body: "Candid sessions where student builders connect directly with founders who have built real companies.",
  },
  {
    title: "Builders' network",
    body: "An active peer community across campuses in Tamil Nadu that collaborates and ships year-round.",
  },
];

// Sponsors shown in the marquee on the home and HackX 1.0 pages.
// logo is the key SponsorMarquee uses to find the image in src/assets.
export const sponsors = [
  {
    name: "Professional Study Point",
    tagline: "Making education simple and clear",
    logo: "psp",
  },
  {
    name: "Surfersway",
    tagline: "",
    logo: "surfersway",
  },
  {
    name: "Craftora",
    tagline: "Community Partner",
    logo: "craftora",
    website: "https://craftora.tech",
    linkedin: "https://www.linkedin.com/company/craftorahq/",
    x: "https://x.com/craftorahq",
  },
  {
    name: "Osen",
    tagline: "Community Partner",
    logo: "osen",
    website: "https://osen.live",
    linkedin: "https://www.linkedin.com/company/osenofficial",
    x: "https://x.com/osenofficial",
    instagram: "https://www.instagram.com/osenofficial/",
  },
  {
    name: "DevSwarm",
    tagline: "High Velocity Engineering (HiVE)",
    logo: "devswarm",
  },
];

export const hackx1 = {
  slug: "hackx-1-0",
  name: "HackX 1.0",
  date: "28 December 2026",
  isoDate: "2026-12-28",
  duration: "10 hours",
  prize: "₹4.5 lakhs",
  food: "Food included",
  venue: TBA,
  schedule: [
    ["8:30 AM", "Registration & kit distribution"],
    ["9:20 AM", "Opening ceremony"],
    ["9:50 AM", "Hacking begins"],
    ["1:20 PM", "Lunch break"],
    ["5:30 PM", "Judging & final pitches"],
    ["7:00 PM", "Awards & closing ceremony"],
  ],
  prizes: ["Prize split " + TBA, "Total pool ₹4.5 lakhs"],
  rules: ["Team size " + TBA, "Eligibility " + TBA, "Code of conduct " + TBA],
  faq: [
    [
      "When does HackX 1.0 take place?",
      "HackX 1.0 takes place on 28 December 2026 and runs for 10 hours, from 8:30 AM to 7:30 PM IST.",
    ],
    [
      "Where is the venue located?",
      "HackX 1.0 will be hosted in Coimbatore, Tamil Nadu. The exact venue is " + TBA + ".",
    ],
    [
      "Are meals and refreshments provided?",
      "Yes, meals and refreshments are included for all registered participants.",
    ],
    ["What is the total prize pool?", "The total prize pool for HackX 1.0 is ₹4.5 lakhs."],
    [
      "How can I register?",
      "Complete your registration on our Register page, or reach out via WhatsApp for assistance.",
    ],
  ],
};

export const team = [
  { key: 1, name: "Dharun", role: "Founder", photo: "member" },
  { key: 2, name: "Santhosh", role: "Co-founder", photo: "santhosh" },
  { key: 3, name: "Lakshana", role: "Social Media Management", photo: "lakshana" },
  { key: 4, name: "Jagankumar", role: "Operations Coordinator", photo: "jagankumar" },
  { key: 5, name: "Sujith", role: "Operations Coordinator", photo: "sujith" },
  { key: 6, name: "Sriganth", role: "Social Media Management", photo: "sriganth" },
];

export const mentors = [
  {
    name: "Deekshana Reddy",
    role: "Mentor · Marketing & Branding",
    photo: "deekshana",
    bio: "Founder of Deetox Buddy, a consumer awareness and brand accountability platform backed by Microsoft for Startups. Known for viral, campaign-driven ingredient transparency, she has challenged global giants like Coca-Cola and Unilever. She guides HackX on consumer psychology, storytelling and building engaged audiences.",
  },
  {
    name: "Rodick J",
    role: "Mentor · Entrepreneurship & Community",
    photo: "rodick",
    bio: "Rodick J. is an entrepreneur and community builder, Co-Founder of GenC and F1 Community Chennai. He brings valuable insights into entrepreneurship, networking, leadership and community development as a mentor to our startup.",
  },
] as const;

export const socials = {
  email: "clubhackx@gmail.com",
  instagram: "hackx.club",
  linkedin: TBA,
};
