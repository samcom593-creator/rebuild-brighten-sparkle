import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DealReferralRows } from "@/components/deals/DealReferralRows";
import { validReferrals } from "@/lib/dealReferrals";

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc } }));

describe("Who else should we help?", () => {
  beforeEach(() => rpc.mockReset());

  it("counts only rows with a first name and a ten-digit phone, three at most", () => {
    expect(validReferrals([
      { first_name: " Dana ", phone: "(602) 555-0142" }, { first_name: "", phone: "6025550143" },
      { first_name: "Short", phone: "555-0142" }, { first_name: "B", phone: "6025550144" },
      { first_name: "C", phone: "6025550145" }, { first_name: "D", phone: "6025550146" },
    ])).toEqual([
      { first_name: "Dana", phone: "6025550142" }, { first_name: "B", phone: "6025550144" }, { first_name: "C", phone: "6025550145" },
    ]);
  });

  it("stays optional, saves the names to the agent's pipeline, and says how many went in", async () => {
    rpc.mockResolvedValue({ data: { ok: true, added: 2, skipped: 0 }, error: null });
    render(<DealReferralRows dealId="deal-1" />);
    const save = screen.getByRole("button", { name: "Save to my pipeline" });
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Referral 1 first name"), { target: { value: "Dana" } });
    fireEvent.change(screen.getByLabelText("Referral 1 phone"), { target: { value: "602-555-0142" } });
    fireEvent.click(screen.getByRole("button", { name: /Add another/ }));
    fireEvent.change(screen.getByLabelText("Referral 2 first name"), { target: { value: "Lee" } });
    fireEvent.change(screen.getByLabelText("Referral 2 phone"), { target: { value: "6025550143" } });
    fireEvent.click(screen.getByRole("button", { name: /Add another/ }));
    expect(screen.queryByRole("button", { name: /Add another/ })).toBeNull();
    fireEvent.click(save);
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("deal_add_referrals", {
      p_deal_id: "deal-1", p_people: [{ first_name: "Dana", phone: "6025550142" }, { first_name: "Lee", phone: "6025550143" }],
    }));
    expect(await screen.findByText("2 saved to your pipeline.")).toBeVisible();
    expect(screen.getByLabelText("Referral 1 first name")).toHaveValue("");
  });

  it("tells the agent plainly when nothing was added or the save failed, and keeps what they typed", async () => {
    rpc.mockResolvedValueOnce({ data: { ok: true, added: 0, skipped: 1 }, error: null });
    render(<DealReferralRows dealId="deal-2" />);
    fireEvent.change(screen.getByLabelText("Referral 1 first name"), { target: { value: "Dana" } });
    fireEvent.change(screen.getByLabelText("Referral 1 phone"), { target: { value: "6025550142" } });
    fireEvent.click(screen.getByRole("button", { name: "Save to my pipeline" }));
    expect(await screen.findByText("Already in your pipeline or on the do-not-call list. Nothing added.")).toBeVisible();
    rpc.mockResolvedValueOnce({ data: null, error: { message: "boom" } });
    fireEvent.click(screen.getByRole("button", { name: "Save to my pipeline" }));
    expect(await screen.findByText("Referrals were not saved. Add them in your pipeline.")).toBeVisible();
    expect(screen.getByLabelText("Referral 1 first name")).toHaveValue("Dana");
  });

  it("takes a pasted +1 number, and keeps an unfinished row on screen instead of erasing it", async () => {
    rpc.mockResolvedValue({ data: { ok: true, added: 1, skipped: 0 }, error: null });
    render(<DealReferralRows dealId="deal-3" />);
    fireEvent.change(screen.getByLabelText("Referral 1 first name"), { target: { value: "Dana" } });
    fireEvent.change(screen.getByLabelText("Referral 1 phone"), { target: { value: "+1 (602) 555-0142" } });
    fireEvent.click(screen.getByRole("button", { name: /Add another/ }));
    fireEvent.change(screen.getByLabelText("Referral 2 first name"), { target: { value: "Lee" } });
    fireEvent.change(screen.getByLabelText("Referral 2 phone"), { target: { value: "555-0143" } });
    expect(screen.getByText("Each referral needs a first name and a 10-digit phone number.")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Save to my pipeline" }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("deal_add_referrals", {
      p_deal_id: "deal-3", p_people: [{ first_name: "Dana", phone: "6025550142" }],
    }));
    expect(await screen.findByText("1 saved to your pipeline.")).toBeVisible();
    expect(screen.getByLabelText("Referral 1 first name")).toHaveValue("Lee");
    expect(screen.getByLabelText("Referral 1 phone")).toHaveValue("555-0143");
  });
});
