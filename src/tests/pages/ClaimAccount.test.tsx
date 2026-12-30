import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Synthetic values only.
const TOKEN = "ab".repeat(32);
const calls: Array<{ fn: string; body: Record<string, unknown> }> = [];

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    functions: {
      invoke: (fn: string, options: { body: Record<string, unknown> }) => {
        calls.push({ fn, body: options.body });
        return Promise.resolve({ data: { ok: true, displayName: "Riley Rookie" }, error: null });
      },
    },
    auth: { signInWithPassword: () => Promise.resolve({ error: null }) },
  },
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import ClaimAccount from "@/pages/ClaimAccount";

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <ClaimAccount />
    </MemoryRouter>,
  );
}

function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

beforeEach(() => {
  calls.length = 0;
});

describe("Activate my login", () => {
  it("asks only for an email and a password when the link is personal, and sends the link with them", async () => {
    renderAt(`/claim?t=${TOKEN}`);
    expect(screen.getByText("This link is yours. Choose the email and password you will sign in with.")).toBeTruthy();
    expect(screen.queryByLabelText("Full name")).toBeNull();
    expect(screen.queryByLabelText("Phone number")).toBeNull();
    fill("Email to sign in with", "riley@example.test");
    fill("Create a password", "correct-horse-1");
    fill("Confirm password", "correct-horse-1");
    fireEvent.click(screen.getByRole("button", { name: "Activate my account" }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toEqual({ fn: "claim-account", body: { email: "riley@example.test", password: "correct-horse-1", token: TOKEN } });
    await waitFor(() => expect(screen.getByText("You're in, Riley.")).toBeTruthy());
  });

  it("treats a mangled link as no link: the ordinary form, and nothing is sent without a phone or code", async () => {
    renderAt("/claim?t=not-a-link");
    expect(screen.getByLabelText("Full name")).toBeTruthy();
    fill("Full name", "Riley Rookie");
    fill("Email to sign in with", "riley@example.test");
    fill("Create a password", "correct-horse-1");
    fill("Confirm password", "correct-horse-1");
    fireEvent.click(screen.getByRole("button", { name: "Activate my account" }));
    await waitFor(() => expect(screen.getByText("Add your phone number or your agent code so we can match you")).toBeTruthy());
    expect(calls).toHaveLength(0);
  });

  it("sends what was typed, and no link, from the ordinary page", async () => {
    renderAt("/claim");
    fill("Full name", "Riley Rookie");
    fill("Phone number", "602-867-5309");
    fill("Email to sign in with", "riley@example.test");
    fill("Create a password", "correct-horse-1");
    fill("Confirm password", "correct-horse-1");
    fireEvent.click(screen.getByRole("button", { name: "Activate my account" }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].body).toMatchObject({ fullName: "Riley Rookie", phone: "602-867-5309", email: "riley@example.test" });
    expect("token" in calls[0].body).toBe(false);
  });
});
