# CrewDesk

**English** | [Türkçe](README.tr.md)

[![CI](https://github.com/Berat8777/crew-desk/actions/workflows/ci.yml/badge.svg)](https://github.com/Berat8777/crew-desk/actions/workflows/ci.yml)

An internal workspace for a small company: team chat, a ticket board, leave
approvals and an AI assistant that answers questions about the codebase. One
API serves web, desktop and mobile clients. It is not
hardened for production (see [Limitations](#limitations)).

| Chat with threads, mentions and reactions | Ticket board |
|---|---|
| ![Chat with threads, mentions and reactions](docs/screenshots/chat.png) | ![Ticket board](docs/screenshots/board.png) |
| **Team leave calendar** | **Searching the indexed codebase** |
| ![Team leave calendar](docs/screenshots/calendar.png) | ![Searching the indexed codebase](docs/screenshots/ai.png) |

## What it does

- **Chat** — public and private channels, group DMs, threads, reactions, file sharing, search, unread counts, typing and presence.
- **Tickets** — Kanban board with priorities, assignment and comments, updated live.
- **Leave** — two-stage approval (department manager, then HR), balances and a team calendar.
- **Admin** — users, departments and five roles: `admin`, `hr`, `developer`, `sales`, `employee`.
- **AI assistant** — answers questions about an indexed repository and cites file and line. Works in its own page or by mentioning `@ai` in chat.

## Architecture

| Folder | Role | Stack |
|---|---|---|
| [`api/`](api) | REST API, Socket.IO events, business rules | Express 5, Sequelize, PostgreSQL + pgvector, MinIO |
| [`web/`](web) | Main client | Vue 3, Pinia, Vite |
| [`packages/design-system/`](packages/design-system) | Components and design tokens used by `web/` | Vue 3 |
| [`desktop/`](desktop) | Shell around the web build: tray, native notifications | Electron |
| [`mobile/`](mobile) | Chat client with biometric unlock | Expo, React Native |

Some decisions worth a look:

- Refresh tokens are single-use. Presenting a used one revokes the whole session family, and a row lock serializes concurrent refreshes.
- REST and Socket.IO share the same services, so authorization rules live in one place (`api/src/services/authz.service.ts`).
- The assistant combines vector and full-text search with reciprocal rank fusion. Embeddings run locally; answers come from Claude, Gemini or an offline stub when no API key is set.

The API contract is in [`api/CONTRACT.md`](api/CONTRACT.md) and the design notes in [`api/docs/architecture.md`](api/docs/architecture.md) (both in Turkish).

## Setup

You need Node.js 22.12 or newer and Docker.

```bash
git clone https://github.com/Berat8777/crew-desk.git
cd crew-desk
cp api/.env.example api/.env
cp web/.env.example web/.env
```

Replace the `change-me` values in `api/.env`. Docker Compose reads the database
and MinIO credentials from the same file. Then start Postgres and MinIO:

```bash
npm install
npm run services:up
```

Start the API on http://localhost:3000:

```bash
cd api
npm install
npm run db:migrate
npm run db:seed
npm run dev
```

Start the web client on http://localhost:5173 in a second terminal:

```bash
cd web
npm run dev
```

Sign in as `admin@crewdesk.local`, `hr@crewdesk.local`, `dev1@crewdesk.local`,
`dev2@crewdesk.local`, `sales1@crewdesk.local` or `employee1@crewdesk.local`
with the `DEMO_USER_PASSWORD` you set in `api/.env`.

**AI assistant:** run `npm run ai:index` in `api/` once to index the repository.
Set `ANTHROPIC_API_KEY` or `GEMINI_API_KEY` for real answers; without a key the
stub returns the retrieved passages.

**Other clients:** see [`desktop/README.md`](desktop/README.md). For mobile, copy
`mobile/.env.example` to `mobile/.env`, then run `npm install` and `npm start` in
`mobile/`.

**Access from other machines:** set `MINIO_PUBLIC_ENDPOINT` and `CORS_ORIGIN` in
`api/.env`, and the API URLs in the client `.env` files, to the server's LAN
address.

## Tests

```bash
cd api
npm test
```

129 integration tests run against real Postgres and MinIO, in a separate database
that is recreated on every run. They cover authentication, authorization,
channels and messages, files, leave approvals, tickets, sockets and the
security guards. The clients have type checks but no automated tests.

## Limitations

- Presence and rate limits are kept in memory, so only one API process can run.
- There is no production bootstrap: the organization and the first admin come from the demo seed, which refuses to run in production.
- Anyone who can reach the API can register as an `employee`. There is no invitation or email verification.
- Every signed-in user can see all tickets, move them on the board and assign them. Editing is limited to the creator, the assignee and admins.
- An open socket is not closed when its access token expires. Suspending or deleting a user closes it, and the account's status is checked again on every request, connection and message sent.
- Annual leave is checked against the recorded entitlement, but there is no screen to set one yet: without a `leave_balances` row for the year, nothing is enforced.
- Tokens are stored in `localStorage` on the web.
- Mobile covers chat only, and remote push is not wired to the API.
- The desktop installer has not been built or tested.
- `npm audit` still reports issues in dependencies of `minio`, `sequelize-cli` and Expo that have no compatible fix yet.

## License

ISC
