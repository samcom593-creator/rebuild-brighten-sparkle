import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CALL_OUTCOMES, DIALER_AGENT_URL, DIALER_API_URL, DIALER_FRAME_ALLOW, DIALER_ORIGIN, PENDING_MS, callView, campaignLabel, dialerCommandFields,
  dialerDateTime, dialerLoginFields, fillScript, formatCallClock, leadAge, leadName, plainAlert, postDialerLogin, scriptForScreen, sendDialerCommand, spokenName,
  type DialerState, type DialerStatus,
  campaignStanding,
  campaignStates,
  dropUntypedCampaigns,
  countAge,
  leadsNote,
  noRealLeads,
  seatNow,
  talkToday,
} from "@/lib/galaxyDialer";
import {
  approvedScriptSteps, birthDateIso, birthDateLabel, heardObjections, leadHistoryLine, leadLocalTime, dialerStateName, leadTypeLabel, objectionLabel, objectionsForStep, pastObjections, scriptSteps,
} from "@/lib/galaxyDialer";

describe("galaxyDialer", () => {
  afterEach(() => vi.restoreAllMocks());

  it("shows agents a state name, not a campaign id", () => {
    expect(campaignLabel("GXAZ")).toBe("Arizona");
    expect(campaignLabel("GXSC")).toBe("South Carolina");
    expect(campaignLabel("GXTEST")).toBe("Test line");
    expect(campaignLabel("GXTXVET")).toBe("Texas · Veterans");
    expect(campaignLabel("GXTXZZZ")).toBe("Texas");
    expect(campaignLabel("GXQQ")).toBe("GXQQ");
    expect(dropUntypedCampaigns(["GXTX", "GXTXVET", "GXFL", "GXTEST"])).toEqual(["GXTXVET", "GXFL", "GXTEST"]);
    expect(campaignStates(["GXTXVET", "GXTXFEX", "GXFL", "GXTEST"])).toEqual(["TX", "FL"]);
    expect(campaignLabel("OTHER")).toBe("OTHER");
  });

  it("builds the dialer's own sign-in fields", () => {
    expect(dialerLoginFields({ login: "a1", pass: "p1" }, "GXAZ", { width: 1200.4, height: 800.6 })).toEqual({
      DB: "0", JS_browser_height: "801", JS_browser_width: "1200", VD_login: "a1", VD_pass: "p1", VD_campaign: "GXAZ",
    });
  });

  it("posts the sign-in into the frame and leaves no form or password behind", () => {
    let seen: { method: string; action: string; target: string; names: string[] } | null = null;
    vi.spyOn(HTMLFormElement.prototype, "submit").mockImplementation(function (this: HTMLFormElement) {
      seen = { method: this.method, action: this.action, target: this.target, names: [...this.querySelectorAll("input")].map((i) => i.name) };
    });
    postDialerLogin("frame-x", dialerLoginFields({ login: "a1", pass: "secret-pass" }, "GXTEST", { width: 10, height: 10 }));
    expect(seen).toEqual({ method: "post", action: DIALER_AGENT_URL, target: "frame-x", names: ["DB", "JS_browser_height", "JS_browser_width", "VD_login", "VD_pass", "VD_campaign"] });
    expect(DIALER_AGENT_URL).not.toContain("secret-pass");
    expect(document.querySelector("form")).toBeNull();
    expect(document.body.innerHTML).not.toContain("secret-pass");
  });

  // Without this header entry the framed browser phone is refused the microphone (measured 2026-12-08, MP-311).
  it("the portal's microphone policy names the dialer origin, and the frame asks only for that origin", () => {
    const vercel = JSON.parse(readFileSync(resolve(process.cwd(), "vercel.json"), "utf8")) as { headers: { headers: { key: string; value: string }[] }[] };
    const policies = vercel.headers.flatMap((h) => h.headers).filter((h) => h.key === "Permissions-Policy").map((h) => h.value);
    expect(policies.length).toBeGreaterThan(0);
    for (const value of policies) expect(value).toMatch(new RegExp(`microphone=\\(self "${DIALER_ORIGIN.replace(/[.]/g, "\\.")}"\\)`));
    expect(DIALER_FRAME_ALLOW).toBe(`microphone ${DIALER_ORIGIN}; autoplay ${DIALER_ORIGIN}; speaker-selection ${DIALER_ORIGIN}`);
  });

  describe("call screen", () => {
    const T = 1_800_000_000_000;
    const row = (status: DialerStatus, over: Partial<DialerState> = {}): DialerState => ({
      dialer_user: "a1", status, status_at: "2026-12-09T19:00:00Z", lead_id: null, lead: null, call_started_at: null,
      alert: null, alert_at: null, session_started_at: null, updated_at: "2026-12-09T19:00:05Z", ...over,
    });
    const view = (state: DialerState | null, pending: Parameters<typeof callView>[1] = null, seenAgo = 60_000, baseline: string | null = "older") =>
      callView(state, pending, T, baseline, T - seenAgo);

    it("waits for this session's first report before showing anything from the dialer", () => {
      expect(view(null)).toBe("connecting");
      // The row as it stood before Start belongs to an earlier session, whatever it says.
      expect(view(row("ready"), null, 0, "2026-12-09T19:00:05Z")).toBe("connecting");
      expect(view(row("paused"))).toBe("paused");
    });

    it("draws one view per dialer status", () => {
      expect(view(row("ready"))).toBe("ready");
      expect(view(row("incall"))).toBe("incall");
      expect(view(row("dead"))).toBe("wrap");
      expect(view(row("dispo"))).toBe("wrap");
      expect(view(row("offline"))).toBe("ended");
      expect(view(row("problem"))).toBe("problem");
    });

    it("shows a press at once and gives it back if the dialer never agrees", () => {
      expect(view(row("paused"), { to: "ready", at: T - 1000 })).toBe("ready");
      expect(view(row("paused"), { to: "ready", at: T - PENDING_MS - 1 })).toBe("paused");
      expect(view(row("ready"), { to: "paused", at: T - 1000 })).toBe("paused");
      expect(view(row("incall"), { to: "wrap", at: T - 500 })).toBe("wrap");
      expect(view(row("incall"), { to: "wrap", at: T - PENDING_MS - 1 })).toBe("incall");
      expect(view(row("ready"), { to: "ended", at: T - 500 })).toBe("ended");
    });

    it("moves on the moment an outcome is tapped, and returns to the outcomes if it did not save", () => {
      expect(view(row("dispo"), { to: "saved", at: T - 500 })).toBe("ready");
      expect(view(row("dispo"), { to: "saved", at: T - 500, then: "paused" })).toBe("paused");
      expect(view(row("dead"), { to: "saved", at: T - 500 })).toBe("ready");
      expect(view(row("dispo"), { to: "saved", at: T - PENDING_MS - 1 })).toBe("wrap");
    });

    it("after a saved outcome it shows dialing, then paused if the dialer never says what is next", () => {
      expect(view(row("saved"), null, 1000)).toBe("ready");
      expect(view(row("saved"), null, 7000)).toBe("paused");
      expect(view(row("saved"), { to: "saved", at: T - 500, then: "paused" }, 1000)).toBe("paused");
    });

    it("puts the agent's own login in the body of an order, never in a web address", () => {
      const me = { login: "a1", pass: "secret-pass" };
      expect(dialerCommandFields(me, { fn: "resume" })).toEqual({ source: "galaxy", user: "a1", pass: "secret-pass", agent_user: "a1", function: "external_pause", value: "RESUME" });
      expect(dialerCommandFields(me, { fn: "pause" }).value).toBe("PAUSE");
      // Galaxy phone: the dialer rings the agent's own phone into their session only when asked.
      expect(dialerCommandFields(me, { fn: "ring_phone" })).toMatchObject({ agent_user: "a1", function: "call_agent", value: "CALL" });
      expect(dialerCommandFields(me, { fn: "hangup" })).toMatchObject({ function: "external_hangup", value: "1" });
      expect(dialerCommandFields(me, { fn: "logout" })).toMatchObject({ function: "logout", value: "LOGOUT" });
      expect(dialerCommandFields(me, { fn: "outcome", code: "NI" })).toMatchObject({ function: "external_status", value: "NI" });
      expect(dialerCommandFields(me, { fn: "notes", text: "x".repeat(900) }).comments).toHaveLength(600);
      expect(DIALER_API_URL).toBe(`${DIALER_ORIGIN}/agc/api.php`);
      expect(DIALER_API_URL).not.toContain("secret-pass");
    });

    it("sends a call back with its time in the dialer's own format, for this agent only", () => {
      // 19:30:45 UTC = 2:30 PM Eastern, the dialer's clock, whatever zone the agent's browser is in.
      const when = new Date(Date.UTC(2026, 11, 10, 19, 30, 45));
      expect(dialerDateTime(when)).toBe("2026-12-10+14:30:00");
      // 12-11: an Arizona agent's 1 PM call-back (8 PM UTC) is 3 PM on the dialer, not 1 PM (two hours early).
      expect(dialerDateTime(new Date(Date.UTC(2026, 11, 11, 20, 0, 0)))).toBe("2026-12-11+15:00:00");
      expect(dialerDateTime(new Date(Date.UTC(2026, 11, 12, 4, 59, 0)))).toBe("2026-12-11+23:59:00");
      expect(dialerDateTime(new Date(Date.UTC(2026, 11, 12, 5, 0, 0)))).toBe("2026-12-12+00:00:00");
      expect(dialerCommandFields({ login: "a1", pass: "p" }, { fn: "outcome", code: "CALLBK", callbackAt: when, note: "after lunch" })).toMatchObject({
        function: "external_status", value: "CALLBK", callback_datetime: "2026-12-10+14:30:00", callback_type: "USERONLY", callback_comments: "after lunch",
      });
    });

    it("posts an order as a form to the dialer and reports only whether it left", async () => {
      const fetchMock = vi.fn().mockResolvedValue({ type: "opaque" });
      vi.stubGlobal("fetch", fetchMock);
      expect(await sendDialerCommand({ login: "a1", pass: "secret-pass" }, { fn: "hangup" })).toBe(true);
      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe(DIALER_API_URL);
      expect(init).toMatchObject({ method: "POST", mode: "no-cors", credentials: "omit", referrerPolicy: "no-referrer" });
      expect(String(init.body)).toContain("function=external_hangup");
      expect(String(init.body)).toContain("pass=secret-pass");
      fetchMock.mockRejectedValueOnce(new TypeError("network"));
      expect(await sendDialerCommand({ login: "a1", pass: "p" }, { fn: "pause" })).toBe(false);
      vi.unstubAllGlobals();
    });

    it("every outcome uses a status the dialer has, and only the call back asks for a time", () => {
      const dialerStatuses = ["A", "B", "BLOCK", "CALLBK", "DAIR", "DC", "DEC", "DNC", "GVM", "N", "NI", "NP", "PVM", "SALE", "XFER"];
      for (const o of CALL_OUTCOMES) expect(dialerStatuses).toContain(o.code);
      expect(new Set(CALL_OUTCOMES.map((o) => o.code)).size).toBe(CALL_OUTCOMES.length);
      expect(CALL_OUTCOMES.filter((o) => o.needsTime).map((o) => o.code)).toEqual(["CALLBK"]);
    });

    it("writes the person on the line in plain words", () => {
      expect(leadName({ first_name: " Maria ", last_name: "Lopez" })).toBe("Maria Lopez");
      expect(leadName({ first_name: "", last_name: "" })).toBe("Unknown caller");
      expect(leadName(null)).toBe("Unknown caller");
      expect(leadAge("1961-04-02", new Date(2026, 11, 9))).toBe(65);
      expect(leadAge("1961-12-25", new Date(2026, 11, 9))).toBe(64);
      expect(leadAge("0000-00-00")).toBeNull();
      expect(leadAge(undefined)).toBeNull();
      expect(formatCallClock(7)).toBe("0:07");
      expect(formatCallClock(765)).toBe("12:45");
      expect(formatCallClock(3723)).toBe("1:02:03");
    });

    it("shows a published script without its title lines or page-width line breaks", () => {
      const body = [
        "VETERAN FINAL EXPENSE — FULL CALL SCRIPT",
        'Source: "Galaxy VET SCRIPT" (Google Doc). Published here so every',
        "active agent has it in-app.",
        "",
        "═══ INTRO ═══",
        "Hey [Client Name],",
        '"Hmm, I wanna make sure I\'m speaking to the right PERSON. Looks like I have the',
        'name as (say full name) — is that your name..... OKAY???"',
        "",
        "IF YES: \"Just to confirm, it says your military status is retired veteran, is",
        "that right?\"",
        "IF NO: \"Do you have family members in the military?\"",
      ].join("\n");
      expect(scriptForScreen(body)).toBe([
        "═══ INTRO ═══",
        "Hey [Client Name],",
        '"Hmm, I wanna make sure I\'m speaking to the right PERSON. Looks like I have the name as (say full name) — is that your name..... OKAY???"',
        "",
        "IF YES: \"Just to confirm, it says your military status is retired veteran, is that right?\"",
        "IF NO: \"Do you have family members in the military?\"",
      ].join("\n"));
      expect(scriptForScreen("Short line\nNext line")).toBe("Short line\nNext line");
    });

    it("reads out the agent's first name and never an email address", () => {
      expect(spokenName(null, "Sam James")).toBe("Sam");
      expect(spokenName("someone@example.com", undefined, "  Maria  Lopez ")).toBe("Maria");
      expect(spokenName("someone@example.com", "", null)).toBe("");
    });

    it("fills the script with the person's name and leaves it alone when there is none", () => {
      const body = "Hey [Client Name],\nIt's (Agent name), (state) Veterans Benefits coordinator...";
      expect(fillScript(body, { first_name: "Maria", state: "az" }, "Sam")).toBe("Hey Maria,\nIt's Sam, Arizona Veterans Benefits coordinator...");
      expect(fillScript(body, null, "")).toBe(body);
    });

    it("turns the dialer's notices into plain words and hides its housekeeping ones", () => {
      expect(plainAlert(null)).toBeNull();
      expect(plainAlert("phone_not_connected")).toMatch(/headset/i);
      expect(plainAlert("No more leads in the hopper for campaign")).toBe("This line is quiet right now. Pick another state or lead type, or check back soon.");
      expect(plainAlert("CHECK-FOR-CALL RUNNING: 123")).toBeNull();
      expect(plainAlert("Something new")).toBe("Something new");
    });
  });
});

