import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import ClientService from "@/pages/ClientService";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { functions: { invoke } } }));

const policy = "https://example.com/policy-review";
const coverage = "https://example.com/coverage";
const quote = "https://example.com/quote";

function open(entry = "/client-service") {
  render(<MemoryRouter initialEntries={[entry]}><ClientService /></MemoryRouter>);
}

beforeEach(() => {
  invoke.mockReset();
  invoke.mockImplementation(async (_function: string, { body }: { body: { action: string; state?: string } }) => ({
    data: body.action === "callback" ? { ok: true } : {
      ok: true,
      links: body.state === "AZ" ? { policy, coverage } : { policy },
      quote: body.state === "AZ" ? quote : null,
    },
    error: null,
  }));
});

describe("Client Service", () => {
  it("offers direct policy booking before asking for contact information", async () => {
    open();
    expect(await screen.findByRole("link", { name: "Book my 15-minute policy review" })).toHaveAttribute("href", `${policy}?utm_source=client_service&utm_medium=website&utm_campaign=policy`);
    expect(screen.queryByLabelText("State of residence")).toBeNull();
    expect(screen.queryByLabelText("Email")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Request a callback" }));
    expect(screen.getByLabelText("State of residence")).toBeVisible();
    expect(screen.getByLabelText("Email")).toBeVisible();
  });

  it("opens a coverage link in the right intent and clears the prior state's sales links immediately", async () => {
    open("/client-service?intent=coverage");
    const state = screen.getByLabelText("State of residence");
    expect(screen.queryByRole("link", { name: "Get a quote through Ethos" })).toBeNull();
    fireEvent.change(state, { target: { value: "AZ" } });
    expect(await screen.findByRole("link", { name: "Choose a time with Sam" })).toHaveAttribute("href", `${coverage}?utm_source=client_service&utm_medium=website&utm_campaign=coverage`);
    expect(screen.getByRole("link", { name: "Get a quote through Ethos" })).toHaveAttribute("href", quote);
    fireEvent.change(state, { target: { value: "CA" } });
    expect(screen.queryByRole("link", { name: "Choose a time with Sam" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Get a quote through Ethos" })).toBeNull();
    expect(await screen.findByText("Request a callback and we’ll review your request.")).toBeVisible();
  });
});
