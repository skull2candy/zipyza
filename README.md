# Zipyza

Zipyza is a Next.js workspace for tenants, subscriptions, billing, expenses, restaurant sales, and staff. The app uses Next.js App Router with a PostgreSQL-backed API.

## Run locally

Use Node.js 22 or later. Run the commands from this folder.

```powershell
npm ci
npm run dev
```

Open [http://127.0.0.1:3000](http://127.0.0.1:3000) and choose **Try as owner** or **Try as staff**. The demo stores records locally in `.zipyza/demo-db` and includes three sample businesses. Use `ZIPYZA_DEMO_DB_PATH` to run a separate demo database. The default development command binds to the loopback interface.

## Workflows

- **Workspace.** Manage tenant entries, tenant profiles, archived tenants, subscriptions, businesses, properties, packages, and vendors. Staff can submit entries and configuration for owner approval.
- **Finance.** Generate manual or recurring invoices, approve payment records and expense requests, apply advance credit, schedule transfers and deactivations, and export a transaction-based customer ledger. Invoice settings include layouts, business details, logos, and printable previews.
- **Restaurant POS.** Manage menus and import menu items from CSV. Create table, takeaway, and cash orders. Print kitchen tickets and sales bills. Record collection for pending orders with a separate payment date.
- **Administration.** Set permissions per business, disable staff access, see record-level history, run billing, export workspace backups, and restore into an empty workspace.

## Live setup

1. Copy `.env.example` to `.env.local`. Set `ZIPYZA_MODE=live`, `ZIPYZA_APP_ORIGIN` to the app’s HTTPS origin, and `DATABASE_URL` to a dedicated PostgreSQL database or role with permission to create and own the `zipyza_app` schema. Configure connection TLS through the database connection string or your hosting provider’s Postgres configuration.
2. Set `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `OWNER_USER_ID` to the UUID of the owner’s email/password account in Supabase Auth. Set the server-only `SUPABASE_SERVICE_ROLE_KEY` to let the owner provision staff.
3. Run `npm run build` and `npm start`. The start script serves the app on loopback for local use or an HTTPS reverse proxy. For a live host that routes directly to the Node process, configure its start command and interface to match the host.
4. Sign in with the owner email. The first live workspace is empty. Create business records or restore a workspace backup from **Settings → Backups**.

The app stores data in the private `zipyza_app` schema and uses a server-side session cookie. Keep the schema outside Supabase’s exposed schemas. Keep database and service credentials on the server.

Automatic billing runs on long-lived Node servers and can also be triggered by the owner. For a host that suspends or replaces processes, set `ZIPYZA_BILLING_SECRET` to a random secret of at least 32 characters and configure a scheduled `POST /api/billing/scheduled` with `Authorization: Bearer <secret>`. Automatic calendar billing checks eligible prior months, and the database transaction prevents duplicate processing.

## Move an existing workspace

Export a JSON backup from the old app if that option is available. A JSON export of the row’s `data` field from `public.zipyza_workspace` also works. Restore into an empty live workspace. The demo database is separate from the live database. Workspace backups include invoice layouts and attachments. In Staff Management, use **Link existing Supabase user** with the account's UUID and email to reuse a staff account and assign its permissions. [Supabase admin user lookup](https://supabase.com/docs/reference/javascript/auth-admin-getuserbyid)

## Verify changes

```powershell
npm test
npm run build
```

For the browser suite, start a separate demo server with a fresh database on port 3030. Then run `npm run test:browser` in a second terminal. The suite uses an installed Chrome or Edge browser. Set `ZIPYZA_BROWSER_PATH` when the executable is in a different location, or `ZIPYZA_BASE_URL` when the test server uses a different loopback port.

```powershell
$env:ZIPYZA_MODE = 'demo'
$env:ZIPYZA_DEMO_DB_PATH = Join-Path ([System.IO.Path]::GetTempPath()) ('zipyza-test-' + [guid]::NewGuid().ToString('N'))
npm run dev -- --port 3030
```
