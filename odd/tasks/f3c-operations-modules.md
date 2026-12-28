# F3c — Catalog and checkout routes, complaints, procurement, billing and admin

- Objective: the store routes F4 needs, the complaints, procurement and sunat-billing modules, the Nuevo RUS cap widget and the admin extensions. It starts with an independent recheck of the last payment corrections.
- Branch and delivery: one slice at a time. Each slice branches from the updated `origin/main`, gets one PR, and the owner squash-merges it before the next branch starts. Conventional Commits, no AI attribution. Only ADD routes; never change an existing contract.
- Test runner: Medusa's Jest setup (`pnpm test:unit`, `pnpm test:integration:modules`, `pnpm test:integration:http`). Environment: this worktree only, database `medusa_f3c`, Redis index 1, `pnpm dev --port 9001`. Engram mirror: project `migeanje-store`, topic `odd/f3c-operations-modules/tasks`.

## Specs

- S1 — "Verificador independiente sobre las correcciones de pagos que no se verificaron: d223417 (#16) y db31457 (#17)."
- S2 — "Módulo complaints (Libro de Reclamaciones real según ADR 0006, con 2 años de retención) y alertas con sendAdminAlert." MVP column of ADR 0009 (M24–M28, M30–M35); data and checks in `docs/data-model/complaints.md`. Do NOT build: retry job and 8 attempts (M29), storefront throttle (M25), flood alert (M32), n8n (M33), purge, links, status column. Admin screens are S6; their API is here.
  1. Numbering: `NNNNNNNNN-YYYY`, gapless per Lima year, counter row and sheet in one transaction. A failed filing consumes no number.
  2. `POST /store/complaints` (publishable key, no session). Strict body, unknown fields refused:
     `{ "submission_id": uuid, "response_channel": "email"|"carta", "declaration_accepted": true, "consumer": { "first_name", "last_name", "document_type": "dni"|"ce", "document_number", "email", "phone": string|null, "address_line", "distrito_code", "guardian": null | { "full_name", "address": string|null, "phone": string|null, "email": string|null } }, "goods": { "type": "producto"|"servicio", "order_number": string|null, "description": string|null, "claimed_amount": number|null }, "claim": { "kind": "reclamo"|"queja", "detail", "request": string|null } }`. Nullable fields may be omitted. `claimed_amount` is in soles (major units, at most two decimals); the server sets `currency_code` `pen`.
     201 for a new sheet, 200 for the same `submission_id` and body: `{ "complaint": { "number", "filed_at", "response_due_date", "access_token", "copy": "sent"|"pending" } }`. 409 for the same id with another body, 400 `invalid_data` (also an unknown distrito), 429 `{ "code": "throttled", "type": "too_many_requests", "message" }` above 30 per hour and IP. No error echoes personal data.
  3. With Redis down, filing is NOT blocked: the book must stay open. It is logged and the owner is alerted once per hour (assumption).
  4. `GET /store/complaints/:number` with `x-complaint-access-token`, first hour after filing: `{ "complaint": { "number", "filed_at", "response_due_date", "response_channel", "copy_sent_at", "provider": { "trade_name", "legal_name", "ruc", "address" }, "consumer": { …the body's fields, "departamento_name", "provincia_name", "distrito_name" }, "goods": { …, "currency_code" }, "claim" } }`. Wrong number, wrong token or expired: the same 404.
  5. Copy by email: full sheet, subject "Copia de tu Hoja de Reclamación 000000012-2026". A failed copy never undoes the filing, answers `copy: "pending"`, and alerts the owner at once. Claim before send, so two resends do not send twice.
  6. Due date: Lima filing date plus 15 weekdays, day 1 is the next day, holidays count as business days (D11). Stored, never moves.
  7. Admin API: `GET /admin/complaints` (`state`, `overdue`, `year`, `q`, `limit`, `offset`; open sheets by due date), `GET /admin/complaints/:id`, `POST /admin/complaints/:id/answers` `{ "body", "delivered_on"? }`, `POST /admin/complaints/:id/copy`, `POST /admin/complaints/:id/answers/:answer_id/send`. The answer's channel is the consumer's. `carta` needs `delivered_on` (Lima date, not before filing, not in the future); `email` refuses it. A failed answer email keeps the answer and alerts the owner. Subject "Respuesta a tu Hoja de Reclamación 000000012-2026".
  8. Immutability: the generated create, update, delete, softDelete and restore methods of sheets, answers and counters throw. Only the lifecycle columns change. No deletion anywhere: at least 2 years.
  9. Alerts with `sendAdminAlert`: one per new sheet; one daily message at 08:00 Lima with the sheets at 5 and 2 business days left, due today and overdue. The 5 and 2 day lines go out only on weekdays, so a weekend does not repeat them; overdue goes out every day. Number, kind and dates only, never personal data.
  10. Provider identity from `BUSINESS_LEGAL_NAME`, `BUSINESS_RUC`, `BUSINESS_ADDRESS`; trade name "Migeanje Store". Production refuses to boot without them or with an invalid RUC; elsewhere they may be missing and are stored as null.
