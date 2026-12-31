// Resources: the answers agents ask the most (Sam 2026-12-09: "every single question you have to ask is within
// resources"). The dialer how-to covers Galaxy Dialer only (Sam 2026-12-30: a new hire thought we still used the old one). Each answer names the button on the screen and links straight to it. Keep these in step with
// the screens they describe; src/tests/lib/resourceAnswers.test.ts checks every link is a real route.

export interface ResourceAnswer {
  topic: string;
  q: string;
  a: string;
  links: Array<{ label: string; to: string }>;
}

export const RESOURCE_TOPICS = ["Start here", "Dialer", "Leads", "Selling", "Licensing + contracting", "Money", "Team"] as const;

export const RESOURCE_ANSWERS: ResourceAnswer[] = [
  { topic: "Start here", q: "I just finished training. Can I dial today?",
    a: "Yes. Once you're an active agent your workspace opens the same day, no waiting on onboarding. On Home, tap \"I'm in lead training\" so your leads get sent, then open My Leads and call.",
    links: [{ label: "Go to Home", to: "/dashboard" }, { label: "Open My Leads", to: "/dashboard/my-leads" }] },
  { topic: "Start here", q: "Where's the welcome briefing?",
    a: "It's the first video on this page. Watch it before your first dial. It replaces the onboarding call.",
    links: [{ label: "Open the briefing", to: "/welcome" }] },

  { topic: "Dialer", q: "Which dialer do we use?",
    a: "Galaxy Dialer. It runs inside this site, so there is no second login and nothing to install. Use Chrome on a computer, put a headset on and allow the microphone.",
    links: [{ label: "Open Galaxy Dialer", to: "/dashboard/dialer" }] },
  { topic: "Dialer", q: "How do I start dialing?",
    a: "Open Galaxy Dialer, pick your Lead type and tap Start dialing. Calls come one at a time. When someone answers, their name, lead information and the script are on the screen. Every call is recorded, so say so first.",
    links: [{ label: "Open Galaxy Dialer", to: "/dashboard/dialer" }] },
  { topic: "Dialer", q: "What do I tap when a call ends?",
    a: "Tap what happened: Sold, Call back, Not interested, Voicemail, No answer, Dead air, Bad number or Do not call. Call back asks for a time. Sold pauses the dialer and opens Post a Deal with the lead's details filled in.",
    links: [{ label: "Open Galaxy Dialer", to: "/dashboard/dialer" }] },
  { topic: "Dialer", q: "The dialer has no sound or won't connect.",
    a: "Tap the wrench on the dialer and run Check my connection, then Test my microphone. If that doesn't fix it, tap Restart my line. Still stuck? Use Tell the office in the same panel.",
    links: [{ label: "Open Galaxy Dialer", to: "/dashboard/dialer" }, { label: "Support Desk", to: "/dashboard/help?tab=desk" }] },
  { topic: "Dialer", q: "Where are my call recordings?",
    a: "Tap My calls on the dialer. Calls show up within a few minutes, and you can filter them by date and length.",
    links: [{ label: "Open my calls", to: "/dashboard/recordings" }] },

  { topic: "Leads", q: "How do I get leads?",
    a: "Check in on Home with \"I'm in lead training\". Your team gets a list of who checked in and sends each group its pack. The leads show up in My Leads.",
    links: [{ label: "Go to Home", to: "/dashboard" }, { label: "Open My Leads", to: "/dashboard/my-leads" }] },
  // The most common Support Desk ask (12-09): lead packs in named states.
  { topic: "Leads", q: "How do I get leads in my states?",
    a: "Your packs follow the states you're licensed in. If Home asks \"Which state are you licensed in?\", answer it and your leads come in those states. Licensed in a new state? Send a lead pack request with the state and it gets added.",
    links: [{ label: "Go to Home", to: "/dashboard" }, { label: "Lead pack request", to: "/dashboard/help?tab=desk&topic=lead-packs" }] },
  { topic: "Leads", q: "My Leads is empty. Why?",
    a: "My Leads only shows leads your team has sent you and that aren't paused. Check in on Home so your team sees you need leads. Worked through everything? Check in again tomorrow.",
    links: [{ label: "Go to Home", to: "/dashboard" }] },
  { topic: "Leads", q: "My client lives in a state I'm not licensed in.",
    a: "Flip the deal. In My Pipeline tap Flip deal, type the client's state, pick the licensed agent who writes it and enter the client. You can follow the policy status, and you get $100 once the policy is issued and paid.",
    links: [{ label: "Open My Pipeline", to: "/dashboard/agent-pipeline" }] },

  { topic: "Selling", q: "What do I say on the call?",
    a: "Watch Script Mastery and the Closer Operating System below, then listen to the top calls. The script is also on the dialer next to every call. Every objection has its answer in the Objections tab.",
    links: [{ label: "Top calls", to: "/dashboard/training/library?tab=calls" }, { label: "Objections", to: "/dashboard/training/library?tab=objections" }] },
  { topic: "Selling", q: "How do I quote and submit with Ethos?",
    a: "Watch \"Quoting and applying through Ethos\" below. It goes from the quote to a submitted application in about a minute.",
    links: [{ label: "Scripts and guides", to: "/dashboard/training/library?tab=library" }] },
  { topic: "Selling", q: "I closed a deal. How do I post it?",
    a: "Tap Add a Deal (in the menu, or Actions on your phone), enter the deal and save. It counts on the board once it saves.",
    links: [{ label: "Open Book of Business", to: "/dashboard/production" }] },
  // Sam 2026-12-24: a licensed agent without the carrier's contract can share a sale with the contracted writer.
  { topic: "Selling", q: "I'm licensed but not contracted yet. Can I post a sale?",
    a: "Yes, when a contracted agent wrote it through their carrier portal. In Post a Deal, check \"Comp split with another agent\" and pick that agent. The sale shows on both books with your share. Not licensed yet? Use Flip deal in My Pipeline.",
    links: [{ label: "Open Book of Business", to: "/dashboard/production" }, { label: "Open My Pipeline", to: "/dashboard/agent-pipeline" }] },

  { topic: "Licensing + contracting", q: "How do I get licensed?",
    a: "Follow the licensing steps: sign up for the course, pass the state exam, get your license number. The steps and the video are on the licensing page.",
    links: [{ label: "Licensing steps", to: "/resources/licensing" }] },
  { topic: "Licensing + contracting", q: "How do I move my Ethos contract to Galaxy?",
    a: "Email agents@getethos.com from the email you sign in to Ethos with. Subject: Reparenting Request. Say you're requesting to be reparented under MGN IMO, with your name and NPN. Name MGN IMO only, not Galaxy. CC Sam.",
    links: [{ label: "Contracting profile", to: "/dashboard/contracting-profile" }] },
  { topic: "Licensing + contracting", q: "Where do I fill in my contracting details?",
    a: "On your contracting profile. Filling it in starts your contracts. Each carrier is checked off on your profile as it's done.",
    links: [{ label: "Contracting profile", to: "/dashboard/contracting-profile" }] },

  { topic: "Money", q: "When do I get paid?",
    a: "Ethos pays commissions through MGN on Ethos's schedule. Your policies, commissions and payment dates are on Finances.",
    links: [{ label: "Open Finances", to: "/dashboard/finances" }] },
  { topic: "Money", q: "A payment is missing or wrong.",
    a: "Open Finances, find the policy, and send the policy number and the amount through Support Desk. It gets checked against the carrier statement.",
    links: [{ label: "Open Finances", to: "/dashboard/finances" }, { label: "Support Desk", to: "/dashboard/help?tab=desk" }] },
  { topic: "Money", q: "What's a chargeback?",
    a: "If a policy lapses early, the carrier takes back the commission. Fact-find properly, set a premium they can keep paying, and call them at 30, 60 and 90 days.",
    links: [{ label: "Open Finances", to: "/dashboard/finances" }] },

  { topic: "Team", q: "How do I bring someone on?",
    a: "Send your join link. They sign up under you and get their login the same day. Leaders set the recruit's comp there; anything at or above your own level is set 5 below you.",
    links: [{ label: "Grow my team", to: "/dashboard/grow" }, { label: "Refer a recruit", to: "/dashboard/referrals/new" }] },
  { topic: "Team", q: "Where do I see the board?",
    a: "The Leaderboard shows today's standing. Wins & Awards has the milestones.",
    links: [{ label: "Leaderboard", to: "/dashboard/leaderboard" }, { label: "Wins & Awards", to: "/dashboard/awards" }] },
  { topic: "Team", q: "My question isn't here.",
    a: "Open Support Desk and ask. The answer gets added here so the next person doesn't have to ask.",
    links: [{ label: "Support Desk", to: "/dashboard/help?tab=desk" }] },
];

/** Case-insensitive match on question, answer and topic; every word has to appear somewhere. */
export function searchResourceAnswers(query: string, answers: ResourceAnswer[] = RESOURCE_ANSWERS): ResourceAnswer[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return answers;
  return answers.filter((item) => {
    const hay = `${item.topic} ${item.q} ${item.a}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}
