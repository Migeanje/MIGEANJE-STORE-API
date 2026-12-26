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
- S5 — Rewritten on 2026-12-25 (L40). "Proveedor Culqi (pp_culqi_culqi) en la región Perú con las claves de prueba de mi .env, con las guardias que el ADR 0009 dejó como MVP (M10–M14, M16, M18 solo log, M19, M23; M17 solo si falla el spike S1) y los spikes S1–S14 según lo que dejó el ADR 0009. La protección contra cobros dobles no se negocia. Yape queda apagado (yapeEnabled false)."
  - Correction in the same request, which wins over "con las claves de prueba de mi .env": "Todavía no tengo las llaves de prueba de Culqi (no pude crear la cuenta sin una URL publicada; pedí el ambiente de pruebas a soporte). Construye el proveedor contra un cliente HTTP simulado que siga la API oficial, y deja como pendientes los spikes que necesitan el sandbox real."
- S8 — "Reporte diario de pagos a las 09:00 de Lima al canal #pagos de Telegram, directo por el Bot API, sin n8n (M20, M21 y M33)."
- S6 — Way of working: "UNA porción a la vez (rama desde main → PR → yo mergeo con squash → la siguiente rama sale del main actualizado), nada de PRs apilados. Conventional Commits, sin atribución de IA, test-first en todo lo que toca dinero o seguridad. Máximo una ronda de revisión (más una corrección) por porción."
- S7 — Close: "Al cerrar, guarda en Engram un resumen de cierre de F3b completa con el formato de la #602 y dime su número."

## Tasks

Route legend: inline = parent writes; delegated = one bounded writer (Writer trigger reason recorded).

