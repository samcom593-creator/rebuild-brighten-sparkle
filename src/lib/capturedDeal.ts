import type { Capture } from "@/lib/leadCapture";

type Caller = {firstName:string; lastName:string; phone:string; state:string; email?:string; dob?:string; leadSource:string};

// Explicit handoff, never spread a private application into a deal draft.
// The replacement email box is an instruction to send mail. Leave it alone.
export function capturedDeal(item:string, values:Capture, caller:Caller) {
  return {
    initialClient: {
      leadItem:item, id:values.client_id || undefined,
      firstName:values.first_name || caller.firstName, lastName:values.last_name || caller.lastName,
      phone:caller.phone, dob:values.date_of_birth ?? caller.dob ?? "",
      contactEmail:values.email ?? caller.email ?? "", state:values.state || caller.state,
    },
    initialDeal: {
      carrierName:values.pitch_carrier, product:values.pitch_product,
      monthlyPremium:values.pitch_price, draftDay:String(values.draft_day ?? ""),
      faceAmount:values.desired_coverage, leadSource:caller.leadSource,
    },
  };
}
export type DealSeed = ReturnType<typeof capturedDeal>;
