import type { ComponentProps } from "react";
import galaxyIcon from "@/assets/galaxy-icon.png";
import { APEX_BRAND } from "@/config/brand";

type GalaxyLogoProps = Pick<ComponentProps<"img">, "alt" | "className"> & {
  markOnly?: boolean;
};

export function GalaxyLogo({
  alt = APEX_BRAND.legalName,
  className,
  markOnly = false,
}: GalaxyLogoProps) {
  return (
    <img
      src={markOnly ? galaxyIcon : "/img/galaxy-financial-logo.webp"}
      width={markOnly ? 192 : 480}
      height={markOnly ? 192 : 185}
      alt={alt}
      className={className}
    />
  );
}
