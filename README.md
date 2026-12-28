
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
- packages/services: Application services, including authentication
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

The web application and database tooling use separate environment files.

### Web application environment

Copy the web example:

    copy apps\web\.env.example apps\web\.env.local

The web application requires:

    NODE_ENV=development
    APP_URL=http://localhost:3000
    DATABASE_URL=postgresql://postgres:YOUR_LOCAL_PASSWORD@localhost:5432/nexusvend_dev
    AUTH_SECRET=YOUR_GENERATED_SECRET
    OTP_DELIVERY=dev_outbox

Generate a secure AUTH_SECRET using Windows CMD:

    node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"

Use the generated value for AUTH_SECRET.

Requirements:

- AUTH_SECRET must contain at least 32 characters.
- DATABASE_URL must point to the intended PostgreSQL database.
- OTP_DELIVERY currently supports dev_outbox.
- dev_outbox is permitted only when NODE_ENV is development.
- Never commit .env.local.
- Never expose AUTH_SECRET or database credentials.

If the PostgreSQL password contains reserved URL characters, percent-encode them in DATABASE_URL.

### Database tooling environment

Copy the database example:

    copy packages\db\.env.example packages\db\.env.local

Edit packages/db/.env.local in Visual Studio Code.

The database variables are:

    DIRECT_URL=postgresql://postgres:YOUR_LOCAL_PASSWORD@localhost:5432/nexusvend_dev

    TEST_DATABASE_URL=postgresql://postgres:YOUR_LOCAL_PASSWORD@localhost:5432/nexusvend_test

DIRECT_URL selects the database used by the migration runner.

TEST_DATABASE_URL selects the database used by database integration tests.

Never commit environment files.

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

Import:

    postman/nexusvend.postman_collection.json

The collection contains:

- Health check
- 01 Automated authentication tests
- 02 Manual web authentication
- 03 Manual mobile authentication

Set the collection variables:

| Variable | Default |
|---|---|
| baseUrl | http://localhost:3000 |
| phone | 08012345678 |
| otpCode | Empty |
| sessionToken | Empty |
| automatedUnauthenticatedBody | Empty |

Run the Health check first.

The automated authentication folder tests invalid phone input, missing request body, invalid OTP format, unauthenticated access, invalid Bearer credentials and unauthenticated logout.

The manual web folder tests OTP delivery, resend cooldown, invalid OTP, successful verification, cookie authentication, OTP reuse rejection and logout.

The manual mobile folder tests OTP delivery, mobile verification, Bearer authentication and mobile logout.

For manual OTP tests:

1. Request an OTP.
2. Read the OTP from the development outbox.
3. Set the collection variable otpCode.
4. Run the verification request.

Do not print OTPs, session tokens, phone numbers or secrets in Postman console scripts.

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

The migration runner applies pending migrations in order.

Current migrations:

    001_initial.sql
    002_auth.sql

The Section 2 migration created the original application tables.

The Section 3 migration adds:

- otp_challenges
- sessions

After the Section 3 migration has been applied, the database should report:

    Successfully applied migrations:
    - 002_auth.sql
    Applied migrations: 1

Running the command again when the database is up to date should not reapply existing migrations.

The migration runner is forward-only.

Never edit an already-applied migration.

Future schema changes must create new numbered SQL files:

    003_next_change.sql
    004_another_change.sql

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

## Authentication (Section 3)

### Overview

Section 3 implements phone-number OTP authentication.

The authentication system supports:

- Web clients using secure HTTP-only session cookies.
- Mobile clients using Bearer session tokens.
- Nigerian phone-number normalization.
- OTP request rate limiting.
- OTP verification and attempt limits.
- Session creation, authentication and revocation.
- Development OTP delivery through a local outbox.

Authentication logic lives in packages/services.

Pure phone and authentication policy functions live in packages/core.

Environment validation lives in packages/schemas.

PostgreSQL persistence lives in packages/db.

Next.js API handlers live in apps/web.

