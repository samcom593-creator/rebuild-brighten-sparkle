import { useState } from "react";
import { Link } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { usePageTitle } from "@/hooks/usePageTitle";
import { GalaxyLogo } from "@/components/layout/GalaxyLogo";
import "./agency-partners.css";

// Public page for agency owners (Sam 2026-12-09): plug a whole agency into
// Galaxy's systems: contracts and spread, leads, auto dialer, CRM, training,
// recruiting tools. Applications land in brand_leads (source agency_owner);
// the existing fn_brand_lead_alert trigger pushes each one to Sam.
// Keep every claim here true to what runs today (see check-landing-marketing-claims).

const STACK = [
  {
    tag: "01",
    title: "Contracts that leave room to build",
    body: "High carrier contracts with real spread between you and your agents. You set your team's levels, the overrides pay you, and the Galaxy money board shows every dollar.",
  },
  {
    tag: "02",
    title: "Leads + auto dialer: $200 a week",
    body: "Every state loaded on our own auto dialer. Leads and the seat for $200 a week, first 30 days free. Lead vendors charge more than double that for a spreadsheet.",
  },
  {
    tag: "03",
    title: "A platform your agents live in",
    body: "CRM, call screen with scripts and pushback answers, call recordings, deal posting, leaderboards, and an owner view of your whole hierarchy in one place.",
  },
  {
    tag: "04",
    title: "Recruiting runs without you",
    body: "Your own hiring links. Recruits apply, get a login, an onboarding video and training the same day. Unlicensed recruits get the licensing path built in.",
  },
  {
    tag: "05",
    title: "Training and accountability on autopilot",
    body: "Daily standards, call training pulled from real sold calls, no-sale alerts, and spotlights. Your agents are coached every day whether you jump on or not.",
  },
  {
    tag: "06",
    title: "You keep your name and your team",
    body: "Your agency stays yours. You plug into the systems, we keep them running, and you spend your hours recruiting and producing.",
  },
];

const STEPS = [
  { n: "1", t: "Apply below", b: "Two minutes. Tell us your team size and what you need." },
  { n: "2", t: "Short call", b: "We go over your contracts, your spread, and your book." },
  { n: "3", t: "Plug in", b: "Your agents get logins, leads and dialer seats. You get the owner view." },
];

const NEEDS = ["Leads", "Auto dialer", "Better contracts", "Recruiting system", "Training", "CRM"];
const TEAM_SIZES = ["Just me", "2-5", "6-15", "16-50", "50+"];
const MONTHLY_AP = ["Under $10K", "$10K-$25K", "$25K-$75K", "$75K-$200K", "Over $200K"];

type Status = "idle" | "sending" | "done" | "error";

