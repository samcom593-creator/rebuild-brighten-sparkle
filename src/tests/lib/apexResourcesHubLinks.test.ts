import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(resolve(__dirname, "../../..", p), "utf8");
import { isDeadEndLink } from "@/lib/apexResourcesHub";

describe("isDeadEndLink: the Training Hub never sends an agent to a page they cannot open", () => {
  it("drops the password-gated library pages and the retired CRM", () => {
    expect(isDeadEndLink("https://apex-resources.vercel.app/admin/")).toBe(true);
    expect(isDeadEndLink("https://apex-resources.vercel.app")).toBe(true);
    expect(isDeadEndLink("https://agentlink.insuracloud.ai")).toBe(true);
    expect(isDeadEndLink("admin/")).toBe(true);
  });

  it("keeps the public files and every other destination", () => {
    expect(isDeadEndLink("https://apex-resources.vercel.app/assets/APEX_Agent_Playbook.pdf")).toBe(false);
    expect(isDeadEndLink("assets/Needs_Analysis_Quiz.pdf")).toBe(false);
    expect(isDeadEndLink("https://apexfinancial.readymode.com")).toBe(false);
    expect(isDeadEndLink("https://docs.google.com/document/d/abc")).toBe(false);
  });
});

import { catalogBrand, renameRetiredBrand, rewriteRetiredHost } from "@/lib/apexResourcesHub";

describe("renameRetiredBrand: the retired company name never renders on the live Galaxy hub", () => {
  it("rewrites the retired COMPANY name and its website label", () => {
    expect(renameRetiredBrand("APEX Financial Release Course")).toBe("Galaxy Financial Release Course");
    expect(renameRetiredBrand("APEX Financial Release: Intro")).toBe("Galaxy Financial Release: Intro");
    expect(renameRetiredBrand("Apex Financial")).toBe("Galaxy Financial");
    expect(renameRetiredBrand("APEX Website")).toBe("Galaxy Website");
  });

  it("leaves bare APEX/Apex doctrine untouched (The Apex Standard is still live)", () => {
    expect(renameRetiredBrand("APEX Mindset after Release (HOW TO WIN)")).toBe("APEX Mindset after Release (HOW TO WIN)");
    expect(renameRetiredBrand("APEX Agent Playbook")).toBe("APEX Agent Playbook");
    expect(renameRetiredBrand("Apex Script 3.0 — Senior Benefits")).toBe("Apex Script 3.0 — Senior Benefits");
    expect(renameRetiredBrand("APEX Onboarding Course")).toBe("APEX Onboarding Course");
  });

  it("passes undefined/empty through unchanged", () => {
    expect(renameRetiredBrand(undefined)).toBeUndefined();
    expect(renameRetiredBrand("")).toBe("");
  });
});

describe("rewriteRetiredHost: the retired apex-financial.org host is repointed at the live host", () => {
  it("repoints the retired company website link", () => {
    expect(rewriteRetiredHost("https://apex-financial.org")).toBe("https://galaxyfinancial.org");
    expect(rewriteRetiredHost("https://apex-financial.org/apply")).toBe("https://galaxyfinancial.org/apply");
  });

  it("leaves other hosts (incl. apexfinancial.readymode.com) alone", () => {
    expect(rewriteRetiredHost("https://apexfinancial.readymode.com")).toBe("https://apexfinancial.readymode.com");
    expect(rewriteRetiredHost("https://docs.google.com/document/d/abc")).toBe("https://docs.google.com/document/d/abc");
    expect(rewriteRetiredHost(undefined)).toBeUndefined();
  });
});

it("uses Galaxy on catalog labels and keeps the name of the teaching standard", () => {
  expect(catalogBrand("APEX Onboarding Course")).toBe("Galaxy Onboarding Course");
  expect(catalogBrand("APEX Agent Playbook")).toBe("Galaxy Agent Playbook");
  expect(catalogBrand("Apex Script 3.0 — Senior Benefits")).toBe("Galaxy Script 3.0 — Senior Benefits");
  expect(catalogBrand("The Apex Standard")).toBe("The Apex Standard");
});

import { hubCourseItems, mentionsRetiredTool, normalizeHubResource, type HubResource } from "@/lib/apexResourcesHub";

// Shape copied from the live apex-resources /api/data Release Course (2026-12-19).
const releaseCourse: HubResource = {
  id: "r-mqv77rk9",
  type: "course",
  title: "APEX Financial Release Course",
  desc: "Once you have been released from training, you are required to complete this course to start.",
  long: "Once you have been released from training, you are required to complete this course to start.",
  date: "Jun 26, 2026",
  url: "#",
  duration: "41m",
  course: {
    instructor: "KJ",
    instructorRole: "Regional Director",
    level: "Core Curriculum",
    learn: [
      "What to do and where to go after Released",
      "How to Use, Set up, and Troubleshoot Readymode Dialer",
      "Agentlink Walkthrough (pipeline, posting deals, and quoter)",
      "How to Submit and Post Deals (e-apps and state licenses)",
      "Mindset to Start",
    ],
    modules: [{
      title: "Course Content",
      items: [
        { id: "l-mqv72fql", kind: "lesson", title: "APEX Financial Release: Intro", duration: "4:13" },
        { id: "l-mqv73j6x", kind: "lesson", title: "Readymode Dialer Walkthrough", duration: "9:58" },
        { id: "l-mqv74tal", kind: "lesson", title: "Agentlink and Quoter Walkthrough", duration: "13:52" },
        { id: "l-mqv75or7", kind: "lesson", title: "How to Submit and Post Sales", duration: "4:33" },
        { id: "l-mqv76ihh", kind: "lesson", title: "APEX Mindset after Release (HOW TO WIN)", duration: "7:59" },
      ],
    }],
  },
};

