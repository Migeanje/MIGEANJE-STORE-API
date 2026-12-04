import { defineConfig, loadEnv } from "@medusajs/framework/utils"
import { redisSetup } from "./src/config/redis"

loadEnv(process.env.NODE_ENV || "development", process.cwd())

const redis = redisSetup(process.env)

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
    },
  },
  modules: [
    ...redis.modules,
    { resolve: "./src/modules/specs" },
    { resolve: "./src/modules/editorial" },
    { resolve: "./src/modules/ubigeo-shipping" },
  ],
})