describe("galaxyDialer lead card and script steps", () => {
  const body = "VET SCRIPT\nSource: a doc\n\n═══ INTRO ═══\nHey [Client Name],\nthis is (Agent name).\n\n═══ SOCIAL (stay slow and calm) ═══\nWhat is your Social?\n\n═══ GETTING BANK ═══\nWhich bank?\n\n═══ REFERRAL GENERATION — BUILD YOUR BOOK ═══\nWho else?";
  const objections = [
    { id: "a", title: "Objection — I need to talk to my spouse", body: "x", tags: ["objection", "step:carrier", "step:bank", "heard:spouse", "heard:my wife"] },
    { id: "b", title: "Objection — Why do you need my Social?", body: "y", tags: ["step:social", "heard:social"] },
    { id: "c", title: "Objection — untagged", body: "z", tags: null },
  ];

  it("cuts the script at its section lines", () => {
    const steps = scriptSteps(body);
    expect(steps.map((s) => s.short)).toEqual(["Intro", "Social", "Getting bank", "Referral generation"]);
    expect(steps[1].title).toBe("Social (stay slow and calm)");
    expect(steps[3].title).toBe("Referral generation: build your book");
    expect(steps[0].text).toContain("Hey [Client Name]");
    expect(steps.every((s) => !s.text.includes("═"))).toBe(true);
    expect(new Set(steps.map((s) => s.key)).size).toBe(4);
    expect(scriptSteps("Just one block of words.")).toEqual([{ key: "script", short: "Script", title: "Script", text: "Just one block of words." }]);
  });

  it("shows each step its own pushback", () => {
    const steps = scriptSteps(body);
    expect(objectionsForStep(steps[1], objections).map((o) => o.id)).toEqual(["b"]);
    expect(objectionsForStep(steps[2], objections).map((o) => o.id)).toEqual(["a"]);
    expect(objectionsForStep(steps[0], objections)).toEqual([]);
    expect(objectionsForStep(null, objections)).toEqual([]);
    expect(objectionLabel(objections[0].title)).toBe("I need to talk to my spouse");
  });

  it("spots an objection in the agent's notes by whole words", () => {
    expect(heardObjections("wants to ask my wife first", objections).map((o) => o.id)).toEqual(["a"]);
    expect(heardObjections("Spouse. Also won't give SOCIAL", objections).map((o) => o.id)).toEqual(["a", "b"]);
    expect(heardObjections("socialite, responsible", objections)).toEqual([]);
    expect(heardObjections("", objections)).toEqual([]);
  });

  it("tells the agent what time it is for the lead", () => {
    const at = new Date("2026-12-09T19:00:00Z");
    expect(leadLocalTime("AZ", at)).toBe("12:00 PM");
    expect(dialerStateName(" hi ")).toBe("Hawaii");
    expect(leadLocalTime("HI", new Date("2026-12-13T23:00:00Z"))).toBe("1:00 PM");
    expect(leadLocalTime("oh", at)).toBe("2:00 PM");
    expect(leadLocalTime("ZZ", at)).toBeNull();
    expect(leadLocalTime(null, at)).toBeNull();
  });

  it("reads birth dates the way lead files write them", () => {
    expect(birthDateIso("1959-03-04")).toBe("1959-03-04");
    expect(birthDateIso("3/4/1959")).toBe("1959-03-04");
    expect(birthDateIso("03-04-1959")).toBe("1959-03-04");
    expect(birthDateIso("unknown")).toBeNull();
    expect(birthDateLabel("1959-03-04")).toBe("Mar 4, 1959");
    expect(birthDateLabel(null)).toBeNull();
  });

  it("names the kind of lead in plain words", () => {
    expect(leadTypeLabel("Veterans-B")).toBe("Veteran");
    expect(leadTypeLabel("A-List vets, 50–81")).toBe("Veteran");
    expect(leadTypeLabel("FEX-A")).toBe("Final expense");
    expect(leadTypeLabel("Mortgage")).toBe("Mortgage protection");
    expect(leadTypeLabel("Policyholders-OutBook")).toBe("Existing policyholder");
    expect(leadTypeLabel("General-C")).toBe("General");
    expect(leadTypeLabel("")).toBeNull();
  });

  it("sums up earlier calls on the number", () => {
    expect(leadHistoryLine(null)).toEqual({ head: "First call", detail: "No earlier calls on this number", flag: null });
    expect(leadHistoryLine({ history: { calls: 3, last_at: "2026-11-30T18:00:00Z", last_result: "Not Available" }, galaxy: { calls: 1, last_at: "2026-12-09T20:00:00Z", last_result: "NI" } }))
      .toEqual({ head: "Called 4 times before", detail: "Last Dec 9 · not interested", flag: null });
    expect(leadHistoryLine({ history: { calls: 1, last_at: "2026-11-30T18:00:00Z", last_result: "&rArr; Appointments" } }))
      .toEqual({ head: "Called 1 time before", detail: "Last Nov 30 · appointments", flag: null });
  });

  it("warns when the person asked not to be called, or already bought", () => {
    const dnc = leadHistoryLine({ history: { calls: 2, last_at: "2026-11-30T18:00:00Z", last_result: "Do Not Call", dnc_at: "2026-11-30T18:00:00Z", sold_at: "2026-10-02T18:00:00Z" } });
    expect(dnc.flag).toEqual({ kind: "dnc", text: "Asked not to be called on Nov 30. End the call politely and tap Do not call." });
    expect(leadHistoryLine({ history: { calls: 1 }, galaxy: { calls: 1, dnc_at: "2026-12-09T20:00:00Z" } }).flag?.kind).toBe("dnc");
    expect(leadHistoryLine({ history: { calls: 5, last_at: "2026-10-02T18:00:00Z", last_result: "Completed Sale", sold_at: "2026-10-02T18:00:00Z" } }).flag)
      .toEqual({ kind: "sold", text: "A sale was closed on this number on Oct 2. Ask about that policy first." });
  });

  it("brings up the objection that ended an earlier call", () => {
    const rows = [
      { id: "s", title: "Objection — Why do you need my Social?", body: "", tags: ["step:social", "past:social"] },
      { id: "b", title: "Objection — bank", body: "", tags: ["past:bank"] },
      { id: "x", title: "Objection — other", body: "", tags: ["step:intro"] },
    ];
    expect(pastObjections({ history: { calls: 2, objections: ["Social Objection"] } }, rows).map((o) => o.id)).toEqual(["s"]);
    expect(pastObjections({ history: { calls: 2, objections: ["Bank Objection", "Social Objection"] } }, rows).map((o) => o.id)).toEqual(["s", "b"]);
    expect(pastObjections({ history: { calls: 2, objections: [] } }, rows)).toEqual([]);
    expect(pastObjections(null, rows)).toEqual([]);
  });
});

