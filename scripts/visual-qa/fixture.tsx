import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Link, MemoryRouter, Route, Routes } from "react-router-dom";
import { ArrowRight, Trophy } from "lucide-react";
import { PageHeader } from "../../src/components/ui/page-header";
import { Button } from "../../src/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../../src/components/ui/card";
import { WinActionButton } from "../../src/components/celebrations/WinActionButton";
import { DealCelebration } from "../../src/components/celebrations/DealCelebration";
import { HireCelebration } from "../../src/components/celebrations/HireCelebration";
import { TrophyProgressionView } from "../../src/components/awards/TrophyProgression";
import { TROPHY_LEVELS } from "../../src/lib/trophyProgression";
import { LeadAccessGate } from "../../src/components/leads/LeadAccessGate";
import "../../src/styles/delight.css";
import "../../src/styles/galaxy-workspace.css";
import "./fixture.css";

// Rendering-only fixture: synthetic navigation and hook results, never sign-in,
// database records, provider calls or send actions.
const params = new URLSearchParams(location.search);
const scene = params.get("scene") ?? "overview";
document.documentElement.className = params.get("theme") === "dark" ? "dark" : "light";

const levels = TROPHY_LEVELS.map((level) => {
  const amount = level.period === "day" ? 3400 : level.period === "week" ? 8700 : 18600;
  return {
    ...level, amount, reached: amount >= level.threshold,
    remaining: Math.max(0, level.threshold - amount), percent: Math.min(100, amount / level.threshold * 100),
    window: level.period === "day" ? "Today · Nov 27" : level.period === "week" ? "Nov 23 – Nov 27" : "Nov 1 – Nov 27",
  };
});
const deal = { key: "synthetic-deal", count: 1, annualPremium: 3600, agentCounts: { "synthetic-agent": 1 } };
const hireRows = [
  { name: "Alexandria Montgomery", licensed: true, code: "TEST1008" },
  { name: "Jordan Lee", licensed: false, code: null },
  { name: "Taylor Morgan", licensed: true, code: "TEST1010" },
  { name: "Cameron Rhodes", licensed: false, code: null },
];
const hires = {
  key: "synthetic-hires",
  hires: hireRows.map((row, index) => ({
    id: `synthetic-hire-${index}`, hiredAt: 0, displayName: row.name, firstName: row.name.split(" ")[0],
    agentCode: row.code, licensed: row.licensed, onboardingStage: null, managerIds: ["synthetic-manager"],
  })),
};

function SyntheticLeadInventory() {
  useEffect(() => {
    const previous = Number(document.documentElement.dataset.syntheticLeadMounts ?? "0");
    document.documentElement.dataset.syntheticLeadMounts = String(previous + 1);
  }, []);
  return <section className="space-y-3 p-4 sm:p-6" data-testid="synthetic-lead-inventory">
    <h1 className="text-3xl font-bold">My Leads</h1>
    <p>This synthetic inventory mounted after the real access gate allowed it.</p>
    <p>No client records or lead requests are used in this fixture.</p>
  </section>;
}

function LeadAccessFixture() {
  return <MemoryRouter initialEntries={["/dashboard/my-leads"]}>
    <div className="apex-app-shell galaxy-workspace visual-qa-workspace" data-lead-access-fixture>
      <div className="apex-main-canvas" id="visual-qa-root">
        <div className="apex-content-frame">
          <p className="px-4 pt-4 text-sm text-muted-foreground">Synthetic lead-access verification · no account data</p>
          <Routes>
            <Route path="/dashboard/my-leads" element={<LeadAccessGate><SyntheticLeadInventory /></LeadAccessGate>} />
            <Route path="/dashboard" element={<section className="space-y-3 p-4 sm:p-6">
              <h1 className="text-3xl font-bold">Home</h1>
              <p>Home navigation remains available while lead requirements are incomplete.</p>
              <Button asChild className="min-h-11"><Link to="/dashboard/my-leads">Open My Leads</Link></Button>
            </section>} />
          </Routes>
        </div>
      </div>
    </div>
  </MemoryRouter>;
}

function Fixture() {
  const [dealVisible, setDealVisible] = useState(true);
  const [hireVisible, setHireVisible] = useState(true);
  const [lastAction, setLastAction] = useState<string | null>(null);
  return (
    <MemoryRouter>
      <div className="apex-app-shell galaxy-workspace visual-qa-workspace">
        <main className="apex-main-canvas" id="visual-qa-root">
          <div className="apex-content-frame">
            <div className="apex-page-slot galaxy-page">
              <PageHeader
                eyebrow="Synthetic UI verification"
                icon={<Trophy />}
                title="Wins & recognition"
                subtitle="Local rendering only. No account data or external requests."
                primaryAction={<WinActionButton kind="deal" onClick={() => setLastAction("deal")} />}
                secondaryActions={<WinActionButton kind="hire" onClick={() => setLastAction("hire")} />}
              />
              <div className="visual-qa-control-grid">
                <Card>
                  <CardHeader>
                    <CardTitle>Shared actions</CardTitle>
                    <CardDescription>Expanded, collapsed and disabled controls.</CardDescription>
                  </CardHeader>
                  <CardContent className="visual-qa-actions">
                    <WinActionButton kind="hire" onClick={() => setLastAction("hire")} />
                    <WinActionButton kind="deal" onClick={() => setLastAction("deal")} />
                    <div className="visual-qa-icon-actions">
                      <WinActionButton kind="hire" compact />
                      <WinActionButton kind="deal" compact />
                      <Button disabled>Saving…</Button>
                    </div>
                  </CardContent>
                </Card>
                <Card>
                  <CardHeader>
                    <CardTitle>One clear next step</CardTitle>
                    <CardDescription>Primary and secondary controls share the same visual hierarchy.</CardDescription>
                  </CardHeader>
                  <CardContent className="visual-qa-actions">
                    <Button onClick={() => setLastAction("continue")}>Continue <ArrowRight aria-hidden="true" /></Button>
                    <Button variant="outline">Review details</Button>
                    <Button variant="ghost">Save for later</Button>
                  </CardContent>
                </Card>
              </div>
              {lastAction && <p role="status">Synthetic action: {lastAction}</p>}
              <TrophyProgressionView levels={levels} />
            </div>
          </div>
          {(scene === "deal" || scene === "both") && dealVisible && <DealCelebration batch={deal} agentNames={{ "synthetic-agent": "Alexandria Montgomery" }} onDismiss={() => setDealVisible(false)} />}
          {(scene === "hire" || scene === "both") && hireVisible && <HireCelebration batch={hires} managerNames={{ "synthetic-manager": "Jordan Taylor-Montgomery" }} onDismiss={() => setHireVisible(false)} />}
        </main>
      </div>
      {scene === "overview" && <section className="visual-qa-public" aria-label="Public and applicant control compatibility">
        <Card>
          <CardHeader><CardTitle>Your next step</CardTitle><CardDescription>Shared controls outside the authenticated shell.</CardDescription></CardHeader>
          <CardContent className="visual-qa-public-actions"><Button>Continue application</Button><Button variant="outline">Review application</Button></CardContent>
        </Card>
      </section>}
    </MemoryRouter>
  );
}

createRoot(document.getElementById("root")!).render(scene.startsWith("leads-") ? <LeadAccessFixture /> : <Fixture />);
