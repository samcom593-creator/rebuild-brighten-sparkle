// Owner view of every Sold on the dialer (Sam 12-10): not posted first, with what Ethos shows; posted in green.
import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc } }));
import { DialerSalesCard } from "@/components/dialer/DialerSalesCard";

describe("Sold on the dialer (owner)", () => {
  it("lists each Sold with where its deal stands", async () => {
    rpc.mockResolvedValue({ error: null, data: { days: 14, sales: [
      { id: "2", sold_at: "2026-12-10T18:16:01Z", agent: "Jontay Taylor", client: "Brenda E.", state: "TN", campaign: "GXPOOL", talk_seconds: null, deal: null, dismissed: null, ethos: { code_holder: "Jontay Taylor", bucket: "started", monthly: null, on_site: false } },
      { id: "1", sold_at: "2026-12-10T23:54:27Z", agent: "Izayah Bland", client: "Daniel R.", state: "WI", campaign: "GXWIGEN", talk_seconds: 5938, dismissed: null, ethos: null,
        deal: { id: "d", posted_by: "Izayah Bland", carrier: "Ethos", monthly: 134, annual: 1608, posted_at: "2026-12-11T01:47:07Z", partner: "Aisha Kebbeh", partner_portal: true } },
    ] } });
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><DialerSalesCard days={14} /></QueryClientProvider>);
    expect(await screen.findByText("Sold on the dialer · last 14 days · 2 sold · 1 posted · 1 not posted")).toBeInTheDocument();
    expect(rpc).toHaveBeenCalledWith("galaxy_owner_dialer_sales", { p_days: 14 });
    const rows = screen.getAllByRole("row").slice(1);
    expect(within(rows[0]).getByText("Not posted · Ethos: application started, not submitted, under Jontay Taylor's code")).toBeInTheDocument();
    expect(rows[0]).toHaveClass("gda__sale--open");
    const posted = within(rows[1]).getByText("Posted · Ethos · $134 a month ($1,608 a year) · through Aisha Kebbeh's portal");
    expect(posted).toHaveClass("is-money");
  });
});
