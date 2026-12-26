import type { Prisma } from "../generated/prisma/client";
import { MAX_PRICE, type Money } from "./money";
import { priceColumns } from "./usd";

// Narx tushganda eski narx saqlanadi: Mini App'da ustidan chizilib, «Chegirma» belgisi bilan chiqadi.
// Yarmidan ko'p tushsa, bu ko'proq xato yozilgan narxni tuzatish (nol ortiqcha bo'lgan): chegirma deb ko'rsatilmaydi.
export function nextOldPrice(current: { price: number; oldPrice: number | null }, price: number): number | null {
  if (current.oldPrice && current.oldPrice > price && current.oldPrice <= price * 2) return current.oldPrice;
  return current.price > price && current.price <= price * 2 ? current.price : null;
}

// Chegirma telefon narxlangan valyutada solishtiriladi. Valyuta almashsa (so'm -> dollar), chegirma ko'rsatilmaydi:
// farq kursdan ham chiqishi mumkin
export async function changePrice(tx: Prisma.TransactionClient, id: string, money: Money) {
  const next = await priceColumns(tx, money);
  const current = await tx.product.findUniqueOrThrow({
    where: { id },
    select: { price: true, oldPrice: true, priceUsd: true, oldPriceUsd: true },
  });
  let oldPrice: number | null = null;
  let oldPriceUsd: number | null = null;
  if (next.priceUsd === null) {
    if (current.priceUsd === null) oldPrice = nextOldPrice(current, next.price);
  } else if (current.priceUsd !== null) {
    oldPriceUsd = nextOldPrice({ price: current.priceUsd, oldPrice: current.oldPriceUsd }, next.priceUsd);
    if (oldPriceUsd) oldPrice = (await priceColumns(tx, { currency: "USD", value: oldPriceUsd })).price;
  }
  return tx.product.update({ where: { id }, data: { ...next, oldPrice, oldPriceUsd }, include: { seller: true } });
}

export const NO_DISCOUNT = { oldPrice: null, oldPriceUsd: null };

// Katalogdagi narx oraliqlari (?price=...). from kirmaydi, to kiradi: chegaradagi narx ikki joyda chiqmasin
export const PRICE_RANGES = [
  { key: "0-3", label: "3 mln gacha", from: 0, to: 3_000_000 },
  { key: "3-7", label: "3–7 mln", from: 3_000_000, to: 7_000_000 },
  { key: "7-12", label: "7–12 mln", from: 7_000_000, to: 12_000_000 },
  { key: "12", label: "12 mln dan", from: 12_000_000, to: MAX_PRICE },
] as const;
export type PriceRangeKey = (typeof PRICE_RANGES)[number]["key"];
