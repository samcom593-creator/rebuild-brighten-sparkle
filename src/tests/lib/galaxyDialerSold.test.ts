// Sold on the Galaxy Dialer goes straight into Post a Deal (Sam 12-10). These pin what the deal form gets from the call:
// the person (name cased, phone as the form shows it, birth date as YYYY-MM-DD), the lead type when the line says it,
// and one row per person when the same Sold is known to the screen and to the server.
import { describe, expect, it } from "vitest";
import { dealLeadSource, nameCase, soldLeadFromCall, soldLeadFromServer, soldLeadsToPost, type SoldLead } from "@/lib/galaxyDialer";

describe("nameCase", () => {
  it("cases names a lead file wrote in capitals or lower case, and leaves mixed case alone", () => {
    expect(nameCase("DANIEL")).toBe("Daniel");
    expect(nameCase("mary-ann o'neil")).toBe("Mary-Ann O'Neil");
    expect(nameCase("McDonald")).toBe("McDonald");
    expect(nameCase("  ")).toBe("");
    expect(nameCase(null)).toBe("");
  });
});

describe("dealLeadSource", () => {
  it("maps the dialer line to the deal form's lead type only where it is plain", () => {
    expect(dealLeadSource("GXTXVET")).toBe("Veteran");
    expect(dealLeadSource("GXOHFEX")).toBe("FEX");
    expect(dealLeadSource("GXAZMTG")).toBe("Mortgage");
    expect(dealLeadSource("GXWIGEN")).toBe("");
    expect(dealLeadSource("GXILBEN")).toBe("");
  });
  it("falls back to the lead file name on the pool or an untyped line", () => {
    expect(dealLeadSource("GXPOOL", "Veterans-B")).toBe("Veteran");
    expect(dealLeadSource("GXPOOL", "FEX-A")).toBe("FEX");
    expect(dealLeadSource(null, "Mortgage Protection")).toBe("Mortgage");
    expect(dealLeadSource("GXPOOL", "Policyholders-InBook")).toBe("");
    // A typed line wins over the file: General stays for the agent to pick.
    expect(dealLeadSource("GXWIGEN", "Veterans-B")).toBe("");
  });
});

describe("soldLeadFromCall", () => {
  it("takes the person on the line, with the lead file filling what the dialer did not send", () => {
    const s = soldLeadFromCall(
      { lead_id: "444677", first_name: "DANIEL", last_name: "ROGERS", phone_number: "4145550127", state: "wi", campaign: "GXWIVET" },
      { phone10: "4145550127", lead: { date_of_birth: "3/4/1959", lead_type: "General-A" } },
      1000,
    );
    expect(s).toEqual({
      key: "4145550127", firstName: "Daniel", lastName: "Rogers", phone: "(414) 555-0127", dob: "1959-03-04",
      leadSource: "Veteran", state: "WI", callLogId: null, soldAt: 1000,
    });
  });
  it("prefers the dialer's own birth date, and keys by lead id when there is no phone", () => {
    const s = soldLeadFromCall({ lead_id: "9", first_name: "Ann", date_of_birth: "1950-12-01" }, { lead: { date_of_birth: "1/1/1940" } });
    expect(s?.key).toBe("lead:9");
    expect(s?.dob).toBe("1950-12-01");
    expect(s?.phone).toBe("");
  });
  it("is nothing without a lead", () => {
    expect(soldLeadFromCall(null, null)).toBeNull();
    expect(soldLeadFromCall({ first_name: "No id" }, null)).toBeNull();
  });
});

describe("soldLeadsToPost", () => {
  const server = [
    { id: "1055", first_name: "DANIEL", last_name: "R", phone10: "4145550127", state: "WI", campaign: "GXWIGEN", sold_at: "2026-12-10T23:54:27Z", date_of_birth: null, lead_type: "General-A" },
    { id: "277", first_name: "Brenda", last_name: "E", phone10: "6155550199", state: "TN", campaign: "GXPOOL", sold_at: "2026-12-10T18:16:01Z", date_of_birth: "1948-05-02", lead_type: "Veterans-A" },
  ];
  it("lists earlier Sold calls from the server, newest first, with their row id for Not a sale", () => {
    const rows = soldLeadsToPost([], server);
    expect(rows.map((r) => [r.firstName, r.callLogId, r.leadSource, r.dob])).toEqual([
      ["Daniel", "1055", "", ""],
      ["Brenda", "277", "Veteran", "1948-05-02"],
    ]);
  });
  it("shows the Sold just tapped once, keeping what the call knew and taking the server's row id", () => {
    const local: SoldLead = { ...soldLeadFromServer(server[0])!, dob: "1959-03-04", callLogId: null, soldAt: Date.parse("2026-12-10T23:54:30Z") };
    const rows = soldLeadsToPost([local], server);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ key: "4145550127", dob: "1959-03-04", callLogId: "1055" });
  });
  it("shows a tap the server has not heard about yet", () => {
    const local = soldLeadFromCall({ lead_id: "5", first_name: "Joe", phone_number: "6025550100" }, null, 5)!;
    expect(soldLeadsToPost([local], [])).toEqual([local]);
    expect(soldLeadsToPost([local], null)).toEqual([local]);
  });
});
