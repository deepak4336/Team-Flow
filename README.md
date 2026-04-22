# Internal Ticketing System

A Node.js internal ticketing application for a single organization, migrated to run on Supabase Postgres. It supports:

- Password-based authentication for `Admin`, `Agent`, and `Employee`
- Departments, categories, dynamic form fields, SLA policies, priority/impact/urgency configuration
- Ticket lifecycle, comments, internal notes, attachments, escalations, assignment, and transfers
- Internal portal for employees and an agent/admin console
- REST API with API keys
- Inbound email ingestion endpoint and outbound email activity log
- Reporting plus CSV/Excel export

## Supabase Setup

1. Create a Supabase project.
2. Copy the Postgres connection string from the Supabase dashboard.
3. Set `SUPABASE_DB_URL` in your environment.
4. Start the app. On first boot it will create the schema in [db/schema.sql](/C:/Users/Lenovo/Documents/Codex/2026-04-22-1-purpose-build-a-centralized-internal/db/schema.sql) and seed demo data.

Example:

```bash
SUPABASE_DB_URL=postgresql://postgres:[YOUR-PASSWORD]@db.[YOUR-PROJECT-REF].supabase.co:5432/postgres
```

You can also place the values in a local `.env` file in the project root:

```bash
SUPABASE_DB_URL=postgresql://postgres:[YOUR-PASSWORD]@db.[YOUR-PROJECT-REF].supabase.co:5432/postgres
PORT=3001
```

## Run

```bash
npm start
```

Open `http://localhost:3000`

## Demo Accounts

- `admin@company.com` / `Admin@123`
- `agent@company.com` / `Agent@123`
- `employee@company.com` / `Employee@123`

## Integration Endpoints

- `POST /api/integration/tickets`
- `GET /api/integration/tickets/:id`
- `POST /api/email/inbound`

Use `x-api-key` with the permissions created in the Admin UI.

## Existing SQLite Data

If you already have data in the old local SQLite database, run:

```bash
npm run migrate:sqlite-to-supabase
```

Optional override:

```bash
SQLITE_DB_PATH=./data/app.db npm run migrate:sqlite-to-supabase
```

## Notes

- The relational database now uses Supabase Postgres.
- Attachments are still stored locally under `data/uploads`.
- The server requires `SUPABASE_DB_URL` or `DATABASE_URL` before startup.
- The app now reads a local `.env` file automatically if present.
