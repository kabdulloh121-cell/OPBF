// Dollar kursi: admin o'zi kiritadi (bot yoki admin panel), Setting jadvalida turadi.
import type { Prisma, PrismaClient } from "../generated/prisma/client";
import { usdToSom, type Money } from "./money";

export const USD_RATE_KEY = "usdRate";

type SettingReader = {
  setting: { findUnique(args: { where: { key: string } }): Promise<{ value: string } | null> };
};

export async function getUsdRate(db: SettingReader): Promise<number | null> {
  const row = await db.setting.findUnique({ where: { key: USD_RATE_KEY } });
  return Number(row?.value) || null;
}

// Yozuvchi tranzaksiya tugaguncha kurs o'zgarmaydi: aks holda telefon eski kurs bilan saqlanib qolishi mumkin
export async function lockUsdRate(tx: Prisma.TransactionClient): Promise<number> {
  const [row] = await tx.$queryRaw<{ value: string }[]>`SELECT value FROM "Setting" WHERE key = ${USD_RATE_KEY} FOR SHARE`;
  const rate = Number(row?.value);
  if (!rate) throw new Error("Dollar kursi kiritilmagan");
  return rate;
}

// Narxning bazadagi ko'rinishi
export async function priceColumns(tx: Prisma.TransactionClient, money: Money) {
  if (money.currency === "UZS") return { price: money.value, priceUsd: null };
  return { price: usdToSom(money.value, await lockUsdRate(tx)), priceUsd: money.value };
}

// Yangi kursni saqlaydi va dollarli telefonlarning so'mdagi narxini qayta hisoblaydi.
// Chegirma dollarda hisoblanadi: kurs o'zgargani uchun chegirma paydo bo'lmaydi ham, yo'qolmaydi ham.
export function setUsdRate(db: PrismaClient, rate: number) {
  return db.$transaction(async (tx) => {
    const value = String(rate);
    await tx.setting.upsert({ where: { key: USD_RATE_KEY }, update: { value }, create: { key: USD_RATE_KEY, value } });
    return tx.$executeRaw`
      UPDATE "Product"
      SET price = ROUND("priceUsd" * ${rate}::numeric / 1000) * 1000,
          "oldPrice" = ROUND("oldPriceUsd" * ${rate}::numeric / 1000) * 1000
      WHERE "priceUsd" IS NOT NULL`;
  });
}
