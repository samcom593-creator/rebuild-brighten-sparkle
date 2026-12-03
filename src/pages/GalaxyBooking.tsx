import { Link, useLocation } from "react-router-dom";
import { CalendlyEmbed } from "@/components/landing/CalendlyEmbed";
import { GalaxyLogo } from "@/components/layout/GalaxyLogo";
import { usePageTitle } from "@/hooks/usePageTitle";
import { galaxyBookingProvider } from "@/lib/apexConfig";
import NotFound from "./NotFound";

export default function GalaxyBooking() {
  const { pathname, search } = useLocation();
  const address = `https://galaxyfinancial.org${pathname}${search}`;
  usePageTitle("Book a call · Galaxy Financial");
  if (!galaxyBookingProvider(address)) return <NotFound />;

  return (
    <main className="mx-auto min-h-screen max-w-5xl px-3 pb-8 sm:px-6">
      <header className="flex min-h-20 items-center border-b border-border">
        <Link to="/" aria-label="Galaxy Financial home"><GalaxyLogo className="h-12 w-auto" /></Link>
      </header>
      <h1 className="sr-only">Book a call with Galaxy Financial</h1>
      <CalendlyEmbed key={address} url={address} className="mt-4" />
    </main>
  );
}
