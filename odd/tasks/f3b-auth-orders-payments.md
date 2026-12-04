# F3b — Auth, customers, orders and payments

- Objective: Redis, customer auth (ADRs 0004 and 0009), customers and the favorites link, order number and status projection (ADRs 0002 and 0003), the Culqi provider with spikes S1–S14 as ADR 0009 left them, and the daily payment report to Telegram.
- Branch and delivery: one slice at a time. Each slice branches from the updated `origin/main`, gets one PR, and the owner squash-merges it before the next branch starts. No stacked PRs. Conventional Commits, no AI attribution.
- Test runner: Medusa's Jest setup (`pnpm test:unit`, `pnpm test:integration:modules`, `pnpm test:integration:http`). Engram mirror: project `migeanje-store`, topic `odd/f3b-auth-orders-payments/tasks`. Inputs: Engram #30, #548, #602, #604 (newest wins on conflict).

## Specs

- S0 — Inputs: "Busca en Engram el proyecto "migeanje-store" y lee completas, en este orden: #30, #548 (cierre de F2), #602 (cierre de F3a) y #604 (reglas para F3b). Si una memoria contradice a otra, gana la más nueva. El diseño está en docs/ (ADRs 0001–0009) y las convenciones en CLAUDE.md." "Verifica todo lo de Medusa y Culqi en su documentación oficial, sin depender de tu memoria."
- S1 — "Redis para sesiones y event bus (Redis ya corre en WSL2)."
- S2 — "Auth según ADRs 0004 y 0009, con sus spikes, y el middleware que protege la consulta de pedidos."
- S3 — "Clientes y el link de favoritos (destraba el paso 29 del seed), con el cliente demo verificado."
- S4 — "Pedidos: número MG-YYYY-NNNNNN y la proyección de estados (ADR 0003)."
- S5 — "Proveedor Culqi (pp_culqi_culqi) en la región Perú con las claves de prueba de mi .env, más los spikes S1–S14 según lo que dejó el ADR 0009, y el reporte diario de pagos a Telegram (#pagos)."
- S6 — Way of working: "UNA porción a la vez (rama desde main → PR → yo mergeo con squash → la siguiente rama sale del main actualizado), nada de PRs apilados. Conventional Commits, sin atribución de IA, test-first en todo lo que toca dinero o seguridad. Máximo una ronda de revisión (más una corrección) por porción."
- S7 — Close: "Al cerrar, guarda en Engram un resumen de cierre de F3b con el formato de la #602 y dime su número."

## Tasks

Route legend: inline = parent writes; delegated = one bounded writer (Writer trigger reason recorded).

