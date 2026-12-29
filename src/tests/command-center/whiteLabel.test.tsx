/**
 * The white-label proof (MP-319 rung 5): drawn for another brand, the screen
 * never carries the house brand, in its words, its labels or its links, and
 * it takes that brand's accent.
 */
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { supabase } from "@/integrations/supabase/client";
import { demoRow } from "@/lib/command-center/demoData";
import type { CcRow } from "@/lib/command-center/types";
import CommandCenterPage from "@/pages/command-center/CommandCenterPage";

type RpcFn = (fn: string, args?: Record<string, unknown>) => Promise<unknown>;
const rpc = vi.mocked(supabase.rpc as unknown as RpcFn);
const HOUSE_BRAND = /Galaxy|Apex/i;

function renderPage(entry = "/dashboard/command-center") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[entry]}>
        <CommandCenterPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** Everything a person can read, hear or follow. Shared component class names are not on screen. */
function perceived(container: HTMLElement): string {
  const attributes = ["aria-label", "title", "alt", "placeholder", "href", "src"];
  const labels = [...container.querySelectorAll("*")].flatMap((element) => attributes.map((name) => element.getAttribute(name) ?? ""));
  return [container.textContent, ...labels].join("\n");
}

const showRow = (row: Partial<CcRow>) => rpc.mockResolvedValue({ data: { ...demoRow, ...row }, error: null });

beforeEach(() => {
  rpc.mockReset();
});

describe("white label", () => {
  it("draws every section of the sample with no house brand anywhere", async () => {
    expect(demoRow.brand.brandingMode).toBe("white_label");
    const { container } = renderPage("/dashboard/command-center?demo=1");
    expect(await screen.findByRole("heading", { level: 1 })).toHaveTextContent("Summit Command Center");
    expect(screen.getByText("Sample data")).toBeInTheDocument();
    const sections = screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent);
    expect(sections).toEqual(["Waiting on you", "Agents", "Shipped", "Rooms", "Media"]);
    expect(perceived(container)).not.toMatch(HOUSE_BRAND);
  });

  it("keeps every link in the sample inside the sample", () => {
    renderPage("/dashboard/command-center?demo=1");
    for (const link of screen.getAllByRole("link")) expect(link).toHaveAttribute("href", "/dashboard/command-center?demo=1");
  });

  it("shows the plain title, not the house brand, when a white-label row has no name yet", async () => {
    showRow({ brand: { brandingMode: "white_label" } });
    const { container } = renderPage();
    expect((await screen.findByRole("heading", { level: 1 })).textContent).toBe("Command Center");
    expect(perceived(container)).not.toMatch(HOUSE_BRAND);
  });

  it("carries no house brand while loading, on an error or with no row", async () => {
    rpc.mockReturnValue(new Promise(() => {}));
    const loading = renderPage();
    expect(screen.getByRole("status", { name: "Loading" })).toBeInTheDocument();
    expect(perceived(loading.container)).not.toMatch(HOUSE_BRAND);
    loading.unmount();

    rpc.mockResolvedValue({ data: null, error: new Error("down") });
    const failed = renderPage();
    await screen.findByText("Could not load. Try again.");
    expect(perceived(failed.container)).not.toMatch(HOUSE_BRAND);
    failed.unmount();

    rpc.mockResolvedValue({ data: null, error: null });
    const empty = renderPage();
    await screen.findByText("No command center is set up for this account yet.");
    expect(perceived(empty.container)).not.toMatch(HOUSE_BRAND);
  });

  it("puts the row's own accent on the page root", async () => {
    showRow({ brand: { ...demoRow.brand, accent: "#0f766e" } });
    const { container } = renderPage();
    await screen.findByRole("heading", { level: 1 });
    expect((container.firstElementChild as HTMLElement).style.getPropertyValue("--cc-accent")).toBe("#0f766e");
  });
});