describe("galaxyDialer leads and seats", () => {
  const fresh = (campaigns: { id: string; on: boolean; leads: number; ready: number }[]) => ({ ok: true as const, taken_at: "2026-12-09T23:00:00Z", fresh: true, campaigns });

  it("says plainly when a campaign has nothing to dial", () => {
    // Sam 2026-12-18: an agent's empty line is quiet, never "no leads loaded"; the owner keeps the inventory words.
    expect(leadsNote(fresh([{ id: "GXAZ", on: true, leads: 0, ready: 0 }]), "GXAZ")).toEqual({ empty: true, heading: "Quiet right now", text: "Arizona is quiet right now. Check local calling hours, or pick another state or lead type." });
    expect(leadsNote(fresh([{ id: "GXAZ", on: true, leads: 0, ready: 0 }]), "GXAZ", true)).toEqual({ empty: true, text: "No leads are loaded in Arizona yet, so nothing will ring." });
    expect(leadsNote(fresh([{ id: "GXAZVET", on: false, leads: 900, ready: 0 }]), "GXAZVET")?.text).toBe("Arizona · Veterans is paused right now. Pick another state or lead type.");
    expect(leadsNote(fresh([{ id: "GXAZVET", on: false, leads: 900, ready: 0 }]), "GXAZVET", true)?.text).toBe("Arizona · Veterans is switched off right now, so nothing will ring. Pick another state or lead type.");
    expect(leadsNote(fresh([{ id: "GXTEST", on: true, leads: 1, ready: 0 }]), "GXTEST", true)).toEqual({ empty: true, heading: "Leads loaded · none callable yet", text: "1 lead is loaded in Test line. None can be dialed right now. Check local calling hours or your other assigned queues." });
    expect(leadsNote(fresh([{ id: "GXOH", on: true, leads: 1400, ready: 0 }]), "GXOH", true)?.text).toBe("1,400 leads are loaded in Ohio. None can be dialed right now. Check local calling hours or your other assigned queues.");
  });

  it("never shows agents a lead count (Sam 12-12)", () => {
    const cases = [
      { id: "GXAZ", on: true, leads: 907, ready: 1250 },
      { id: "GXOH", on: true, leads: 1400, ready: 0 },
      { id: "GXTEST", on: true, leads: 1, ready: 0 },
      { id: "GXAZ", on: true, leads: 0, ready: 0 },
    ];
    for (const c of cases) expect(leadsNote(fresh([c]), c.id)?.text).not.toMatch(/\d/);
    expect(leadsNote(fresh([{ id: "GXAZ", on: true, leads: 907, ready: 1250 }]), "GXAZ")).toEqual({ empty: false, text: "Leads are loaded in Arizona and queued to ring." });
    expect(leadsNote(fresh([{ id: "GXOH", on: true, leads: 1400, ready: 0 }]), "GXOH")).toEqual({ empty: true, heading: "Quiet right now", text: "Ohio is quiet right now. Check local calling hours, or pick another state or lead type." });
  });

  it("counts the leads that are ready and stays quiet when the count is old or missing", () => {
    expect(leadsNote(fresh([{ id: "GXAZ", on: true, leads: 907, ready: 1250 }]), "GXAZ", true)).toEqual({ empty: false, text: "907 leads loaded in Arizona · 1,250 queued to ring next." });
    expect(leadsNote(fresh([{ id: "GXAZ", on: true, leads: 5, ready: 1 }]), "GXAZ", true)?.text).toBe("5 leads loaded in Arizona · 1 queued to ring next.");
    expect(leadsNote({ ...fresh([{ id: "GXAZ", on: true, leads: 0, ready: 0 }]), fresh: false }, "GXAZ")).toBeNull();
    expect(leadsNote(fresh([]), "GXAZ")).toBeNull();
    expect(leadsNote({ ok: false }, "GXAZ")).toBeNull();
    expect(leadsNote(undefined, "GXAZ")).toBeNull();
  });

  it("describes each state for the owner and knows when no real leads exist", () => {
    expect(campaignStanding({ id: "GXAZ", active: true, total: 900, dialable: 640 })).toEqual({ tone: "live", text: "On. 640 ready to call" });
    expect(campaignStanding({ id: "GXAZ", active: true, total: 900, dialable: 0 })).toEqual({ tone: "idle", text: "On. None left to call (900 loaded)" });
    expect(campaignStanding({ id: "GXAZ", active: false, total: 900, dialable: 0 }).text).toBe("Off. 900 loaded, not switched on");
    expect(campaignStanding({ id: "GXAZ", active: false, total: 0, dialable: 0 })).toEqual({ tone: "off", text: "Off. No leads loaded" });
    const empty = { taken_at: null, fresh: true, seats: [], campaigns: [{ id: "GXAZ", active: false, total: 0, dialable: 0 }, { id: "GXTEST", active: true, total: 1, dialable: 0 }] };
    expect(noRealLeads(empty)).toBe(true);
    expect(noRealLeads({ ...empty, campaigns: [{ id: "GXAZ", active: false, total: 12, dialable: 0 }] })).toBe(false);
    expect(noRealLeads({ ...empty, campaigns: [{ id: "GXTEST", active: true, total: 1, dialable: 0 }] })).toBe(false);
  });

  it("puts what an agent is doing into words", () => {
    const at = new Date("2026-12-09T23:00:00Z").getTime();
    const seat = { user_id: "u", name: "Jontay Taylor", mine: false, dialer_user: "jtaylor", on: true, can_switch: true, campaigns: ["GXAZ"], states: ["AZ"], status: "incall", status_at: "2026-12-09T22:57:47Z", calls_today: 9, talk_today: 1500, access_sent_at: null };
    expect(seatNow(seat, at)).toEqual({ tone: "live", text: "On a call 2:13" });
    expect(seatNow({ ...seat, status: "ready", status_at: "2026-12-09T22:59:30Z" }, at).text).toBe("Waiting for a call 0:30");
    expect(seatNow({ ...seat, status: "paused" }, at)).toEqual({ tone: "idle", text: "Signed in, paused" });
    expect(seatNow({ ...seat, status: "paused", status_at: "2026-12-09T20:00:00Z" }, at).text).toBe("Seat on. Not signed in");
    expect(seatNow({ ...seat, status: "offline" }, at).text).toBe("Seat on. Not signed in");
    expect(seatNow({ ...seat, status: "offline", campaigns: [] }, at).text).toBe("Seat on. Opens when their state has leads");
    expect(seatNow({ ...seat, on: false }, at)).toEqual({ tone: "off", text: "Seat off" });
    expect(talkToday(0)).toBe("0m");
    expect(talkToday(2520)).toBe("42m");
    expect(talkToday(3900)).toBe("1h 05m");
    expect(countAge("2026-12-09T22:59:30Z", at)).toBe("counted just now");
    expect(countAge("2026-12-09T22:48:00Z", at)).toBe("counted 12 min ago");
    expect(countAge(null, at)).toBe("not counted yet");
  });
});


it("keeps all approved script characters across steps and preserves literal prompts", () => {
  const body = "INTRO \nHey [Client Name]??\n(Agent name) (state) Veterans\n\nNeeds Analysis \nA  B\vC\nMEDICAL\n\n";
  const parts = approvedScriptSteps(body);
  expect(parts).toHaveLength(3);
  expect(parts.map(p => p.text).join("")).toBe(body);
  expect(approvedScriptSteps("text  \n")[0].text).toBe("text  \n");
});
