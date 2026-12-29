"use client";

import { useRouter } from "next/navigation";
import { startTransition, useOptimistic } from "react";

export type FilterOption = { value: string; label: string; href: string };

// Ro'yxatli filtr: birinchi variant (value: "") — filtr yo'q, tugmada filtr nomi turadi; tanlansa, tanlangani yoziladi.
// Haqiqiy <select> ko'rinmas holda ustida yotadi: ro'yxatni telefon va Windows o'zinikida ochadi, iPhone esa sahifani kattalashtirmaydi
export function FilterSelect({ name, value, options }: { name: string; value: string; options: FilterOption[] }) {
  const router = useRouter();
  const [current, setCurrent] = useOptimistic(value);
  const chosen = current ? options.find((o) => o.value === current) : undefined;

  return (
    <div
      className={`relative flex h-10 items-center justify-center gap-1 rounded-full px-2.5 text-[13px] font-bold whitespace-nowrap outline-offset-2 outline-accent has-[:focus-visible]:outline-2 max-[350px]:px-2 max-[350px]:text-xs sm:px-4 sm:text-sm ${
        chosen ? "bg-accent text-on-accent" : "pop bg-porcelain text-ink"
      }`}
    >
      <span aria-hidden>{chosen?.label ?? name}</span>
      {!chosen && (
        <svg viewBox="0 0 24 24" aria-hidden className="size-3.5 shrink-0 text-ink-soft" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
          <path d="M6 9l6 6 6-6" />
        </svg>
      )}
      <select
        aria-label={name}
        value={current}
        onChange={(e) => {
          const next = options.find((o) => o.value === e.target.value);
          if (!next) return;
          startTransition(() => {
            setCurrent(next.value);
            router.replace(next.href, { scroll: false });
          });
        }}
        className="absolute inset-0 w-full cursor-pointer appearance-none rounded-full text-base opacity-0"
      >
        {options.map((o) => (
          <option key={o.value} value={o.value} className="bg-paper text-ink">{o.label}</option>
        ))}
      </select>
    </div>
  );
}
