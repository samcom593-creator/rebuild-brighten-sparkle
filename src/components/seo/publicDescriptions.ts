/**
 * The search description of each public page. index.html ships one description for the whole site, so without
 * this every page showed the same line in search results. "/" and /careers* write their own.
 * Every other sitemap page needs an entry here: src/tests/components/publicDescriptions.test.tsx.
 */
export const PUBLIC_DESCRIPTIONS: Record<string, string> = {
  "/apply": "Apply to sell life insurance with Galaxy Financial. Remote, 1099, commission only. Licensed or not, the application takes about 3 minutes.",
  "/get-licensed": "How to get your life insurance license: state requirements, the pre-licensing course, the exam, fingerprints and your application, step by step.",
  "/vsl": "Watch the short Galaxy Financial overview for life insurance producers: the platform, the support and how to apply.",
  "/schedule-call": "Book a call with Galaxy Financial about selling life insurance, getting licensed or joining as a licensed agent.",
  "/leads": "Galaxy Financial agents: see your assigned leads, ask for a lead pack or request dialer access. New here? Apply to join.",
  "/dialer": "Request dialer access and see your calling tools as a Galaxy Financial life insurance agent. New here? Apply to join.",
  "/agencies": "For life insurance agency owners: contracts, leads, an auto dialer, a CRM and recruiting tools from Galaxy Financial. Keep your name and your team.",
  "/contact": "Contact Galaxy Financial by phone, text or email, or book a call about recruiting, licensing, onboarding or general questions.",
  "/data-deletion": "How to ask Galaxy Financial to delete the personal information we hold about you.",
  "/privacy": "How Galaxy Financial collects, uses, shares and protects your personal information, and the choices you have.",
  "/terms": "The terms that apply when you use the Galaxy Financial website, apply to join or sign in as an agent.",
  "/disclosures": "Income, contractor status, licensing and carrier disclosures for Galaxy Financial and its independent agents.",
};
