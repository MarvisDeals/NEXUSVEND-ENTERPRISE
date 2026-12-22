
# NexusVend Enterprise

NexusVend is a Nigerian utility payments platform.

The platform will support:

- Airtime
- Mobile data
- Electricity
- Television subscriptions
- BUC electricity tokens
- WAEC/NECO examination PINs

The platform will eventually support web, React Native and WhatsApp channels through one backend API.

The project uses a pnpm monorepo architecture with TypeScript.

## Technology Stack

- Node.js 24
- pnpm 12.28.0
- TypeScript
- Next.js App Router
- React
- Tailwind CSS
- PostgreSQL
- Drizzle ORM
- Vitest
- ESLint
- Postman
- GitHub Actions

## Repository Structure

- apps/web: Next.js application and API
- packages/config: Shared TypeScript and ESLint configuration
- packages/schemas: Environment validation and shared schemas
- packages/core: Pure business logic
- packages/db: PostgreSQL, Drizzle schema and SQL migrations
- postman: API testing collection

## Prerequisites

Install:

1. Node.js 24
2. pnpm 12.28.0
3. Git
4. Visual Studio Code
5. PostgreSQL 14 or later
6. Postman

Check installed versions:

    node --version
    pnpm --version

Expected:

    Node.js v24.x
    pnpm 12.28.0

## Installation

Clone the repository and enter its directory.

    git clone YOUR_REPOSITORY_URL
    cd NEXUSVEND-ENTERPRISE

Install dependencies:

    pnpm install

## Environment Configuration

Copy the web example:

    copy apps\web\.env.example apps\web\.env.local

The web application uses:

    NODE_ENV=development
    APP_URL=http://localhost:3000

The database has a separate environment configuration.

    copy packages\db\.env.example packages\db\.env.local

Edit packages/db/.env.local in Visual Studio Code.

Replace YOUR_LOCAL_PASSWORD with your actual local PostgreSQL password.

The database variables are:

    DIRECT_URL=postgresql://postgres:YOUR_LOCAL_PASSWORD@localhost:5432/nexusvend_dev

    TEST_DATABASE_URL=postgresql://postgres:YOUR_LOCAL_PASSWORD@localhost:5432/nexusvend_test

Never commit .env.local.

## Development

Start the web application:

    pnpm --filter @nexusvend/web dev

Open:

    http://localhost:3000

Health endpoint:

    http://localhost:3000/api/health

## Build

    pnpm build

## Lint

    pnpm lint

## Type Checking

    pnpm typecheck

## Tests

    pnpm test

Database integration tests require the local nexusvend_test database.

## Postman API Testing

1. Start the web application.
2. Open Postman.
3. Import postman/nexusvend.postman_collection.json.
4. Open the NexusVend collection.
5. Ensure baseUrl is http://localhost:3000.
6. Run the Health check request.

The collection checks:

- HTTP status is 200.
- Response status is ok.
- Response time is a valid ISO date.
- Cache-Control contains no-store.

## Database (Section 2)

### What packages/db contains

The database package contains:

- Drizzle ORM schema definitions.
- PostgreSQL Pool client factory.
- Hand-written SQL migrations.
- Forward-only migration runner.
- Test database URL protection.
- PostgreSQL integration tests.

The database is hosted on local PostgreSQL during this development section.

Supabase will be introduced deliberately at a later stage using a direct PostgreSQL connection.

The application does not use the Supabase client SDK for database access.

### Local PostgreSQL setup

Install PostgreSQL 14 or later.

The examples below use PostgreSQL 17.

You do not need to modify the Windows PATH.

Find your PostgreSQL installation directory:

    dir "C:\Program Files\PostgreSQL"

Open PostgreSQL using its full executable path:

    "C:\Program Files\PostgreSQL\17\bin\psql.exe" -U postgres -h localhost -p 5432 -d postgres

Replace 17 with the version installed on your machine.

Enter your PostgreSQL administrator password when prompted.

### Create the local databases

Inside the PostgreSQL prompt, execute:

    CREATE DATABASE nexusvend_test;

    CREATE DATABASE nexusvend_dev;

The databases have different responsibilities.

| Database | Purpose |
|---|---|
| nexusvend_test | Automated integration tests only |
| nexusvend_dev | Local development and migration testing |

Never use the test database for development data.

Exit psql:

    \q

### Configure database credentials

Copy the example file:

    copy packages\db\.env.example packages\db\.env.local

Open packages/db/.env.local in Visual Studio Code.

Replace the placeholder password with your actual local PostgreSQL password.

Keep this file private and never commit it.

### DIRECT_URL

DIRECT_URL selects the database that the migration command will modify.

For local development, it should point to:

    nexusvend_dev

The migration command is:

    pnpm --filter @nexusvend/db migrate

It builds the database package and executes the hand-written SQL migration runner.

Expected first execution:

    Successfully applied migrations:
    - 001_initial.sql
    Applied migrations: 1

Running the command again:

    Database is already up to date.
    Applied migrations: 0

The migration runner is forward-only.

Never edit an already-applied migration.

Future schema changes must create new numbered SQL files:

    002_next_change.sql
    003_another_change.sql

Each new migration must also update packages/db/src/schema.ts to match the database schema.

The SQL migrations and Drizzle mappings must remain synchronized.

### TEST_DATABASE_URL

TEST_DATABASE_URL selects the database used by integration tests.

It must point to:

    nexusvend_test

Run:

    pnpm --filter @nexusvend/db test

The test database guard requires:

- A valid PostgreSQL URL.
- A database name longer than five characters.
- A database name ending in _test.
- A host that does not end in .supabase.co or .supabase.com.

The test guard rejects unsafe database targets before opening a connection.

Never point TEST_DATABASE_URL at Supabase or a production database.

### Supabase

Supabase is not migrated or connected during Section 2.

Later, when we deliberately configure the production database, DIRECT_URL will use the verified direct PostgreSQL connection string.

Do not substitute a Supabase pooler URL without an explicit architectural decision.

No Supabase credentials belong in this repository.

## Continuous Integration

GitHub Actions runs:

1. Dependency installation.
2. ESLint.
3. TypeScript checks.
4. Vitest.
5. Production build.

Database tests run against a dedicated PostgreSQL service container.

Node.js is selected using .nvmrc.

## Development Principles

- All monetary values use integer kobo.
- PostgreSQL stores monetary values as BIGINT.
- Business logic belongs in packages/core.
- Secrets come exclusively from validated environment variables.
- Money-moving operations must be idempotent.
- Financial ledgers must be append-only.
- Database integrity must be enforced at database level.
- Tests must never be weakened to hide failures.
- Applied SQL migrations must never be edited.

## Project Scope

The repository is developed incrementally.

Features are implemented only when their development section explicitly requires them.
