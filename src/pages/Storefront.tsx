import { Link, useSearchParams } from "react-router-dom";
import { usePageTitle } from "@/hooks/usePageTitle";
import { ArrowRight, Crown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";

/**
 * /storefront — Stripe Payment Link redirect target.
 *
 * 2026-04-29: every Stripe Payment Link in `dialer_payment_link.md`
 * (Gold + Platinum + others) redirects to
 * `galaxyfinancial.org/storefront?paid=1` after checkout. That URL was
 * returning 404. This page renders a checkout-return view when
 * `?paid=1` is present and a clean offer-list otherwise.
 */
const SKUS = [
  {
    name: "Gold Leads + Dialer",
    price: "$250 / week",
    blurb: "Quality leads ≤30 days old · weekly drop · ReadyMode dialer included",
    href: "https://buy.stripe.com/dRm28q56XbDN7uH8w97ss02",
  },
  {
    name: "Platinum Vet Leads + Dialer",
    price: "$500 / week",
    blurb: "Hottest leads from this week · first-access · ReadyMode dialer",
    href: "https://buy.stripe.com/28E8wOfLB7nx8yLcMp7ss03",
  },
];

export default function Storefront() {
  usePageTitle("Galaxy Storefront · Subscribe");
  const [params] = useSearchParams();
  const returnedFromCheckout = params.get("paid") === "1";

  return (
    <div className="min-h-screen bg-white dark:bg-card text-foreground">
      <header className="border-b border-slate-200 dark:border-border/60">
        <div className="max-w-5xl mx-auto px-4 py-4 flex items-center justify-between">
          <Link to="/" className="flex items-center gap-2 font-bold">
            <Crown className="h-6 w-6 text-emerald-400" /> Galaxy Financial
          </Link>
          <Button asChild variant="ghost" size="sm">
            <Link to="/dashboard">Dashboard</Link>
          </Button>
        </div>
      </header>

      <main className="max-w-3xl mx-auto px-4 py-12 md:py-16">
        {returnedFromCheckout ? (
          <Card className="border-emerald-500/40 bg-white dark:bg-card reveal">
            <CardHeader className="text-center">
              <h1 className="text-3xl font-extrabold text-foreground">Check your order status</h1>
            </CardHeader>
            <CardContent className="space-y-5 text-center text-slate-600 dark:text-slate-300">
              <p>
                Check the email address you used at checkout for your Stripe receipt. Lead assignments appear in My Leads once they are available.
              </p>
              <div className="flex flex-col sm:flex-row gap-3 justify-center pt-2">
                <Button asChild className="bg-emerald-500 hover:bg-emerald-600">
                  <Link to="/dashboard/my-leads" className="gap-2">
                    Open My Leads <ArrowRight className="h-4 w-4" />
                  </Link>
                </Button>
                <Button asChild variant="outline" className="gap-2">
                  <Link to="/contact">Get order help</Link>
                </Button>
              </div>
            </CardContent>
          </Card>
        ) : (
          <>
            <div className="text-center mb-10">
              <h1 className="text-4xl md:text-5xl font-extrabold tracking-tight">Galaxy Storefront</h1>
              <p className="text-muted-foreground mt-3 text-lg">Weekly lead and dialer subscriptions.</p>
            </div>
            <div className="grid gap-5 md:grid-cols-2">
              {SKUS.map((s) => (
                <Card key={s.name} className="border-slate-200 dark:border-border bg-white dark:bg-card/60 hover:border-emerald-500/50 transition-colors">
                  <CardHeader>
                    <h2 className="text-xl font-bold text-foreground">{s.name}</h2>
                    <div className="text-2xl font-extrabold text-emerald-400 pt-1">{s.price}</div>
                  </CardHeader>
                  <CardContent>
                    <p className="text-sm text-muted-foreground mb-5">{s.blurb}</p>
                    <Button asChild className="w-full bg-emerald-500 hover:bg-emerald-600 text-white">
                      <a href={s.href} target="_blank" rel="noopener noreferrer" className="gap-2">
                        Subscribe <ArrowRight className="h-4 w-4" />
                      </a>
                    </Button>
                  </CardContent>
                </Card>
              ))}
            </div>
          </>
        )}
      </main>
    </div>
  );
}
