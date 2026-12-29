"use client";

import { useEffect, useRef, useState } from "react";

// Bir qatorli gorizontal ro'yxat, aylantirish chizig'isiz. Davomi bor chetida yozuv asta xiralashadi,
// sichqonchada (Windows) o'sha chetda o'q chiqadi: barmoq bilan surib bo'lmaydigan joyda ham oxirigacha borish mumkin
export function ScrollRow({ label, className = "", children }: { label: string; className?: string; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState({ left: false, right: false });

  useEffect(() => {
    const row = ref.current;
    if (!row) return;
    const update = () => {
      const left = row.scrollLeft > 1;
      const right = row.scrollLeft + row.clientWidth < row.scrollWidth - 1;
      setMore((m) => (m.left === left && m.right === right ? m : { left, right }));
    };
    // Tanlangan tugma chetda yashirinib qolmasin (masalan, sahifa tayyor filtr bilan ochilganda)
    const active = row.querySelector<HTMLElement>("[aria-current]");
    if (active) row.scrollLeft = active.offsetLeft - (row.clientWidth - active.offsetWidth) / 2;
    update();
    row.addEventListener("scroll", update, { passive: true });
    const resize = new ResizeObserver(update);
    resize.observe(row);
    return () => {
      row.removeEventListener("scroll", update);
      resize.disconnect();
    };
  }, []);

  const move = (direction: 1 | -1) => {
    const row = ref.current;
    row?.scrollBy({ left: direction * row.clientWidth * 0.7, behavior: "smooth" });
  };

  return (
    <div className={`relative -mx-4 ${className}`}>
      <div
        ref={ref}
        role="group"
        aria-label={label}
        data-left={more.left || undefined}
        data-right={more.right || undefined}
        className="scroll-row relative flex gap-2 overflow-x-auto px-4 py-1 sm:flex-wrap"
      >
        {children}
      </div>
      {more.left && <Arrow side="left" onClick={() => move(-1)} />}
      {more.right && <Arrow side="right" onClick={() => move(1)} />}
    </div>
  );
}

// Klaviatura bilan yurganda tugmalarning o'zi ko'rinadigan joyga suriladi, shuning uchun o'q Tab navbatiga kirmaydi
function Arrow({ side, onClick }: { side: "left" | "right"; onClick: () => void }) {
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-hidden
      onClick={onClick}
      className={`glass-bar absolute top-1/2 hidden size-8 -translate-y-1/2 place-items-center rounded-full border border-line text-ink pointer-fine:grid ${side === "left" ? "left-1.5" : "right-1.5"}`}
    >
      <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
        <path d={side === "left" ? "M15 6l-6 6 6 6" : "M9 6l6 6-6 6"} />
      </svg>
    </button>
  );
}
