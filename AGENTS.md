# AGENTS.md — Projet_IA_Hub

## Repository

Monorepo with 3 packages under root:

| Package | Language | Module | Test |
|---------|----------|--------|------|
| `erp-backend/` | JS (CommonJS `require`) | Express + Prisma + Jest (v30) | `npm test` |
| `erp-frontend/` | JS/JSX (ESM `import`) | React + Vite + Tailwind CSS | No test framework configured |
| `mcp-glpi/` | TypeScript | MCP server for GLPI | `npm test` (Jest in scripts, not in devDependencies) |

Root `package.json` has `npm run dev` (concurrently runs both backend and frontend).

## Quick Start

```bash
cp .env.example .env      # then edit
./start.sh                 # interactive menu: 1=Docker+GLPI, 2=Docker, 5=local dev (hot reload)
```

Alternative: `docker compose up -d --build` or `docker compose -f docker-compose.yml -f docker-compose.dev.yml up` for dev mode.

## Backend

### Entrypoint
`erp-backend/src/server.js` (port 4000) → loads `dotenv`, creates HTTP server, mounts Express app, starts Socket.IO, schedules 5 periodic syncs.

### Middleware stack (app.js)
- `helmet` with custom CSP, `cors`, `express.json({ limit: '10mb' })`
- Rate limit: `RATE_LIMIT_MAX` (default 10000)/15min per authenticated user (key `user:<sub>`, all tabs/devices share it), 1500/15min anonymous/IP on `/api`; `/auth/login`, `/auth/login-theme`, `/health` exempt. Login extras: 20/15min per account + 100/15min per IP (successful attempts excluded)
- `express-async-errors` — async routes never need try/catch
- `requestId` middleware — each request gets a unique ID for logging
- Global 404 handler, global error handler (500)

### Key commands (from `erp-backend/`)
| Command | Action |
|---------|--------|
| `npm run dev` | nodemon hot reload |
| `npm test` | Jest (no config file, uses defaults) |
| `npx prisma generate` | Regenerate Prisma client after schema changes |
| `npx prisma migrate dev` | Apply new migration |
| `npx prisma studio` | DB browser |
| `node prisma/seed.js` | Idempotent seed (upserts teams + superadmin + default permission group + IA providers) |

### Linting
No ESLint config file found in backend. CI runs `npx eslint src/ --ext .js 2>/dev/null || echo "ESLint non configuré"`. No Prettier config anywhere.

### Testing
- Jest v30, no config file
- Requires running PostgreSQL (CI uses `pgvector/pgvector:pg16` service)
- Tests use `DATABASE_URL`, `JWT_SECRET`, `NODE_ENV=test` env vars
- 15 test files found under `src/` (routes/, services/, utils/, middleware/)

### Database
- PostgreSQL 16 + pgvector extension
- `DATABASE_URL` in environment (loaded via `dotenv` at server start, NOT from `erp-backend/.env`)
- Prisma singleton: `erp-backend/src/prismaClient.js` — always import from here
- 62 migrations in `prisma/migrations/`, named `YYYYMMDDHHMMSS_description`
- Docker entrypoint (`docker-entrypoint.sh`) handles migration recovery + `prisma migrate deploy` + seed

### Scheduler (custom, no cron)
All syncs defined in `server.js` using `scheduleSync(name, fn, getIntervalSeconds)`:
- GLPI tickets: 20s interval (configurable via UI)
- Email pipeline: 15s interval
- GLPI teams/categories/users: 10min interval
- GLPI locations: 30min interval
- AI models: 24h interval
Every sync is wrapped in `withHealthTracking` — 3 consecutive failures triggers admin alert email with 6h cooldown.

### GLPI Integration
- **Config stored in DB** (`ApiConfig` table, not `.env`). Configured via UI: *Paramètres > Autres intégrations*
- GLPI URL, App Token, User Token — all managed through the interface
- `SystemSettings.activeGlpiInstance` selects the active config (defaults to `'glpi'`)
- `getActiveGlpiConfig()` in `utils/glpiSync.js` has fallback logic
- Circuit breaker: `getBreaker('glpi-api', { maxFailures: 5, resetTimeoutMs: 60000 })`
- GLPI API session: `initSession` → do work → `killSession` (always called in finally block)
- POST /Ticket may return 200 empty body on broken GLPI instances (known issue, no ticket created) — fallback: exponential search + probe by name, then manual "Lier" UI

