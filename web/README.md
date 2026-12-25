# CrewDesk Web

Vue 3 + TypeScript + Vite client: chat, ticket board, leave management, admin
panels and the AI assistant.

```bash
npm install
npm run dev      # http://localhost:5173
npm run build    # type-check + production build into dist/
```

Copy `.env.example` to `.env` to point the client at another API.

## Structure

- `src/features/` — one folder per area (`auth`, `chat`, `boards`, `hr`, `admin`, `ai`)
- `src/stores/` — Pinia stores shared between features
- `src/api/` — REST client, token refresh and DTO types mirroring [`api/CONTRACT.md`](../api/CONTRACT.md)
- `src/socket/` — Socket.IO client; `eventBridge.ts` is the only place that subscribes to events
- `src/lib/permissions.ts` — role checks for the UI; the server enforces the same rules

Components come from [`packages/design-system`](../packages/design-system).
