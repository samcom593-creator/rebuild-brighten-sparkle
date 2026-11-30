import { useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { CalendarDays, FileCheck, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";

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
  const [intent, setIntent] = useState<Intent>("policy");
  const [state, setState] = useState("");
  const [config, setConfig] = useState<ServiceConfig>();
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState("");
  const [sent, setSent] = useState(false);
  const [requestKey, setRequestKey] = useState(() => crypto.randomUUID());

  useEffect(() => {
    let current = true;
    void supabase.functions.invoke<ServiceConfig>("client-service", { body: { action: "config", state } })
      .then(({ data, error }) => {
        if (current) setConfig(!error && data?.ok ? data : undefined);
      });
    return () => { current = false; };
  }, [state]);

  async function requestCallback(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setMessage("");
    const data = new FormData(event.currentTarget);
    try {
      const result = await supabase.functions.invoke<{ ok: boolean }>("client-service", {
        body: {
          action: "callback", intent, state, request_key: requestKey,
          first_name: data.get("first_name"), email: data.get("email"), phone: data.get("phone"),
          reason: data.get("reason"), permission: data.has("permission"), company_website: data.get("company_website"),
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

  const calendarLink = config?.links[intent];
  const book = calendarLink && sent ? `${calendarLink}?utm_content=${requestKey}` : calendarLink;
  return (
    <main className="min-h-screen bg-background text-foreground">
      <div className="mx-auto max-w-4xl space-y-8 px-5 py-8 sm:px-8 sm:py-12">
        <Link to="/" className="inline-flex min-h-10 items-center text-sm text-muted-foreground hover:text-foreground">Galaxy Financial home</Link>
        <header className="space-y-3">
          <h1 className="text-4xl font-semibold tracking-tight sm:text-5xl">Life insurance client service</h1>
          <p className="max-w-xl text-base text-muted-foreground">Get help with a policy, finish an application, or talk with Sam about coverage.</p>
        </header>

        <div className="grid gap-3 sm:grid-cols-3" aria-label="How can we help?">
          {Object.entries(choices).map(([value, { title, description, icon: Icon }]) => (
            <button key={value} type="button" aria-pressed={intent === value} disabled={submitting}
              onClick={() => {
                setIntent(value as Intent);
                setSent(false);
                setMessage("");
                setRequestKey(crypto.randomUUID());
              }}
              className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4 text-left text-card-foreground hover:border-primary aria-pressed:border-primary aria-pressed:ring-1 aria-pressed:ring-primary">
              <Icon className="size-5 text-primary" aria-hidden />
              <span className="font-semibold">{title}</span>
              <span className="text-sm text-muted-foreground">{description}</span>
            </button>
          ))}
        </div>

        {intent === "policy" && (
          <section className="space-y-3 rounded-lg border border-border p-5" aria-labelledby="policy-service-title">
            <h2 id="policy-service-title" className="text-xl font-semibold">Service your existing policy</h2>
            <p className="text-sm text-muted-foreground">For claims, payment deadlines, or changes to your policy, use the carrier contact listed on your policy documents.</p>
            <Button asChild variant="outline"><a href="https://app.ethos.com/login">Sign in to Ethos</a></Button>
          </section>
        )}

        <form onSubmit={requestCallback} className="grid gap-4 rounded-lg border border-border bg-card p-5 text-card-foreground sm:grid-cols-2">
          <h2 className="text-xl font-semibold sm:col-span-2">{choices[intent].title}</h2>
          <label className="grid gap-1 text-sm font-medium">
            State of residence
            <select required value={state} disabled={submitting || sent} onChange={(event) => { setConfig(undefined); setState(event.target.value); }}
              className="h-10 rounded-md border border-input bg-background px-3 text-foreground">
              <option value="">Choose your state</option>
              {states.map((code) => <option key={code} value={code}>{code}</option>)}
            </select>
          </label>
          {(book || (intent === "coverage" && config?.quote)) && (
            <div className="flex flex-wrap items-end gap-2 sm:col-span-2">
              {book && <Button asChild><a href={book}>Choose a time with Sam</a></Button>}
              {intent === "coverage" && config?.quote && <Button asChild variant="outline"><a href={config.quote}>Get a quote through Ethos</a></Button>}
            </div>
          )}
          {sent ? <p role="status" className="sm:col-span-2">Your callback request was received.</p> : <>
            <p className="text-sm text-muted-foreground sm:col-span-2">Request a callback if you’d rather speak by phone.</p>
            <label className="grid gap-1 text-sm font-medium">First name<Input name="first_name" autoComplete="given-name" maxLength={80} required /></label>
            <label className="grid gap-1 text-sm font-medium">Email<Input name="email" type="email" autoComplete="email" maxLength={254} required /></label>
            <label className="grid gap-1 text-sm font-medium">Phone<Input name="phone" type="tel" autoComplete="tel" maxLength={32} required /></label>
            <label className="grid gap-1 text-sm font-medium">What prompted your request?
              <select key={intent} name="reason" className="h-10 rounded-md border border-input bg-background px-3 text-foreground">
                <option value="">Optional</option>
                {Object.entries(reasons[intent]).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <label className="hidden" aria-hidden>Company website<Input name="company_website" tabIndex={-1} autoComplete="off" /></label>
            <label className="flex items-start gap-2 text-sm sm:col-span-2"><input name="permission" required type="checkbox" className="mt-1" /> You may call or email me about this request.</label>
            <div className="flex flex-wrap items-center gap-4 sm:col-span-2">
              <Button type="submit" disabled={submitting}>{submitting ? "Sending…" : "Request a callback"}</Button>
              <Link to="/privacy" className="text-sm text-muted-foreground underline">Privacy policy</Link>
            </div>
            {message && <p role="alert" className="text-sm text-destructive sm:col-span-2">{message}</p>}
          </>}
        </form>
      </div>
    </main>
  );
}
