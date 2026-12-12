import { useEffect, useRef, useState } from "react";
import { Phone, Mail, MessageSquare, RefreshCw } from "lucide-react";
import { galaxyBookingKey, privateBookingWidget } from "@/lib/apexConfig";
import { Button } from "@/components/ui/button";

interface CalendlyEmbedProps {
  url: string;
  className?: string;
}

/**
 * Graceful embed for the most literal money action on the site — a licensed
 * applicant booking the hire call. If booking can't render, the applicant must
 * never hit a silent dead end; this component always has a phone/email fallback.
 *
 * Two independent failure classes, two owners:
 *
 *  1. Dead/renamed SLUG (Calendly 404) — owned SERVER-SIDE by the daily
 *     check-calendly-brand.sh guard (launchd com.samjames.apex.website-calendly-brand),
 *     which reads Calendly's event_types API. A cross-origin `fetch(..., {mode:
 *     "no-cors"})` HERE resolves opaque on ANY status including 404, so the
 *     client literally cannot read a dead-slug status — the HEAD probe below only
 *     catches a TOTAL network/DNS failure, not a 404.
 *
 *  2. The widget SCRIPT never loads — uBlock/corporate filter lists routinely
 *     block assets.calendly.com, and CDNs hiccup. This is invisible to the
 *     server-side guard and to the headless live-render guard (no adblocker), so
 *     without the onerror + post-load mount watchdog below, the inline-widget
 *     div would sit as an empty 700px box with no CTA and no fallback. That case
 *     now routes to the same manual-contact fallback.
 */

// Generous on purpose: the watchdog starts only AFTER the script's load event,
// so it is independent of connection speed. Long enough that a slow iframe
// injection is never mistaken for a failure; short enough that a real block
// surfaces the manual-contact fallback while the applicant is still on the page.
export const WIDGET_MOUNT_WATCHDOG_MS = 12000;

export function CalendlyEmbed({ url, className = "" }: CalendlyEmbedProps) {
  const [reachable, setReachable] = useState<boolean | null>(null);
  const [providerUrl, setProviderUrl] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const widgetRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    const ctrl = new AbortController();
    setReachable(null);
    setProviderUrl(null);
    async function load() {
      const event = galaxyBookingKey(url);
      let address = url;
      if (event) {
        const { supabase } = await import("@/integrations/supabase/client");
        const { data, error } = await supabase.functions.invoke<{ url: string }>("client-service", {
          body: { action: "booking", event, state: new URL(url).searchParams.get("state") },
          signal: ctrl.signal,
        });
        if (error || !data?.url) throw new Error("Calendar unavailable");
        address = privateBookingWidget(url, data.url);
      }
      await fetch(address, { method: "HEAD", mode: "no-cors", signal: ctrl.signal });
      if (!cancelled) { setProviderUrl(address); setReachable(true); }
    }
    const timer = setTimeout(() => ctrl.abort(), 12000);
    load().catch(() => { if (!cancelled) setReachable(false); }).finally(() => clearTimeout(timer));
    return () => { cancelled = true; ctrl.abort(); clearTimeout(timer); };
  }, [url, attempt]);

  useEffect(() => {
    if (reachable !== true || !providerUrl) return;
    let cancelled = false;
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    const script = document.createElement("script");
    script.src = "https://assets.calendly.com/assets/external/widget.js";
    script.async = true;
    // Blocked by an adblocker / corporate filter, CDN down, or script 404 → the
    // error event fires and we route to the phone/email fallback instead of
    // leaving an empty booking box.
    script.onerror = () => { if (!cancelled) setReachable(false); };
    // Script loaded (200): Calendly injects its iframe into .calendly-inline-widget
    // on load. If nothing mounted within the watchdog window, init was blocked or
    // failed mid-flight — fall back rather than show a permanently empty box.
    script.onload = () => {
      watchdog = setTimeout(() => {
        if (cancelled) return;
        if (!widgetRef.current || widgetRef.current.childElementCount === 0) {
          setReachable(false);
        }
      }, WIDGET_MOUNT_WATCHDOG_MS);
    };
    document.body.appendChild(script);
    return () => {
      cancelled = true;
      if (watchdog) clearTimeout(watchdog);
      script.remove();
    };
  }, [reachable, providerUrl]);

  if (reachable === false) {
    return (
      <div data-booking-retry={url} className={`rounded-md border border-primary/30 bg-white dark:bg-card p-6 md:p-8 ${className}`}>
        <div className="text-center mb-6">
          <h3 className="text-2xl font-bold text-foreground mb-2">Let's Talk</h3>
          <p className="text-sm text-slate-600 dark:text-slate-300">
            Booking is offline for the moment. Reach Sam directly using any of these:
          </p>
        </div>
        <div className="grid gap-3 md:grid-cols-3">
          <Button asChild size="lg" className="bg-emerald-500 hover:bg-emerald-600 text-white gap-2">
            <a href="tel:+14697676068" aria-label="Call Sam">
              <Phone className="h-4 w-4" /> Call
            </a>
          </Button>
          <Button asChild size="lg" variant="outline" className="gap-2">
            <a href="sms:+14697676068?body=Hey%20Sam%2C%20I'd%20like%20to%20book%20a%20call%20about%20Galaxy." aria-label="Text Sam">
              <MessageSquare className="h-4 w-4" /> Text
            </a>
          </Button>
          <Button asChild size="lg" variant="outline" className="gap-2">
            <a href="mailto:sam.com593@gmail.com?subject=Book%20a%20call" aria-label="Email Sam">
              <Mail className="h-4 w-4" /> Email
            </a>
          </Button>
        </div>
        <p className="text-xs text-center text-slate-600 dark:text-slate-300 mt-6">
          <button type="button" onClick={() => { setReachable(null); setAttempt((n) => n + 1); }} className="inline-flex min-h-11 items-center gap-1 text-primary hover:underline">
            Try loading the calendar again <RefreshCw className="h-3 w-3" />
          </button>
        </p>
      </div>
    );
  }

  if (!providerUrl) return <p role="status" className={`py-8 text-center text-muted-foreground ${className}`}>Loading available times…</p>;
  return (
    <div
      ref={widgetRef}
      className={`calendly-inline-widget ${className}`}
      data-url={providerUrl}
      style={{ width: "100%", height: "min(950px, max(700px, 90vh))" }}
    />
  );
}
