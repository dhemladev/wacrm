import Image from "next/image";
import { cn } from "@/lib/utils";

/**
 * Telesure brand mark: the blue "T" from telesure.in on a white tile,
 * matching the favicon (src/app/icon.png). The tile keeps the mark
 * legible in both dark and light mode.
 *
 * `size` is the tile's edge in px; the mark fills ~70% of it.
 */
export function BrandMark({
  size = 32,
  className,
}: {
  size?: number;
  className?: string;
}) {
  const mark = Math.round(size * 0.7);
  return (
    <div
      className={cn(
        "flex shrink-0 items-center justify-center rounded-lg bg-white shadow-sm ring-1 ring-black/5",
        className,
      )}
      style={{ width: size, height: size }}
    >
      <Image
        src="/brand/telesure-mark.png"
        alt="Telesure"
        width={mark}
        height={mark}
      />
    </div>
  );
}
