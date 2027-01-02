"use client";

import { useState } from "react";
import type { InterestStats } from "@/lib/interest";

const periods: [keyof InterestStats, string][] = [
  ["week", "7 kun"],
  ["month", "30 kun"],
];

export function Interest({ interest }: { interest: InterestStats }) {
  const [period, setPeriod] = useState<keyof InterestStats>("week");
  const { models, missed } = interest[period];
  const max = Math.max(1, models[0]?.views ?? 0);

  return (
    <section className="pop mt-4 rounded-2xl bg-porcelain p-4 sm:max-w-2xl" aria-labelledby="interest">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h2 id="interest" className="font-bold">
          Xaridorlar qiziqishi
        </h2>
        <div className="flex gap-1">
          {periods.map(([k, label]) => (
            <button
              key={k}
              aria-pressed={period === k}
              onClick={() => setPeriod(k)}
              className={`h-10 rounded-full px-4 text-sm font-bold ${period === k ? "bg-accent text-on-accent" : "text-ink-soft"}`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <h3 className="mt-3 text-sm font-bold">Eng ko&apos;p ko&apos;rilgan</h3>
      {models.length === 0 ? (
        <p className="mt-2 text-sm text-ink-soft">Hali hech kim telefon ochmagan.</p>
      ) : (
        <>
          <ol className="mt-2 grid gap-3">
            {models.map((m, i) => (
              <li key={m.key} className="grid grid-cols-[1.5rem_1fr] text-sm">
                <span className="tabular-nums text-ink-soft">{i + 1}</span>
                <div className="min-w-0">
                  <div className="flex justify-between gap-3">
                    <span className="min-w-0 font-semibold break-words">{m.name}</span>
                    <span className="shrink-0 tabular-nums">
                      <b>{m.views}</b> ko&apos;rdi · <b>{m.buys}</b> olmoqchi
                    </span>
                  </div>
                  <div className="mt-1.5 h-2 rounded-r bg-accent" style={{ width: `${(m.views / max) * 100}%` }} />
                </div>
              </li>
            ))}
          </ol>
          <p className="mt-3 text-xs text-ink-soft">
            Olmoqchi: kanalda «Olaman» yoki telefon sahifasida «Sotuvchiga yozish»ni bosganlar.
          </p>
        </>
      )}

      <h3 className="mt-5 border-t border-line pt-4 text-sm font-bold">Qidirildi, lekin topilmadi</h3>
      {missed.length === 0 ? (
        <p className="mt-2 text-sm text-ink-soft">Topilmagan qidiruv yo&apos;q.</p>
      ) : (
        <>
          <ol className="mt-2 grid gap-2">
            {missed.map((m) => (
              <li key={m.key} className="flex justify-between gap-3 text-sm">
                <span className="min-w-0 font-semibold break-words">{m.name}</span>
                <span className="shrink-0 tabular-nums">
                  <b>{m.count}</b> kishi
                </span>
              </li>
            ))}
          </ol>
          <p className="mt-3 text-xs text-ink-soft">Qidirilgan paytda sotuvda bo&apos;lmagan, sotilib ketganlari ham kiradi.</p>
        </>
      )}
      <p className="mt-3 text-xs text-ink-soft">Bir odam bir marta sanaladi, adminlar sanalmaydi.</p>
    </section>
  );
}
