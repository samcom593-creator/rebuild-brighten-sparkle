export const stages = {
  new: "New",
  reached: "Reached",
  quoted: "Quoted",
  application: "Application started",
  submitted: "Submitted",
  sold: "Sold",
  not_interested: "Not interested",
  bad_number: "Bad number",
} as const;
export type CallStage = keyof typeof stages;
export const stageKeys = Object.keys(stages) as CallStage[];
export function callStage(row:{status:string; attrs?:Record<string,unknown> | null}): CallStage {
  if (row.status === "do_not_call") return "not_interested";
  if (row.status === "sold" || row.status === "bad_number" || row.status === "not_interested") return row.status;
  const saved = row.attrs?.call_stage as CallStage;
  if (stageKeys.includes(saved)) return saved;
  return ["callback","appointment"].includes(row.status) ? "reached" : "new";
}