export default function AgencyPartners() {
  usePageTitle("Build your agency on Galaxy");
  const [form, setForm] = useState({ name: "", phone: "", email: "", agency: "", imo: "", team: "", ap: "" });
  const [needs, setNeeds] = useState<string[]>([]);
  const [status, setStatus] = useState<Status>("idle");
  const [problem, setProblem] = useState("");

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));
  const toggle = (n: string) => setNeeds((cur) => (cur.includes(n) ? cur.filter((x) => x !== n) : [...cur, n]));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setProblem("");
    const name = form.name.trim();
    const phone = form.phone.replace(/[^\d+]/g, "");
    const email = form.email.trim().toLowerCase();
    if (!name) return setProblem("Add your name.");
    if (phone.replace(/\D/g, "").length < 10) return setProblem("Add a phone number we can reach.");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return setProblem("Add a working email.");
    if (!form.team) return setProblem("Pick your team size.");

    setStatus("sending");
    const params = new URLSearchParams(window.location.search);
    const utm: Record<string, string> = {};
    params.forEach((v, k) => {
      if (k.startsWith("utm_") || k === "ref" || k === "fbclid" || k === "gclid") utm[k] = v.slice(0, 200);
    });
    // Insert only: anon may not read brand_leads back, so no .select().
    const { error } = await supabase.from("brand_leads").insert({
      source: "agency_owner",
      name: name.slice(0, 120),
      phone: phone.slice(0, 20),
      email: email.slice(0, 200),
      income_range: form.ap || null,
      fit_reason: `${form.agency.trim() || "Agency"} | team ${form.team} | now with: ${form.imo.trim() || "-"}`.slice(0, 500),
      answers: { agency: form.agency.trim(), team_size: form.team, monthly_ap: form.ap, current_imo: form.imo.trim(), needs, ...utm },
      page: window.location.pathname,
      user_agent: navigator.userAgent.slice(0, 300),
    });
    if (error) {
      setStatus("error");
      setProblem("That did not go through. Try again in a moment.");
      return;
    }
    setStatus("done");
  }

  return (
    <main className="ap-root">
      <nav className="ap-nav">
        <Link to="/" aria-label="Galaxy Financial home"><GalaxyLogo className="h-9 w-auto" /></Link>
        <a href="#apply" className="ap-btn ap-btn-sm">Apply</a>
      </nav>

      <section className="ap-hero">
        <div className="ap-glow" aria-hidden />
        <p className="ap-kicker">For agency owners</p>
        <h1>
          Your agency. <span className="ap-red">Our whole system.</span>
        </h1>
        <p className="ap-lead">
          Contracts with spread, leads at <span className="ap-green">$200 a week</span>, our own auto dialer, a CRM your
          agents live in, and recruiting that runs while you sleep. Everything an IMO should give you, built as software.
        </p>
        <div className="ap-cta-row">
          <a href="#apply" className="ap-btn">Plug my agency in</a>
          <a href="#stack" className="ap-btn ap-btn-ghost">See what you get</a>
        </div>
        <ul className="ap-proof">
          <li><b className="ap-green">All 50 states</b> loaded on the dialer</li>
          <li><b className="ap-green">30 days</b> of leads + dialer free</li>
          <li><b className="ap-green">Same-day</b> logins for your agents</li>
        </ul>
      </section>

      <section id="stack" className="ap-section">
        <h2>What plugs in on day one</h2>
        <div className="ap-grid">
          {STACK.map((s, i) => (
            <article key={s.tag} className="ap-card" style={{ animationDelay: `${i * 80}ms` }}>
              <span className="ap-tag">{s.tag}</span>
              <h3>{s.title}</h3>
              <p>{s.body}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="ap-section ap-compare">
        <h2>Leads and dialer, side by side</h2>
        <div className="ap-table" role="table" aria-label="Galaxy compared with a typical lead vendor">
          <div className="ap-row ap-head" role="row"><span role="columnheader"><span className="sr-only">What you get</span></span><span role="columnheader">Typical lead vendor</span><span role="columnheader" className="ap-red">Galaxy</span></div>
          <div className="ap-row" role="row"><span role="rowheader">Weekly cost</span><span role="cell">$500+</span><span role="cell" className="ap-green">$200</span></div>
          <div className="ap-row" role="row"><span role="rowheader">Auto dialer</span><span role="cell">Bring your own</span><span role="cell" className="ap-green">Included</span></div>
          <div className="ap-row" role="row"><span role="rowheader">Call recordings + analytics</span><span role="cell">No</span><span role="cell" className="ap-green">Yes</span></div>
          <div className="ap-row" role="row"><span role="rowheader">First 30 days</span><span role="cell">Paid</span><span role="cell" className="ap-green">Free</span></div>
        </div>
      </section>

      <section className="ap-section">
        <h2>Three steps</h2>
        <div className="ap-steps">
          {STEPS.map((s) => (
            <div key={s.n} className="ap-step">
              <span className="ap-step-n">{s.n}</span>
              <h3>{s.t}</h3>
              <p>{s.b}</p>
            </div>
          ))}
        </div>
      </section>

      <section id="apply" className="ap-section ap-apply">
        {status === "done" ? (
          <div className="ap-done">
            <h2>You're in the queue.</h2>
            <p>We'll reach out by text and email to set up your call. Keep your phone close.</p>
          </div>
        ) : (
          <form onSubmit={submit} noValidate>
            <h2>Plug your agency in</h2>
            <p className="ap-sub">Two minutes. No cost to apply.</p>
            <div className="ap-fields">
              <label>Full name<input value={form.name} onChange={set("name")} autoComplete="name" required /></label>
              <label>Phone<input value={form.phone} onChange={set("phone")} type="tel" autoComplete="tel" required /></label>
              <label>Email<input value={form.email} onChange={set("email")} type="email" autoComplete="email" required /></label>
              <label>Agency name<input value={form.agency} onChange={set("agency")} autoComplete="organization" /></label>
              <label>Writing agents on your team
                <select value={form.team} onChange={set("team")} required>
                  <option value="">Pick one</option>
                  {TEAM_SIZES.map((t) => <option key={t}>{t}</option>)}
                </select>
              </label>
              <label>Team monthly production (AP)
                <select value={form.ap} onChange={set("ap")}>
                  <option value="">Pick one</option>
                  {MONTHLY_AP.map((t) => <option key={t}>{t}</option>)}
                </select>
              </label>
              <label className="ap-wide">Current IMO / upline<input value={form.imo} onChange={set("imo")} /></label>
            </div>
            <fieldset className="ap-needs">
              <legend>What do you need most?</legend>
              {NEEDS.map((n) => (
                <button type="button" key={n} aria-pressed={needs.includes(n)} className={needs.includes(n) ? "on" : ""} onClick={() => toggle(n)}>
                  {n}
                </button>
              ))}
            </fieldset>
            {problem && <p className="ap-problem" role="alert">{problem}</p>}
            <button className="ap-btn ap-submit" disabled={status === "sending"}>
              {status === "sending" ? "Sending..." : "Apply as an agency owner"}
            </button>
            <p className="ap-fine">
              By applying you agree we may contact you by phone, text and email about Galaxy. Reply STOP to texts any time.
              Contract levels depend on carrier approval and production.
            </p>
          </form>
        )}
      </section>

      <footer className="ap-foot">
        <span>&copy; {new Date().getFullYear()} Galaxy Financial</span>
        <Link to="/privacy">Privacy</Link>
        <Link to="/terms">Terms</Link>
        <Link to="/apply">Single agent? Apply here</Link>
      </footer>
    </main>
  );
}
