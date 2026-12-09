# Osmida Home Services

Osmida is a Nellore-focused home-services platform prototype. The repository combines a customer booking website, booking and payment APIs, an operations console, a service-partner portal, and integrations for messaging, email, payments, AI assistance, and workflow automation.

**Live website:** [home.osmida.com](https://home.osmida.com/)

The primary residential offering in the current booking flow is four standardized services: bathroom cleaning, kitchen cleaning, dishwashing, and general house help. The project also contains older AC, pest-control, inspection, and catalog-related code; those files do not all represent active, end-to-end products.

## At a glance

| Area | Implementation |
|---|---|
| Web application | Next.js App Router, React, TypeScript |
| Styling and icons | Tailwind CSS, Lucide |
| Database and auth provider | Supabase |
| Payment integration | Razorpay order and payment APIs, with Route transfer code |
| Notifications | MSG91, WhatsApp Cloud API, Resend email, Web Push/FCM wiring |
| Workflow automation | Importable n8n workflow JSON files |
| Primary market | Nellore, Andhra Pradesh |
| Main customer services | Bathroom cleaning, kitchen cleaning, dishwashing, general house help |

## Product capabilities

### Customer experience

- Landing page with service descriptions, pricing, service scope, FAQs, local coverage, trust information, and contact links.
- Booking form for selecting one or more services, duration, locality, address, apartment/flat details, and optional map URL.
- Guest booking, customer profile prefill, and booking on behalf of another person.
- Instant and scheduled booking options. A recurring option is represented in the form, but a recurring scheduling/dispatch engine is not implemented.
- Customer booking tracking by reference ID, with worker/status information and customer actions such as rating, complaint submission, cancellation, and payment confirmation.
- Customer booking-history and profile area, plus login/reset flows.
- English and Telugu text in selected customer and partner experiences.

### Service-partner experience

- Partner PIN login using scrypt-hashed PINs and a signed HttpOnly session cookie; existing plaintext PINs are upgraded after a successful login.
- Partner registration pending operations approval and OTP-based PIN recovery.
- Online/offline state and a jobs view for offered, active, and completed work.
- Job offer acceptance/decline and operational status updates.
- Start-OTP flow, job timer, gate-arrival status, before/after camera capture, and job completion flow.
- Cash or UPI collection UI, Razorpay payment-link/QR flow, earnings/profile screens, and SOS controls. Partner payout processing is not configured in the portal.
- Mobile-focused features such as haptic/audio alerts, speech announcements, screen wake lock, and PWA installation support.

### Operations/admin experience

- Admin sign-in screen and dashboard tabs for bookings, workers, finance, complaints, and settings.
- Booking review and worker assignment.
- Worker status/profile administration.
- Payout and finance views.
- Complaint review with an AI-generated recommendation.
- Editable hourly pricing and service-zone settings.
- Dashboard refresh behavior for operational updates.

### AI-assisted features

- **Intent parsing:** Converts free text into candidate services, duration, date/time, and locality. Uses an Anthropic API when configured and a deterministic keyword fallback otherwise.
- **Support chat:** Answers service-scope and booking questions; can look up booking data when a reference or phone is supplied.
- **Photo QC:** Checks for missing/duplicate URLs and can call an AI endpoint. The current model request sends URL text, not image payloads; the fallback is not visual verification.
- **Complaint triage:** Returns a recommended resolution such as refund, partial refund, redo, or dismiss, using an AI API or keyword rules.

These are assistance features, not a substitute for human operations or a verified safety/quality decision.

## Customer and operations flows

### Residential booking

```text
Home/service selection
  -> /book
  -> POST /api/bookings
  -> booking record + reference ID
  -> partner matching/dispatch
  -> /booking/[referenceId] tracking
  -> completion, payment, rating, or complaint action
```

The standard residential service catalogue and default hourly settings are defined in `lib/osmidaServices.ts`. The booking API writes to Supabase when configured and also uses process-local in-memory stores for fallback/live state.

### Partner dispatch

Partner matching uses locality-to-hub mapping and a preferred hub order, then ranks eligible partners using locality coverage, hub proximity, rating, and completed-job count. Matching data comes from Supabase; the repository contains no seeded partner accounts. Dispatch endpoints and job state changes are under `app/api/partner/`.

### Separate lead/inspection automation

The repository also includes an inspection/lead pipeline. `POST /api/book-inspection` can send a lead to an n8n webhook, synchronize/enrich a Supabase lead, and trigger partner dispatch. The n8n exports describe lead ingestion, inspection scheduling, quotation/decision, and job-status notifications. This pipeline is distinct from the main hourly residential booking flow and requires separately configured n8n workflows and credentials.

## Application routes

| Route | Purpose |
|---|---|
| `/` | Customer home page |
| `/book` | Residential booking form |
| `/booking/[referenceId]` | Booking tracking and customer actions |
| `/booking-confirmed` | Booking confirmation page |
| `/my-bookings` | Customer booking history/profile |
| `/partner` | Partner/worker portal |
| `/admin` | Operations dashboard |
| `/admin-dashboard` | Alternate entry to the admin dashboard |
| `/about`, `/service-area` | Company and service-area information |
| `/privacy`, `/terms`, `/cancellation` | Customer policies |
| `/auth/callback`, `/reset-password` | Customer authentication callbacks |
| `/ac-services`, `/pest-control`, `/home-deep-cleaning` | Currently redirect to `/book` |

Other routes include app-install information pages, policy aliases, manifest/icon routes, and SEO routes such as `robots.txt` and `sitemap.xml`.

## API route groups

The API handlers are under `app/api/` and use the Next.js Route Handler convention.

| Group | Routes and responsibilities |
|---|---|
| Bookings | `/api/bookings`, `/api/bookings/[referenceId]`, `/api/book-inspection` |
| Customer | `/api/customer/auth`, `/api/customer/bookings`, `/api/customer/profile` |
| Partner | `/api/partner/auth`, `/register`, `/jobs`, `/dispatch`, `/job-action`, `/push-token`, `/reset`, `/reset-pin`, `/sos` |
| Admin | `/api/admin/auth`, `/bookings`, `/workers`, `/finance`, `/complaints` |
| AI | `/api/ai/parse-intent`, `/support-chat`, `/photo-qc`, `/complaint-triage` |
| Payments | `/api/payments/create-order`, `/generate-link`, `/verify` |
| Other | `/api/settings`, `/api/data-deletion`, `/api/sync-images` |

Some endpoints are prototype or maintenance-oriented. The former web-exposed Git utility route has been removed.

## Technology and architecture

- **Next.js 16.3.4** App Router provides pages, layouts, metadata, static generation, and server-side API route handlers.
- **React 19.2.8** powers interactive booking, admin, and partner screens.
- **TypeScript 5** is configured in strict mode with the `@/*` root alias.
- **Tailwind CSS 4** and global CSS variables provide the visual system. Lucide supplies icons; Plus Jakarta Sans is loaded through `next/font`.
- **Supabase JS** is used for Postgres-backed data and Supabase Auth. SQL schema/migration files are under `supabase/`.
- Provider integrations use HTTP APIs for Razorpay, MSG91, WhatsApp Cloud API, Resend, and Anthropic.
- The main PWA service worker is `public/sw.js`; customer and partner manifests are separate.
- `middleware.ts` handles partner/admin host-based rewrites and legacy redirects are configured in `next.config.ts`.

### Important data entities

The residential schema includes:

- `customer_profiles` — customer contact and address profile.
- `admin_settings` — pricing and service-zone settings.
- `bookings` — service selection, schedule, customer, worker, status, payment, OTP, photo, rating, and complaint fields.
- `service_partners` — partner contact, skills, status, coverage, and payout-related fields.
- `partner_auth_attempts` — persistent partner-login lockouts after repeated incorrect PINs.
- `partner_job_assignments` — dispatch and job execution state.
- `partner_sos_alerts` — partner emergency reports and location metadata.
- `worker_payouts` — payout ledger.
- `ratings_complaints` — ratings and complaint records.

The separate lead/inspection pipeline uses entities such as `leads`, `inspections`, `quotes`, and `data_deletion_requests`. There are multiple schema and migration files; check which schema version is actually deployed before running SQL.
Apply `20261209_partner_auth_security.sql`, `20261209_partner_job_fields.sql`, and `20261209_partner_sos_alerts.sql` before deploying the partner portal changes. Partner tables are intentionally available only to server-side service-role APIs; do not restore anonymous table access.

## Local development

### Requirements

- Node.js and npm.
- A terminal opened at the repository root.
- Provider credentials only if you want to test connected services; the basic web app can be started without configuring every integration.

### Start the web app

```powershell
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). Next.js refreshes the page as files change. Stop the development server with `Ctrl+C`.

### Available scripts

| Command | Purpose |
|---|---|
| `npm run dev` | Start the local development server |
| `npm run build` | Create the production build |
| `npm run start` | Serve a previously built app |
| `npm run typecheck` | Run TypeScript without emitting files |
| `npm run lint` | Run ESLint |

Focused partner-auth tests run with `npm test` (Node.js 22.6 or newer).

## Environment configuration

Create a local `.env.local` file for development. Do not commit credentials. Only set the integrations you have configured.

| Variables | Used for |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Browser-side Supabase auth/client access |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-side Supabase operations; keep private and never prefix with `NEXT_PUBLIC_` |
| `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_APP_URL` | Site and callback URLs |
| `ADMIN_USERNAME`, `ADMIN_PASSWORD`, `ADMIN_SESSION_SECRET` | Admin login and session signing |
| `PARTNER_SESSION_SECRET` | Signs the HttpOnly partner-portal session cookie; generate a separate random secret |
| `PARTNER_DISPATCH_SECRET` | Authenticates the server-to-server partner-dispatch request |
| `ALLOW_TEST_DATA_RESET` | Set to `true` only in non-production to enable the in-memory test reset endpoint; persisted records are never deleted by it |
| `NEXT_PUBLIC_SUPPORT_PHONE` | Optional public support phone/WhatsApp number |
| `OSMIDA_UPI_ID` | Optional merchant UPI ID for direct UPI intents |
| `ANTHROPIC_API_KEY` or `CLAUDE_API_KEY` | AI intent, support, photo-QC, and complaint features |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` | Razorpay orders, verification, payment links, and transfers |
| `MSG91_AUTH_KEY`, `MSG91_SENDER_ID`, `MSG91_OTP_TEMPLATE_ID`, `MSG91_BOOKING_TEMPLATE_ID`, `MSG91_WORKER_ALERT_TEMPLATE_ID` | MSG91 SMS |
| `WHATSAPP_CLOUD_API_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_OTP_TEMPLATE_NAME` | WhatsApp Cloud API messages |
| `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, `ADMIN_ALERT_EMAIL` | Transactional email |
| `FCM_SERVER_KEY` or `FIREBASE_SERVER_KEY`, `NEXT_PUBLIC_VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | Push-notification configuration |
| `N8N_INSPECTION_WEBHOOK_URL`, `N8N_DATA_DELETION_WEBHOOK_URL` | Optional n8n webhook integrations |

Google OAuth provider credentials are configured in Supabase, not solely in this repository. Read [PRODUCTION_LAUNCH_CHECKLIST.md](./PRODUCTION_LAUNCH_CHECKLIST.md) for provider setup context. Environment variables do not by themselves prove that an external provider account, template, webhook, or DNS record is active.

## Configuration and operational cautions

1. **Configure authentication providers before use.** Admin login, customer verification, and partner registration require their configured secrets and providers. New partner accounts remain pending until operations approval.
2. **Protect every privileged API.** A client-side admin login screen is not a replacement for server-side authorization on admin, settings, partner, finance, and maintenance endpoints.
3. **Review Supabase RLS and grants.** The SQL files include broad policies in places. Restrict each role to the minimum rows and operations it needs before using real customer or partner data.
4. **The web-exposed Git utility has been removed.** Do not reintroduce source-control or process execution through public route handlers.
5. **Payment processing requires live gateway configuration.** Verify merchant, payout, and webhook settings before accepting real payments; partner payout processing is not currently configured in the portal.
6. **Do not treat photo-QC fallback as visual proof.** Current fallback logic checks URL shape/distinctness rather than the contents of the images.
7. **Plan for persistent, shared state.** In-memory maps are used by several flows. They are unsuitable as the sole source of truth across restarts or multiple server instances.
8. **Review destructive SQL before execution.** `supabase/COMPLETE_OSMIDA_PRODUCTION_SCHEMA.sql` begins by dropping existing tables/functions. Back up data and confirm the target environment before running it.
9. **Check the framework migration warning.** The current build warns that the `middleware` file convention is deprecated in this Next.js version.

## Interview walkthrough

### 30-second project introduction

> “Osmida is a Nellore-focused home-services platform prototype. I built a Next.js and React application with a customer booking journey, booking tracking, a partner dispatch portal, and an admin operations dashboard. The backend uses Next.js route handlers with Supabase for persistence, and it has integration points for Razorpay, notifications, email, n8n automation, and AI-assisted support and triage. The core customer product focuses on four hourly residential services.”

Adjust “I built” to match your personal contribution; be specific about the parts you implemented yourself.

### Two-minute architecture explanation

1. The App Router serves the customer, partner, and admin experiences.
2. Customer booking data is sent to a server route, which validates core fields, creates a reference, and writes to Supabase when configured.
3. Partner matching uses Nellore locality/hub coverage and availability/ranking data to select a candidate.
4. Partner operations update job state through API routes; customers and admins use booking references to view operational progress.
5. Payment, email, SMS/WhatsApp, push, AI, and n8n are external integrations behind server-side code and environment configuration.
6. Some process state is in memory, so production hardening is a clear next step rather than something to overstate.

### Questions you may be asked

**Why use Next.js?** It provides a single App Router application for pages, layouts, metadata, static generation, and server-side route handlers, so the customer UI and operational APIs live in one project.

**How does partner matching work?** The code maps Nellore localities to hubs, orders nearby hubs as fallbacks, then ranks eligible online partners by direct locality coverage, hub order, rating, and completed jobs. Explain that this is a deterministic matching approach, not live GPS routing.

**How are payments handled?** The code has Razorpay order creation, signature verification, payment-link/QR generation, and Route transfer wiring. Be clear that credentials and merchant configuration are required; do not claim live settlement or compliant escrow unless you have verified it in the deployed Razorpay account.

**What does AI do?** AI is used for text intent parsing, customer support responses, complaint recommendations, and a photo-QC attempt. Some paths use keyword-based fallbacks. Photo-QC should be described as incomplete until image payloads, confidence thresholds, and human review are properly implemented.

**What would you improve next?** First, complete server-side authorization and database policy hardening. Then replace process-local state with durable shared storage, configure partner payout processing, make recurring scheduling real, implement genuine image upload/visual QC, and add automated tests and observability.

## Validation snapshot

The project has `build`, `typecheck`, and `lint` scripts. The production build and TypeScript check passed after this repository sanitization. ESLint was not rerun for this snapshot; an earlier baseline reported existing errors and warnings. No automated test suite is configured.
