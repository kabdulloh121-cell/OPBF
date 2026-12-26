import type { Prisma } from "../generated/prisma/client";

export const MAX_PRICE = 2_000_000_000;

// Narx tushganda eski narx saqlanadi: Mini App'da ustidan chizilib, «Chegirma» belgisi bilan chiqadi.
// Yarmidan ko'p tushsa, bu ko'proq xato yozilgan narxni tuzatish (nol ortiqcha bo'lgan): chegirma deb ko'rsatilmaydi.
export function nextOldPrice(current: { price: number; oldPrice: number | null }, price: number): number | null {
  if (current.oldPrice && current.oldPrice > price && current.oldPrice <= price * 2) return current.oldPrice;
  return current.price > price && current.price <= price * 2 ? current.price : null;
}

export async function changePrice(tx: Pick<Prisma.TransactionClient, "product">, id: string, price: number) {
  const current = await tx.product.findUniqueOrThrow({ where: { id }, select: { price: true, oldPrice: true } });
  return tx.product.update({ where: { id }, data: { price, oldPrice: nextOldPrice(current, price) }, include: { seller: true } });
}

// Katalogdagi narx oraliqlari (?price=...). from kirmaydi, to kiradi: chegaradagi narx ikki joyda chiqmasin
export const PRICE_RANGES = [
  { key: "0-3", label: "3 mln gacha", from: 0, to: 3_000_000 },
  { key: "3-7", label: "3–7 mln", from: 3_000_000, to: 7_000_000 },
  { key: "7-12", label: "7–12 mln", from: 7_000_000, to: 12_000_000 },
  { key: "12", label: "12 mln dan", from: 12_000_000, to: MAX_PRICE },
] as const;
export type PriceRangeKey = (typeof PRICE_RANGES)[number]["key"];
