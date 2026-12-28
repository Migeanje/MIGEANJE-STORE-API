import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { complaintSheetView } from "../../../../emails/complaint-sheet"
import { COMPLAINTS_MODULE } from "../../../../modules/complaints"
import type ComplaintsModuleService from "../../../../modules/complaints/service"

/**
 * The constancia: the number plus the token from the header, during the first
 * hour. The token is a random UUID (122 bits), so it gets no throttle: nobody
 * can guess one within its hour.
 */
export const GET = async (req: MedusaRequest, res: MedusaResponse) => {
  const complaints =
    req.scope.resolve<ComplaintsModuleService>(COMPLAINTS_MODULE)
  const complaint = await complaints.retrieveForConstancia(
    req.params.number,
    String(req.headers["x-complaint-access-token"] ?? ""),
  )
  res.status(200).json({
    complaint: {
      ...complaintSheetView(complaint),
      copy_sent_at: complaint.copy_sent_at,
    },
  })
}