- [x] T1 — S1. Slice `feat/f3b-redis`: session store in Redis (`projectConfig.redisUrl`, 7-day `sessionOptions.ttl`, `rolling: false`), Redis event bus outside tests, `REDIS_URL` required in production; this document. Route: inline. Risk: item 5 (CI service). Checks (L3): unit 7 tests RED → GREEN; HTTP `session-redis.spec.ts` RED on the old config → GREEN; `pnpm dev` probe; lint, typecheck, unit 218, module 138, HTTP 48.
- [ ] T2 — S2. Slice `feat/f3b-auth` (prepared locally on top of `feat/f3b-redis` while PR #12 is open, as #604 allows; moved onto `main` with `git rebase --onto` after the squash). Shared files owned by the parent: `src/api/middlewares.ts` (aggregator), `medusa-config.ts` after phase 1, `docs/`. Units:
  - [ ] T2a — Throttle core: `ioredis` client, trusted client IP (M8), Redis counters that fail closed. Route: delegated (Writer trigger (a): parallel with T2c and T2d; owner L4).
  - [ ] T2c — Account limits (M9): password 8–128 on register and update, before the reset token is consumed; at most 10 addresses. Route: delegated (as T2a).
  - [ ] T2d — Email verification on (ADR 0004 point 5), Resend notification provider, verification and reset subscribers, spikes D6 / code lifetime / `verified_at`. Route: delegated (as T2a).
  - [ ] T2b — Auth throttles M4/M5/M7 on `/auth/customer/emailpass*`, the verification-request ownership guard, reset clears counters and revokes sessions (needs T2a). Route: delegated, phase 2.
  - [ ] T2f — Order lookup guard: owner check on `GET /store/orders/:id` and the guest-lookup throttle (needs T2a). Route: delegated, phase 2.
- [ ] T3 — S3. Slice customers: customer↔product favorites link, seed step 29, demo customer verified. Route: to be decided.
- [ ] T4 — S4. Slice orders: MG-YYYY-NNNNNN order number and the ADR 0003 status projection. Route: to be decided.
- [ ] T5 — S5. Slice Culqi provider: `pp_culqi_culqi` on region Perú with test keys, guards M11–M14, M16, M19, M23, webhook log-only (M18), spikes S1–S14 per ADR 0009. Route: to be decided.
- [ ] T6 — S5. Slice daily payment report (M20, M21) to the Telegram `#pagos` channel. Route: to be decided.
- [ ] T7 — S7. Engram closing summary in project `migeanje-store`, format of #602; report its number.

## Pending (R14)

Findings that appear after a slice's single review round (plus one correction) land here.

- P1 (T1 verifier, advisory 1) — The `REDIS_URL` guard is production-only, while Medusa gives `staging` the same `Secure` cookie. A staging deploy without `REDIS_URL` would keep in-memory sessions and the local event bus. Owner decision when a staging environment exists; a unit test pins today's behavior.
- P2 (T1 verifier) — Production `medusa db:migrate`, `medusa exec` (the seed) and `medusa start` all need `REDIS_URL`, because they load `medusa-config`. Add one line to the deploy docs when deployment is written (F5).
- P3 (T1 follow-up review, R2-001, suggestion) — `redisInteger`'s `settled` guard duplicates what a Promise already guarantees; calling `resolve`/`reject` directly would be shorter.
- P4 (T1 follow-up review, R3-001, suggestion) — No test covers `redisInteger` rejecting on a connection closed before a full reply (a local TCP server that closes early would prove it). Test-support code only.
- P5 (T1 second review, R3-001, suggestion) — No committed test covers the RESP helper's `AUTH`/`SELECT` pipelining, a refused `AUTH`, or the `rediss:` refusal (checked by hand only, L9). A fake-server unit test would pin them; merge with P4.
- P6 (T1 second review, R3-002, suggestion) — The admin 10-hour TTL is asserted only on the response that creates the session; a later authenticated admin request plus a second TTL read would prove it persists across session saves (`resave: true`).

## Log

- L1 (2026-11-23) — Original request, verbatim:

  > Busca en Engram el proyecto "migeanje-store" y lee completas, en este orden: #30, #548 (cierre de F2), #602 (cierre de F3a) y #604 (reglas para F3b). Si una memoria contradice a otra, gana la más nueva. El diseño está en docs/ (ADRs 0001–0009) y las convenciones en CLAUDE.md.
  >
  > Esta conversación es F3b: auth, clientes, pedidos y pagos. Verifica todo lo de Medusa y Culqi en su documentación oficial, sin depender de tu memoria.
  >
  > Entregables, en este orden:
  > 1. Redis para sesiones y event bus (Redis ya corre en WSL2).
  > 2. Auth según ADRs 0004 y 0009, con sus spikes, y el middleware que protege la consulta de pedidos.
  > 3. Clientes y el link de favoritos (destraba el paso 29 del seed), con el cliente demo verificado.
  > 4. Pedidos: número MG-YYYY-NNNNNN y la proyección de estados (ADR 0003).
  > 5. Proveedor Culqi (pp_culqi_culqi) en la región Perú con las claves de prueba de mi .env, más los spikes S1–S14 según lo que dejó el ADR 0009, y el reporte diario de pagos a Telegram (#pagos).
  >
  > Forma de trabajo: UNA porción a la vez (rama desde main → PR → yo mergeo con squash → la siguiente rama sale del main actualizado), nada de PRs apilados. Conventional Commits, sin atribución de IA, test-first en todo lo que toca dinero o seguridad. Máximo una ronda de revisión (más una corrección) por porción. Al cerrar, guarda en Engram un resumen de cierre de F3b con el formato de la #602 y dime su número.

- L2 (2026-11-23) — T1 design, verified against the installed packages and docs.medusajs.com:
  - `projectConfig.redisUrl` stores sessions in Redis (connect-redis, prefix `sess:`); without it they stay in memory. It does not configure modules that use Redis.
  - `@medusajs/framework` 2.22.7 `express-loader.js` already sets the session cookie `secure: true` and `sameSite: "lax"` in production and staging, `rolling: false` by default, and `maxAge` from `sessionOptions.ttl` (default 10 hours). So T1 sets only `ttl` (7 days) and `rolling: false` explicitly (ADR 0004 point 3).
  - `@medusajs/medusa/event-bus-redis` needs `redisUrl` and throws at load without it; default `attempts: 1` never retries a failed subscriber.
  - `TestEventUtils.waitSubscribersExecution` needs the local event bus, so HTTP tests keep it: the Redis event bus loads only outside `NODE_ENV=test`.
  - Workflow engine and locking stay on their defaults: S1 asks for sessions and the event bus only.
- L3 (2026-11-23) — T1 evidence:
  - `src/config/__tests__/redis.unit.spec.ts`: 7 tests, RED (module missing) then GREEN.
  - `integration-tests/http/session-redis.spec.ts`: register, create the customer, sign in, `POST /auth/session`; the `sess:<id>` key exists in Redis with a TTL within a minute of 7 days, and `DELETE /auth/session` removes it. RED against the previous `medusa-config.ts` (`EXISTS` answered 0), GREEN after. A RESP helper over a plain socket (`integration-tests/support/redis-command.ts`) avoids a Redis client dependency.
  - `REDIS_URL=redis://localhost:6379 pnpm dev`: "Connection to Redis in module 'event-bus-redis' established"; keys `RedisEventBusService:events-queue:*` appear.
  - CI gains a `redis:7` service and `REDIS_URL`. The knex "Connection ended unexpectedly" lines in HTTP runs are pre-existing (same count in `health.spec.ts`).
  - Full run: lint 0, typecheck 0, unit 218, module 138, HTTP 48, all passing.
- L4 (2026-11-30) — Owner correction, verbatim: "continua hermanito otra cosas muy importante veo que tenemos los subagentes de gentle ai pero porfavor en medida de todo lo posible usalos osea noo estana de adorno". From here on: odd-explorer researches each slice, odd-worker writes its units, odd-verify verifies each slice independently before review. The parent keeps git, consent prompts and owner decisions. T1: independent verifier launched on `4523264`; T2 research launched in parallel. The T1 review consent prompt was interrupted before an answer, so review has not started; it is asked again after the verifier, since a fix would change the candidate.
- L5 (2026-11-30) — T1 independent verifier (odd-verify): pass, no blockers. Evidence: `express-loader.js` lines 26–37 and 66–101 confirm L2; connect-redis 5.2.0 derives the key TTL from `cookie.expires`; `session-redis.spec.ts` 1/1; unit 7/7; lint and typecheck 0; `NODE_ENV=production REDIS_URL= pnpm medusa db:migrate` and `pnpm medusa exec` both fail with "REDIS_URL is required in production (ADR 0004, point 4)". Advisories: staging (P1), deploy docs (P2), the RESP helper hangs on a closed connection, and other HTTP suites' sessions stay in Redis for 7 days (harmless). The returned probes (whitespace-only `REDIS_URL` in production; staging pinned) and the helper's close handling go to an odd-worker.
- L6 (2026-11-30) — T1 follow-up (odd-worker): two regression tests (whitespace-only `REDIS_URL` in production throws; staging pinned as not requiring Redis) and `redisInteger` now settles once and rejects on a closed connection. Checks: unit 9/9, `session-redis.spec.ts` 1/1, lint and typecheck 0. Native review of that follow-up diff (owner granted; lenses risk, resilience, readability, reliability): approved, lineage `review-63206f4933801420`, acknowledged (authority burned), two suggestions → P3, P4. The slice's main commit `4523264` still needs its own review decision.
- L7 (2026-11-30) — T2 map (odd-explorer, verified in installed 2.22.7 code unless marked):
  - Verification: `http.authVerificationsPerActor: { customer: [{ entity_type: "email", auth_provider: "emailpass" }] }`. Unverified login answers 200 `{ verification_required, verification, token }` with an actorless token. Nothing sends the email at registration: the storefront calls `POST /auth/verification/request`; event `auth.verification_requested` carries `code`, `expires_at`, `entity_type`; `POST /auth/verification/confirm` takes `{ code }`. Code lifetime 900 s by default (`token.ttl_seconds`). State: `auth_verification.verified_at`. Defect to guard: the request route does not check that `entity_id` belongs to the caller.
  - D6 spike (code reading): `POST /store/customers` accepts the registration token while verification is pending (`allowUnregistered`); sign-in stays blocked. To prove with a test.
  - Reset: event `auth.password_reset` `{ entity_id, actor_type, token }`, 15 minutes, single use; `POST /auth/customer/emailpass/update` with the token. A reset does not revoke sessions; revoking needs our own `SCAN sess:*` match on `auth_context.actor_id`. Password-length checks must run before the token is consumed.
  - Project middlewares with literal `/auth/customer/emailpass*` paths sort as `static`, before core `params` routes; `res.on("finish")` can count 401s.
  - `ioredis` is not resolvable from the root: add it pinned to 5.11.1 (Medusa's version).
  - `trust proxy = 1` makes `req.ip` spoofable by direct callers: key on `x-client-ip` only with a valid storefront secret (`timingSafeEqual`), else on the socket address.
  - Email: no Resend package; a custom notification provider module; `notification-local` in development.
  - Orders: the "middleware that protects the order lookup" is the owner guard on `GET /store/orders/:id` plus the throttle on `POST /store/order-tracking` (10 failures / 15 min per IP and per email, 429, fail closed, 404 on any mismatch).
  - Demo seed writes no `auth_verification` row: request then confirm through the auth module service.
  - Proposed units: A throttle core (Redis client, client IP, counters); B auth middlewares (needs A); C account limits; D email provider and subscribers; E demo seed and docs; F order guards (needs A).
- L8 (2026-11-30) — Native review of the whole slice (`origin/main..0ccd798`, owner granted; lenses risk, resilience, reliability): approved, lineage `review-39d0445118043224`, acknowledged (authority burned). Advisories: R1-001 the 7-day TTL is global, so admin sessions also go from 10 hours to 7 days; R4-001 and R3-002 `attempts: 3` without backoff retries at once; R3-001 the RESP helper ignores the password, database index and TLS of `REDIS_URL`. Owner decision on R1-001, verbatim choice: "Admin 10 h (Recomendado)" — admin (`user` actor) sessions last 10 hours, customer sessions 7 days. The slice's one bounded correction covers R1-001, R4-001/R3-002 and R3-001 (odd-worker).
- L9 (2026-11-30) — T1 review correction (odd-worker): `src/api/session-lifetime.ts` + `src/api/middlewares.ts` set `req.session.cookie.maxAge` on `POST /auth/session` after core's `authenticate`: `customer` keeps 7 days, any other or unknown actor gets 10 hours (fails short). Event bus retries back off exponentially (5 s, 10 s). The RESP helper sends `AUTH` and `SELECT` from `REDIS_URL` and refuses `rediss:`. ADR 0004 point 3 and `docs/dev-setup.md` record the admin lifetime. RED → GREEN: admin TTL `Expected: <= 36000, Received: 604800` → 2/2; backoff 1 failed → 14/14 unit. Checks: lint and typecheck 0; HTTP suite 49/49. The helper's AUTH/SELECT path was checked against a fake RESP server only (no committed test; P4 covers the helper's missing tests).
- L10 (2026-11-30) — Second native review of the correction `0ccd798..b5bc073`, granted by the owner as an explicit exception to S6's one-round rule (the consent prompt named the rule; the owner chose "Review this change"). Lenses: risk, resilience, readability, reliability. Approved, lineage `review-bf2448148392d9f8`, acknowledged (authority burned). Two suggestions → P5, P6. No further correction for T1.
- L11 (2026-12-04) — Second T1 verifier (odd-verify) on `b5bc073`: pass, no blockers. Evidence: diff matches L9; the project middleware runs after core's `authenticate` on `POST /auth/session` (one collection in `router.js`, insertion order per bucket); no other session creator in `@medusajs/medusa/dist`; bullmq 5.13.0 `BackoffOptions` matches; lint 0, typecheck 0, unit 225, module 138, HTTP 49; PR #12 CI pass. The rebuilt range `0ccd798..31dc55c` (already reviewed in two parts) was offered again: owner chose "Skip this time". T1 is done; PR #12 waits for the owner's merge.
- L12 (2026-12-04) — Owner: "lsito ahora continuenmos que el lo que continua?" PR #12 was still open, so T2 starts locally on `feat/f3b-auth` from `feat/f3b-redis` (#604: one open PR while the next is prepared locally). The plan follows the L7 map. Demo-customer verification moves to T3, where S3 asks for it. Phase 1 runs T2a, T2c and T2d in parallel. Phase 2 runs T2b and T2f on top of T2a. Each unit owns one file under `src/api/middleware-routes/`, and the parent wires them in `src/api/middlewares.ts`.