### Auth & Permissions
- JWT with roles: SUPERADMIN, ADMIN, HOTLINE, TECHNICIAN, REQUESTER
- Access token TTL: `JWT_EXPIRES_IN` (default `15m`), kept in memory on the frontend (never `localStorage`). Renewal via opaque refresh token in the `HttpOnly` cookie `ia_hub_refresh`, stored as SHA-256 hash in `AuthSession` and rotated on every `POST /auth/refresh`.
- Session limits: `AUTH_IDLE_TIMEOUT_MINUTES` (default `480` = 8 h, activity-based via `X-User-Activity`; `0` disables the idle check), absolute cap `AUTH_SESSION_MAX_HOURS` (default `12`), and `AUTH_MAX_SESSIONS` (default `10` active sessions per user; oldest revoked). The idle timeout and absolute cap are also editable at runtime in **Paramètres > Avancé > Sessions** (`SystemSettings.sessionIdleTimeoutMinutes` / `sessionMaxHours`; `null` = env fallback, `0` = disabled). Resolution is UI > env > default via `services/sessionPolicy.js` (60 s cache, applied immediately after PATCH). Expired/revoked sessions and used reset tokens are purged every 6 h (7-day retention). The access token carries `sid` (session), `tv` and `sst`; middleware checks the session in DB on every request.
- Revocation: `User.tokenVersion` is incremented on password change/reset and embedded in every JWT (`tv`); tokens with an older version are rejected. `revokeAllUserSessions()` also disconnects live Socket.IO sessions. Tokens without `sid`/`tv`/`sst` are rejected (one-time re-login after deploy).
- Refresh-token replay: a rotated refresh token replayed after a 20 s grace window revokes the whole session and logs `AUTH_REFRESH_REUSED`.
- Password reset tokens are stored hashed (SHA-256, `PasswordResetToken.tokenHash`), single-use, 1 h TTL.
- Secrets at rest: `ApiConfig.apiKey`/`extra.appToken`, `AiKey.apiKey`, `EmailAccount.clientSecret`/`refreshToken`/`password` are encrypted with AES-256-GCM (`SECRETS_ENCRYPTION_KEY`, `enc:v1:` prefix) by a transparent Prisma middleware in `src/prismaClient.js`. Migration script: `node scripts/encryptSecrets.js status|encrypt`. Losing the key makes stored secrets unrecoverable.
- Secret rotation runbook: `docs/ROTATION_SECRETS.md` + `erp-backend/scripts/rotateSecrets.js`.
- Fine-grained permission groups (18 keys) managed via UI
- Middleware: `authenticate` + `requirePermission('key', ['ADMIN'])`
- Account lockout: persisted in the `LoginAttempt` table (`AUTH_LOCKOUT_THRESHOLD`, default `10` failures / 15 min → 15 min lock). Atomic SQL upsert, fail-open if the DB is down. Purged after 24 h.
- Password policy: `validatePasswordStrength()` in `src/utils/security.js` (`PASSWORD_MIN_LENGTH`, default `12`, plus lowercase/uppercase/digit/special, blocklist and predictable sequences). Enforced on register, reset, change-password and admin user create/update; mirrored client-side in `erp-frontend/src/utils/passwordPolicy.js`.
- Password-reset rate limits (in `app.js`): `/auth/forgot-password` 10/15 min per IP + 3/15 min per email; `/auth/reset-password` 10/15 min per IP.
- CSRF defence-in-depth: `POST /auth/refresh` and `/auth/logout` reject requests whose `Origin` is neither the API host nor a `CORS_ORIGIN`/`FRONTEND_URL`/`BACKEND_URL` host (`requireTrustedOrigin`).
- No JWT in query strings: `GET /knowledge/documents/:id/file` and the voice WebSocket accept only `Authorization: Bearer`. Browser WebSocket auth uses a single-use 60 s ticket (`POST /api/voice-live/ticket` → `VoiceTicket` table) consumed atomically at handshake.
- Default login: `superadmin@prosuma.ci` / `12345678` when `SEED_ADMIN_PASSWORD` is unset (the seeded account is then flagged `mustChangePassword`). Set `SEED_ADMIN_PASSWORD` (12+ chars) on a fresh production database.

