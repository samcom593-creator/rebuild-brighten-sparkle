import { ConfirmProvider } from "@/hooks/useConfirm";
import React from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { TooltipProvider } from "@/components/ui/tooltip";
import { TeamList } from "@/components/team/TeamList";
import { RecruitingWorklist } from "@/components/pipeline/worklist/RecruitingWorklist";
import RecruitingPipeline from "@/pages/RecruitingPipeline";
import RecruitPipeline from "@/pages/RecruitPipeline";
import { rosterRow } from "@/tests/helpers/teamRosterFixtures";
import { people } from "./data";

const scene = new URLSearchParams(location.search).get("scene") ?? "team";
const query = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
const members = people.map((person) => ({ row: rosterRow({
  agent_id: person.id, full_name: person.name, phone: person.phone, license_status: person.license_status, license_progress: person.license_status,
}), facts: null }));
const view = scene === "team" ? <TeamList members={members} status="ready" onRetry={() => {}}
  factsState="none" todayKey="2026-12-04" myAgentId={null} showUpline={false} selectedId={null}
  onOpenPerson={() => {}} profileState="ready" />
  : scene === "pipeline" ? <RecruitingPipeline />
  : scene === "hires" ? <RecruitPipeline /> : <RecruitingWorklist />;
createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={query}><MemoryRouter initialEntries={["/?queue=all_open"]}>
    <ConfirmProvider><TooltipProvider><main className="mx-auto max-w-7xl p-3 sm:p-6">{view}</main></TooltipProvider></ConfirmProvider>
  </MemoryRouter></QueryClientProvider>,
);
