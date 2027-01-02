"use client";

import { useEffect } from "react";

const sent = new Set<string>(); // shu ochilishda yuborilganlari: sahifaga qaytganda takror so'rov ketmasin

// Statistika uchun (/api/interest). Yuborilmasa, xaridorga hech narsa bilinmaydi
export function trackInterest(kind: "view" | "buy" | "miss", value: string) {
  const initData = window.Telegram?.WebApp?.initData;
  const id = `${kind}:${value}`;
  if (!initData || sent.has(id)) return;
  sent.add(id);
  // keepalive: Telegram chati ochilib, sahifa yopilsa ham so'rov yetib boradi
  void fetch("/api/interest", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ initData, kind, value }),
    keepalive: true,
  }).catch(() => sent.delete(id));
}

export function TrackInterest({ kind, value }: { kind: "view" | "miss"; value: string }) {
  useEffect(() => trackInterest(kind, value), [kind, value]);
  return null;
}
