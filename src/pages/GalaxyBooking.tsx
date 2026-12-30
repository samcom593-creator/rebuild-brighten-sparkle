import { Link, Navigate, useLocation } from "react-router-dom";
import { CalendlyEmbed } from "@/components/landing/CalendlyEmbed";
import { GalaxyLogo } from "@/components/layout/GalaxyLogo";
import { usePageTitle } from "@/hooks/usePageTitle";
import { galaxyBookingKey } from "@/lib/apexConfig";
import { ONBOARDING_VIDEO } from "@/lib/onboardingMedia";
import NotFound from "./NotFound";

export default function GalaxyBooking() {
  const { pathname, search } = useLocation();
  const address = `https://galaxyfinancial.org${pathname}${search}`;
  usePageTitle("Book a call · Galaxy Financial");
  const key = galaxyBookingKey(address);
  if (!key) return <NotFound />;
  if (key === "licensing-call" || key === "licensing-questions") {
    const id = new URLSearchParams(search).get("utm_content");
    const hasApplication = id && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id);
    return <Navigate to={hasApplication ? `/status/${id}#ask` : "/get-licensed"} replace />;
  }
  // Sam, 2026-12-09: no more onboarding calls. Every old "book your onboarding call" link opens the video.
  if (key === "onboarding-call") return <Navigate to={ONBOARDING_VIDEO.path} replace />;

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
