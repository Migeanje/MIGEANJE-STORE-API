import { defineConfig, loadEnv } from "@medusajs/framework/utils"
import { complaintsSetup } from "./src/config/complaints"
import { culqiSetup } from "./src/config/culqi"
import { notificationSetup } from "./src/config/notification"
import { redisSetup } from "./src/config/redis"
import { REGIME_CONFIG } from "./src/config/regime"
import { storefrontSetup } from "./src/config/storefront"

loadEnv(process.env.NODE_ENV || "development", process.cwd())

const redis = redisSetup(process.env)
const notification = notificationSetup(process.env)
const culqi = culqiSetup(process.env)
const complaints = complaintsSetup(process.env)
// Only the production guard matters here: it refuses to boot without a secret.
storefrontSetup(process.env)

module.exports = defineConfig({
  projectConfig: {
    databaseUrl: process.env.DATABASE_URL,
    redisUrl: redis.redisUrl,
    sessionOptions: redis.sessionOptions,
    http: {
      storeCors: process.env.STORE_CORS!,
      adminCors: process.env.ADMIN_CORS!,
      authCors: process.env.AUTH_CORS!,
      jwtSecret: process.env.JWT_SECRET,
      cookieSecret: process.env.COOKIE_SECRET,
      // Customers must verify their email before signing in (ADR 0004 point 5).
      authVerificationsPerActor: {
        customer: [{ entity_type: "email", auth_provider: "emailpass" }],
      },
    },
  },
  modules: [
    ...redis.modules,
    ...notification.modules,
    ...culqi.modules,
    { resolve: "./src/modules/specs" },
    { resolve: "./src/modules/editorial" },
    { resolve: "./src/modules/ubigeo-shipping" },
    { resolve: "./src/modules/complaints", options: complaints },
    {
      resolve: "./src/modules/sunat-billing",
      options: { facturas: REGIME_CONFIG.facturas },
    },
    {
      resolve: "./src/modules/procurement",
      options: { marketplaceSuppliers: REGIME_CONFIG.marketplaceSuppliers },
    },
  ],
})