describe("normalizeHubResource: hub courses never teach a retired tool (Sam, 2026-12-18)", () => {
  it("drops the ReadyMode, AgentLink and Quoter lessons and their learn lines", () => {
    const r = normalizeHubResource(releaseCourse);
    const titles = hubCourseItems(r.course!).map((it) => it.title);
    expect(titles).toEqual([
      "Galaxy Financial Release: Intro",
      "How to Submit and Post Sales",
      "APEX Mindset after Release (HOW TO WIN)",
    ]);
    for (const line of [...titles, ...r.course!.learn]) expect(mentionsRetiredTool(line)).toBe(false);
    expect(r.course!.learn).toHaveLength(3);
  });

  it("recomputes the course length from the lessons that remain, so the number stays true", () => {
    // 4:13 + 4:33 + 7:59 = 16:45
    expect(normalizeHubResource(releaseCourse).duration).toBe("17m");
  });

  it("drops the length when a remaining lesson has no readable clock", () => {
    const vague = structuredClone(releaseCourse);
    vague.course!.modules[0].items[0].duration = "a few minutes";
    expect(normalizeHubResource(vague).duration).toBeUndefined();
  });

  it("keeps a course untouched when nothing was retired", () => {
    const vet: HubResource = {
      id: "r-mrja87o1", type: "course", title: "Vet Training Course", desc: "", date: "", duration: "1h",
      course: { instructor: "KJ", instructorRole: "", level: "", learn: [], modules: [{ title: "Course Content", items: [
        { id: "l-mrjatqvx", kind: "lesson", title: "Breakdown", duration: "1 hr" },
        { id: "q-mrjawxsx", kind: "quiz", title: "Vet Script Quiz", pass: 0.8, questions: [] },
      ] }] },
    };
    const r = normalizeHubResource(vet);
    expect(hubCourseItems(r.course!)).toHaveLength(2);
    expect(r.duration).toBe("1h");
  });

  it("does not tell agents a course is required (training never gates)", () => {
    const r = normalizeHubResource(releaseCourse);
    expect(r.desc).toBe("Once you have been released from training, take this course to start.");
    expect(r.long).not.toMatch(/required/i);
    expect(r.title).toBe("Galaxy Financial Release Course");
  });
});

import { visibleHubQuickLinks, type HubQuickLink } from "@/lib/apexResourcesHub";

// The five quick links the live content API serves, after fetchHubData's rebrand + host rewrite.
const liveQuickLinks: HubQuickLink[] = [
  { id: "ql-ready", label: "Readymode", sub: "Power dialer", href: "https://apexfinancial.readymode.com" },
  { id: "ql-agent", label: "AgentLink", sub: "Agent CRM", href: "https://agentlink.insuracloud.ai" },
  { id: "ql-web", label: "Galaxy Website", sub: "Recruiting & Team Management", href: "https://galaxyfinancial.org" },
  { id: "ql-mqpgdfbo", label: "Galaxy Recruits Sheet", sub: "See all of your applicants", href: "https://docs.google.com/spreadsheets/d/1bRk9DAsg0xUvAxWlo9DsGC1WxdDaCwlSQ13JYIN1cO4/edit?usp=sharing" },
  { id: "ql-insura", label: "Admin", sub: "Admin Portal", href: "https://example.org/admin/" },
];

describe("visibleHubQuickLinks: agents never get the recruits sheet, retired tools or a self-link", () => {
  it("gives an agent none of the live links", () => {
    expect(visibleHubQuickLinks(liveQuickLinks, { isStaff: false })).toEqual([]);
  });

  it("keeps the recruits sheet and admin portal for admins and managers only", () => {
    expect(visibleHubQuickLinks(liveQuickLinks, { isStaff: true }).map((l) => l.id)).toEqual(["ql-mqpgdfbo", "ql-insura"]);
  });

  it("hides any Google Sheet or recruiting link from agents, and keeps ordinary training links", () => {
    const links: HubQuickLink[] = [
      { label: "Pipeline", sub: "", href: "https://docs.google.com/spreadsheets/d/xyz/edit" },
      { label: "Recruiting tracker", sub: "", href: "https://example.org/tracker" },
      { label: "Carrier guide", sub: "Underwriting", href: "https://docs.google.com/document/d/abc" },
    ];
    expect(visibleHubQuickLinks(links, { isStaff: false }).map((l) => l.label)).toEqual(["Carrier guide"]);
  });

  it("is what the Training Hub renders", () => {
    const hub = read("src/pages/TrainingHub.tsx");
    expect(hub).toContain("visibleHubQuickLinks(data?.quickLinks ?? [], { isStaff: isAdmin || isManager })");
  });
});
