import { ModuleProvider, Modules } from "@medusajs/framework/utils"
import DevEmailNotificationService from "./service"

export default ModuleProvider(Modules.NOTIFICATION, {
  services: [DevEmailNotificationService],
})