### API accounts (machine-to-machine)
- `ApiCredential` stores only the SHA-256 hash of an `iah_…` key (`keyPrefix` for display); the secret is returned once by `POST /api/api-keys` (SUPERADMIN only).
- Credentials are checked per request by `middleware/apiAuth.js` (`X-API-Key` or `Authorization: Bearer iah_…`), scoped via `config/apiScopes.js` + `requireApiScope()`.
- API keys are whitelisted to read-only ticket access: `API_KEY_ALLOWED_PATHS` in `ticket.routes.js` (currently `GET /` and `GET /export`), gated by the `tickets.read` / `tickets.export` scopes; any other ticket route answers 403.
- Rate limit counts per key (`apikey:<hash prefix>`), and `x-api-key` is redacted in the HTTP logs. See `docs/API_EXPORTS.md`.

### Real-time
- Socket.IO initialized in `server.js`, used for instant notifications
- Voice WebSocket on port 4001 (`setupVoiceLive`): authenticated with a single-use ticket (`?ticket=`, 60 s) obtained from `POST /api/voice-live/ticket`, or a `Bearer` header for non-browser clients

### RAG (knowledge base + mail/ticket corpus)
- Two independent first-stage retrievers, each index-backed, fused by **RRF** (`src/utils/hybridFusion.js`): pgvector ANN (`ORDER BY embedding <=> $1`, uses HNSW) and PostgreSQL BM25 (`"searchVector" @@ plainto_tsquery('french', …)`, uses GIN). Never `ORDER BY 0.7*cos + 0.3*ts_rank`: `ts_rank` lives on a 0.01–0.1 scale and a computed ORDER BY disables HNSW.
- Candidate pool: 100 per retriever when a `RERANK` model is active, else `max(4×topK, 30)`. `combined_score` (0..1, normalized per retriever) only feeds `minScore` / `relativeFloor`; ranking comes from `rrf_score`.
- **Contextual Retrieval**: every chunk stores `contextHeader` (document title/category/tags; mail subject/sender/date/file) built in `src/utils/chunkContext.js`. It is prepended to the embedding text and included in the generated `searchVector`; `content` stays raw for generation.
- `searchVector` is a **generated** `tsvector` column (`to_tsvector('french', contextHeader || ' ' || content)`), indexed in GIN and never written by the app — migration `20261213090000_contextual_chunk_headers`. The `'french'` config must match between index and query.
- Search entry points: `services/knowledgeSearch.js` (KnowledgeChunk) and `services/emailRagService.js#searchEmailRag` (EmailRagChunk: mails, ticket messages, attachments). Both keep the same returned fields (`similarity`, `text_rank`, `combined_score`) plus `rrf_score` / `matched_by`.
- FTS-only degraded mode (`searchEmailRag` without an embedding provider): the strict `plainto_tsquery` is an AND of every word, so natural-language questions return nothing; the text retriever is re-run once in OR (`replace(plainto_tsquery(...)::text, ' & ', ' | ')::tsquery`) **only when the strict pass is empty**.
- Evaluation harness: `npm run eval:rag` (`scripts/evalRag.js`) scores hit@k / recall@k / MRR / nDCG@k on an annotated question set, supports `--baseline` comparison (exit 1 on regression) and `--seed` to draft a set from the DB. Pure metrics live in `src/utils/retrievalEval.js` (Jest-covered). See `docs/RAG_EVAL.md`.

### Sorties (planification de tournées)
- `Location.latitude` / `Location.longitude` (migration `20261215120000_route_planning`) : saisies dans la vue **Lieux** (coller ou cliquer sur la carte), consommées par `/api/routes`.
- `RoutePlan` / `RouteStop` : la feuille de route est dénormalisée (titre, lieu, coordonnées) pour rester lisible si un ticket ou un lieu change.
- `POST /api/routes/optimize` ordonne les arrêts via `src/utils/routeOptimizer.js` (Haversine + plus proche voisin + 2-opt, aucun service externe). Les totaux enregistrés sont toujours recalculés serveur.
- Front : page `/sorties` (carte Leaflet + tuiles CARTO/OSM, thème clair/sombre) et `components/LocationPickerMap.jsx` pour le point GPS d'un lieu.
- Démo locale : `npm run seed:demo-trips -- --tickets` (depuis `erp-backend/`) crée 11 lieux d'Abidjan géolocalisés + un ticket par lieu ; `npm run seed:demo-trips -- --clean` supprime ces données.

## Frontend

