import { type ResourceType } from "@/lib/contracts.gen.ts";
import { typeStyles } from "@/lib/mapStyle.ts";
import { cn } from "@/lib/utils.ts";

/** The type's map marker: its colour with its letter, so it reads without colour too. */
export function TypeMarker({ type, className }: { type: ResourceType; className?: string }) {
  const style = typeStyles[type];
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex size-6 shrink-0 items-center justify-center rounded-full border-2 border-white text-xs font-bold text-white shadow",
        className,
      )}
      style={{ backgroundColor: style.color }}
    >
      {style.letter}
    </span>
  );
}
