import { Link } from "react-router-dom";
import { ArrowRight, Package } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { usePageTitle } from "@/hooks/usePageTitle";

export default function Storefront() {
  usePageTitle("Lead Packs | Galaxy Financial");

  return (
    <main className="mx-auto max-w-2xl px-4 py-12 md:py-20">
      <Card className="bg-white dark:bg-card">
        <CardHeader>
          <Package aria-hidden="true" className="h-7 w-7 text-primary" />
          <h1 className="text-3xl font-bold">Lead packs and dialer access</h1>
        </CardHeader>
        <CardContent className="space-y-5">
          <p className="text-muted-foreground">
            Open My Leads to see your assignments or request a dialer. Request a lead pack to confirm availability and get Venmo payment instructions in Support Desk.
          </p>
          <div className="flex flex-col gap-3 sm:flex-row">
            <Button asChild>
              <Link to="/dashboard/my-leads" className="gap-2">Open My Leads <ArrowRight aria-hidden="true" className="h-4 w-4" /></Link>
            </Button>
            <Button asChild variant="outline">
              <Link to="/dashboard/help?tab=desk&topic=lead-packs">Request a lead pack</Link>
            </Button>
          </div>
          <Link to="/" className="inline-flex text-sm text-muted-foreground hover:underline">Galaxy Financial home</Link>
        </CardContent>
      </Card>
    </main>
  );
}
