import { useEffect, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ArrowUpRight, CalendarDays, FileCheck, Phone, ShieldCheck } from "lucide-react";
import { CalendlyEmbed } from "@/components/landing/CalendlyEmbed";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import { usePageTitle } from "@/hooks/usePageTitle";

const choices = {
  policy: { title: "Review my current policy", description: "Get help with your coverage, beneficiaries, payments, or policy documents.", icon: ShieldCheck },
  application: { title: "Finish my application", description: "Get help with an application you already started.", icon: FileCheck },
  coverage: { title: "Explore coverage options", description: "Talk through life insurance for your family, mortgage, or long-term needs.", icon: CalendarDays },
};
type Intent = keyof typeof choices;
type ServiceConfig = { ok: boolean; links: Partial<Record<Intent, string>>; quote: string | null };
const states = "AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY".split(" ");
const reasons: Record<Intent, Record<string, string>> = {
  policy: { policy_details: "Policy details or documents", beneficiary: "Beneficiary question", payment: "Payment or lapse concern", claim: "Claim help" },
  application: { finish_application: "Help with a step on my application" },
  coverage: { mortgage: "Mortgage protection", family: "Spouse or family protection", permanent: "Permanent life insurance (whole life or IUL)", other: "Something else" },
};

export default function ClientService() {
  usePageTitle("Life Insurance Client Service · Galaxy Financial");
  const [params, setParams] = useSearchParams();
  const requested = params.get("intent");
  const intent: Intent = requested === "application" || requested === "coverage" ? requested : "policy";
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [callbackOpen, setCallbackOpen] = useState(requested === "policy" && params.get("source") === "book");
  const [state, setState] = useState("");
  const [config, setConfig] = useState<{ state: string; result: ServiceConfig | null }>();
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState("");
  const [sent, setSent] = useState(false);
  const [requestKey, setRequestKey] = useState(() => crypto.randomUUID());

  useEffect(() => {
    let current = true;
    void supabase.functions.invoke<ServiceConfig>("client-service", { body: { action: "config", state } })
      .then(({ data, error }) => {
        if (current) setConfig({ state, result: !error && data?.ok ? data : null });
      });
    return () => { current = false; };
  }, [state]);

  async function requestCallback(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!state || submitting) return;
    setSubmitting(true);
    setMessage("");
    const data = new FormData(event.currentTarget);
    try {
      const result = await supabase.functions.invoke<{ ok: boolean }>("client-service", {
        body: {
          action: "callback", intent, state, request_key: requestKey, book_invitation: intent === "policy" && params.get("source") === "book",
          first_name: data.get("first_name"), email: data.get("email"), phone: data.get("phone"),
          preferred_callback: data.get("preferred_callback"), reason: data.get("reason"), permission: data.has("permission"), company_website: data.get("company_website"),
        },
      });
      if (result.error || !result.data?.ok) {
        setMessage("We couldn’t save your request. Check your details and try again.");
        return;
      }
      setSent(true);
    } catch {
      setMessage("We couldn’t confirm your request. Try again to check it.");
    } finally {
      setSubmitting(false);
    }
  }

  const currentConfig = config?.state === state ? config.result : undefined;
  const calendarLink = intent === "policy" ? config?.result?.links.policy : currentConfig?.links[intent];
  // A positive config result permits booking for this intent. Each widget visit
  // requests a fresh neutral link, including when an older server supplied a legacy URL.
  const bookingUrl = calendarLink ? new URL("https://galaxyfinancial.org/client-service") : null;
  bookingUrl?.searchParams.set("intent", intent);
  if (state) bookingUrl?.searchParams.set("state", state);
  bookingUrl?.searchParams.set("utm_source", "client_service");
  bookingUrl?.searchParams.set("utm_medium", "website");
  bookingUrl?.searchParams.set("utm_campaign", intent);
  if (sent) bookingUrl?.searchParams.set("utm_content", requestKey);
  const book = bookingUrl?.toString();
  const quote = intent === "coverage" ? currentConfig?.quote : null;
  const showCallback = callbackOpen || sent || (!book && (intent !== "policy" || currentConfig !== undefined));

  function choose(next: Intent) {
    if (next === intent) return;
    setParams((previous) => {
      const nextParams = new URLSearchParams(previous);
      nextParams.set("intent", next);
      return nextParams;
    }, { replace: true });
    setSent(false);
    setCallbackOpen(false);
    setCalendarOpen(false);
    setMessage("");
    setRequestKey(crypto.randomUUID());
  }

  function statePicker() {
    return (
      <label className="grid max-w-sm gap-1.5 text-sm font-medium">
        State of residence
        <select form="client-service-callback" required value={state} disabled={submitting || sent}
          onChange={(event) => { setCalendarOpen(false); setState(event.target.value); }}
          className="min-h-11 rounded-md border border-input bg-background px-3 text-foreground">
          <option value="">Choose your state</option>
          {states.map((code) => <option key={code} value={code}>{code}</option>)}
        </select>
      </label>
    );
  }

  return (
    <main className="min-h-screen bg-background text-foreground">
      <div className="mx-auto max-w-4xl space-y-6 px-5 pb-12 pt-5 sm:px-8 sm:pt-8">
        <Link to="/" className="inline-flex min-h-10 items-center text-sm text-muted-foreground hover:text-foreground">Home</Link>
        <header>
          <h1 className="text-4xl font-semibold tracking-tight sm:text-5xl">Life insurance client service</h1>
        </header>

        <div className="grid gap-2 sm:grid-cols-3" aria-label="How can we help?">
          {Object.entries(choices).map(([value, { title, icon: Icon }]) => (
            <button key={value} type="button" aria-pressed={intent === value} disabled={submitting}
              onClick={() => choose(value as Intent)}
              className="flex min-h-12 items-center gap-3 rounded-lg border border-border bg-card px-3 py-2.5 text-left text-sm font-medium text-card-foreground hover:border-primary aria-pressed:border-primary aria-pressed:ring-1 aria-pressed:ring-primary">
              <Icon className="size-5 shrink-0 text-primary" aria-hidden />
              <span>{title}</span>
            </button>
          ))}
        </div>

        <section className="space-y-4 rounded-xl border border-border bg-card p-5 text-card-foreground sm:p-7" aria-labelledby="service-action">
          <div className="space-y-1.5">
            <h2 id="service-action" className="text-2xl font-semibold tracking-tight">{choices[intent].title}</h2>
            <p className="max-w-xl text-sm leading-relaxed text-muted-foreground">{choices[intent].description}</p>
          </div>
          {intent !== "policy" && statePicker()}
          {(book || quote || !showCallback) && (
            <div className="flex flex-wrap items-center gap-2">
              {book && <Button type="button" className="min-h-11" aria-expanded={calendarOpen} onClick={() => setCalendarOpen(!calendarOpen)}>
                <CalendarDays className="size-4" aria-hidden />{intent === "policy" ? "Book my 10-minute policy review" : "Choose a time with Sam"}
              </Button>}
              {quote && <Button asChild variant="outline" className="min-h-11"><a href={quote}>Get a quote through Ethos</a></Button>}
              {!showCallback && <Button type="button" variant="outline" className="min-h-11" onClick={() => setCallbackOpen(true)}>
                <Phone className="size-4" aria-hidden /> Request a callback
              </Button>}
            </div>
          )}
          {book && calendarOpen && <CalendlyEmbed key={book} url={book} />}
          {intent !== "policy" && !!state && currentConfig === undefined && <p role="status" className="text-sm text-muted-foreground">Checking online booking in your state…</p>}
          {intent !== "policy" && !!state && currentConfig !== undefined && !book && <p className="text-sm text-muted-foreground">Request a callback and we’ll review your request.</p>}
          {intent === "policy" && (
            <div className="space-y-2 border-t border-border pt-4 text-sm">
              <p className="text-muted-foreground">Have a claim or a payment deadline? Contact your carrier using the number on your policy documents.</p>
              <a href="https://app.ethos.com/login" className="inline-flex min-h-9 items-center gap-1 font-medium text-foreground underline underline-offset-4">
                Sign in to your existing Ethos policy <ArrowUpRight className="size-4" aria-hidden />
              </a>
            </div>
          )}
        </section>

        {showCallback && (
          <form id="client-service-callback" onSubmit={requestCallback} onFocus={() => setCallbackOpen(true)} className="grid gap-4 rounded-xl border border-border bg-card p-5 text-card-foreground sm:grid-cols-2 sm:p-7">
            <h2 className="text-xl font-semibold sm:col-span-2">{intent === "policy" ? "Request a policy review" : "Request a callback"}</h2>
            {sent ? <div role="status" className="space-y-1 sm:col-span-2">
              <p className="font-medium">Your callback request was received.</p>
              <p className="text-sm text-muted-foreground">{book ? "You can also choose a time above." : "We’ll use the contact details you provided to follow up."}</p>
            </div> : <>
              {intent === "policy" && <div className="sm:col-span-2">{statePicker()}</div>}
              <label className="grid gap-1 text-sm font-medium">First name<Input name="first_name" autoComplete="given-name" maxLength={80} required /></label>
              <label className="grid gap-1 text-sm font-medium">Phone<Input name="phone" type="tel" autoComplete="tel" maxLength={32} required /></label>
              <label className="grid gap-1 text-sm font-medium">Email<Input name="email" type="email" autoComplete="email" maxLength={254} required /></label>
              <label className="grid gap-1 text-sm font-medium">What can we help with?
                <select key={intent} name="reason" className="min-h-10 rounded-md border border-input bg-background px-3 text-foreground">
                  <option value="">Optional</option>
                  {Object.entries(reasons[intent]).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
              {intent === "policy" && <label className="grid gap-1 text-sm font-medium">Preferred callback time (your local time)
                <select name="preferred_callback" className="min-h-10 rounded-md border border-input bg-background px-3">
                  <option value="">Any time during business hours</option>
                  <option>Morning (9 AM–noon)</option>
                  <option>Afternoon (noon–3 PM)</option>
                  <option>Late afternoon (3–5 PM)</option>
                </select>
              </label>}
              <label className="hidden" aria-hidden>Company website<Input name="company_website" tabIndex={-1} autoComplete="off" /></label>
              <label className="flex items-start gap-2 text-sm sm:col-span-2"><input name="permission" required type="checkbox" className="mt-1" /> You may call or email me about this request.</label>
              <div className="flex flex-wrap items-center gap-4 sm:col-span-2">
                <Button type="submit" disabled={submitting} className="min-h-11">{submitting ? "Sending…" : "Request a callback"}</Button>
                <Link to="/privacy" className="text-sm text-muted-foreground underline">Privacy policy</Link>
              </div>
              {message && <p role="alert" className="text-sm text-destructive sm:col-span-2">{message}</p>}
            </>}
          </form>
        )}
      </div>
    </main>
  );
}
