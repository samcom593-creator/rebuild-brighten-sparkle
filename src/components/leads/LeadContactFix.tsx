// Sam, 2026-12-29: "agents putting bad phone numbers in ... I frequently use TruePeopleSearch ... allowing them
// when they work leads to add the email". On the lead itself: one tap opens the lookup with the client's name and
// state filled in, the agent types the number they found, and the lead is back on their To call list on it.
// my_lead_update_contact checks the number the same way cleanUsPhone does and keeps the old one as replaced.
import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { ExternalLink, Mail, PhoneOff } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { looseSupabase } from "@/lib/looseSupabase";
import { cleanEmail, cleanUsPhone, peopleSearchLinks, phoneProblem } from "@/lib/leadContact";
import { formatPhoneDisplay } from "@/lib/phone";
import { cn } from "@/lib/utils";

export type ContactFixLead = {
  item_id: string;
  first_name: string | null;
  last_name: string | null;
  state: string | null;
  email: string | null;
  status: string;
  attrs: Record<string, unknown> | null;
};

export type ContactFixResult = { phoneChanged: boolean; emailChanged: boolean; status: string; phone10: string | null };

type Reply = { ok?: boolean; phone_changed?: boolean; email_changed?: boolean; status?: string; phone10?: string | null };

const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

export function LeadContactFix({ lead, onSaved, large = false }: {
  lead: ContactFixLead;
  onSaved?: (result: ContactFixResult) => void;
  /** Work mode: bigger touch targets. */
  large?: boolean;
}) {
  const bad = lead.status === "bad_number" || lead.attrs?.invalid_number === true;
  const [open, setOpen] = useState<"phone" | "email" | null>(bad ? "phone" : null);
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const cleanPhone = cleanUsPhone(phone);
  const phoneHint = phoneProblem(phone);
  const goodEmail = cleanEmail(email);
  const links = peopleSearchLinks({
    first: lead.first_name, last: lead.last_name, state: lead.state,
    city: text(lead.attrs?.city) ?? text(lead.attrs?.client_city),
  });

  const save = useMutation({
    mutationKey: ["my-leads", "contact-fix", lead.item_id],
    meta: { silent: true },
    mutationFn: async (input: { phone?: string; email?: string }) => {
      const { data, error } = await looseSupabase.rpc<Reply>("my_lead_update_contact", {
        p_item: lead.item_id, p_phone: input.phone ?? null, p_email: input.email ?? null,
      });
      if (error) throw new Error(error.message);
      if (!data || data.ok !== true) throw new Error("Galaxy did not confirm the change. Refresh before trying again.");
      return {
        phoneChanged: data.phone_changed === true, emailChanged: data.email_changed === true,
        status: typeof data.status === "string" ? data.status : lead.status, phone10: data.phone10 ?? null,
      } satisfies ContactFixResult;
    },
    onSuccess: (result) => {
      if (result.phoneChanged) {
        toast.success(result.status === "new" && lead.status !== "new"
          ? "New number saved. The lead is back on your To call list."
          : "New number saved. Call it now.");
        setPhone("");
      } else if (result.emailChanged) {
        toast.success("Email saved to this lead.");
        setEmail("");
      } else {
        toast.success("Nothing changed: that is already on the lead.");
      }
      setOpen(null);
      onSaved?.(result);
    },
    onError: (error: Error) => toast.error(error.message || "Could not save. Check the lead and try again."),
  });

  const size = large ? "default" : "sm";
  return (
    <section data-testid="lead-contact-fix" className={cn("space-y-2", bad && "rounded-lg border border-rose-500/40 bg-rose-500/5 p-3")}>
      {bad && open === "phone" && (
        <p className="text-sm font-medium text-rose-700 dark:text-rose-200">This number did not work. Find their real one; it takes about 30 seconds.</p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="button" size={size} variant={open === "phone" ? "default" : "outline"} aria-expanded={open === "phone"}
          onClick={() => setOpen((v) => (v === "phone" ? null : "phone"))} data-testid="contact-fix-phone-toggle">
          <PhoneOff className="mr-1 h-3.5 w-3.5" aria-hidden="true" />Wrong number? Add the new one
        </Button>
        <Button type="button" size={size} variant={open === "email" ? "default" : "outline"} aria-expanded={open === "email"}
          onClick={() => setOpen((v) => (v === "email" ? null : "email"))} data-testid="contact-fix-email-toggle">
          <Mail className="mr-1 h-3.5 w-3.5" aria-hidden="true" />{lead.email ? "Change email" : "Add email"}
        </Button>
      </div>

      {open === "phone" && (
        <form className="space-y-2" data-testid="contact-fix-phone-form"
          onSubmit={(e) => { e.preventDefault(); if (cleanPhone) save.mutate({ phone: cleanPhone }); }}>
          {links.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-muted-foreground">1. Look them up:</span>
              {links.map((link) => (
                <Button key={link.key} asChild size="sm" variant="secondary">
                  <a href={link.href} target="_blank" rel="noopener noreferrer" data-testid={`people-search-${link.key}`}>
                    {link.label}<ExternalLink className="ml-1 h-3 w-3" aria-hidden="true" />
                  </a>
                </Button>
              ))}
            </div>
          )}
          <label className="block text-xs text-muted-foreground" htmlFor={`fix-phone-${lead.item_id}`}>2. Type the number you found</label>
          <div className="flex flex-wrap gap-2">
            <Input id={`fix-phone-${lead.item_id}`} type="tel" inputMode="tel" autoComplete="off" value={phone}
              onChange={(e) => setPhone(e.target.value)} placeholder="(615) 234-5678" className={cn("max-w-[14rem]", large && "h-11 text-base")}
              aria-invalid={!!phoneHint} aria-describedby={`fix-phone-hint-${lead.item_id}`} />
            <Button type="submit" size={size} disabled={!cleanPhone || save.isPending} data-testid="contact-fix-phone-save">
              {save.isPending ? "Saving…" : cleanPhone ? `Save ${formatPhoneDisplay(cleanPhone)}` : "Save number"}
            </Button>
          </div>
          <p id={`fix-phone-hint-${lead.item_id}`} className={cn("text-xs", phoneHint ? "text-rose-600 dark:text-rose-300" : "text-muted-foreground")} role={phoneHint ? "alert" : undefined}>
            {phoneHint ?? "The old number is kept on record. Do Not Call numbers are refused."}
          </p>
        </form>
      )}

      {open === "email" && (
        <form className="flex flex-wrap gap-2" data-testid="contact-fix-email-form"
          onSubmit={(e) => { e.preventDefault(); if (goodEmail) save.mutate({ email: goodEmail }); }}>
          <Input type="email" inputMode="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)}
            placeholder={lead.email ?? "name@example.com"} aria-label="Client email" className={cn("max-w-[18rem]", large && "h-11 text-base")} />
          <Button type="submit" size={size} disabled={!goodEmail || save.isPending} data-testid="contact-fix-email-save">
            {save.isPending ? "Saving…" : "Save email"}
          </Button>
        </form>
      )}
    </section>
  );
}
