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
- [ ] T2 — S2. Slice auth: emailpass with email verification, verification and reset subscribers, throttles M4/M5/M7, trusted client IP (M8), account limits (M9), ADR 0004 spikes, guest order lookup guard. Route: to be decided at slice start.
- [ ] T3 — S3. Slice customers: customer↔product favorites link, seed step 29, demo customer verified. Route: to be decided.
- [ ] T4 — S4. Slice orders: MG-YYYY-NNNNNN order number and the ADR 0003 status projection. Route: to be decided.
- [ ] T5 — S5. Slice Culqi provider: `pp_culqi_culqi` on region Perú with test keys, guards M11–M14, M16, M19, M23, webhook log-only (M18), spikes S1–S14 per ADR 0009. Route: to be decided.
- [ ] T6 — S5. Slice daily payment report (M20, M21) to the Telegram `#pagos` channel. Route: to be decided.
- [ ] T7 — S7. Engram closing summary in project `migeanje-store`, format of #602; report its number.

## Pending (R14)

Findings that appear after a slice's single review round (plus one correction) land here.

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
