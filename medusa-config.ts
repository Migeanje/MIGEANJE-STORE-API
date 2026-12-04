import { defineConfig, loadEnv } from "@medusajs/framework/utils"
import { notificationSetup } from "./src/config/notification"
import { redisSetup } from "./src/config/redis"

loadEnv(process.env.NODE_ENV || "development", process.cwd())

const redis = redisSetup(process.env)
const notification = notificationSetup(process.env)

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
    { resolve: "./src/modules/specs" },
    { resolve: "./src/modules/editorial" },
    { resolve: "./src/modules/ubigeo-shipping" },
  ],
})