- [x] T1 — S1. Slice `feat/f3b-redis`: session store in Redis (`projectConfig.redisUrl`, 7-day `sessionOptions.ttl`, `rolling: false`), Redis event bus outside tests, `REDIS_URL` required in production; this document. Route: inline. Risk: item 5 (CI service). Checks (L3): unit 7 tests RED → GREEN; HTTP `session-redis.spec.ts` RED on the old config → GREEN; `pnpm dev` probe; lint, typecheck, unit 218, module 138, HTTP 48.
- [x] T2 — S2. Slice `feat/f3b-auth` (prepared locally on top of `feat/f3b-redis` while PR #12 is open, as #604 allows; moved onto `main` with `git rebase --onto` after the squash). Shared files owned by the parent: `src/api/middlewares.ts` (aggregator), `medusa-config.ts` after phase 1, `docs/`. Units:
  - [x] T2a — Throttle core: `ioredis` client, trusted client IP (M8), Redis counters that fail closed. Route: delegated (Writer trigger (a): parallel with T2c and T2d; owner L4). Commit `c919d5b`.
  - [x] T2c — Account limits (M9): password 8–128 on register and update, before the reset token is consumed; at most 10 addresses. Route: delegated (as T2a). Commit `4ae7727`.
  - [x] T2d — Email verification on (ADR 0004 point 5), Resend notification provider, verification and reset subscribers, spikes D6 / code lifetime / `verified_at`. Route: delegated (as T2a). Commit `386a27d`.
  - [x] T2b — Auth throttles M4/M5/M7 on `/auth/customer/emailpass*`, the verification-request ownership guard, reset clears counters and revokes sessions (needs T2a). Route: delegated, phase 2. Commit `a9a096b`.
  - [x] T2e — Demo customer seeded verified (S3 part moved here, L17): `ensureEmailVerified` in the demo layer (request + confirm through the auth module service, idempotent, no email: the event is emitted only by the core-flows workflow), `seed-check` reports it, shared `verifyCustomerEmail` test helper. Route: delegated (seam unit). Commit `3329166`.
  - [x] T2f — Order lookup guard: owner check on `GET /store/orders/:id` and the guest-lookup throttle (needs T2a). Route: delegated, phase 2. Commit `95249c4`.
- [x] T3 — S3. Slice `feat/f3b-favorites` (prepared locally on top of `feat/f3b-auth` while PR #13 is open; #604). Units, from the L28 map:
  - [x] T3a — Spike and link: `src/links/customer-product-favorite.ts` (customer↔product, `isList` both sides, extra column `favorited_at`, no cascade). Probes: sorting by `favorited_at`, link removal on product delete, behavior of a duplicate create. Route: delegated (odd-worker, owner L4); B and C depend on its answers. Commit `93612b3`.
  - [x] T3b — Favorites workflows and routes: `GET/POST /store/customers/me/favorites` and `DELETE /store/customers/me/favorites/:product_id`. Adding twice is a no-op, the 100 limit answers `favorites_limit`, unknown or unpublished products answer `invalid_product`. Route: delegated, after T3a. Commit `a4df850`.
  - [x] T3c — Seed step 29 (two demo favorites, idempotent) and `seed-check`. Route: delegated, after T3a. Commit `50b9d85`.
  - [x] T3d — Review correction: the owner decision in L30, that the 100 limit counts only published favorites, plus a test with an unpublished favorite; a partial seed re-run keeps the newest-first order; the T3 review's naming and documentation fixes (R2-003 to R2-007); and whatever the independent verifier finds. Route: delegated (odd-worker), after the verifier. Commit `b7d6cda`.
- [x] T4 — S4. Slice `feat/f3b-orders` (prepared locally on top of `feat/f3b-favorites` while PR #14 is open; #604). The MG-YYYY-NNNNNN number already exists (`src/lib/order-number.ts`, T2f). Units, from the L33 map:
  - [x] T4a — Pure ADR 0003 projection in `src/lib/order-status.ts`: status, timeline and refunds. A procurement-items seam stays empty until F3c. Route: delegated (odd-worker). Commit `33f755e`.
  - [x] T4b — Loader and tracking: Query fields, core-flows `getLastPaymentStatus` and `getLastFulfillmentStatus`, then T4a. Extends `POST /store/order-tracking` with `status`, `timeline` and `refunds`. Route: delegated, after T4a. Commit `d6ac085`.
  - [x] T4c — New routes: `GET /store/order-confirmations/:order_id` (`mg_order` cookie, first hour) and `GET /store/customers/me/orders` (own orders plus guest orders by verified email). Route: delegated, after T4b's view builder. Commit `c56cf68`.
- [x] T5 — S5. Slice `feat/f3b-culqi`: `pp_culqi_culqi` on region Perú, built against a simulated HTTP client that follows the official API (no test keys yet). Guards M10–M14, M16, M18 (webhook log-only), M19, M23 (`yapeEnabled` false). Spikes S1–S14 per ADR 0009; the ones that need the real sandbox go to Pending. M17 is not needed (S1 holds, L42). Design: L42. Units:
  - [x] T5a — Culqi core in `src/lib/culqi` (no Medusa imports): HTTP client, céntimos converter, answer classifier, decline map, charge and refund lookup; plus the simulated Culqi server for tests. Route: delegated (Writer trigger (a): parallel with T5b). Evidence: L43.
  - [x] T5b — Checkout guards: attempt cap (M13), payment-session binding, `validate` hook (M14). Route: delegated (as T5a). Evidence: L44.
  - [x] T5c — Provider `pp_culqi_culqi` (M10–M12, M16, M18, M19, M23), its config, and region Perú in the seed and `seed-check`. Route: delegated, after T5a. Evidence: L45.
  - [x] T5d — Cart checkout tests against the simulated server, and the runtime spikes marked in L42. Route: delegated, after T5b and T5c. Evidence: L46.
  - [x] T5e — ADR 0005 amendments and the sandbox pending list. Route: inline.
- [ ] T6 — S8. Slice daily payment report: job at 09:00 Lima (M20), refunds that are not `Completa` (M21), sent to the Telegram `#pagos` channel straight through the Bot API, without n8n (M33). Design: L51. Units:
  - [x] T6a — Telegram channel (M33): `admin-alert` notification provider, its config, `sendAdminAlert`, and the immediate alerts of P13 and P37. Route: delegated (Writer trigger (a): parallel with T6b). Evidence: L52.
  - [x] T6b — Daily report (M20, M21): reads Culqi and Medusa, classifies, writes the message, job at 09:00 Lima. Route: delegated (as T6a). Evidence: L53.
  - [x] T6c — A real test message to `#pagos`, with the owner's permission. Route: inline. Evidence: L54.
- [ ] T7 — S7. Engram closing summary in project `migeanje-store`, format of #602; report its number.

## Pending (R14)

Findings that appear after a slice's single review round (plus one correction) land here.

- P1 (T1 verifier, advisory 1) — The `REDIS_URL` guard is production-only, while Medusa gives `staging` the same `Secure` cookie. A staging deploy without `REDIS_URL` would keep in-memory sessions and the local event bus. Owner decision when a staging environment exists; a unit test pins today's behavior.
- P2 (T1 verifier) — Production `medusa db:migrate`, `medusa exec` (the seed) and `medusa start` all need `REDIS_URL`, because they load `medusa-config`. Add one line to the deploy docs when deployment is written (F5).
- P3 (T1 follow-up review, R2-001, suggestion) — `redisInteger`'s `settled` guard duplicates what a Promise already guarantees; calling `resolve`/`reject` directly would be shorter.
- P4 (T1 follow-up review, R3-001, suggestion) — No test covers `redisInteger` rejecting on a connection closed before a full reply (a local TCP server that closes early would prove it). Test-support code only.
- P5 (T1 second review, R3-001, suggestion) — No committed test covers the RESP helper's `AUTH`/`SELECT` pipelining, a refused `AUTH`, or the `rediss:` refusal (checked by hand only, L9). A fake-server unit test would pin them; merge with P4.
- P7 (T2b) — If clearing the counters or revoking the sessions fails after a completed reset, the route logs the error and still answers success, because the password already changed and the token is spent. An attacker's session could therefore survive a Redis outage at that exact moment. Stricter option: answer 500. To be decided.
- P8 (T2b) — With Redis down, or no `REDIS_URL` in development, sign-in, registration and reset are refused or answered generically (fail closed). Development therefore needs Redis running, as `docs/dev-setup.md` already says.
- P9 (T2d) — Storefront page paths for the email links are proposals, because the contract map names none: `/cuenta/verificar?code=…` and `/cuenta/restablecer?token=…&email=…` (`src/emails/links.ts`). Confirm with the storefront (F4).
- P10 (T2d) — The Resend provider is proven only against a mocked HTTP call. A real send needs `RESEND_API_KEY`, `RESEND_FROM` and a verified sending domain (F5).
- P11 (T2 verifier, A1) — Admin sign-in (`/auth/user/emailpass`) is not throttled; ADR 0004 point 8 and M4 cover customers only. Decide whether admins get the same limits.
- P12 (T2 verifier, A3) — IPv6 clients are keyed per full address, so a /64 can rotate addresses past the per-IP counters. Keying IPv6 by /64 is the usual fix.
- ~~P13~~ (done in L52) (T2 verifier, A4) — The "credential without a valid forwarded IP" alert only logs until the Telegram channel exists (T6).
- P14 (G1 review, R4-001) — The shared Redis client swallows connection errors without logging them, so a fail-closed outage leaves no cause in the logs.
- P15 (G1 review, R3-001) — The `client-ip` "secret missing" test never exercises the missing-secret path, because the helper's default argument swallows `undefined`.
- P16 (G1 review, R3-002) — IPv6 normalization only lowercases and strips the zone, so different spellings of one address produce different keys. Merge with P12.
- P17 (G3 review, R1-001/R4-002/R2-001) — `auth-verification.spec.ts` runs `flushdb` on an inherited `REDIS_URL` and uses database 7 only as a fallback. A developer who exports `REDIS_URL` would lose that database's data.
- P18 (G3 review, R4-001/R3-001) — Email retries depend on the Redis event bus (`attempts: 3` with backoff, T1). In development, the local event bus has no retries.
- P19 (G3 review, suggestions R2-002–R2-004, R3-002) — The unused `storefrontUrl` field; the indirect URL parse error; the duplicated secret digest in both subscribers; the unknown-address reset test does not wait for the subscribers.
- P20 (G6 review, R3-001) — A released slot keeps the window anchored at the first reservation, so a success can start a window that failures then use only briefly. This is a fixed-window property: about 2× the limit across a boundary.
- P21 (G6 review, R3-002) — The burst test sets only an upper bound on calls to `authenticate`; it should also require exactly 10.
- P22 (bypass fix review, R2-001/R3-003) — The shared refusal assertion in `route-bypass.spec.ts` accepts either guard message. Pick the expected message by path prefix.
- P23 (bypass fix review, R3-001) — The update-path probe does not show that a valid reset token survives the refusal and still works on the canonical path.
- P24 (bypass fix review, R3-002/R2-002) — The `/store` probes assert only "not 200 and no data". Make them assert who answered, and say in `route-guards.ts` why `/store` keeps the narrower rule (product handles use reserved escapes).
- P25 (T3a) — Deleting a customer through `deleteCustomersWorkflow` leaves their favorite links behind (no cascade). This is harmless for the routes, which key on the signed-in customer. Decide whether a cleanup subscriber is wanted.
- P26 (T3 review, R1-001) — The 100 limit is count-then-create with no lock. Concurrent adds near the limit can overshoot by more than one row, in proportion to the concurrency (C6 accepted only a 101 race). The list reads at most 200 rows. Bound it with a Redis reserve, as the auth throttles do, if it ever matters. T3 verifier evidence: 45 concurrent adds starting from 95 links ended at 140, so the overshoot is bounded only by the customer's own concurrency.
- P27 (T3d review, R2-002/R3-001) — `readFavoriteRows` pages with an offset ordered only by `favorited_at`. Rows with an identical timestamp can repeat or be skipped across pages, so the count and the list could disagree. One-line fix: add `id` as a tiebreaker in the order.
- P28 (T3 verifier, A2) — `DELETE /store/customers/me/favorites/%00` answers 500. It leaks nothing. The `/store` route guard could refuse control characters with 400.
- P29 (T3 verifier A3, T3d review R1-001/R3-002) — Every add and list reads all of a customer's links, hidden ones included, so the cost grows with hidden links (73 ms to add with 300). Unlikely to matter at the expected scale.
- P30 (T3d review, R2-001/R2-003/R2-004) — Naming: separate `PAGE_SIZE` from `MAX_FAVORITES`; `listFavorites` is a pass-through; give the seed's one-minute spacing a constant and document the midpoint fallback.
- P31 (T4 verifier, A1) — After a partial refund, the order's `totals.total` falls (100 → 70) and a refund line is shown as well. Decide in F4 which total the storefront displays.
- P32 (T4 verifier, A2/A4) — `GET /store/order-confirmations/:order_id` has no throttle. It is safe given the 80-bit ULID ids. The account list's `offset` is unbounded (a huge value answers 200 with no error).
- ~~P33~~ (done in L38) — Add the verifier's probes as regression tests in `order-status.spec.ts`: cancel after a partial refund (refunds `[30, 70]`, `cancelado`), and a canceled fulfillment (`preparando` → `pagado` → `cancelado`).
- P34 (T4 review, R2-002) — `buildOrderView` casts a partial object to `OrderDetailDTO` to call the core-flows status helpers. A Medusa upgrade that reads a new field would fail silently. Tie the cast to `ORDER_VIEW_FIELDS`, or test the helpers on a full order.
- P35 (T4 correction review, R2-001/R3-001/R2-002) — In `order-views.unit.spec.ts` (~171–185), `expect(calls).toHaveLength(calls.length ? 1 : 0)` is tautological; assert exactly one light read per case. The two casts in `confirmation-lookup.ts` are not tied to `CREDENTIAL_FIELDS`.
- P36 (T5 map) — The cart-completion lock is in memory, per process. Two API processes (a rolling deploy, or horizontal scaling) would share no lock. Before running more than one process, add the Redis locking module. Owner decision in F5, because completions would then stop when Redis is down.
- ~~P37~~ (done in L52) (T5b) — With Redis down, the attempt cap logs an error on every completion, but nothing alerts the owner after 5 minutes (ADR 0005 decision 4). Wire it to the Telegram channel in T6, with P13.
- P38 (T5c) — Double-charge paths that code alone cannot close; all need the sandbox or an owner decision before live keys: (a) a retry before Culqi lists the first charge, when the process died or the session was replaced, so no `unknown` state exists (S5); (b) two API processes (P36); (c) a customer who starts a new cart after an `unknown` outcome, because it has another payment collection (the daily report lists the first charge as `orphan`); (d) Culqi omitting `metadata` in both the list and the detail; (e) clock skew above 5 minutes.
- P39 (T5c, T5 verifier) — Overlapping refunds of one charge wait their turn (L48), but only within one process. With two API processes, or a `medusa exec` script that refunds, they could again leave Medusa showing a refund Culqi never made. Merge with P36. Also: canceling an order while one of its refunds runs returns all the money but may answer 400 "already has an existing active order change"; canceling again works.
- P40 (T5c) — A cart whose collection has more than 500 newer Culqi charges cannot be charged (page limit), and a first charge for another amount keeps that cart `unknown` until it is refunded.
- P41 (T5, sandbox) — S5, S6, S8, S9, S12, S14 and the rest of S3 need Culqi test keys. The ordered checklist is in ADR 0005, "Amendments from F3b". No live keys before its first item passes.
- P42 (T5d, F4) — The storefront must read the payment session after a 400 from `complete`, and send `client_data` again after an `error`. `GET /store/carts/:id` still returns `data.client` with the spent token and the email.
- P43 (T5d) — A process that dies between the charge and the payment record leaves an order without payment and a charged customer. Completing again answers 400 (D-g). The owner settles it by hand from the daily report (T6 must list it).
- P44 (T5 verifier) — When a completion fails after the charge and its refund cannot be confirmed, the cart stays blocked with "The payment of this cart is under review". The owner checks the charge in the CulqiPanel; the daily report must list it (T6, with P43).
- P45 (T5 verifier, advisories) — A session replaced while its charge is in flight answers 404, and the customer sees two charges, one of them refunded. `/store/carts/<id>%00/complete` answers 500 (merge with P28). On a replaced session, a failed lookup says `try_again` although an earlier attempt may have charged.
- P46 (T5 verifier) — One HTTP run failed in `auth-throttle.spec.ts` because the test database was still in use ("está siendo utilizada por otros usuarios"); alone it passed 15/15. Test-runner flake; watch it in CI.
- P47 (T5 verifier) — A refund and an order cancel sent at the same instant can end with the order canceled and only the partial refund returned (10.00 of 129.90). Medusa's own check refuses the cancel's refund ("You cannot refund more than what is captured on the payment") and cancels anyway; it happens without our code. From 30 ms apart, everything is returned. The daily report could list canceled orders whose charge is not fully refunded (T6).
- P48 (T5 guards review, R4-002/R3-001) — A cart total with a fraction of a céntimo (for example a 15% promotion on 118.10 gives 100.385) cannot be paid: ADR 0001 is strict and the check refuses it. No promotion exists today. Decide the rounding before the first percentage promotion.
- P49 (T5 core review, R4-001/R4-002) — The charge lookup reads the whole store's recent charges: more than 500 of them (card testing), or a Culqi list without `metadata`, would stop checkout. It fails closed. Re-check with the sandbox (P41) and real volume; related to P40.
- P50 (T5 core review, R4-003) — An answer that is not JSON loses its HTTP status, so the log cannot tell a firewall page from a garbled answer.
- P51 (T5 provider review, R3-001) — A cancel whose refund is `Pendiente` and is later rejected still covers the refund that follows it. The daily report lists refunds that are not `Completa` (T6).
- P52 (T5 checkout review, R3-001/R3-002/R2-002/R2-003) — Test quality in `culqi-checkout.spec.ts`: the concurrent-completion test catches a missing cart lock only in about half the runs; two waits have no deadline; an unexplained 12; the refund sum is written twice.
- P53 (T6b) — Known limits of the daily report: an orphan or duplicate charge leaves the list after 48 hours; a server that is down at 09:00 Lima sends no report and does not catch up; a refund recorded only in Medusa, on an order that is not canceled, is not detected; two server instances with the in-memory workflow engine would each send a report (with P36).
- P54 (T6 verifier, A3/A4) — When Telegram fails at 09:00, the report is only logged and not retried. A refund that is not `Completa` leaves the report after 30 days, although M21 says every one.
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
- L13 (2026-12-04) — T2a done (odd-worker, uncommitted until the slice's seam check). `ioredis` 5.11.1 is a direct dependency, added through `pnpm add`. New: `src/lib/redis-client.ts` (lazy, 1 s connect and command timeouts, injectable), `src/lib/client-ip.ts`, `src/lib/throttle.ts` (one Lua `INCR`+`EXPIRE` per rule; keys `throttle:<name>:<sha256>`; any Redis failure → `ThrottleUnavailableError`). RED (modules missing) → GREEN: unit 31, Redis integration 8. Limitation: `warnOncePerHour` only logs, per process; the Telegram channel arrives in T6. Parent spot check: T2a invented the header `x-client-ip`, but owner decision D9 (contract map C5) names `X-Forwarded-For`, trusted only with the storefront credential. T2b aligns `client-ip.ts` to the leftmost `X-Forwarded-For` IP. The secret header `x-storefront-secret` and env `STOREFRONT_SERVER_SECRET` are proposals, because C5 names none. Phase 2 (T2b, T2f) launched while T2c and T2d run.
- L14 (2026-12-04) — T2c done (odd-worker). `src/api/middleware-routes/account-limits.ts`: password 8–128 code points (matches the storefront's `password-policy.ts`) on register and update; at most 10 addresses (Query count). Errors are `MedusaError` `INVALID_DATA` (400) with English text, since the contract map defines no codes. Ordering, from `routes-sorter.js`: the static `/auth/customer/emailpass/{register,update}` sorts before core's params routes, so a short password never burns the reset token (proven: rejected, then the same token works once). Core's `/store/customers/me*` authenticate sorts before the static `me/addresses` (unauthenticated → 401). RED → GREEN: unit 14/14 failing → passing; HTTP 5/9 failing with the routes disabled → 9/9. Its verification-required branch is not yet exercised; re-run after T2d.
- L15 (2026-12-04) — T2f done (odd-worker).
  - **Owner guard on `GET /store/orders/:id`:** `authenticate("customer", ["session","bearer"])` plus an owner check. Another customer's order, a guest order and an unknown id all answer the same 404. Anonymous callers get 401.
  - **Order number:** `src/lib/order-number.ts` has `formatOrderNumber`, `parseOrderNumber` and `limaYearOf`. A `display_id` above 999999 throws, as ADR 0002 says ("No action is needed now", so no alert).
  - **Guest tracking:** `POST /store/order-tracking` runs `trackOrderWorkflow`, where Query finds the order by `display_id`; the route then checks the Lima year and the email. Every mismatch answers one identical 404.
  - **Tracking throttle:** 10 failures per 15 minutes, counted per IP and per email; only 404s count. Once a counter reaches the limit, even a correct lookup is refused. The route records the failure before answering, which avoids a race with `res.finish`. When Redis is down it answers 429 (fails closed).
  - **429 body:** `{ code: "throttled", type: "too_many_requests", message }`. This shape is the writer's choice; the contract map gives only "F1 throttle copy".
  - **200 body:** no email, no addresses and no `customer_id`.
  - **Left for T4:** the ADR 0003 `status` and `timeline`, refunds, the delivery estimate and the comprobante, built by extending `toTrackedOrder`.
  - **RED → GREEN:** unit: missing modules → 51/51. HTTP: 3 owner-guard tests fail with the routes emptied → 12/12. The tracking tests were written after the code, so they have no HTTP RED.
  - **Risk:** item 2.
- L16 (2026-12-04) — T2b done (odd-worker).
  - **Client IP (D9):** `client-ip.ts` now trusts the leftmost `X-Forwarded-For` entry only when the request carries `x-storefront-secret`; `x-client-ip` was removed.
  - **Throttles, all through `src/lib/throttle.ts`:**
    - sign-in: IP+email 10, email 20, IP 50 per 15 minutes. Only 401s count. Over the limit, and with Redis down, it answers the same 401 body as a wrong password.
    - reset request: 3 per hour per email, 30 per hour per IP. Over the limit, and with Redis down, it answers 201 and sends no email.
    - registration and verification request: 10 per 15 minutes per IP. Over the limit it answers 429 `too_many_requests`.
  - **Verification-request guard:** the `entity_id` must be the caller's own emailpass email, otherwise 403.
  - **Reset completion:** a successful `/update` clears that email's counters, using a per-IP index set for the IP+email keys. `revokeCustomerSessions` then runs `SCAN` over `sess:*`, matches `auth_context.actor_id` and deletes the matches. Proven: the old cookie answers 401 after the reset.
  - **RED → GREEN:** client-ip 6/16 failing → 16/16; session-revocation missing → 5/5; auth-throttle unit 31/31; HTTP 14/14; lint 0; typecheck 0.
  - **Risk:** item 2.
  - **Parent seam fix:** the registration cap made the HTTP suite order-dependent, because every spec registers from 127.0.0.1. `integration-tests/support/reset-throttles.ts`, wired through `setupFilesAfterEnv` in `jest.config.js` for `integration:http`, deletes only `throttle:*` keys before each test.
  - **Open:** T2d's spike asserts that a session survives a reset (before T2b); it must now expect 401.
- L17 (2026-12-04) — T2d done (odd-worker), but partial at the seam.
  - **Verification on:** `medusa-config.ts` turns on `authVerificationsPerActor` for customers.
  - **Notification config:** `src/config/notification.ts` uses the Resend provider when `RESEND_API_KEY` and `RESEND_FROM` are both set, and `notification-local` otherwise. Production refuses to boot without them or without an https `STOREFRONT_URL`. Setting only one of the two Resend variables also refuses.
  - **Resend provider:** `src/modules/resend-notification` sends with `fetch`, a 10 s timeout and the `Idempotency-Key` header, and throws on any non-2xx answer.
  - **Subscribers and copy:** subscribers for `auth.verification_requested` (email only) and `auth.password_reset` (customers only). The templates in `src/emails/` are in Spanish with "tú".
  - **Spikes, all asserted in `auth-verification.spec.ts`:**
    - D6: `POST /store/customers` with the registration token creates the customer while verification is pending. Sign-in still answers `verification_required`. A session opened with the actorless token gets 401 on `/store/customers/me`.
    - Flow: request (201) → email with the code → confirm (200) → `verified_at` is set → sign-in works. Reusing the code fails.
    - Code lifetime: 900 s. Shown by moving the clock: 901 s gives "Verification code has expired", 895 s is accepted.
    - Reset: the token lasts 15 minutes and is single-use. Medusa alone does not revoke sessions; the T2b middleware does.
  - **RED → GREEN:** unit, missing modules → 31/31. HTTP, with verification turned off, 2/6 failed → 6/6.
  - **Seam break:** the demo customer can no longer sign in, because the seed writes no verified row, so `seed-demo.spec.ts` fails, and `session-redis.spec.ts` probably too. The full HTTP run was killed for low memory while four writers were running. Because this slice causes the break, the demo-verified part of S3 moves into T2 (seam unit, odd-worker).
- L18 (2026-12-04) — Seam unit T2e (odd-worker): the demo customer is now seeded with a verified email. RED: the verification-row test failed (`Expected length: 1, Received length: 0`), and with the call disabled, sign-in answered `verification_required: true`. GREEN: seed-demo 11/11, session-redis 2/2, auth-verification 6/6, seed-all 6/6, unit src/scripts 73, lint 0, typecheck 0. The seed-demo spec now sets `REDIS_URL` (P8). Work-unit commits on `feat/f3b-auth`: `c919d5b` T2a, `4ae7727` T2c, `386a27d` T2d, `a9a096b` T2b, `95249c4` T2f, `3329166` T2e (`31dc55c..3329166`: 49 files, about 5.8k lines, most of them tests). Independent verifier (odd-verify) launched over the whole slice: risk item 2 (security).
- L19 (2026-12-04) — Independent verifier (odd-verify) on `31dc55c..3329166`.
  - **Checks:** lint 0; typecheck 0; unit 390; module 138; HTTP 13 suites, 100 tests. The HTTP run includes `account-limits.spec.ts` with verification on, which closes the re-run asked for in L14.
  - **Mechanisms:** every S2 mechanism passes, M6 is correctly absent, and the S3 demo-verified part passes.
  - **Security reading:** no email-existence leak; `X-Forwarded-For` is ignored without the secret (D9); the verification guard holds (256-bit codes); session revocation scans `<redisPrefix>sess:*`, skips bad JSON and touches only the customer's sessions; the Resend key is never logged.
  - **Blocker B1:** concurrent requests can overrun the sign-in and tracking throttles, because the counter is checked and then counted later. This goes to the slice's one bounded correction (odd-worker): reserve atomically, refund on success, and the verifier's 40-request burst probe as a test.
  - **Advisories:** A2 (no production guard for `STOREFRONT_SERVER_SECRET`) goes into the same correction; A1, A3 and A4 → P11–P13; A5 (100 favorites) → T3.
  - **L16 open item closed:** the T2e seam unit reworded the `auth-verification.spec.ts` spike. It now proves only that Medusa's own password update does not revoke sessions. `auth-throttle.spec.ts` proves that the route revokes them: the old cookie gets 401.
  - **Native review of these notes** (owner granted): approved, lineage `review-0f5280af3ae280f5`, acknowledged. Its findings (T3 still listing the demo customer, this open item, the account-limits re-run) are fixed in this entry and in T3's line.
- L20 (2026-12-04) — B1 correction (odd-worker).
  - **Atomic counters:** `src/lib/throttle.ts` gains `reserve(rules)` and `release(rules)`. One Lua script increments every rule's counter only when none is already at its limit, so a refused request takes no slot.
  - **Sign-in:** reserves before Medusa and releases unless the answer is 401.
  - **Guest tracking:** reserves before the lookup and releases unless the answer is 404.
  - **Unchanged:** reset requests and registration already did an atomic `INCR` and then compared, so they were race-free.
  - **A2:** `src/config/storefront.ts` refuses to boot in production unless `STOREFRONT_SERVER_SECRET` is at least 32 characters.
  - **RED → GREEN:** the sign-in burst of 40 concurrent wrong passwords: 40 reached Medusa → at most 10, the counter ends at exactly 10, and the next correct password is refused. Tracking burst of 30: 30 reached the lookup → at most 10. `throttle-core.spec.ts` shows that 100 concurrent reserves admit exactly 10.
  - **Checks:** unit `src/lib src/api src/config` 174; HTTP throttle-core 16, auth-throttle 15, order-guards 13, account-limits 9; lint 0; typecheck 0.
  - **Known edges, written in the code:** a release that arrives after its window expired takes one hit off the next window; a request the client aborts keeps its slot, which errs on the strict side.
  - **Docs:** `docs/dev-setup.md` documents the new env vars.
- L21 (2026-12-04) — Bounded recheck (odd-verify) on `67f5ad2`: B1 closed (sign-in and tracking reserve before core or the lookup; reserve/release Lua is all-or-nothing and keeps TTLs; auth-throttle 15, order-guards 13, throttle-core 16), A2 closed (`NODE_ENV=production pnpm medusa db:migrate` with valid dummy env refuses an empty or short secret with "STOREFRONT_SERVER_SECRET must be set to at least 32 characters in production", and passes config with 32 characters). Gates: lint 0, typecheck 0, unit 412, HTTP 110. The "FAIL Apple variants … APL-MFHP4" line in the HTTP log is the intended negative case of `seed-all.spec.ts` (F3a), not a failure. Native review of the whole range `0ccd798..5cdc98c` (owner granted) stopped at preflight with `lens_context_budget_exceeded` (6,687 lines; no authority created). Review split into six groups of at most about 1,800 lines (G1 `31dc55c..c919d5b`, G2 `..4ae7727`, G3 `..386a27d`, G4 `..a9a096b`, G5 `..95249c4`, G6 `..5cdc98c`), each reviewed in a detached worktree under `MIGEANJE-STORE-API-worktrees/` so the main checkout never moves; the owner granted all six.
- L22 (2026-12-04) — Native review of T2, one group at a time (owner granted all six).
  - **Scope:** the commits `0ccd798..31dc55c` belong to T1 and were already reviewed there (L8, L10). That answers the suggestion from the L21 notes review.
  - **G1** (`review-bf090010b526f665`), **G3**, **G6** and the L21 notes (`review-3614805e1d2a6f16`): approved and acknowledged. Their advisories are P14–P21.
  - **G2, G4, G5:** each asked for one bounded correction.
    - G4 and G5 found the B1 race again. It is already fixed in `67f5ad2`, which sits inside the approved G6.
    - G2 found a new CRITICAL issue: a percent-encoded path segment (for example `/auth/%63ustomer/emailpass/register`) reaches core's `:actor_type/:auth_provider` routes while skipping our literal matchers. That bypasses the password limit, and probably every throttle on those routes.
  - **Owner decision, verbatim choice:** "Sí, liberar las 3 (Recomendado)". The G2, G4 and G5 lineages were released with `gentle-ai review abandon` (reason `operator_disposition`, maintainer authorization recorded; `review-4eab4d76516eaf63`, `review-dc75e9e5eb24430c`, `review-226f0f13fce312c6`). Releasing does not approve them.
  - **Open:** the encoding bypass is being fixed on the branch by an odd-worker, test-first with probes, and that fix gets its own review.
- L23 (2026-12-04) — Fix for the G2 CRITICAL finding (odd-worker), commit `68ba487`.
  - **Probes (RED, `integration-tests/http/route-bypass.spec.ts`):** these encoded spellings reached core without our checks:
    - register (`/auth/%63ustomer/emailpass/register` and `/auth/customer/%65mailpass/register`, 5-character password accepted);
    - sign-in (a token was issued with the throttle skipped);
    - reset request (throttle skipped);
    - update (`validateToken` ran before the length check).
  - **Not bypassable:** encoded literal segments (404), an upper-case actor (core refuses it), the verification request, addresses, `/store/orders/:id` (our matcher is parameterised too) and order tracking.
  - **Fix:** `src/api/middleware-routes/route-guards.ts` is a global (method-less) middleware, so it sorts first. It answers 400 `invalid_data` for any `/auth` or `/store` path that percent-encodes an unreserved character. Reserved escapes and query strings stay allowed. Params matchers were rejected: they would sort after core's `validateToken` and burn the reset token.
  - **RED → GREEN:** route-bypass 19 failed of 23 → 22/22. The guard's unit tests (19) were written after the code. Also green: unit `src/api` 93; auth-throttle 15; account-limits 9; session-redis 2; order-guards 13; auth-verification 6; lint 0; typecheck 0.
  - **Risk:** item 2.
- L24 (2026-12-04) — Independent verifier on `68ba487`.
  - **Gates:** lint 0; typecheck 0; unit 431; HTTP 132 across 14 suites.
  - **Blocker, still open:** the bypass is not closed. Core's `:actor_type` accepts any decoded string, so these spellings still created accounts with a 5-character password: `/auth/%2563ustomer/…` (double encoding), `/auth/customer;x=y/…`, `/auth/customer%00/…`, `/auth/custom%C3%A9r/…` and `/auth/%D1%81ustomer/…` (a Cyrillic lookalike). `/auth/customer;x=y/emailpass/update` still reached core's `validateToken`.
  - **Not bypassable:** single-encoded unreserved characters, `//`, `/./`, `/../`, mixed case (Express matches literals case-insensitively, so our middlewares ran) and trailing slashes.
  - **Advisories:** overlong UTF-8 under `/auth` gives a 500 "Failed to decode param" (pre-existing); on `/store`, core's publishable-key check runs before the guard.
  - **Next:** the blocker still fails at recheck, so the correction bounds allow a second and last correction (odd-worker). It is a strict allow-list: under `/auth`, the raw path may contain only `[A-Za-z0-9/_-]`. The verifier's probes become regression tests.
- L25 (2026-12-04) — Second and last correction (odd-worker), commit `3527548`.
  - **Fix:** under `/auth`, the raw path may contain only `[A-Za-z0-9/_-]`; anything else answers 400 `invalid_data`. Every core `/auth` route fits, checked by filename in `@medusajs/medusa/dist/api/auth/**`. The `/store` rule is unchanged: its probes (`;x=y`, `%00`, double encoding) never reached a handler while skipping ours.
  - **Probes:** every verifier variant now answers 400. The canonical sign-in with the 5-character password then answers 401, because no account was created. The update path no longer reaches `validateToken`. Overlong UTF-8 now answers 400 instead of 500.
  - **RED → GREEN:** route-bypass 12 failed of 44 → 43/43 (one redundant probe removed).
  - **Other checks:** unit `src/api` 112; auth-throttle 15; account-limits 9; auth-verification 6; session-redis 2; order-guards 13; lint 0; typecheck 0.
  - **Native review** of the uncommitted correction (owner granted): approved, lineage `review-d043a36d22492171`, acknowledged. Warnings and suggestions → P22–P24.
  - **Earlier review attempts:** the attempt on the L22/L24 notes was refused twice (`invalid_request` for an undeclared untracked file, then `stale_target_identity`), because the worker was writing in the same checkout. No authority was created. The rerun of the whole range `0ccd798..HEAD` (owner granted) stopped at `lens_context_budget_exceeded` (7,129 lines).
- L26 (2026-12-04) — Final bounded recheck (odd-verify) on the allow-list correction: blocker closed. Every earlier spelling and these new ones answer 400 from the guard or 404 from Express, and none reaches core: absolute-form request targets, backslashes, `..`/`.` segments, `%20`/`%2e`/`;` suffixes, and `X-Original-URL`/`X-Rewrite-URL`/`X-Forwarded-*` headers (no effect). Canonical paths, fragments and query strings still reach our checks. Gates: lint 0, typecheck 0, unit 450, HTTP 14 suites / 153. No regression; odd `/auth` spellings now get 400 instead of 404/401/500.
- L27 (2026-12-04) — The owner squash-merged PR #12 (`a90eb5a`). Its tree equals the T1 tip `31dc55c`, so the 13 T2 commits were reparented onto `origin/main` with `git commit-tree` and the same trees. The tip tree is identical, and the working tree was never touched while the verifier ran. The review worktrees were removed. Native review of the full T2 range (`a90eb5a..HEAD`, 7,148 lines; also tried at 6,687 and 7,129) always stops at `lens_context_budget_exceeded`. The slice was reviewed in parts instead: G1–G6 plus the two bypass corrections. T2 is done; the PR is next.
- L28 (2026-12-04) — T2 PR #13 opened (CI pending). T3 map (odd-explorer):
  - **Link:** defined with `defineLink` and `database.extraColumns.favorited_at` (`created_at` would collide with the link table's own column).
  - **Duplicates:** `link.create` on an existing pair updates the extra columns, so the workflow must check before creating.
  - **Steps:** `createRemoteLinkStep` and `dismissRemoteLinkStep` exist in core-flows 2.22.7.
  - **Product deletion:** `deleteProductsWorkflow` runs `removeRemoteLinkStep` for the product module. Unverified for this link.
  - **Sorting:** whether Query can sort by an extra column is unverified (spike); the fallback is to sort the at most 100 rows in the workflow.
  - **Contract map:** routes on lines 232–233, error codes on lines 46–47 (`favorites_limit` NOT_ALLOWED; `invalid_product` 404).
  - **Seed:** step 29 adds `anker-prime-charger-100w-3-puertos` (newest) and `soundcore-liberty-5`, one minute apart. The `blocked` text in `demo.ts`, the skipped check in `check.ts` and the seed-demo and seed-all specs change with it.
  - **Branch:** `feat/f3b-favorites` from `feat/f3b-auth`.
- L29 (2026-12-04) — The owner squash-merged PR #13 (`8e456cd`, tree equal to the T2 tip). `feat/f3b-favorites` was reparented onto it with `git commit-tree`, without touching files.
  - **T3a done** (odd-worker, commit `93612b3`). Entry point `customer_product`, table `customer_customer_product_product`, created by link sync with no migration file.
  - **Spike answers:**
    - Query orders by `favorited_at` DESC through `pagination.order`.
    - A duplicate `link.create` overwrites `favorited_at`, so the workflow must check before creating.
    - `dismiss` removes only that pair.
    - `deleteProductsWorkflow` removes the product's rows. Unpublished products are still returned, so the list must filter them.
    - `deleteCustomersWorkflow` keeps the rows (P25).
    - The count for the 100 limit comes from `metadata.count` with `take: 1`.
  - **RED → GREEN:** module missing → 10/10.
  - **Checks:** lint 0, typecheck 0.
- L30 (2026-12-04) — T3b and T3c done (odd-workers in parallel).
  - **T3b** (`a4df850`): `addFavoriteWorkflow` (`createRemoteLinkStep`) and `removeFavoriteWorkflow` (`dismissRemoteLinkStep`).
    - The list is a Query read: newest first, published products only.
    - Errors: `invalid_product` 404 and `favorites_limit` NOT_ALLOWED with the contract-map copy.
    - Response shape, chosen by the writer because the contract map defines none: `{ favorites: [{ product_id, handle, favorited_at }], count }`.
    - Unit 9; HTTP 12/12, RED with the routes moved aside: 11/12 failing.
  - **T3c** (`50b9d85`): the demo layer adds the 2 favorites one minute apart and skips pairs that already exist. `seed-check` verifies them, and the `snapshot` helper now covers the link. RED: seed-demo 6/15 failing → 15/15; seed-all 6/6.
  - **Native review of the whole T3** (`8e456cd..50b9d85`, owner granted): approved, lineage `review-e53756fd769a651b`, acknowledged.
    - Warnings: unpublished favorites count toward the 100 but are hidden, so a customer can get stuck with a "full" list (R4-002, R2-001, R3-001); a partial seed re-run can reverse the demo order (R4-001, R2-002, R3-002); a test name overstates what it checks (R2-003); concurrent overshoot (R1-001 → P26).
    - Suggestions: R2-004 to R2-007.
  - **Owner decision, verbatim choice:** "Contar solo lo visible (Recomendado)". The 100 limit counts only published products, the same set the list shows. Hidden links stay stored and reappear if the product is republished.
- L31 (2026-12-06) — The session restarted, and the first T3 verifier was lost without a report. The parent ran T3d first so that one verifier covers the final slice.
  - **T3d done** (odd-worker, commit `b7d6cda`).
  - **Limit:** it counts only published favorites (owner decision L30). `readFavoriteRows` reads every link in pages of 100, newest first, and is shared by the add step and the list, so the two can never disagree.
  - **Seed:** `favoritedAtFor` dates a re-added demo favorite relative to the existing ones.
  - **Review findings:** R2-003, R2-004 and R2-006 fixed. R2-005 now gives the real reason for inline validation.
  - **RED → GREEN:** favorites 1/13 failing → 13/13; seed-demo 1/16 failing → 16/16. Unit (`src/workflows`, `src/scripts`) 92; favorites-link 10; seed-all 6; lint 0; typecheck 0.
- L32 (2026-12-06) — Final T3 verifier (odd-verify) on `23d6f85`: S3 passes, no blockers.
  - **Gates:** lint 0; typecheck 0; unit 463; module 138; HTTP 16 suites / 181.
  - **Security:** cross-customer isolation holds for odd spellings of the id in the path and an injected `customer_id`. Actorless and registration-only tokens get 401. Body validation answers 400 for every malformed `product_id`.
  - **Advisories:** concurrent overshoot (P26, 95 links → 140); a NUL byte answers 500 (P28); a linear read cost (P29).
  - **Native review of T3d** (`50b9d85..23d6f85`, owner granted as a second round): approved, lineage `review-2467aa4f59699b5d`, acknowledged. Its findings go to P27 (the paging tiebreaker) and P30 (naming).
  - **Status:** T3 is done; the PR is next.
- L33 (2026-12-06) — T3 PR #14 opened. T4 map (odd-explorer).
  - **Computed statuses:** `payment_status` and `fulfillment_status` are not stored columns. Core-flows computes them with `getLastPaymentStatus` and `getLastFulfillmentStatus`, both exported, and our routes must call them.
  - **Payment status:** "captured" means `captured_amount > 0`; "refunded" compares `amount − refunded_amount`.
  - **Fulfillment status:** a partial delivery gives `partially_delivered`, which maps to `en_camino`. Delivery needs `items.detail.*` for the fulfilled quantities.
  - **Refunds:** read from `payment_collections.payments.refunds`; status `pending | succeeded | failed`.
  - **Procurement (F3c):** the module does not exist yet, so the projection takes `procurementItems` as an input that is empty until F3c. `en_importacion` is covered by unit tests only.
  - **Test orders:** seeded through core-flows with `pp_system_default`.
  - **Defaults chosen by the parent** (assumptions, recorded instead of asking):
    - the delivery estimate and the comprobante stay out of T4;
    - the admin `MG-` widget is deferred;
    - the account summary carries number, `created_at`, status, total, currency and item count;
    - refunds list every refund except `failed`, but only `succeeded` ones affect the status. To revisit in T5.
- L34 (2026-12-06) — T4a done (odd-worker, commit `33f755e`).
  - **API:** `projectOrderStatus(input)` returns `{ status, timeline, refunds }`, or `null` for drafts (rule 8). Its inputs are the core-flows `paymentStatus` and `fulfillmentStatus`, the fulfillments, the refunds and `procurementItems` (the F3c seam). Refund amounts pass through unchanged; T4b decides the units.
  - **ADR ambiguities resolved by the writer:**
    - Drafts return `null`, so the caller answers 404.
    - Last open item canceled with no fulfillment: rule 6 keeps `en_importacion` while any non-canceled item remains; `pagado` only when every item is canceled.
    - `reembolsado` needs `paymentStatus === "refunded"` and at least one succeeded refund.
    - The `en_importacion` step appears only while a non-canceled item exists.
    - `entregado` is dated by the latest `delivered_at`.
    - `cancelado` is dated by `canceled_at`.
  - **RED → GREEN:** module missing → 42/42.
  - **Checks:** lint 0, typecheck 0.
- L35 (2026-12-06) — The owner squash-merged PR #14 (`64a14f0`, tree equal to the T3 tip). `feat/f3b-orders` was reparented onto it.
  - **T4b done** (odd-worker, commit `d6ac085`).
  - **`src/lib/order-view.ts`:** `ORDER_VIEW_FIELDS` and `buildOrderView`, which calls core-flows `getLastPaymentStatus` and `getLastFulfillmentStatus`, then `projectOrderStatus`. It returns `{ id, number, created_at, currency_code, status, timeline, refunds, items, totals }` with no personal data, or `null` for drafts. Money is in major units with lowercase `currency_code` (ADR 0001: "API responses return amounts as plain JSON numbers").
  - **Tracking:** `POST /store/order-tracking` now returns this view. The 404, the throttle and the guards are unchanged.
  - **Test driver:** `integration-tests/support/orders.ts` places, pays (`pp_system_default`), refunds, fulfills, ships, delivers and cancels real orders.
  - **RED → GREEN:** unit 11 missing → green; HTTP `order-status.spec.ts` 8/8 failing on the old code (`Expected "pagado", Received undefined`) → 8/8.
  - **Checks:** order-guards 13; unit `src/lib src/workflows` 139; lint 0; typecheck 0.
- L36 (2026-12-06) — T4c done (odd-worker, commit `c56cf68`).
  - **Confirmation:** `GET /store/order-confirmations/:order_id` reads `req.cookies.mg_order` (cookie-parser is mounted by Medusa), which must equal `<number>.<id>` (sha256 + `timingSafeEqual`). It answers within one hour of `created_at`. Every failure is the same 404.
  - **Account orders:** `GET /store/customers/me/orders` uses `$or: [customer_id, email $ilike]` with `%`, `_` and `\` escaped. It filters `is_draft_order: false` and orders newest first.
  - **Response shapes:** each summary is `{ id, number, created_at, status, total, currency_code, item_count }`. Pagination: `limit` (default 20, max 50) and `offset`; the contract map defines none, so these were chosen here.
  - **Routes:** both are registered through `src/api/middleware-routes/order-views.ts`, with an explicit `authenticate` as defense in depth.
  - **RED → GREEN:** unit modules missing → green; HTTP with the routes removed 9/10 failing → 10/10.
  - **Checks:** unit `src/lib src/api` 268; order-status 8; order-guards 13; route-bypass 43; lint 0; typecheck 0.
- L37 (2026-12-11) — A session restart cut the first T4 verifier; it was relaunched. Independent verifier (odd-verify) on `6982453`: S4 passes, no blockers.
  - **Order number and statuses:** MG-YYYY-NNNNNN appears on all three routes. Real-order probes: cancel after a partial refund, and a canceled fulfillment. Drafts are excluded everywhere.
  - **PII:** no email, address or `customer_id` in any body.
  - **Confirmation cookie:** order A's cookie on order B, a tampered cookie and a duplicate header all get 404. The one-hour window is enforced server-side (3,601 s → 404). Order ids are ULIDs with 80 random bits.
  - **Account list:** `_` in an email matches only itself; Medusa rejects `%` and `\` in emails. Pagination abuse answers 400.
  - **Auth and money:** actorless tokens get 401. Amounts are in major units, per ADR 0001.
  - **Gates:** lint 0; typecheck 0; unit 550; module 138; HTTP 18 suites / 199.
  - **Advisories:** P31–P33.
  - **Status:** T4 is done; review and PR are next.
- L38 (2026-12-11) — Native review of T4 (`64a14f0..c9f1014`, owner granted): approved, lineage acknowledged. R4-001: the public confirmation route ran the full multi-join query before checking the cookie. R2-001: the summary recomputed the number. R2-002: a cast hides the fields core-flows reads (→ P34).
  - **One bounded correction** (odd-worker, commit `bedc1b7`). `findConfirmedOrder`:
    - a cookie that is missing or whose id part differs answers 404 with no database read;
    - otherwise it reads only `id, display_id, created_at, is_draft_order`, then checks the credential (constant time) and the one-hour window;
    - only then does the full view load.
  - **Other fixes:** the summary reuses `view.number`. The P33 regression tests were added; they pass on the existing behavior.
  - **RED → GREEN:** the lookup reverted gave 4/34 failing → 34/34. Unit `src/lib src/api` 273; order-views 10; order-status 10; lint 0; typecheck 0.
- L39 (2026-12-11) — Second native review of T4, on its correction `c9f1014..HEAD` (owner granted as an extra round): approved and acknowledged. The test-assertion and cast suggestions → P35. PR #15 CI: pass.
- L40 (2026-12-25) — F3b part 2 starts in a new conversation. The owner squash-merged PR #15 (`58b92b3`). Slice `feat/f3b-culqi` branches from the updated `origin/main` and carries the pending commit `31f64f5` (P35, L39), as the owner asked. Original request, verbatim:

  > Esta conversación es F3b parte 2: pagos. La parte 1 ya está en main: Redis (#12), auth (#13), favoritos (#14) y pedidos (#15). Verifica todo lo de Medusa y Culqi en su documentación oficial, sin depender de tu memoria.
  >
  > Antes de empezar: el commit local 31f64f5 de la rama feat/f3b-orders (nota P35 y entrada L39 del log) no llegó a main. Pásalo a la primera rama de esta parte.
  >
  > Entregables, en este orden:
  > 5. Proveedor Culqi (pp_culqi_culqi) en la región Perú con las claves de prueba de mi .env, con las guardias que el ADR 0009 dejó como MVP (M10–M14, M16, M18 solo log, M19, M23; M17 solo si falla el spike S1) y los spikes S1–S14 según lo que dejó el ADR 0009. La protección contra cobros dobles no se negocia. Yape queda apagado (yapeEnabled false).
  > 6. Reporte diario de pagos a las 09:00 de Lima al canal #pagos de Telegram, directo por el Bot API, sin n8n (M20, M21 y M33).
  > 7. Al cerrar, guarda en Engram un resumen de cierre de F3b completa con el formato de la #602 y dime su número.
  >
  > Forma de trabajo: UNA porción a la vez (rama desde main → PR → yo mergeo con squash → la siguiente rama sale del main actualizado), nada de PRs apilados. Conventional Commits, sin atribución de IA, test-first en todo lo que toca dinero o seguridad. Máximo una ronda de revisión (más una corrección) por porción. Usa los subagentes de Gentle AI todo lo posible: odd-explorer para investigar, odd-worker para escribir y odd-verify como verificador independiente.
  >
  > Todavía no tengo las llaves de prueba de Culqi (no pude crear la cuenta sin una URL publicada; pedí el ambiente de pruebas a soporte). Construye el proveedor contra un cliente HTTP simulado que siga la API oficial, y deja como pendientes los spikes que necesitan el sandbox real.

  Two odd-explorers launched in parallel: Medusa payment internals (spikes S1, S2, S4, S7, S11, S13) and the official Culqi API contract (the simulated client's source).
- L41 (2026-12-25) — Native review of the L40 tracking change (owner granted): approved, lineage `review-0efaffb0c67b8806`, acknowledged. Its valid warnings (T5 and T6 did not match the rewritten S5 and S8) are fixed in those two lines.
- L42 (2026-12-25) — T5 maps (two odd-explorers) and design. Second native review of the notes (`58b92b3..a851a4f`, owner granted): approved, lineage `review-163251685d1fac1a`, acknowledged; its one suggestion was refuted (the S5 quote is complete).
  - **Spikes answered from installed 2.22.7 code:**
    - S1 yes: `captured` creates the payment and its Capture row without calling the provider's `capturePayment`. M17 is not built.
    - S2: `requires_more` and `error` keep status and data, but completion should answer HTTP 400 `not_allowed`, not a 200 cart (runtime test pending). A provider that throws saves nothing.
    - S4: the session id arrives as `context.idempotency_key` (and `data.session_id` in `initiatePayment`). The cart id reaches no method.
    - S7 no: refunds always send `solicitud_comprador`.
    - S11: session data is deep-merged. Omitted keys survive, `null` overwrites, `client` survives.
    - S13 no: refund and cancel data go to the payment only. Compensation runs `cancelPayment` and then `refundPayment`, and recreates the session seeded with the old data.
  - **Spikes answered from Culqi's documentation:** S10 (Custom Checkout; v4 is being retired); S11 Culqi half (a token lasts 5 minutes and works once); most of S3 (script `https://3ds.culqi.com`, result through a `message` event). S8, S9 and S12 partly. S5, S6 and S14 need the sandbox or Culqi support.
  - **Design decisions (parent), on top of ADR 0005:**
    - D-a **Binding.** A middleware on the create-session route replaces the caller's `data` with `{ payment_collection_id }` taken from the path. The charge metadata carries `medusa_session_id` and `medusa_payment_collection_id` (instead of `medusa_cart_id`, which the provider cannot know). The lookup matches either id, so a session replaced after an `unknown` outcome no longer hides its charge.
    - D-b **Lookup without date, amount or email filters** (amended, L43). Culqi does not document the unit of `creation_date_from`; a wrong unit would return an empty list and allow a second charge. List every recent charge, newest first, and filter the time locally, accepting seconds or milliseconds. Charges are recognised by their metadata, so a customer who corrects their email is still protected. Another checkout's charge is skipped. An answer that cannot be understood counts as a failed lookup: no charge is sent.
    - D-c **Match rules.** Same collection, approved, not refunded, same amount and currency: adopt. Different amount: `unknown`, never charge. Refunds are read from `GET /v2/refunds` (it documents `charge_id` in each item) and from `amount_refunded`; the larger wins. Fully refunded with `Completa`: ignore the charge. Any other refund, or a failed refund read: `unknown`.
    - D-d **Approval.** `object: "charge"`, a `chr_` id, `outcome.type` `venta_exitosa` and `capture: true`. `paid` is ignored (it is `false` in the official approved example). A 2xx answer that is neither this nor REVIEW is ambiguous.
    - D-e **Session life.** `initiatePayment` resets every provider-owned key with `null`, `charge_status` included; only `payment_collection_id` is kept. `updatePayment` resets nothing: it returns `pending`, so a declined session accepts a new token, and it leaves `charge_status: "unknown"` as it is. An `unknown` session records when its attempt was sent: a later lookup reaches back to that time even after 20 minutes, and an empty lookup is not trusted during the first 2 minutes (spike S5 is unverified).
    - D-f **Refund and cancel** are idempotent together (amended, L43): both read `payment.data.refunds`, and the second one sends nothing to Culqi and succeeds when the money is already returned. Before sending a refund, the provider also reads the charge's refunds at Culqi. A refund there that is not in `payment.data.refunds` and has the same amount is a refund whose answer was lost: record it and send nothing. If the refunds cannot be read, throw without sending.
    - D-g **Crash after the order exists.** The `validate` hook refuses a repeated completion whose order has no authorized payment, instead of reporting an unpaid order as success. To prove at runtime.
    - D-h **Time.** The lookup, charge and second lookup together stay under 60 s (cart lock TTL: 120 s).
- L43 (2026-12-25) — Review of the design commit and T5a.
  - **Native review** of `af0b079` (owner granted): approved, lineage `review-9e695904b758c559`, acknowledged. R4-001 (a refund whose answer is lost could be sent twice) amends D-f. R2-001 and R2-002 (wording) are fixed in D-e and in T5's line.
  - **T5a done** (odd-worker). `src/lib/culqi` and `integration-tests/support/culqi-server.ts`. The parent read the lookup and returned it once for two gaps:
    - The email filter hid the first charge when the customer corrected their email after an `unknown` attempt. RED: 2 charges posted instead of 1. This amends D-b.
    - A denied charge listed in an undocumented shape blocked the customer for 20 minutes. The provider now passes the ids Culqi already denied to the session.
  - **RED → GREEN:** first round, missing modules → 147; second round, each case failed on its assertion → 159/159. Biome clean on its paths.
  - **To check in the sandbox:** the list or the charge detail returns `metadata` intact; the shape of a denied charge in the list; what `after` means; the case and values of refund statuses; how soon a new charge or refund is listed (S5).
  - **Risk:** items 1 and 2.
- L44 (2026-12-25) — T5b done (odd-worker); the parent read the three source files.
  - **Attempt cap (M13):** `capCartCompletion` on `POST /store/carts/:id/complete`, 10 per cart and 30 per IP per hour through the atomic `reserve`. It answers 429 with the ADR 0005 copy, and fails open with an error log when Redis is down (P37).
  - **Binding (D-a):** core's create-session handler reads `req.body`, not `req.validatedBody`; the middleware replaces `data` in both, after core's validation.
  - **`validate` hook (M14, D-g):** the amount, currency, collection and email must match the cart. A mismatch, or a repeated completion of an unpaid order, answers 400 `not_allowed`. F3c adds its availability check to the same handler (`src/workflows/hooks/complete-cart-validate.ts`).
  - **RED → GREEN:** middleware unit 8/9 failing → 9; hook unit 18/23 failing → 23; HTTP `checkout-guards.spec.ts` 9/11 failing → 11/11. Also auth-throttle and route-bypass 58; unit 832.
  - **Left for T5d:** the real provider writing those keys, a real crash between the order and the authorization, and S2.
  - **Risk:** items 2, 3 and 4.
- L45 (2026-12-25) — T5c done (odd-worker); the parent read the provider, the config and the seed diff.
  - **Provider** `src/modules/culqi-payment`: one charge per session, lookup before every charge, `unknown` whenever the outcome is unclear, 3DS through `requires_more`, idempotent refund and cancel (D-f), log-only webhook, Yape refused. The session also stores `denied_charge_ids`, `attempted_at`, `unknown_since` and two sha256 digests for 3DS; `client` never reaches a payment record.
  - **Amendment to D-e:** every lookup reaches back to the creation of the payment collection, read from its ULID (`collection-time.ts`). RED: a session replaced after an `unknown` outcome and retried at 25 minutes or 3 hours posted 2 charges; a process that died after the charge posted 1 more. GREEN: both adopt the first charge.
  - **Choices beyond the design, accepted:** a rejected retry on an `unknown` session stays `unknown`; no refund is sent when the charge shows more money returned than the refund list.
  - **Config** `src/config/culqi.ts`: without `CULQI_SECRET_KEY`, development and tests run without Culqi and production refuses to boot. `sk_live_` needs `CULQI_LIVE_ENABLED=true`. `CULQI_API_URL` accepts only localhost, never with a live key or in production.
  - **Seed:** region Perú gets `pp_culqi_culqi` when it is registered. `seed-check` fails if the region has any other payment provider, because `pp_system_default` completes orders without charging.
  - **RED → GREEN:** provider 62/69 failing on stubs → 80/80 after the follow-up; config 12 failing → 44/44; seed-all 4 failing → 9/9. Also culqi core 161, scripts 81, seed-demo 16.
  - **Risk:** items 1, 2 and 5.
- L46 (2026-12-25) — T5d done (odd-worker), with a correction by the parent; T5e done.
  - **`integration-tests/http/culqi-checkout.spec.ts`:** 21 tests over HTTP and a real database, against the simulated server: success, S2, decline then a new token, 3DS, lost answer (with and without a cart total change), concurrent and repeated completions, failure after the charge, crash before the payment record, planted fields, admin refunds, cancel, forged webhook, attempt cap, Yape. No tested path charged twice.
  - **The tests can fail:** with the lookup forced to find nothing, the total-change case posted 2 charges; with the cart lock bypassed, two completions posted 2 charge requests in 2 of 4 runs; with refunded charges treated as live, the refunded charge was adopted.
  - **Defects found in `refund()` and fixed inline, test-first** (4 unit tests RED → GREEN):
    - an amount one céntimo above what was left reached Culqi;
    - a refund after everything was returned was recorded as done, with nothing sent;
    - the same false success when a `Pendiente` refund had later been rejected;
    - a cancel now records `canceled_cents`, so only the refund that follows it is covered.
  - **T5e:** ADR 0005 gains "Amendments from F3b" with the sandbox checklist (P41).
  - **Risk:** items 1 and 3.
- L47 (2026-12-25) — Independent verifier (odd-verify) on `7416928`: two blockers, both in how Medusa records refunds. No probe left a customer with two unrefunded charges.
  - **Gates:** lint 0, typecheck 0, unit 850, module 138, HTTP 235/236 (P46).
  - **Passed:** M10–M13, M16, M18, M23, and M14 for amount, currency and email. Nothing deferred by ADR 0009 was built.
  - **B1:** a completion that fails after the charge, with a refund whose answer and re-read are both lost, left an authorized session. Completing again placed an order on money already returned. Fix: the `validate` hook refuses an authorized session that has no order (P44).
  - **B2:** two refunds of one charge at the same moment overwrote each other's record, and a later one was recorded without being sent. Fix: `RefundGate` runs one refund at a time per charge and refuses a request whose copy of the payment data lacks a refund made in the last 10 seconds.
  - **RED → GREEN:** checkout `7b` (Expected 400, Received 200) and concurrent refunds (Expected 2000, Received 3000), plus 1 provider unit test; now provider and hook unit 110, `culqi-checkout.spec.ts` 23/23, lint 0, typecheck 0.
  - **Native review** of the whole slice (`a851a4f..7416928`, 6,516 lines, owner granted): stopped with `lens_context_budget_exceeded`, and no authority was created. The slice is reviewed in parts, on the corrected code.
  - **Risk:** item 1.
- L48 (2026-12-25) — Recheck (odd-verify) on `fa75492`, run again after a laptop restart: B1 and B2 closed. Lint 0, typecheck 0, unit 853, HTTP 20 suites / 238.
  - **New blocker R1, caused by the B2 fix:** an order canceled while another refund ran answered 200, but the gate refused the cancel's refund and the customer got back 10.00 of 129.90. Medusa's cancel ignores a failed refund.
  - **Fix (parent, test-first):** `RefundGate` queues instead of refusing. A waiting request works on its copy plus the refunds made meanwhile. Only a request that arrives more than 1 second after a refund, and still lacks it, is refused for 10 seconds, because Medusa may have failed to save it.
  - **RED → GREEN:** 3 provider unit tests and 2 checkout tests → provider unit 88/88, `culqi-checkout.spec.ts` 24/24, lint 0, typecheck 0.
  - **Risk:** items 1 and 4.
- L49 (2026-12-25) — Last recheck (odd-verify) on `aa0efc6`: R1 and B2 closed, no regression, no blocker. Lint 0, typecheck 0, unit 856, HTTP 20 suites / 239. One residual case in Medusa itself → P47. The native review runs in four parts by path (core, provider, guards with config and seed, checkout tests with docs), each on the final code in its own detached worktree.
- L50 (2026-12-25) — Native review of T5 in four parts (owner granted each): all approved and acknowledged, no blocking finding. Lineages: core `review-22e8f710a75fc754`, provider `review-d869037a0b5577f3`, guards `review-e88fba0b8474f7b6`, checkout `review-a2782a616c56bf90`.
  - **The slice's one bounded correction** (parent, test-first, 8 tests RED → GREEN):
    - a session replaced within 2 minutes of an unanswered charge no longer charges again before Culqi lists the first one; the provider remembers it per payment collection, in memory (narrows P38 a to a process that dies);
    - a cancel is never refused by the refund queue;
    - failed refunds and cancels log `culqi_refund_failed` with the charge id, and a payment under review logs `culqi_payment_under_review` with the cart id;
    - a failed lookup during 3DS keeps the customer's authentication;
    - `getPaymentStatus` no longer reports an `unknown` session as captured;
    - tests for the two untested paging guards, and steadier client timeouts;
    - two missing rows in the ADR 0005 amendments.
  - The rest → P48–P52.
  - **Risk:** items 1 and 4.
- L51 (2026-12-25) — T5 closed: full HTTP suite 20 / 239, unit 866; PR #16 opened. T6 prepared locally on `feat/f3b-payment-report`, on top of `feat/f3b-culqi`, while PR #16 is open (#604). The owner created the bot and the private channel `pagos`; the bot reads the channel (checked by the owner with `getUpdates`), posting is not proven yet (T6c). Design:
  - **Contract between the units:** `sendAdminAlert(container, { text })` in `src/lib/admin-alert.ts` sends through the Notification Module (`channel: "admin-alert"`) and throws when the message is not delivered. Messages are plain text in Spanish and hold no personal data: no email, name, address, document, phone or card.
  - **Variables:** `TELEGRAM_BOT_TOKEN` and `TELEGRAM_PAYMENTS_CHAT_ID`, set together. Without them, development and tests log the alert locally; production refuses to boot, because nobody would see a duplicate charge. The token is part of Telegram's URL, so no error or log may show the URL.
  - **The report refunds nothing** and writes nothing at Culqi or in Medusa (M20).
  - **Window:** charges of the last 48 hours that carry `metadata.medusa_session_id`. Charges younger than 30 minutes are left for the next report, because a completion may be running; the 48-hour window sees them again.
  - **Classes:** `matched`, an order's payment holds the charge; `duplicate`, the order of that checkout was paid by another charge; `orphan`, no order, or an order without payment (P43); `unresolved`, the checkout cannot be found. A charge that Culqi shows as fully refunded with `Completa` needs no action.
  - **Also listed:** refunds that are not `Completa` (M21, P51) and canceled orders whose charge was not returned in full (P47).
  - **A silent failure is the worst outcome:** the report is sent every day, also with nothing to do. When Culqi or Medusa cannot be read in full, the message says the report is incomplete instead of showing zeros.
- L52 (2026-12-25) — The owner squash-merged PR #16 (`9fcf0a1`, tree equal to the T5 tip; CI pass). `feat/f3b-payment-report` was reparented onto it. T6a done (odd-worker); the parent read the code.
  - **Channel (M33):** `src/modules/telegram-notification` posts plain text through `sendMessage`, splits at 4096 characters and retries only a short 429. No error carries the token or the URL. `sendAdminAlert` throws when a message is not delivered.
  - **Immediate alerts:** the storefront credential without a client IP (P13), and Redis down for more than 5 minutes while cart completions pass uncounted (P37). At most one per hour, without making the customer wait.
  - **Tests and `.env`:** Medusa's `loadEnv` loads `.env` in tests too, so the owner's real credentials are present in every test process. Under test, Telegram needs a loopback URL, and Resend accepts only the invented key of its specs (added by the parent, RED → GREEN). T6b applies the same rule to Culqi.
  - **RED → GREEN:** 40 tests failing on stubs → 123; HTTP `checkout-guards.spec.ts` 12/12. The parent also completed a fake logger in `order-guards.unit.spec.ts` that hid a failure.
  - Production now refuses to boot without `TELEGRAM_BOT_TOKEN` and `TELEGRAM_PAYMENTS_CHAT_ID`.
  - **Risk:** items 3 and 5.
- L53 (2026-12-25) — T6b done (odd-worker); the parent read the code and returned it once.
  - **Report:** `src/lib/payment-report` (pure: facts, classes, message), `src/workflows/payment-report` (reads and sending), `src/jobs/daily-payment-report.ts`. It only reads.
  - **Time zone:** Medusa 2.22.7 reads a cron in the server's time zone and takes no other. The job ticks every 15 minutes and acts only at 14:00 UTC (09:00 Lima); proven with the engine's own `cron-parser` for UTC, Lima, Madrid, Kolkata and Kathmandu.
  - **Returned by the parent:** a wrong Culqi key gave "todo en orden" with 0 charges. The report now also checks that every Culqi payment of the last 48 hours has its charge at Culqi ("Pedido pagado sin cobro en Culqi", the most urgent item), and warns when Culqi leaves out `metadata`.
  - **Tests:** Culqi is registered in a test process only with a loopback URL, so the owner's future key can never be used by a test; `seed-all.spec.ts` sets that URL.
  - **RED → GREEN:** 83, 13, 8 and then 30 assertion failures on stubs → unit 224/224 on its paths; HTTP `payment-report.spec.ts` 7/7, `seed-all` 9/9; lint 0, typecheck 0.
  - **Risk:** item 2.
- L54 (2026-12-25) — T6 verifier, colors and the real channel.
  - **Independent verifier (odd-verify)** on `fc6f6fe`: lint 0, typecheck 0, unit 1036, module 138, HTTP 21 suites / 247 (in separate runs, for lack of memory). Two blockers, both a "devuélvelo" for money already returned or on its way:
    - B1: a rejected refund stayed listed after a later one replaced it or was retrying it.
    - B2: when the refunds could not be read, the report still told the owner to refund.
  - **Fix (parent, test-first):** one charge gets one instruction; a replaced or retried refund is not listed; when what was returned is not certain, the text asks to check in the CulqiPanel "antes de devolver nada". Also from its advisories: a tick that runs twice sends one report, a charge without store data is no longer "todo en orden", and the Telegram request refuses redirects. The rest → P54.
  - **Owner request, verbatim:** "podrias mejor generarloos por colores por ejemplo dependeiendo de los que es pintarlo de tal color y dependiendo de su criticidad por ejemplo un reporte biuen hecho estria verde o cosas asi". Telegram has no text color, so circles mark urgency: 🟢 all well (only when everything was read), 🟡 keep in mind, 🟠 check, 🔴 act today. The header takes the color of the worst item.
  - **Real channel (T6c):** with the owner's permission, 9 sample messages marked PRUEBA reached the private channel `pagos` through `sendAdminAlert`; the owner confirmed all nine.
  - **RED → GREEN:** 48 tests failing → unit 726 on the affected paths, HTTP `payment-report.spec.ts` 7/7, lint 0, typecheck 0.
  - **Risk:** item 6 is covered by tests; no high-risk item beyond L52 and L53.