- S3 — "Módulo procurement (tipos de proveedor de #28, política de compra por proveedor, costo puesto con foto del tipo de cambio), el chequeo de disponibilidad en src/workflows/hooks/complete-cart-validate.ts, el seam procurementItems de projectOrderStatus y los pasos 25–26 del seed."
- S4 — "sunat-billing con el adaptador manual (boletas emitidas en SEE-SOL y registradas en el admin)."
- S5 — "Widget "Tope NRUS" en el admin + alerta al 80% + validación de régimen al arrancar (M40)."
- S6 — "Extensiones del admin: cola de compras, specs por categoría, review del experto y respuestas a reclamos."
- S7 — "Antes de cada porción, leé coord/f4-status y los pedidos abiertos en coord/requests/*. Si F4 te pidió algo, priorizalo y marcalo done con el PR que lo entrega."
- S8 — "test-first, verificador independiente en todo lo que toca dinero, máximo una ronda de revisión (más una corrección) por porción."
- S9 — F4 request #855, four public routes (publishable key, no session):
  1. `GET /store/spec-schemas?category_id[]=…` -> 200 `{ "spec_schemas": [ { "category_id", "definitions": [ { "key", "label", "unit": string|null, "kind": "number"|"text"|"boolean"|"list", "filterable", "comparable", "rank" } ] } ] }`, definitions in rank order.
  2. `GET /store/product-specs?product_id[]=…` -> 200 `{ "product_specs": [ { "product_id", "specs": [ { "key", "value": number|string|boolean|string[] } ] } ] }`, rank order; extra ResolvedSpec fields are welcome. "Numbers must be the entered decimal (1.24), not the float4 expansion."
  3. `GET /store/expert-reviews?product_id[]=…` -> 200 `{ "expert_reviews": [ { "product_id", "verdict", "for_whom": string[], "not_for": string[], "scores": [ { "criterion", "rank", "score", "note" } ] } ] }`; "products without a review are omitted."
  4. `GET /store/variant-availability?variant_id[]=…` -> 200 `{ "variant_availability": [ { "variant_id", "status": "in_stock"|"backorder"|"unavailable", "lead_time_days": { "min", "max" } | null, "max_quantity" } ] }`; "rules of ADR 0007 points 1-3."; "backorder variants answer "unavailable" until SupplierOffer exists".
  - Common: "ids repeatable, also with a single id; at least 100 ids per call; unknown ids and unpublished products omitted, never 404; no ids -> 400 invalid_data."
  - Assumptions: a product outside the publishable key's sales channels, and an inactive or internal category, count as unknown. More than 200 distinct ids answers 400.
