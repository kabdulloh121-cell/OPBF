import { formatPrice } from "@/lib/format";

type Props = {
  value: number;
  old?: number | null;
  // Narx dollarda qo'yilgan bo'lsa: asosiy narx dollarda, so'mdagisi (value) kurs bo'yicha taxminiy
  usd?: number | null;
  oldUsd?: number | null;
  size?: "md" | "xl";
};

export function Price({ value, old, usd, oldUsd, size = "md" }: Props) {
  const main = usd ?? value;
  const before = usd ? oldUsd : old;
  return (
    <div>
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span className={`whitespace-nowrap font-display font-bold tracking-tight text-accent ${size === "xl" ? "text-3xl" : "text-[15px] max-[359px]:text-[13px]"}`}>
          {formatPrice(main)} {usd ? "$" : <span className="text-[0.6em] font-medium">so&apos;m</span>}
        </span>
        {before && before > main ? (
          <span className="text-xs text-ink-soft line-through">
            {formatPrice(before)}
            {usd ? " $" : ""}
          </span>
        ) : null}
      </div>
      {usd ? (
        <p className={`whitespace-nowrap text-ink-soft ${size === "xl" ? "mt-1 text-base" : "mt-0.5 text-xs"}`}>≈ {formatPrice(value)} so&apos;m</p>
      ) : null}
    </div>
  );
}
