import type { ImgHTMLAttributes } from "react";
import { usePlaqueArt } from "@/lib/plaquePhoto";

/** Plaque artwork as an <img>, with the agent's photo embedded once it loads (see lib/plaquePhoto). */
export function PlaqueArt({ src, ...rest }: ImgHTMLAttributes<HTMLImageElement> & { src?: string | null }) {
  const art = usePlaqueArt(src ?? undefined);
  return <img {...rest} src={art} />;
}
