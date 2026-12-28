# Local development setup (Windows, no Docker)

Medusa runs on Windows with Node.js, a native PostgreSQL service and Redis inside WSL2. Docker stays deferred (Engram #30). Redis is required locally because the auth throttles fail closed without it (ADR 0004, Engram #561 R12).

## What you need

| Tool | Version | Runs on | Port |
|---|---|---|---|
| Node.js | 24 LTS (`.nvmrc`) | Windows | — |
| pnpm | 12 | Windows | — |
| PostgreSQL | 17 | Windows service `postgresql-x64-17` | 5432 |
| Redis | 7 (Ubuntu package) | WSL2, distro `Ubuntu-24.04` | 6379 |
| GitHub CLI | any | Windows | — |

Why these versions:

- **Node.js.** `@medusajs/medusa` 2.22.7 declares `engines.node` `>=22.22.0`, stricter than the installation guide (v20.19+ or v22.12+, LTS only). The package wins. Node 24 is LTS and satisfies it.
- **PostgreSQL.** The Medusa docs set no minimum version; their Docker example uses 15. Version 17 is a conservative supported major.
- **Redis.** Ubuntu 24.04 ships Redis 7, the line Medusa's Docker example uses.

## Quick path

### 1. Ubuntu and Redis in WSL2

In PowerShell:

```powershell
wsl --install -d Ubuntu-24.04
```

It asks for a Linux user and password. Then, in the Ubuntu terminal:

```bash
sudo apt update && sudo apt install -y redis-server
sudo systemctl enable --now redis-server
redis-cli ping
```

`redis-cli ping` answers `PONG`. Ubuntu 24.04 on WSL runs systemd by default, so the service starts with the distro. Windows reaches it on `localhost:6379`.

### 2. Keep Ubuntu running

WSL shuts a distro down 15 seconds after its last terminal closes (`instanceIdleTimeout`, [WSL settings](https://learn.microsoft.com/en-us/windows/wsl/wsl-config)); systemd services do not keep it alive. Redis stops with it.

Create `%UserProfile%\.wslconfig`:

```ini
[general]
instanceIdleTimeout=-1
```

The setting applies to every WSL distro and takes effect after `wsl --shutdown`.

**After every Windows restart**, start Ubuntu once before working:

```powershell
wsl -d Ubuntu-24.04 -e true
```

### 3. PostgreSQL 17

In PowerShell:

```powershell
winget install --id PostgreSQL.PostgreSQL.17 --exact
```

winget runs the EnterpriseDB installer silently (`--mode unattended`), so it asks nothing. The result:

- service `postgresql-x64-17`, automatic start, port 5432;
- superuser `postgres` with the installer's default password, **`postgres`**;
- connections accepted only from `127.0.0.1` and `::1` (`pg_hba.conf`).

Change the default password. In PowerShell:

```powershell
& "C:\Program Files\PostgreSQL\17\bin\psql.exe" -U postgres -h localhost
```

Then, at the `postgres=#` prompt, run `\password postgres` and exit with `\q`. Keep the new password for your local `.env`.

Add the tools to your user `PATH`, then open a new terminal:

```powershell
$p = [Environment]::GetEnvironmentVariable("Path","User"); [Environment]::SetEnvironmentVariable("Path", "$p;C:\Program Files\PostgreSQL\17\bin", "User")
```

### 4. GitHub CLI

```powershell
gh auth login
```

Choose GitHub.com, HTTPS and the browser login. Pull requests are opened with `gh`.

### 5. Environment files

Create two files at the repository root. Both are git-ignored; never commit them. Replace every `<placeholder>`.

`.env`, for the development server:

```ini
DATABASE_URL=postgres://postgres:<password>@localhost:5432/migeanje_store
STORE_CORS=http://localhost:3000
ADMIN_CORS=http://localhost:5173,http://localhost:9000
AUTH_CORS=http://localhost:3000,http://localhost:5173,http://localhost:9000
JWT_SECRET=<long-random-string>
COOKIE_SECRET=<another-long-random-string>
REDIS_URL=redis://localhost:6379
STOREFRONT_URL=http://localhost:3000
STOREFRONT_SERVER_SECRET=<third-long-random-string>
# Optional in development; required in production:
# RESEND_API_KEY=<resend-api-key>
# RESEND_FROM=Migeanje Store <hola@your-verified-domain>
# Optional in development; CULQI_SECRET_KEY is required in production:
# CULQI_SECRET_KEY=sk_test_<key>
# CULQI_API_URL=http://localhost:<port>
# CULQI_LIVE_ENABLED=true
# Optional in development, both or neither; required in production:
# TELEGRAM_BOT_TOKEN=<bot-token>
# TELEGRAM_PAYMENTS_CHAT_ID=<chat-id>
# Optional in development; required in production:
# BUSINESS_LEGAL_NAME=<legal-name>
# BUSINESS_RUC=<11-digit-ruc>
# BUSINESS_ADDRESS=<fiscal-address>
SEED_DEMO_PASSWORD=<demo-password>
```

- `3000` is the storefront's Next.js dev server; `5173` and `9000` serve the Medusa admin.
- `REDIS_URL` stores sessions in Redis (customers 7 days, admin users 10 hours) and turns on the Redis event bus (`src/config/redis.ts`). Without it, development keeps sessions in memory and uses the local event bus; production refuses to boot without it. Development also needs Redis running: the sign-in, registration and reset throttles refuse requests when Redis is unreachable (ADR 0004 point 8).
- `STOREFRONT_URL` is the base of the links in verification and password-reset emails. Production requires an `https` URL.
- `STOREFRONT_SERVER_SECRET` is the credential the storefront server sends in `x-storefront-secret`. Only requests carrying it may forward the customer's IP in `X-Forwarded-For` (decision D9). Without it, every request is counted by its own address. The storefront uses the same value. Production requires at least 32 characters (`src/config/storefront.ts`).
- `RESEND_API_KEY` and `RESEND_FROM` send customer emails through Resend. Set both or neither. Without them, the development server prints each email's recipient, subject and links in its console, so you can open the link to confirm an account or reset a password. Production refuses to boot without them.
- `TELEGRAM_BOT_TOKEN` and `TELEGRAM_PAYMENTS_CHAT_ID` send the owner's alerts (channel `admin-alert`) to a Telegram chat through the Bot API (`src/config/notification.ts`). Set both or neither. Without them, development logs the alerts through the local notification provider. Production refuses to boot without them. With them in `.env`, the development server posts real messages to that chat.
- `TELEGRAM_API_URL` points at a simulated Telegram. Only `localhost` or a loopback address is accepted, never in production. The integration tests load `.env` as well as `.env.test`, so under `NODE_ENV=test` the Telegram provider is registered only with this variable set; otherwise alerts are logged. Leave it unset to reach the real API from development or production.
- `CULQI_SECRET_KEY` registers the Culqi payment provider `pp_culqi_culqi` (`src/config/culqi.ts`). Without it, development and test run without Culqi payments, and production refuses to boot. It must start with `sk_test_` or `sk_live_`. The seed's `setup` layer adds the provider to the Perú region when it is registered, so run it again after setting the key. `seed-check.ts` fails while that region has any other payment provider, such as `pp_system_default`, because an order could be completed without paying; remove it in the admin.
- `CULQI_LIVE_ENABLED` must be exactly `true` to accept an `sk_live_` key. Turn it on only when `STOREFRONT_SERVER_SECRET` and client IP forwarding are in place; the boot logs an error otherwise.
- `CULQI_API_URL` points the provider at a simulated Culqi. Only `localhost` or a loopback address (`127.0.0.1`, `[::1]`) is accepted, never with a live key or in production. Leave it unset to reach the real API.
- `BUSINESS_LEGAL_NAME`, `BUSINESS_RUC` and `BUSINESS_ADDRESS` identify the provider on every Hoja de Reclamación (trade name "Migeanje Store", `src/config/complaints.ts`). Production refuses to boot without all three; elsewhere a missing one is stored as empty. An invalid RUC check digit stops the boot in every environment.
- Yape is off in code; no variable turns it on (ADR 0009, M23).
- `SEED_DEMO_PASSWORD` is the password of the public demo account `demo@migeanje.pe` (8 to 128 characters). Only the seed's demo layer reads it; it refuses to run without it and when `NODE_ENV` is `production`.
- Generate each secret with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.

`.env.test`, for the integration tests (the test runners create and drop their own databases on this server):

```ini
DB_HOST=localhost
DB_PORT=5432
DB_USERNAME=postgres
DB_PASSWORD=<password>
```

The HTTP suite reaches Redis at `REDIS_URL`, or at `redis://localhost:6379` when it is not set, so Ubuntu must be running.

### 6. Database and admin user

```powershell
pnpm install
pnpm medusa db:setup --db migeanje_store
pnpm medusa user -e <your-email> -p <admin-password>
```

`db:setup` creates the database, runs the migrations and syncs module links. Then seed it; the seed is idempotent, so running it again changes nothing:

```powershell
pnpm medusa exec ./src/scripts/seed.ts
pnpm medusa exec ./src/scripts/seed-check.ts
```

Without arguments the seed runs every layer, in this order: `reference` (ubigeo tree, holidays, refund reasons), `setup` (store, region, taxes, stock location, shipping, publishable API key), `catalog` (categories, brands, products, specs, rubrics, reviews) and `demo` (stock, demo customer and addresses). Name layers to run only those, for example `pnpm medusa exec ./src/scripts/seed.ts reference setup catalog` (what production runs: the demo layer is refused there). `seed-check.ts` is read-only, takes the same layer arguments and exits non-zero when a count or the Apple line check fails. The first run logs the public publishable API key; the storefront needs it.

Then `pnpm dev` serves the API on `http://localhost:9000` and the admin on `http://localhost:9000/app`.

## Check it works

Open a new PowerShell terminal:

| Command | Expected |
|---|---|
| `node -v` | `v24.x` |
| `pnpm -v` | `12.x` |
| `psql --version` | `psql (PostgreSQL) 17.x` |
| `psql -U postgres -h localhost -c "select 1"` | asks for your password, prints `1` |
| `wsl -d Ubuntu-24.04 -e redis-cli ping` | `PONG` |
| `gh auth status` | `Logged in to github.com` |

## Troubleshooting

- **Medusa cannot connect to Redis.** Ubuntu is not running, usually after a Windows restart. Run `wsl -d Ubuntu-24.04 -e true`.
- **`wsl` opens the wrong distro.** Docker Desktop may have made `docker-desktop` the default. Always pass `-d Ubuntu-24.04`, or run `wsl --set-default Ubuntu-24.04`.
- **psql warns about the console code page (850 vs 1252).** Harmless; it only affects how accented characters display in that console. Run `chcp 1252` before `psql` to silence it.
- **Another PostgreSQL already runs on this machine.** Keep it on its own port and data directory; Medusa's uses 5432. To reach the other one, pass its port, for example `psql -p 5433`. A `psql` 17 client connects to older servers.
