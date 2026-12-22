import { typedPhone10 } from "@/lib/galaxyDialPad";
import { looseSupabase } from "@/lib/looseSupabase";

export async function prepareAssignedDial(itemId: string) {
  const {data,error} = await looseSupabase.rpc<{phone: string; revealed_at: string}>("galaxy_assigned_dial_prepare", {p_item:itemId});
  if (error) throw error;
  if (!data || !typedPhone10(data.phone) || !Number.isFinite(Date.parse(data.revealed_at))) throw new Error("No verified number.");
  return {phone10:typedPhone10(data.phone)!, revealedAt:data.revealed_at};
}

export async function finishAssignedDial(itemId: string, revealedAt:string, leadId:string, outcome:string, callbackAt?:Date, note?:string) {
  const {data,error} = await looseSupabase.rpc<{ok:boolean; waiting?:boolean}>("galaxy_assigned_dial_finish", {
    p_item:itemId,p_revealed_at:revealedAt,p_lead_id:leadId,p_outcome:outcome,p_callback_at:callbackAt?.toISOString() ?? null,p_note:note ?? null,
  });
  if (error) throw error;
  return data?.ok === true;
}

