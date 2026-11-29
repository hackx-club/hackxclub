<div align="center">

# HackX 1.0 — Student Developer Hackathon & Community Portal

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://opensource.org/licenses/MIT)
[![Node.js](https://img.shields.io/badge/Node.js-22+-68a063?logo=node.js&logoColor=white)](https://nodejs.org/)
[![React 19](https://img.shields.io/badge/React-19-61dafb?logo=react&logoColor=black)](https://react.dev/)
[![TanStack Start](https://img.shields.io/badge/TanStack-Start%20SSR-ff4154?logo=tanstack&logoColor=white)](https://tanstack.com/start)
[![Tailwind CSS v4](https://img.shields.io/badge/Tailwind-CSS%20v4-38bdf8?logo=tailwindcss&logoColor=white)](https://tailwindcss.com/)
[![PostgreSQL 16](https://img.shields.io/badge/PostgreSQL-16-336791?logo=postgresql&logoColor=white)](https://www.postgresql.org/)
[![Vercel Deployed](https://img.shields.io/badge/Vercel-Live-black?logo=vercel&logoColor=white)](https://hackxclub-teal.vercel.app/)

**The official full-stack platform for HackX 1.0 — a premier 10-hour student hackathon held in Coimbatore, Tamil Nadu on December 28, 2026.**

[🌐 Live Deployment (hackxclub-teal.vercel.app)](https://hackxclub-teal.vercel.app/) • [🚀 Register for HackX 1.0](https://hackxclub-teal.vercel.app/register) • [💬 Contact Club](https://hackxclub-teal.vercel.app/contact)

</div>

---

## 📌 Table of Contents

- [Overview](#-overview)
- [Event Highlights (HackX 1.0)](#-event-highlights-hackx-10)
- [Architecture & Tech Stack](#-architecture--tech-stack)
- [Current System Status & Bug Fixes](#-current-system-status--bug-fixes)
- [Key Features](#-key-features)
- [Security & Firewalls](#-security--firewalls)
- [Ticket Pricing & Checkout Verification](#-ticket-pricing--checkout-verification)
- [FamGateway Automated UPI & Webhook Integration](#-famgateway-automated-upi--webhook-integration)
- [Automated Email Notification System](#-automated-email-notification-system)
- [Project Structure](#-project-structure)
- [Getting Started](#-getting-started)
- [Environment Variables](#-environment-variables)
- [Deployment](#-deployment)
  - [Deploy to Vercel (Active)](#option-a-vercel-serverless-active)
  - [Deploy with Docker Compose (VPS)](#option-b-docker-compose--caddy-for-vps)
- [SEO & Schema.org JSON-LD](#-seo--schemaorg-json-ld)
- [License](#-license)

---

## 🎯 Overview

**HackX** is a student-led developer organization and builder community built to bridge the gap between creative campus ideas and real-world technology startups.

This repository contains the complete production-grade source code for **[hackxclub-teal.vercel.app](https://hackxclub-teal.vercel.app/)** (custom domain `hackx.club`), engineered with **TanStack Start (SSR)**, **React 19**, **Drizzle ORM**, **PostgreSQL**, **Supabase fallback**, **FamGateway Dynamic UPI Gateway**, **Caddy Reverse Proxy with WAF**, and automated transactional emails.

---

## ⚡ Event Highlights (HackX 1.0)

| Attribute               | Details                                                        |
| :---------------------- | :------------------------------------------------------------- |
| **Date**                | December 28, 2026                                              |
| **Format**              | 10-Hour Rapid Product Sprint                                   |
| **Prize Pool**          | ₹4.5 Lakhs in cash prizes, sponsor bounties, and cloud credits |
| **Food & Refreshments** | Fully provided for all participants                            |
| **Location**            | Coimbatore, Tamil Nadu, India _(Venue to be announced)_        |
| **Team Size**           | 1 to 4 Members                                                 |
| **Sponsors**            | Professional Study Point, Surfersway                           |

### ⏰ Event Schedule

- **8:30 AM:** Registration & kit distribution
- **9:20 AM:** Opening ceremony
- **9:50 AM:** Hacking begins
- **1:20 PM:** Lunch break
- **5:30 PM:** Judging & final pitches
- **7:00 PM:** Awards & closing ceremony

### 🛠️ Innovation Tracks

1. **AI & Automation:** Agentic workflows, autonomous systems, LLMs, computer vision, and cognitive automation.
2. **Industry & Supply Chain (Industry 5.0):** Smart logistics, human-machine collaboration, IoT, and supply resilience.
3. **Climate & Agritech:** Sustainable energy, precision agriculture, carbon tracking, and resource conservation.
4. **Open Innovation:** Moonshot projects, decentralized protocols, fintech, or novel consumer technology.

---

## 🚀 Current System Status & Bug Fixes

All core workflows and edge cases have been resolved, audited, and verified through automated test suites:

- ✅ **Resilient Registration Database Fallback:** Implemented automatic graceful fallback in `src/routes/register.tsx`. If Supabase PostgREST schema cache is missing newly migrated columns, it catches the error and retries with core participant fields, guaranteeing zero registration failures.
- ✅ **FamGateway Webhook Reconciliation:** Webhook listener reconciles records against both `ticket_code` and `transaction_id` (`.or(...)`) across both PostgreSQL and Supabase.
- ✅ **Clean Checkout UX:** Removed dummy/placeholder test IDs from the checkout page. The transaction ID field strictly requests the attendee's genuine 12-digit UPI UTR number and auto-populates only when verified by the gateway API.
- ✅ **SEO & Rich Snippet Pricing:** Corrected JSON-LD structured data offer price from `0` to dynamic ₹499 INR ticket pricing.
- ✅ **Dynamic Dial & Contact Links:** Linked telephone triggers to the centralized site configuration (`tel:+${PHONE}`).
- ✅ **Environment-Protected Admin Auth:** Admin credentials can be configured dynamically via `ADMIN_USER` and `ADMIN_PASSWORD` environment variables.

---

## 🏗️ Architecture & Tech Stack

```mermaid
flowchart TD
    Client["🌐 Web Browser / Mobile Visitor"] -->|HTTPS / HTTP/3| Caddy["🛡️ Caddy Reverse Proxy / Vercel Edge"]
    Caddy -->|Internal Port 3000| App["⚡ TanStack Start / Nitro SSR Node Server"]

    subgraph Isolated Backend Mesh [Data & Transaction Layer]
        App -->|Direct SQL Connection (Port 5432)| Postgres[("🐘 PostgreSQL 16 (SSD Volume)")]
        App -.->|Dual-write / HTTPS Fallback| Supabase[("☁️ Supabase Cloud DB & Auth")]
        App -->|Authenticated SMTP :465| Gmail["✉️ Gmail SMTP (clubhackx@gmail.com)"]
        App <-->|HMAC-SHA256 Webhook & UPI| FamGateway["💳 FamGateway Merchant API"]
    end

    Gmail -->|Confirmation Email| Participant["📬 Participant Inbox"]
```

### Technology Matrix

- **Frontend Framework:** React 19 + TanStack Start (Server-Side Rendering & Streaming RPCs).
- **Styling & Motion:** Tailwind CSS v4, Three.js 3D solid metallic canvas animation, accessible CSS sticky card stacking.
- **Database & ORM:** PostgreSQL 16 Alpine, Drizzle ORM, Drizzle Kit migrations, dual-mode fallback to Supabase.
- **Payment & Webhook:** FamGateway dynamic UPI intent/QR generation with HMAC-SHA256 verified webhooks.
- **Serverless / Runtime:** Nitro node-server with Vercel serverless adapter support.
- **Security & Ingress:** Caddy 2 Alpine with Web Application Firewall (WAF) and automated Let's Encrypt TLS.
- **Email Engine:** Nodemailer with secure SSL Gmail SMTP (`clubhackx@gmail.com`).
- **Validation & Testing:** Zod runtime validation, ESLint 9, TypeScript 5.8 (Strict mode), Vitest test suite.

---

## 🎟️ Ticket Pricing & Checkout Verification

HackX 1.0 tickets are priced on a per-participant tier and automatically calculated by team size during checkout.

### 💰 Pricing Formula

$$\text{Total Amount} = \text{Team Size} \times ₹499\text{ INR}$$

| Team Size    | Description      | Total Payable |
| :----------- | :--------------- | :------------ |
| **1 Person** | Solo Participant | **₹499**      |
| **2 People** | Duo Team         | **₹998**      |
| **3 People** | Trio Team        | **₹1,497**    |
| **4 People** | Quad Team (Max)  | **₹1,996**    |

### 🛠️ Checkout UX Flow

1. **Participant & Team Details:** Captures lead builder info and dynamic member input fields (Member 2, 3, 4) depending on the selected team size.
2. **Dynamic UPI Payment & Verification:** Generates a real-time FamGateway dynamic QR code and 1-tap mobile UPI intent link (PhonePe, GPay, Paytm, FamApp).
3. **Receipt Verification:** Attendees submit their 12-digit UPI UTR number and payment screenshot.
4. **Instant Digital Ticket Pass:** Upon submission, an identifiable ticket with a unique code (e.g. `HX-9X4B2A`), list of team members, amount paid, and verification status is generated and can be saved or printed.

---

## ⚡ FamGateway Automated UPI & Webhook Integration

The platform includes native integration with **[FamGateway](https://famgateway.in)** for automated UPI order generation and instant payment reconciliation.

### 1. Gateway Architecture

- **Dynamic QR & Intent Links:** When a registrant clicks _"Proceed to Checkout"_, the server generates an order with FamGateway, returning a dynamic UPI QR code (`qr_url`) and 1-tap mobile intent URL (`upi://pay?...`).
- **Live Status Polling:** Registrants can click _"Check Live Payment Status"_ on the checkout page to query FamGateway directly.
- **Non-Custodial:** Funds settle peer-to-peer into the club's linked UPI account with zero platform fees.

### 2. Webhook Endpoint & Cryptographic Security

- **Endpoint URL:** `https://hackxclub-teal.vercel.app/api/webhooks/famgateway` _(or `https://hackx.club/api/webhooks/famgateway` on custom domain)_
- **HTTP Method:** `POST`
- **Signature Header:** `X-FamGateway-Signature`
- **Verification Algorithm:** HMAC-SHA256 computed over raw request bytes using `FAMGATEWAY_API_KEY` as secret key, verified via constant-time comparison (`crypto.timingSafeEqual`) to eliminate timing attacks.
- **Auto-Reconciliation:** When a verified `payment.success` event arrives, the database updates the registration state to `confirmed`, locks in the UTR, and dispatches the attendee's digital ticket confirmation email.

### 3. Setting Up the Webhook in FamGateway Dashboard

1. Log in to your **[FamGateway Dashboard](https://famgateway.in)**.
2. Navigate to **Webhook Settings** / **API Configuration**.
3. Fill in the endpoint details:
   - **Endpoint Name / Label:** `HackX Registration`
   - **Webhook Destination URL:**
     ```text
     https://hackxclub-teal.vercel.app/api/webhooks/famgateway
     ```
   - **Method:** `POST`
4. Ensure your `FAMGATEWAY_API_KEY` in environment variables matches your dashboard API key.

---

## ✉️ Automated Email Notification System

Every completed registration triggers an automated, branded HTML confirmation email via SMTP.

### Email Configuration (`.env`)

```env
SMTP_HOST="smtp.gmail.com"
SMTP_PORT="465"
SMTP_SECURE="true"
SMTP_USER="clubhackx@gmail.com"
SMTP_PASS="your-google-app-password"
EMAIL_FROM="HackX Club <clubhackx@gmail.com>"
```

---

## 📂 Project Structure

```text
hackxclub/
├── .github/workflows/       # CI/CD Workflows (Build, Lint, Typecheck, Test, Docker GHCR)
├── drizzle/                 # Database schema definitions and SQL migrations
├── public/                  # Static web assets, favicons, logos, sitemap
├── src/
│   ├── assets/              # Locally bundled, compressed portraits (WebP) & sponsor SVG logos
│   ├── components/          # Reusable UI cards, 3D Chrome canvas, navigation, footer
│   ├── config/              # Global site configuration, phone numbers, domain URLs
│   ├── content/             # Single source of truth for site copy, FAQ, mentors, tracks
│   ├── integrations/        # Supabase client and auth middleware
│   ├── lib/                 # SEO meta generator, Schema.org JSON-LD, email dispatch
│   ├── routes/              # TanStack Start file-based routing
│   │   ├── index.tsx        # Homepage (Hero, Story, Tracks, Numbers, Mentors)
│   │   ├── events.index.tsx # Event directory
│   │   ├── events.hackx-1-0.tsx # HackX 1.0 official event page
│   │   ├── register.tsx     # Registration portal with direct DB insert & email dispatch
│   │   ├── contact.tsx      # Contact submission form
│   │   ├── admin.tsx        # Hidden administrative portal & CSV export
│   │   └── about.tsx        # Club history, core team, and leadership
│   └── start.ts             # TanStack Start server configuration & error middleware
├── Caddyfile                # Production reverse proxy configuration with WAF rules
├── docker-compose.yml       # Production service mesh (Caddy + App + Postgres)
├── Dockerfile               # Multi-stage production container build
└── package.json             # Scripts and dependencies
```

---

## 💻 Getting Started

### Prerequisites

- **Node.js 22+** or **Bun**
- **Docker & Docker Compose** (for local PostgreSQL container)

### 1. Clone the Repository

```bash
git clone https://github.com/hackx-club/hackxclub.git
cd hackxclub
```

### 2. Install Dependencies

```bash
npm install
```

### 3. Configure Environment

Copy the example environment file:

```bash
cp .env.example .env
```

Fill in your database URL, Supabase keys, SMTP credentials, and FamGateway API key.

### 4. Start Development Server

```bash
npm run dev
```

Open **[http://localhost:3000](http://localhost:3000)** in your browser.

---

## 🧪 Testing & Quality Gates

Run the test suite and static analysis tools:

```bash
# Run unit & integration tests (Vitest)
npm test

# Run ESLint validation
npm run lint

# Run TypeScript type safety verification
npm run typecheck

# Run full production build
npm run build
```

---

## 🚢 Deployment

### Option A: Vercel (Serverless) — Active Production

1. Import the repository into Vercel with **Framework: Other**, Build Command: `npm run build`.
2. Configure Environment Variables in Vercel Project Settings:
   - `VITE_SUPABASE_URL`
   - `VITE_SUPABASE_PUBLISHABLE_KEY`
   - `VITE_SUPABASE_PROJECT_ID`
   - `SUPABASE_SERVICE_ROLE_KEY`
   - `FAMGATEWAY_API_KEY`
   - `ADMIN_USER`, `ADMIN_PASSWORD`
   - `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `EMAIL_FROM`
3. Vercel automatically deploys on every push to `main`.

### Option B: Docker Compose + Caddy (For VPS)

1. Point your domain DNS records (`A` and `AAAA`) to your server IP.
2. Set `DOMAIN="hackx.club"` and `ACME_EMAIL="admin@hackx.club"` in `.env`.
3. Start the entire mesh:
   ```bash
   docker compose up -d --build
   ```
   Caddy will automatically provision SSL certificates with zero downtime.

---

## 🔍 SEO & Schema.org JSON-LD

Every page automatically generates rich semantic metadata defined in `src/lib/seo.ts`:

- **Schema.org `Event` Markup:** Injects structured data for date, attendance mode, location, and prize pool for Google Event Search.
- **Schema.org `FAQPage` Markup:** Displays interactive collapsible FAQ cards directly in Google Search SERPs.
- **BreadcrumbList:** Provides structured navigational hierarchy for indexation.
- **Open Graph & Twitter Cards:** Previews rich cards on WhatsApp, LinkedIn, and Twitter/X.

---

## 📄 License

This project is licensed under the **MIT License**.

---

<div align="center">
  <b>Built with ❤️ by HackX Club • Coimbatore, India</b><br>
  For sponsorships and collaborations: <a href="mailto:clubhackx@gmail.com">clubhackx@gmail.com</a>
</div>
