import { Link, useSearchParams } from "react-router-dom";
import { Crown } from "lucide-react";
import { resolveBrand } from "@/config/brand";
import { track } from "@/lib/analytics";
import { buildPublicRecruitingHref } from "@/lib/publicRecruitingFlow";
import "./recruiting-funnel.css";

// Two homepage answers; the shared funnel still accepts agency-builder elsewhere.
const partnerPaths = [
  {
    title: "Yes, I'm Currently Licensed",
    track: "licensed-producer",
    destination: "/vsl",
  },
  {
    title: "No, I'm Unlicensed",
    track: "licensing-roadmap",
    destination: "/vsl",
  },
] as const;

export function HeroSection() {
  const [searchParams] = useSearchParams();
  const brand = resolveBrand();

  return (
    <section className="dark recruiting-funnel recruiting-hero" aria-labelledby="recruiting-headline">
      <Link to="/login" className="recruiting-login">Agent Login</Link>
      <div className="recruiting-hero-intro">
        <div className="recruiting-wordmark" aria-label={brand.legalName}>
          <Crown className="recruiting-wordmark-crown" aria-hidden="true" strokeWidth={1.5} />
          <span>{brand.legalName}</span>
        </div>

        <h1 id="recruiting-headline" className="recruiting-headline">
          {/* WebKit starts fetching as these attributes are assigned. Set the fallback last. */}
          <img
            alt="Where winning agencies are built."
            width={1764}
            height={647}
            {...{ fetchpriority: "high" }}
            decoding="async"
            sizes="(max-width: 639px) calc(100vw - 2rem), (max-height: 800px) 36rem, (max-width: 751px) calc(100vw - 3rem), 44rem"
            srcSet="/img/recruiting-reference-headline-480.webp 480w, /img/recruiting-reference-headline-768.webp 768w, /img/recruiting-reference-headline-1200.webp 1200w, /img/recruiting-reference-headline.webp 1764w"
            src="/img/recruiting-reference-headline.webp"
          />
        </h1>

        <p className="recruiting-hero-promise">Get trained, get into the field, and get paid for the business you write.</p>

        <div className="recruiting-license-choice" aria-labelledby="recruiting-license-question">
          <h2 id="recruiting-license-question">Do you currently have a life insurance license?</h2>
          <div className="recruiting-choice-grid">
            {partnerPaths.map((path) => (
              <Link
                key={path.track}
                to={buildPublicRecruitingHref(path.destination, searchParams, path.track)}
                className="recruiting-action recruiting-action-primary recruiting-choice"
                onClick={() => track("hero_partner_path_click", { partner_path: path.track })}
              >
                <span className="recruiting-choice-title">{path.title}</span>
              </Link>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