- S10 — F4 request #857, "GET /store/ubigeo blocks part of slice 3 (address book); the rest blocks slice 4 (checkout)". "If the data model says otherwise, the data model wins". Final shapes (publishable key, no session; the cart id is the credential):
  1. `GET /store/ubigeo` -> 200 `{ "ubigeo": [ { "code", "name", "iso_3166_2", "provincias": [ { "code", "name", "distritos": [ { "code", "name" } ] } ] } ] }`.
  2. `POST /store/carts/:id/receipt`. The fields are those of `receipt_request` (data model names replace F4's `document`, `name`, `ruc`, `business_name`). Posting again updates in place.
     - Contact step (C1, D5): `{ "type": null, "document_type": "dni"|"ce", "document_number", "customer_name" }`.
     - Receipt step: `{ "type": "boleta" }`; it keeps the contact document. Without one (no request yet, or a RUC from a factura): 400 code `receipt_contact_required`.
     - `{ "type": "factura", "document_number" (RUC), "customer_name" (razón social), "fiscal_address" }` when enabled, otherwise 400 code `factura_not_enabled`.
     - Unknown cart: 404. Completed cart: 400 `not_allowed`. Bad fields: 400 `invalid_data`, without echoing the document.
  3. `GET /store/carts/:id/receipt` -> 200 `{ "receipt": null | { "type": null|"boleta"|"factura", "document_type": "dni"|"ce"|"ruc", "document_number", "customer_name", "fiscal_address": string|null } }`. "POST answers the same body as GET." Unknown cart: 404. Completed cart: `null`, so an old cart id does not reveal a DNI (assumption).
  4. `GET /store/shipping-rates` -> 200 `{ "shipping_rates": [ { "zone": "lima_metro"|"callao"|"rest_of_peru", "name", "amount", "currency_code": "pen", "transit_days": { "min", "max" } } ] }`, in that zone order; `amount` in major units, as Medusa.
  5. `GET /store/carts/:id/delivery-estimate` -> 200 `{ "delivery_estimate": null | { "delivery_from": "YYYY-MM-DD", "delivery_to": "YYYY-MM-DD", "transit_days": { "min", "max" }, "lead_time_days": { "min", "max" } | null } }`; "null while the cart has no shipping method". `delivery_from` and `delivery_to` are the data model's names for F4's `earliest` and `latest`. `lead_time_days` is null until procurement exists.
  6. Completion hook: "code "receipt_required" when the cart has no receipt type"; `factura_not_enabled` for a factura while the flag is off. A repeated completion of a cart that already has its order still answers the order.
  - Only the `receipt_request` model of the sunat-billing module is built here; the rest is S4.
- S11 — F4 request #856 and ADR 0007 decisions 5 and 7. `validate` hooks refuse, with HTTP 400 and a `code` in the JSON body ("F4 maps the code, never the message"):
  1. `quantity_limit`: the sum of every line of a variant is above its `max_quantity`.
  2. `variant_unavailable`: its status is `unavailable`, or the storefront cannot see it (unpublished, deleted, another sales channel).
  3. `backorder_override_not_allowed`: an incoming item carries `allow_backorder`, whatever its value.
  4. A quantity that is not a positive integer: `invalid_data`, no code.
  - Quantity checked per variant: add = already in the cart plus every incoming item; update = the new quantity of `item_id` plus the other lines of that variant; complete = every line. Lines are read by cart id, not from the hook's untyped `cart`.
  - Update: quantity 0 removes the line and is always allowed; an update without a quantity change is not checked. An update checks only its own variant, so the customer can always fix or remove a line.
  - Create (`POST /store/carts` with `items`) is checked too: the ADR names three hooks, but this path would skip them (assumption, S11).
  - Complete: runs after the Culqi and receipt checks and before any charge. A cart that already has its order is not checked. "The server rejects; it never lowers a quantity silently."
  - Availability comes from the same function as `GET /store/variant-availability`.
- S12 — F4 request #868: "in development only, a way to see the link of auth.verification_requested and auth.password_reset". "Never in production: the code and token are credentials."

## Tasks

- [x] T1 — S1. Recheck of the payment corrections. Route: two read-only verifiers (L4, L5); fixes D1–D5 inline, verified (L10, L11). Merged: PR #19, 9588a4a.
- [x] T2 — S9. Catalog read routes. Route: delegated writer (owner preference: use the gentle-ai subagents). Branch `feat/f3c-catalog-read-routes`. Merged: PR #18, b64adba.
- [x] T3 — S10. Checkout routes, branch `feat/f3c-checkout-routes`. Route: two parallel writers with disjoint surfaces: T3a ubigeo, shipping-rates and delivery-estimate (S10.1, 4, 5); T3b sunat-billing `receipt_request`, its routes and the completion hook (S10.2, 3, 6). The parent edits the shared docs. Merged: PR #20, 5650399.
- [x] T4 — S11. Cart availability hooks. Route: one delegated writer, then an independent verifier. Merged: PR #21, 374a331.
- [ ] T4b — S12. Email links in development, branch `feat/f3c-dev-email-links`. Route: inline.
- [ ] T5 — S2. Complaints module and alerts, branch `feat/f3c-complaints`. Delegated writers, at most two at a time (the laptop is short of memory), then an independent verifier:
  - [x] T5a: module core, numbering, immutability, provider configuration (S2.1, 6, 8, 10). First.
  - T5b: filing, constancia and copy (S2.2–5).
  - T5c: admin API, answers and alerts (S2.7, 9).
- [ ] T6 — S3. Procurement module.
- [ ] T7 — S4. Manual billing adapter.
- [ ] T8 — S5. Nuevo RUS cap and boot check.
- [ ] T9 — S6. Admin extensions.
- [ ] T10 — Closing summary in Engram, format of #852; report its number.

## Pending

- P1 — Canceling a captured order goes through `refundPayment`, not `cancelPayment`, so the refund queue can still refuse it for a few seconds when Medusa's copy of a just-made refund is stale. The order is canceled, the rest is not returned, and `culqi_refund_failed` is logged. Low severity; related to F3b P39 and P47. ADR 0005 now says so.
- P2 — `toCentimos(amount)` runs before the failure logger (`culqi-payment/service.ts:157`): a refund with a fraction of a céntimo fails without a `culqi_refund_failed` line.
- P3 — An approved charge with the wrong amount clears the in-memory `unanswered` entry; a replaced session then relies on Culqi listing that charge (F3b P38, P45).
- P4 — If Telegram accepts a message but its answer times out, the report job can send it up to 4 more times (not proved).
- P5 — 200 bracketed ids make a URL of about 10 KB; a proxy with an 8 KB limit would refuse it. Check when the deployment is chosen (F5).
- P6 — With several sales channels on one key, availability reads the first channel that sells the product. The MVP has one channel and one location (ADR 0007).
- P7 — `spec-schemas` reads one schema per category, up to 200 at once (T2 review, R3-002). With 9 categories it does not matter; batch it if they grow.
- P8 — Daily report, low: a later pending refund larger than a rejected one, or one that matches two equal rejections, is taken for the retry, so the rejection shows only after the pending one completes. An orphan or duplicate charge with a partial refund says "devuélvelo" without the remaining amount (the line above shows what was returned). One charge with many rejected amounts can push others out of the 10 listed. Two rejections of different amounts, each followed by its own pending retry, can add one extra "comprueba" line: a false alarm (T1 review, R3-001 and R4-001); fix it by assigning each open refund to one rejection.
- P9 — Load the 2028 holidays before December 2027: the delivery estimate answers 500 for a year without any. It cannot detect a year loaded only in part.
- P10 — The receipt lock works within one process, like core's: no locking provider is configured (with F3b P36, P38, P39). A receipt change that waits more than 30 s for a completion answers 500.
- P11 — A NUL byte in a cart id answers 500 on the receipt and estimate routes, as core's own `GET /store/carts/:id` does. A shipping option with both a plain and a region-ruled PEN price shows the plain one in `shipping-rates`; the seed creates none.
- P12 — Every `receipt_required` refusal uses one of the 10 completion attempts per cart and hour (M13). The storefront should post the receipt before it completes.
- P13 — A charge that landed, whose answer was lost and whose product cannot be bought at the retry stays at Culqi without an order: the retry answers `variant_unavailable`. For a stock shortage core did the same before T4. New with T4: a product unpublished, deleted, moved out of the channel or to the Apple line, or with `manage_inventory` turned off, between the charge and the retry; before, that order would have been placed. Accepted: it needs both events within one checkout, and letting an unknown charge skip the check could charge for a withdrawn product. The daily report lists it as "Cobro sin pedido" (with F3b P43).

## Log

- L1 (2026-12-26) — Owner's request: deliverables S1–S6 "en este orden", with the working rules quoted in S7 and S8; inputs Engram #30, #548, #602, #852, #853, #854.
- L2 (2026-12-26) — F4 filed #855, #856 and #857: the custom store routes were never built. By S7 they go first; the orchestrator recorded the same order in Engram #860.
- L3 (2026-12-26) — Environment: `medusa db:create` rewrites `.env`, so the database was created with a scratch script. Migrated; seed layers reference, setup and catalog pass `seed-check`. The demo layer waits for `SEED_DEMO_PASSWORD`. The Medusa CLI reads `PORT` before it loads `.env`: use `pnpm dev --port 9001` (checked: health and admin answer 200).
- L4 (2026-12-26) — T1, d223417: independent verifier, 8 of 8 hunks PASS, no path to a double charge, an over-refund or a false refund record. With the fix reverted, exactly its 8 tests fail. 329 unit tests green. Follow-ups: P1–P3.
- L5 (2026-12-26) — T1, db31457: independent verifier, FAIL. `admin-alert.ts` and the report job retries PASS; 171 unit tests green, none covers these. To fix in the recheck PR, test-first (D1–D4 are regressions: the probes pass on e89ede5 and fail on main):
  - D1 (medium): the Redis outage watch ends on a successful `PING`, so when writes fail but `PING` answers (memory full, read-only replica) the owner is never told that the payment attempt cap is open (`owner-alerts.ts:41-46`). Watch a write instead.
  - D2 (medium): a pending refund smaller than a rejected one of the same charge is not shown, so the owner may refund both (`payment-report/classify.ts:261-264`).
  - D3 (medium): of several rejected refunds only the largest is shown (`classify.ts:157-161`).
  - D4 (low): rejections are matched to the newest completion first, which can leave a false "rechazada" (`classify.ts:147-155`). Sort completions oldest first.
  - D5 (low, older; F3b P51): a pending refund created before the rejection hides the rejection (`classify.ts:168`).
- L6 (2026-12-26) — T2 built: four routes, `parseBatchIds` (1–200 ids), the pure `variantAvailability` and `readVariantAvailability(container, variantIds, salesChannelId)`, reusable by the cart hooks. Offers are `null` until procurement. RED: 13 HTTP cases and both unit suites failed first. GREEN: unit 21, `catalog-routes` 17, `seed-all` 9, lint and typecheck clean. Against the seeded `medusa_f3c`: 19 products, 142 of 142 spec values, 8 reviews, 56 variants. `graphRows` moved to `src/lib/graph-rows.ts`. Risk: item 2 (the publication and sales channel filters keep hidden data hidden).
- L7 (2026-12-26) — T2, independent verifier: S9 PASS, no leak of draft, deleted, hidden or other-channel data. One defect fixed test-first: a NUL byte in an id answered 500, now 400. The HTTP fixture now holds another channel's stock, so the location filter is pinned. Medusa caches the availability read only when a caching module is registered; none is.
- L8 (2026-12-26) — T2 native review (risk, reliability): approved and acknowledged. R3-001 (empty sheet list) refuted: `listResolvedSpecs` returns `[]`. R3-002 → P7.
- L9 (2026-12-27) — Owner merged PR #18 and fixed the order: "1. El arreglo de db31457: las 4 regresiones del reporte diario y de la alerta de Redis. Toca dinero: verificador independiente. 2. El pedido #857 [...] 3. El pedido #856 [...] 4. Después: reclamos, compras, sunat-billing, widget NRUS y admin." "No commitees la carpeta .codegraph/ del worktree. Recordá levantar tu servidor con --port 9001 y no tocar el del 9000."
- L10 (2026-12-27) — T1 fix, branch `fix/f3c-payments-recheck`, test-first (8 unit tests RED, then GREEN):
  - D1: the watch writes to Redis (`probeStore`) instead of `PING`. Proved on an isolated Redis: out of memory and as a read-only replica, `PING` answers `PONG` and the write fails. The alert text now says "no responde o no puede guardar datos".
  - D2, D3, D5: every rejected refund that nothing replaced is listed, one per amount, beside the open ones. An open refund covers a rejection only when it is later.
  - D4: completions are matched oldest first.
  - One older test expected the pending refund to be left out beside a larger rejected one; it held D2 and now expects both.
  - Checks: unit 474 (report, alerts, api), `payment-report` 7, `throttle-core` 16, lint and typecheck clean. Risk: item 6 before the fix (no test caught it); money report, so an independent verifier runs.
- L11 (2026-12-27) — T1 fix, independent verifier: D1–D5 PASS; 678,695 random refund sets, no violation, while main violated the same rules tens of thousands of times; mutants of each fix are caught by the tests. One edge of D1 closed test-first: a completion refused by the cap writes nothing, so it no longer ends the outage watch. The rest → P8.
- L12 (2026-12-27) — T1 merged. Native review (risk, reliability, resilience) approved; its one warning → P8. T3 started after a read-only map of the slice; no owner decision was open.
- L13 (2026-12-27) — T3a and T3b built in parallel, test-first (RED: 9 shipping cases, 24 receipt cases, 3 unit suites). GREEN: `shipping-routes` 12, `cart-receipt` 24, `checkout-guards` 12, `culqi-checkout` 24, `payment-report` 7, `order-views` 10, module 19, unit 175, lint and typecheck clean. With the simulated Culqi, a completion refused with `receipt_required` sends no charge; after the receipt it charges once. The holiday guard is new: the service answers an early date for a year without holidays.
- L14 (2026-12-27) — Local runs: every HTTP test deletes `throttle:*` in Redis, so two HTTP suites at once break `checkout-guards`. Give each parallel run its own index, for example `REDIS_URL=redis://localhost:6379/2`.
- Risk of T3: item 3 (completion now refuses a cart without a receipt, as F4 asked) and item 4 (lock against completion).
- L15 (2026-12-27) — T3, independent verifier: S10 items 1–6 PASS. No path charges without an order, charges twice or blocks recovery: 3DS and a lost answer, each with the contact posted again in between, end with one charge and one order. No `fields=` query exposes the document. Its two proposed tests are added (lost charge, calendar end). The rest → P11, P12.
- L16 (2026-12-27) — Owner merged PR #20 and migrated the port 9000 database. T3's native assessment: medium, `under_budget`, no review due. T4 started. In core, `createCartWorkflow` has its own `validate` hook and takes items, so it is checked as well.
- L17 (2026-12-27) — T4 built by one writer, test-first (RED: unit suite, 22 HTTP cases). GREEN: unit 97, `cart-availability` 25, and `checkout-guards` 12, `culqi-checkout` 24, `cart-receipt` 25, `shipping-routes` 13, `payment-report` 7, `catalog-routes` 17, `seed-setup` 6, `seed-shipping` 7. Fixtures that sold variants with `manage_inventory` off now have stock. Two orders for the last unit: one order, one charge, and the loser is never charged. Where core answers first, without our codes: ADR 0007, decision 5. The Apple seed test now proves barriers 1 and 2 apart. Risk: item 3 (cart routes refuse what they accepted), item 4 (check before the charge).
- L18 (2026-12-27) — T4, independent verifier: S11 PASS. No store path skips the checks, no double charge, and a 3DS retry and a lost-answer retry for the last unit both end with one order and one charge. Corrections: the Apple seed test now stocks the variant, because at stock 0 it proved nothing about barrier 1 (L17 was wrong); the ADR says that core refuses an unchanged quantity without stock; P13 widened.
- L19 (2026-12-28) — Owner merged PR #21. T4b: a `dev-email` provider logs recipient, subject and links when `NODE_ENV` is exactly `development` and Resend is not set; it refuses to exist in production and never logs the text or `data`. RED then GREEN: unit 86. Live check on `medusa_f3c`: the link is printed. `medusa exec` runs without `NODE_ENV`, so it keeps the old provider. Risk: item 2 (credentials in a log), guarded twice.
- L20 (2026-12-28) — Correction: empty `TELEGRAM_*` variables in the shell do NOT disable Telegram; the values of `.env` still win. No message was sent by F3c: its test processes never use the real API, and its server ran for under a minute, away from 09:00. To run a second server safely: `TELEGRAM_API_URL=http://127.0.0.1:9` (checked: the alert fails locally).
- L21 (2026-12-28) — T5 started while PR #22 waits for its merge; the branch will be rebased onto the updated main before its PR. Forks closed with the safest reading (S2.3, 9, 10). The ADR 0006 texts about the retry job, n8n and the flood alert are superseded by ADR 0009.
- L22 (2026-12-28) — T5a done and read by the parent: unit 223, module 102, lint and typecheck clean. The unit suites were RED on the missing module; the integration spec was not run before the code (no RED). Decisions: 409 is `MedusaError.Types.CONFLICT`; transactions come from `baseRepository_.transaction`, because Biome cannot parse the parameter decorators of `@InjectTransactionManager`; the 15 generated writes are overridden on the prototype. Risk: items 1, 4 and 5.
