import { GalaxyLogo } from "@/components/layout/GalaxyLogo";
import { DialerWarmup } from "@/components/competition/DialerWarmup";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Check, TrendingUp, Users, Award, ArrowRight } from "lucide-react";
import { Link } from "react-router-dom";
import { usePageTitle } from "@/hooks/usePageTitle";

// Default export required because App.tsx loads this via React.lazy
// (`lazy(() => import("./pages/LeadsLanding"))`). Without it,
// /leads, /get-leads, and /dialer all crash with React error #306
// "element type is invalid: undefined."
export default function LeadsLanding() {
  usePageTitle("Galaxy Leads & Dialer");
  return (
    <div className="min-h-screen bg-white dark:bg-card">
      {/* Navigation */}
      <nav className="sticky top-0 z-50 backdrop-blur-sm border-b border-slate-200 dark:border-border/50">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-4 flex justify-between items-center">
          <Link to="/" className="text-2xl font-bold text-foreground">
            <GalaxyLogo className="h-10 w-auto" />
          </Link>
          <Button asChild variant="outline">
            <Link to="/dashboard">Dashboard</Link>
          </Button>
        </div>
      </nav>

      <main>
      {/* Hero Section */}
      <section className="relative overflow-hidden pt-20 pb-32 px-4 sm:px-6 lg:px-8">
        <div className="max-w-5xl mx-auto">
          {/* Animated background gradient */}
          <div className="absolute inset-0 bg-white dark:bg-card " />
          
          <div className="relative space-y-8 text-center">
            <h1 className="text-5xl sm:text-6xl lg:text-7xl font-bold text-foreground leading-tight">
              Life insurance <span className="text-primary">leads and dialer access</span>
            </h1>
            
            <p className="text-xl text-slate-600 dark:text-slate-300 max-w-2xl mx-auto leading-relaxed">
              Already with Galaxy? See your lead assignments or request dialer access. If you are shopping for leads, compare subscription plans.
            </p>

            <div className="flex flex-col sm:flex-row gap-4 justify-center pt-8">
              <Button asChild size="lg" className="bg-gradient-to-r from-teal-500 to-teal-600 hover:from-teal-600 hover:to-teal-700 text-white border-0">
                <Link to="/dashboard/my-leads" className="gap-2">
                  Open My Leads <ArrowRight className="h-5 w-5" />
                </Link>
              </Button>
              <Button asChild variant="outline" size="lg">
                <Link to="/storefront">Explore Lead Packs</Link>
              </Button>
            </div>

          </div>
        </div>
      </section>

      <div className="mx-auto max-w-5xl px-4 pb-8"><DialerWarmup /></div>

      {/* Benefits Section */}
      <section className="py-24 px-4 sm:px-6 lg:px-8 bg-slate-50 dark:bg-muted/50">
        <div className="max-w-5xl mx-auto">
          <div className="text-center mb-16">
            <h2 className="text-4xl font-bold text-foreground mb-4">
              Why Galaxy Agents Win
            </h2>
            <p className="text-xl text-muted-foreground">Everything you need to succeed in one platform</p>
          </div>

          <div className="grid md:grid-cols-2 gap-8">
            {benefits.map((benefit) => (
              <Card key={benefit.title} className="bg-slate-700/50 border-slate-600 hover:border-teal-500/50 transition-colors">
                <CardHeader>
                  <div className="flex items-start gap-4">
                    <div className="p-3 rounded-lg bg-teal-500/20 text-teal-400">
                      <benefit.icon className="h-6 w-6" />
                    </div>
                    <CardTitle className="text-xl text-foreground">{benefit.title}</CardTitle>
                  </div>
                </CardHeader>
                <CardContent>
                  <p className="text-slate-600 dark:text-slate-300">{benefit.description}</p>
                </CardContent>
              </Card>
            ))}
          </div>
        </div>
      </section>

      {/* What You Get Section — anchor for the "See Platform Demo" CTA */}
      <section id="platform-demo" className="py-24 px-4 sm:px-6 lg:px-8">
        <div className="max-w-5xl mx-auto">
          <div className="text-center mb-16">
            <h2 className="text-4xl font-bold text-foreground mb-4">
              Complete Agent Toolkit
            </h2>
          </div>

          <div className="bg-white dark:bg-card rounded-md p-12 border border-slate-600">
            <div className="grid md:grid-cols-2 gap-8">
              <div className="space-y-4">
                {features.slice(0, 5).map((feature) => (
                  <div key={feature.title} className="flex gap-3 items-start">
                    <Check className="h-6 w-6 text-teal-400 flex-shrink-0 mt-1" />
                    <div>
                      <h3 className="font-semibold text-foreground">{feature.title}</h3>
                      <p className="text-muted-foreground text-sm">{feature.desc}</p>
                    </div>
                  </div>
                ))}
              </div>
              <div className="space-y-4">
                {features.slice(5).map((feature) => (
                  <div key={feature.title} className="flex gap-3 items-start">
                    <Check className="h-6 w-6 text-info flex-shrink-0 mt-1" />
                    <div>
                      <h3 className="font-semibold text-foreground">{feature.title}</h3>
                      <p className="text-muted-foreground text-sm">{feature.desc}</p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* FAQ Section */}
      <section className="py-24 px-4 sm:px-6 lg:px-8 bg-slate-50 dark:bg-muted/50">
        <div className="max-w-3xl mx-auto">
          <div className="text-center mb-16">
            <h2 className="text-4xl font-bold text-foreground mb-4">
              Frequently Asked Questions
            </h2>
          </div>

          <div className="space-y-6">
            {faqs.map((faq) => (
              <Card key={faq.q} className="bg-slate-700/50 border-slate-600">
                <CardHeader>
                  <CardTitle className="text-lg text-foreground">{faq.q}</CardTitle>
                </CardHeader>
                <CardContent>
                  <p className="text-slate-600 dark:text-slate-300">{faq.a}</p>
                </CardContent>
              </Card>
            ))}
          </div>
        </div>
      </section>

      {/* CTA Section */}
      <section className="py-24 px-4 sm:px-6 lg:px-8 bg-white dark:bg-card">
        <div className="max-w-3xl mx-auto text-center">
          <h2 className="text-4xl font-bold text-foreground mb-6">
            Join Galaxy as an agent
          </h2>
          <p className="text-xl text-slate-600 dark:text-slate-300 mb-8">
            Apply to join the team. We have separate onboarding paths for licensed agents and applicants working toward a license.
          </p>
          <Button asChild size="lg" className="bg-gradient-to-r from-teal-500 to-teal-600 hover:from-teal-600 hover:to-teal-700 text-white border-0">
            <Link to="/apply" className="gap-2">
              Apply Now <ArrowRight className="h-5 w-5" />
            </Link>
          </Button>
        </div>
      </section>
      </main>

      {/* Footer */}
      <footer className="border-t border-slate-200 dark:border-border py-12 px-4 sm:px-6 lg:px-8 bg-white dark:bg-card">
        <div className="max-w-7xl mx-auto">
          <div className="grid md:grid-cols-4 gap-8 mb-8">
            <div>
              <h3 className="font-bold text-foreground mb-4">Galaxy Financial</h3>
              <p className="text-muted-foreground text-sm">Warm life insurance leads. Leads and dialer access for life insurance agents.</p>
            </div>
            <div>
              <h4 className="font-semibold text-foreground mb-4">Product</h4>
              <ul className="space-y-2 text-muted-foreground text-sm">
                <li><Link to="/leads" className="inline-flex min-h-6 items-center hover:text-teal-400 transition">Leads</Link></li>
                <li><Link to="/dashboard" className="inline-flex min-h-6 items-center hover:text-teal-400 transition">Dashboard</Link></li>
                <li><Link to="/dashboard/my-leads" className="inline-flex min-h-6 items-center hover:text-teal-400 transition">Dialer Access</Link></li>
              </ul>
            </div>
            <div>
              <h4 className="font-semibold text-foreground mb-4">Company</h4>
              <ul className="space-y-2 text-muted-foreground text-sm">
                <li><Link to="/" className="inline-flex min-h-6 items-center hover:text-teal-400 transition">About</Link></li>
                <li><Link to="/contact" className="inline-flex min-h-6 items-center hover:text-teal-400 transition">Contact</Link></li>
              </ul>
            </div>
            <div>
              <h4 className="font-semibold text-foreground mb-4">Legal</h4>
              <ul className="space-y-2 text-muted-foreground text-sm">
                <li><a href="https://galaxyfinancial.org/privacy" rel="noopener noreferrer" className="inline-flex min-h-6 items-center hover:text-teal-400 transition">Privacy</a></li>
                <li><a href="https://galaxyfinancial.org/terms" rel="noopener noreferrer" className="inline-flex min-h-6 items-center hover:text-teal-400 transition">Terms</a></li>
              </ul>
            </div>
          </div>
          <div className="border-t border-slate-200 dark:border-border pt-8 flex justify-between items-center text-muted-foreground text-sm">
            <p>&copy; 2026 Galaxy Financial. All rights reserved.</p>
            <p>Galaxy — Hold the Standard.</p>
          </div>
        </div>
      </footer>
    </div>
  );
}

const benefits = [
  {
    icon: TrendingUp,
    title: "Assigned Leads",
    description: "See assigned leads, follow-up dates, and calling availability in My Leads.",
  },
  {
    icon: Award,
    title: "Performance-Based Compensation",
    description: "Compensation follows your carrier contracts and production.",
  },
  {
    icon: Users,
    title: "Full Training & Support",
    description: "Complete onboarding, live mentorship, and ongoing support from experienced managers and top performers.",
  },
  {
    icon: TrendingUp,
    title: "Work From Anywhere",
    description: "100% remote. Use our cloud-based dialer and tools. Work your own hours. All you need is a computer.",
  },
];

const features = [
  { title: "Lead Distribution", desc: "Lead assignments and follow-up history" },
  { title: "Cloud Dialer", desc: "Professional VoIP calling system" },
  { title: "Lead Management", desc: "CRM to track all your applications" },
  { title: "Performance Tracking", desc: "Production and recorded commissions" },
  { title: "Manager Support", desc: "Dedicated agent support team" },
  { title: "Compliance Tools", desc: "Licensing and contracting resources" },
  { title: "Training Library", desc: "Scripts, videos, and best practices" },
  { title: "Weekly awards", desc: "Recognition for top producers and team milestones" },
];

const faqs = [
  {
    q: "How do commissions work?",
    a: "Commission depends on the policies you write and your carrier agreements.",
  },
  {
    q: "Do I need experience?",
    a: "No. We provide complete training, scripts, and mentorship. Some of our top earners started with no experience. What matters is your commitment.",
  },
  {
    q: "Are lead plans paid?",
    a: "The storefront lists paid subscriptions and their weekly prices. Your existing Galaxy assignments are shown separately in My Leads.",
  },
  {
    q: "When do I get paid?",
    a: "Commission timing varies by carrier and contract. Galaxy agents can review recorded payments in Finances.",
  },
  {
    q: "Can I work part-time?",
    a: "Yes. You set your own schedule. Some agents work 10 hours/week, others 40+. Follow the eligible calling hours shown in My Leads.",
  },
  {
    q: "What tools do I need?",
    a: "Just a laptop or computer with internet. We provide everything else: cloud dialer, CRM, lead management tools, and training materials.",
  },
];
