// Browser-only release fixture. Auth, route guards, queries and page components
// are the application code. Only the Supabase transport is substituted.
import { useEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { QueryClientProvider } from "@tanstack/react-query";
import { AuthProvider } from "@/hooks/useAuth";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import { LeadAccessGate } from "@/components/leads/LeadAccessGate";
import Dashboard from "@/pages/Dashboard";
import MyLeads from "@/pages/MyLeads";
import { queryClient } from "@/shared/api/queryClient";
import { startupEvidence } from "./startup-supabase";

declare const __STARTUP_BASELINE__: boolean;
const parameters = new URLSearchParams(location.search);
const target = parameters.get("target") === "leads" ? "/dashboard/my-leads" : "/dashboard";

function RouteEvidence() {
  const location = useLocation();
  useEffect(() => { startupEvidence.pathname = location.pathname; }, [location.pathname]);
  return null;
}

function MountedPage({ name, children }: { name: string; children: ReactNode }) {
  useEffect(() => {
    startupEvidence.mounts.push({ name, at: performance.now() });
  }, [name]);
  return children;
}

function Fixture() {
  const [started, setStarted] = useState(false);
  if (!started) return <button type="button" onClick={() => {
    startupEvidence.startedAt = performance.now();
    setStarted(true);
  }}>Open workspace</button>;
  return <QueryClientProvider client={queryClient}>
    <MemoryRouter initialEntries={[target]}>
      <AuthProvider>
        <RouteEvidence />
        <Routes>
          <Route path="/dashboard" element={<ProtectedRoute>
            <MountedPage name="dashboard"><Dashboard /></MountedPage>
          </ProtectedRoute>} />
          <Route path="/dashboard/my-leads" element={<ProtectedRoute>
            {__STARTUP_BASELINE__ ? <MountedPage name="leads"><MyLeads /></MountedPage>
              : <LeadAccessGate><MountedPage name="leads"><MyLeads /></MountedPage></LeadAccessGate>}
          </ProtectedRoute>} />
          <Route path="*" element={<div>Navigation completed</div>} />
        </Routes>
      </AuthProvider>
    </MemoryRouter>
  </QueryClientProvider>;
}

document.documentElement.classList.add("dark");
createRoot(document.getElementById("root")!).render(<Fixture />);