### Entrypoint
`erp-frontend/src/main.jsx` → React 18 + Vite 6

### Key commands
| Command | Action |
|---------|--------|
| `npm run dev` | Vite dev server |
| `npm run build` | Vite build to `dist/` |
| `npm run lint` | ESLint (no config file found, CI ignores if not configured) |

### Stack
React, React Router, Axios (via `api/` wrapper), SWR for data fetching, Tailwind CSS, Socket.IO client, i18next, Framer Motion, Recharts, Radix UI, Sonner/React Hot Toast.

### Env
`VITE_API_URL=http://localhost:4000/api` in `erp-frontend/.env`

## MCP GLPI
- TypeScript, NodeNext module resolution
- `npm run build` compiles with `tsc` to `dist/`
- CI checks: `npx tsc --noEmit` then `npm run build`
- Config via env vars: `GLPI_URL`, `GLPI_APP_TOKEN`, `GLPI_USER_TOKEN`

## Docker
- `Dockerfile` (root) multi-stage: builds frontend with Vite, then runs backend on node:20-slim
- docker-compose base: postgres + app + glpi-mcp
- Overrides: `.dev.yml` (hot reload), `.production.yml` (minimal), `.dokploy.yml`, `.glpi.yml`
- Network: `ia-hub-network` (bridge)
- Ports: 5433 (PG), 4000 (app), 3333 (MCP)

## CI (`.github/workflows/ci.yml`)
3 parallel jobs on push to `master`/`fofana` and PR to `master`:
1. Backend: `prisma generate` → lint (ignored if not configured) → `npm test` (with postgres service)
2. Frontend: lint (ignored if not configured) → `npm run build`
3. MCP GLPI: `tsc --noEmit` → `npm run build`

## Versionnement et nouveautés (obligatoire)

Chaque modification livrable est associée à une version et à une note visible par les utilisateurs.

- **Source de vérité** : `erp-backend/src/data/releases.json` (`currentVersion` + `releases`, triées de la plus récente à la plus ancienne). `CHANGELOG.md` est **généré** (ne jamais l'éditer à la main).
- **Toute modification** (fonctionnalité, correction, changement de comportement) doit, dans le **même commit** : compléter `releases.json`, incrémenter la version SemVer (`PATCH` correction, `MINOR` fonctionnalité rétrocompatible, `MAJOR` rupture), puis lancer `npm run release:sync`. Le message de commit mentionne la version, ex. `feat(validations): espace de validation (v1.3.0)`.
- **Types de nouveauté** : `feat`, `improve`, `fix`, `security`. Textes en français, orientés bénéfice utilisateur.
- **CI** : `node scripts/release.js check` échoue si `releases.json` est invalide, si un `package.json` diverge ou si `CHANGELOG.md` n'est pas régénéré.
- **Commande rapide** : `npm run release:new -- 1.3.0 "Titre"` puis compléter les `highlights` et `npm run release:sync`.
- **Fenêtre « Quoi de neuf ? »** : `GET /api/releases/current` renvoie `unseen` (uniquement les versions postérieures à `User.lastSeenVersion` ; `null` → dernière version seulement). La fermeture appelle `POST /api/releases/seen` (persisté par utilisateur, jamais régressif, garde `localStorage`). Ne jamais notifier deux fois un utilisateur qui a déjà vu la version. La fenêtre est désactivée tant que `mustChangePassword` est vrai.
- **Page** : `/nouveautes` (historique complet, tous rôles) ; badge de version dans la sidebar + entrée « Nouveautés » du menu utilisateur.
- Détails : `docs/VERSIONING.md`.

## Conventions
- Code: English identifiers, French comments and documentation
- Backend: CommonJS (`require`/`module.exports`)
- Frontend: ESM (`import`/`export`)
- Seed: idempotent (all upserts), never add required migrations to seed
- Never modify existing migration files
- GLPI base URL in API calls: always strip trailing slash (`config.baseUrl.replace(/\/+$/, '')`)
- **Upload paths**: always use `process.cwd()` to resolve upload directories, NEVER `__dirname`. The Docker volume is mounted at `<WORKDIR>/uploads` (= `process.cwd() + '/uploads'`). Using `__dirname` in `src/` files resolves to `<WORKDIR>/src/uploads` which is outside the volume — files are lost on container restart. See `auth.routes.js`, `ticket.routes.js`, `app.js` for examples.
