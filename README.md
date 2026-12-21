# NexusVend Enterprise

NexusVend is a Nigerian utility payments platform.

The platform will support airtime, data, electricity, television subscriptions,
BUC electricity tokens, and WAEC/NECO examination PINs.

The project uses a pnpm monorepo architecture with TypeScript.

## Technology Stack

- Node.js 24
- pnpm 12.28.0
- TypeScript
- Next.js App Router
- React
- Tailwind CSS
- PostgreSQL (planned for a later section)
- Vitest
- ESLint
- Postman
- GitHub Actions

## Repository Structure

- apps/web: Next.js application and API
- packages/config: Shared TypeScript and ESLint configuration
- packages/schemas: Environment validation and shared schemas
- packages/core: Pure business logic
- postman: API testing collection

## Prerequisites

Install:

1. Node.js 24
2. pnpm 12.28.0
3. Git
4. Visual Studio Code
5. Postman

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

Copy the example environment file:

    copy apps\web\.env.example apps\web\.env.local

The local environment file contains:

    NODE_ENV=development
    APP_URL=http://localhost:3000

Never commit .env.local.

## Development

Start the web application:

    pnpm --filter @nexusvend/web dev

Open:

    http://localhost:3000

Health endpoint:

    http://localhost:3000/api/health

Expected response:

    {
      "status": "ok",
      "time": "2026-12-21T00:00:00.000Z"
    }

The time will reflect the actual request time.

## Build

    pnpm build

## Lint

    pnpm lint

## Type Checking

    pnpm typecheck

## Tests

    pnpm test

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

## Continuous Integration

GitHub Actions runs:

1. Dependency installation.
2. ESLint.
3. TypeScript checks.
4. Vitest.
5. Production build.

Node.js is selected using .nvmrc.

## Development Principles

- All monetary values use integer kobo.
- Business logic belongs in packages/core.
- Secrets come exclusively from validated environment variables.
- Money-moving operations must be idempotent.
- Financial ledgers must be append-only.
- Database integrity must be enforced at database level.
- Tests must never be weakened to hide failures.

## Project Scope

This repository is developed incrementally.

Features are implemented only when their development section explicitly requires them.