### Phone-number format

Nigerian phone numbers are normalized to E.164 format.

Example:

    08012345678

becomes:

    +2348012345678

Supported input formats include:

- 08012345678
- 2348012345678
- +2348012345678

Invalid numbers are rejected.

### OTP policy

The current authentication policy defines:

| Policy | Value |
|---|---:|
| OTP length | 6 digits |
| OTP validity | 300 seconds |
| Maximum verification attempts | 5 |
| Resend cooldown | 60 seconds |
| Maximum requests per phone per hour | 5 |
| Maximum requests per IP per hour | 20 |
| Session lifetime | 30 days |

Only the most recent OTP challenge for a phone number can be verified.

OTP codes are not stored as plaintext in the database.

The database stores an HMAC-SHA256 hash of the challenge data.

### Development OTP delivery

The current delivery provider is:

    OTP_DELIVERY=dev_outbox

This provider is intended only for local development.

After a successful OTP request, the latest OTP is written to:

    .dev-outbox\last-otp.txt

The file is overwritten when a new OTP is issued.

Read it from Windows CMD:

    type .dev-outbox\last-otp.txt

The development outbox refuses to operate outside development mode.

Do not use this delivery provider in production.

No SMS provider is configured in this section.

### Authentication API

#### Request OTP

    POST /api/auth/otp/request

Request body:

    {
      "phone": "08012345678"
    }

Successful response:

    HTTP 202

    {
      "status": "sent"
    }

The response does not expose the OTP.

Rate-limited requests return HTTP 429 and a Retry-After header.

#### Verify OTP

    POST /api/auth/otp/verify

Request body for web:

    {
      "phone": "08012345678",
      "code": "123456",
      "clientType": "web"
    }

Successful web verification returns the user and sets an HTTP-only session cookie.

The session token is not returned in the web response body.

Request body for mobile:

    {
      "phone": "08012345678",
      "code": "123456",
      "clientType": "mobile"
    }

Successful mobile verification returns the user, session token and expiry date.

Mobile authentication uses the returned token as a Bearer token.

Invalid, expired, consumed or exhausted OTP challenges return the same authentication failure response.

#### Get authenticated user

    GET /api/auth/me

Web clients authenticate using the session cookie.

Mobile clients authenticate using:

    Authorization: Bearer SESSION_TOKEN

Successful response contains the authenticated user's information.

#### Logout

    POST /api/auth/logout

Web clients use their session cookie.

Mobile clients use their Bearer token.

Successful logout revokes the session.

A revoked session cannot authenticate again.

### Session security

Web session cookies use:

- HttpOnly
- SameSite=Lax
- Path=/
- Absolute expiry
- Secure when APP_URL uses HTTPS
- The __Host- cookie prefix when Secure is enabled

Mobile sessions use Bearer tokens.

Only token hashes are stored in the database.

The raw session token is returned to mobile clients only during successful mobile verification.

### Client IP handling

The API uses x-vercel-forwarded-for as its supported client IP header.

Only a single valid IP address is accepted.

The API does not trust x-forwarded-for or x-real-ip.

Production deployment must use the expected Vercel ingress configuration for this IP-based rate limiting to be meaningful.

Requests without a valid supported IP still receive phone-based rate limiting.

### Authentication database tables

Section 3 adds:

- otp_challenges: stores OTP challenge hashes, expiry, attempt count and consumption state.
- sessions: stores session token hashes, client type, expiry and revocation state.

OTP challenge and session records are mutable according to their lifecycle.

The append-only financial ledger rules do not apply to these authentication tables.

### Authentication security principles

- Never store plaintext OTP codes in PostgreSQL.
- Never log OTP codes or session tokens.
- Never log full phone numbers.
- Never expose AUTH_SECRET.
- Never expose DATABASE_URL.
- Use validated environment variables.
- Keep session tokens private.
- Do not use development OTP delivery in production.
- Do not weaken tests to bypass authentication failures.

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
