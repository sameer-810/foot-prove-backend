# Footprove backend

The database, sign-in, saving, files, bill reading, email and payments for Footprove, built with Next.js route handlers. It has no screens: the website is the frontend, which reads each screen's data from `/api/view/<screen>` and passes forms on to this backend.

Frontend: https://github.com/sameer-810/foot-prove-frontend

## Run it on this computer

1. Copy `.env.example` to `.env.local` and fill it in. `INTERNAL_KEY` must match the frontend's. `APP_ORIGIN` is the website's address (the frontend, port 4200).
2. `npm.cmd ci`, then `npm.cmd run dev` (port 4300).
3. Start the frontend, then open http://127.0.0.1:4200. Addresses below that start with 127.0.0.1:4200 are the website.

## Host it on Render

1. New > Web Service, connect this repository, region **Frankfurt**.
2. Build command `npm ci && npm run build`. Start command `npm run serve`. Health check path `/health`.
3. Environment: `APP_ORIGIN` (the frontend's address), `DATABASE_URL`, `INTERNAL_KEY`, `MAIL_MODE`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`.
4. Point the Stripe webhook at `https://<this service>.onrender.com/pay/webhook`.

The end-to-end test (`npm.cmd run test:e2e`) needs the frontend folder next to this one (`../frontend`), or `FRONTEND_DIR` set to it.

# Footprove · Local Phases 1–4

This independent Next.js app implements the fuel prototype. Existing projects, accounts, reports and multi-source calculations in the parent application are unchanged and are not migrated.

## Phase 4 · Platform staff

Open [Staff login](http://127.0.0.1:4200/admin) in a separate profile. For an existing installation run `npm.cmd run db:start`, then `node scripts/upgrade.mjs` before provisioning. Run `npm.cmd run admin:init` once for a new local staff account. Transfer the generated login in .pgdata/platform-admin.txt to a private password manager. Do not share the file. Repeating the command preserves the existing credential.

The staff session lasts four hours and is separate from customer and recipient sessions. Open [the Phase 4 walkthrough](Footprove-Phase-4-Admin-Guide.pdf) for screens 45–50. The staff role cannot approve or change customer figures. A company owner must approve any support request in Company settings. Only masked statement copies can be opened. Access is checked on each request. Closing access cannot recall previously downloaded copies. Expired grants are blocked immediately and logged on the next platform operation.

Publishing creates a permanent rate record. For new requests the latest matching effective date takes priority, with the latest publication breaking ties. A built-in year starts on January 1. Existing requests retain their factor snapshot. The diesel demo remains separate. Use an isolated test database for trial publications. The quality screen counts the first human-confirmed reading per distinct file hash. Accuracy excludes absent readings. Supplier and reference are manual fields. Staff-issued invoices appear under the owner’s Billing screen and do not move money or change plan terms.

## Phase 2 · Accounts and team

See [the Phase 2 and 3 test walkthrough](PHASE-2-3.md) for the signup, company management, evidence and correction paths. Run `node scripts/upgrade.mjs` against an existing running local installation. Fresh installations include the schema.

1. As Dave, select **Team and roles**. Invite a test address as Preparer or Reviewer. The Northbank pilot has five seats including pending invitations.
2. In local preview mode, open the full private link from the development terminal in a separate browser profile. The invitation expires after 48 hours. Cancel a second invitation and confirm that link stops working.
3. Enter a name and a password of at least 12 characters. Check that the assigned role opens and the owner sees the new member as active.
4. From the login page choose **Forgot your password?**. Use the new test member’s email. Open the most recent private link within 30 minutes and enter the new password twice. Earlier sessions should require login. Avoid resetting seeded passwords unless you intend to change them. The initial accounts file does not update.
5. Run `npm.cmd run test:e2e` for isolated browser tests. No external mail is sent by this test.

Checkout uses a local simulation until STRIPE_SECRET_KEY is set to a Stripe test or live key. No card details are collected locally.

## Local Windows setup

Use Node.js 24 or newer on Windows x64. The app includes the PostgreSQL tools. No cloud account is needed.

1. In this folder run `npm.cmd ci --ignore-scripts` and then `npm.cmd run db:init` once for a fresh installation. Existing settings or data will be preserved.
2. Save the three generated logins from `.pgdata/accounts.txt` in a password manager and remove the plaintext account list afterwards. Protect `.env.local` and `.pgdata`, including the database owner password. Use a private Windows account.
3. Run `npm.cmd run dev` or use `npm.cmd run build` followed by `npm.cmd start`. Open http://127.0.0.1:4200. Sign out to change roles or use separate browser profiles. Local sessions expire after eight hours.
4. Stop the web server with Ctrl+C and run `npm.cmd run db:stop` before backing up the whole folder. The app starts the local database on port 55472 automatically on subsequent starts.

Accounts, evidence, requests and audit history are stored in this installation’s own PostgreSQL database. Only the loopback interface is used. A recipient must use a browser on this computer.

## Move the database to Supabase

1. At supabase.com create a project, choose the London region (eu-west-2) and keep the database password.
2. In the project press **Connect** and copy the **Session pooler** string. Paste it, and the password, into `.env.supabase.local`.
3. Open Project Settings, Database, SSL Configuration, download the certificate and save it as `database/supabase-ca.crt`.
4. Stop the web server, then run `npm.cmd run db:supabase`.

The command creates the tables, copies the local data, compares every table and only then points `.env.local` at Supabase. A failed run removes what it created and leaves the app on the local database. To go back, copy `.env.local.before-supabase` over `.env.local`; changes made in Supabase after the move are not copied back. Afterwards `upgrade.mjs` and `admin:init` act on Supabase. Keep `.env.supabase.local` private.

## Backups

Run `npm.cmd run db:backup`. It reads every table at one moment, saves them to one file in `backups/` (named with the UTC time) and checks the file against the database. The file holds the whole database, including password hashes, so keep it private and copy it somewhere other than this computer. Git ignores `backups/`.

To restore, create an empty database (a new Supabase project works), then run `npm.cmd run db:restore -- backups\<file>` with `RESTORE_DATABASE_URL` set to its owner connection string. The command builds the tables, loads the backup, checks every table and writes the app's new `DATABASE_URL` to `.env.local.restored`. It refuses a database that already has Footprove tables.

## Sign-in protection and report links

Five wrong passwords for one email, or twenty from one network address, within 15 minutes pause sign-in for that email or address for 15 minutes. This applies to customer and staff logins. A password reset still works. Only hashes of the email and address are stored. After an upgrade run `node scripts/upgrade.mjs`.

When a released report's link has expired or was stopped, the owner can choose **Send a new link** on the release page. The buyer gets a new private link for 1–90 days. A replaced release cannot get a new link; send the newest release instead.

## Every scope, CSV entry, director sign-off and Carbon Reduction Plan

After an upgrade run `node scripts/upgrade.mjs` once (it adds `database/director.sql`).

- **Scopes 1, 2 and 3.** A request can cover fuel, gas and refrigerant top-ups (Scope 1), UK grid electricity (Scope 2) and business travel, commuting, deliveries to and from you, waste and water (Scope 3). Choose the first one on the new request form and add the rest with **Add another fuel or activity**. Each line is quantity × government factor ÷ 1,000; reports, the PDF and the CSV show the total per scope and per Scope 3 category.
- **CSV data entry.** On **Upload evidence**, open **Or enter many records at once from a CSV file** and download the template. Columns: `reference, start, end, quantity, in_period_quantity, unit, supplier, site`. Every row is checked like a typed entry (dates, three decimals, duplicate references, period edges, unit). Any error stops the whole file and names the row. Each row is kept as its own record, so a reviewer can trace it.
- **Approver (director).** The owner can invite an Approver from **Team**. After a reviewer approves every figure, the Approver (or the owner) signs the report off with their job title and releases it. The report prints who signed it off. An Approver cannot prepare or review figures.
- **Carbon Reduction Plan (PPN 006).** The owner or an Approver opens **Carbon Reduction Plan**, picks a released report as the reporting year, sets a baseline, the Net Zero year, targets and projects, and signs it off. The PDF follows the PPN 006 template sections. If the report lacks any of the five required Scope 3 categories, the plan names them and asks why. Each published plan is kept unchanged; publish again for a new version. Check the exact rules with the buyer or a carbon specialist before submitting.

## Acceptance journey

1. Sign in as Dave Cole at dave@northbank.example. Enter Harbour Build Group, helen.ward@harbour.example (console mode only), 1 April 2026 to 31 March 2027 and a deadline of 31 May 2027. Choose Diesel · sample workflow only and litres.
2. As Priya Shah at priya@northbank.example, open the request and choose Upload evidence. Load the synthetic set or upload all 12 PDFs in `sample-statements` and manually confirm each. The first and last statements count only 1,960 L and 2,482 L. Use the activity dates to exclude out-of-period transactions.
3. Declare why the July statement is missing. Confirm 334 days covered, 31 estimated, 48,305 L recorded and 4,483 L estimated. Use the calculation in the answers and submit.
4. As Sam Reid at sam@northbank.example, return the submission with a comment. Priya edits the answer and submits again. Sam approves the complete set.
5. Dave checks the disclosure options and releases. Copy the private link from the development server terminal into a separate browser. Request a code and enter the six digits from the terminal. Trace the reported 132.0 t back to 12 statements and the estimate.

## Verification

- `npm.cmd test` runs calculation checks.
- `npm.cmd run test:e2e` builds and exercises the production server using Edge, a disposable PostgreSQL instance with real local login and evidence storage. Requires Edge or FOOTPROVE_BROWSER_PATH.

## Prototype limits

New statement uploads (PDF, JPG, PNG) and buyer forms (PDF, DOCX, XLSX) are processed locally by scripts/mask.mjs. Only the rebuilt PDF is inserted into fp2.files. The original statement digest is retained for duplicate checks. Older uploads are masked on access and their existing database bytes remain unchanged. Built-in synthetic sample files bypass masking.

Keep originals outside the app to verify quantities and references. English OCR uses bundled Tesseract data for images and PDF pages without selectable text. Mixed pages use selectable text only. The filter keeps recognised labels, dates and fuel quantities. It drops source pixels, metadata, free prose, spreadsheet formulas and formatting. It can omit useful information, misread figures or retain a personal date that resembles a reporting date. Check every copy. Manually entered fields are outside this filter. Use synthetic data for acceptance tests. Unreadable documents and processing failures roll back the upload. Limits include 20 MB per file, 40 PDF pages, 30 megapixels per image, 8 MB of selected Office XML and 90 seconds per file. No malware scanning is included.

Extra questions accept text. This installation is for local testing. No live payments or public hosting are enabled.

## Local acceptance checks

Existing installations can run `npm.cmd run db:start` then `node scripts/upgrade.mjs` once. Existing release links receive a 30-day lifetime at upgrade. New releases allow 1–90 days. Dave can inspect recipient events and revoke access without changing the sealed report. Saved downloads cannot be recalled.

Attach an optional team-only PDF, DOCX or XLSX up to 20 MB. For non-demo requests add another fuel from the workspace. Complete every fuel separately. Sam can approve one question at a time or approve the whole run. Helen can export PDF and CSV during a valid session. See Footprove-Phase-1-Testing-Guide.pdf pages 25–28 for extended checks.

## Gmail delivery

1. Enable Google 2-Step Verification. Create an [app password](https://myaccount.google.com/apppasswords) for Footprove. Workspace policy may disable app passwords.
2. Run `npm.cmd run mail:setup` in an interactive PowerShell window. Enter the sending email and app password privately. The command checks Gmail SMTP on port 465 with TLS before saving settings in .env.local. Keep this file private. Never use your normal password. Revoke the app password if exposed.
3. Restart the web server. Create a new request with a real inbox you control. Confirm the destination before releasing. The owner’s message is included in the email, so keep sensitive details inside the report. Existing releases retain their original addresses. SMTP acceptance does not guarantee inbox placement.
4. Open the emailed link on this same computer, click Send code and use the newest code within ten minutes. A public deployment will require a reachable HTTPS APP_ORIGIN and separate hosting and security review. Never expose the development server or database directly.
5. For a local-only preview, set MAIL_MODE=console and restart. Release and code delivery failures roll back the corresponding database change. When troubleshooting, check the sender account, port 465 availability and recipient address.

## Fuel measurements

Use one unit per fuel entry. Quantities stay separate and emissions are combined. The factor is selected from the reporting start year, then saved with its source row ID. Confirm the year convention for cross-year requests with the buyer. The catalogue in lib/factors.json uses direct combustion rows from the Fuels category, plus UK electricity, transmission and distribution losses, water, refrigerants (Kyoto products), business travel (land and air with radiative forcing), commuting, freight (tonne km), hotel stays and waste disposal rows, from the UK government [2025](https://www.gov.uk/government/publications/greenhouse-gas-reporting-conversion-factors-2025) and [2026](https://www.gov.uk/government/publications/greenhouse-gas-reporting-conversion-factors-2026) flat files. Kilogram rates are tonne rates divided by 1,000. Use the correct net or gross energy basis. Contains public sector information licensed under the Open Government Licence v3.0.
