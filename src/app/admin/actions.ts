"use server";

import { revalidateTag } from "next/cache";
import { db } from "@/lib/db";
import { verifyAdmin } from "@/lib/admin-auth";
import { CONTACT_KEY, getContactUsername } from "@/lib/contact";
import { checkTerms, getInstallmentTerms, INSTALLMENTS_KEY, type InstallmentTerm } from "@/lib/installments";
import { CHANNEL_POSTING_KEY, channelName, getChannel } from "@/lib/channel-config";
import { deleteChannelPosts, markChannelPost } from "@/lib/channel";
import { shopName } from "@/lib/external-shops";
import { MAX_RATE, MIN_RATE, validMoney, type Money } from "@/lib/money";
import { changePrice, NO_DISCOUNT } from "@/lib/pricing";
import { getInterestStats, type InterestStats } from "@/lib/interest";
import { searchProductIds } from "@/lib/search";
import { imageIdFromUrl } from "@/lib/text";
import { getUsdRate, setUsdRate } from "@/lib/usd";
import { getSalesStats, recordSale, type SalesStats } from "@/lib/sales";

// Har amal initData'ni qaytadan tekshiradi: kalit yo'q yoki admin emas bo'lsa hech narsa bajarilmaydi.

export type AdminData = {
  stats: { active: number; sold: number; hidden: number };
  sales: SalesStats;
  interest: InterestStats;
  channel: string | null; // ulangan kanal nomi
  channelOn: boolean;
  contact: string;
  installments: InstallmentTerm[];
  usdRate: number | null;
  phones: {
    id: string;
    name: string;
    specs: string;
    price: number;
    oldPrice: number | null;
    priceUsd: number | null;
    stock: number;
    active: boolean;
    installment: boolean;
    shop: string | null; // null: do'kon-botdan emas, o'zimiz qo'shgan
  }[];
  shops: { id: number; name: string; count: number }[];
};

export async function checkAdmin(initData: string) {
  return verifyAdmin(initData);
}

// shop: do'kon raqami, "own" (o'zimiz qo'shgan) yoki null (hammasi)
export type ShopFilter = number | "own" | null;

export async function loadAdmin(initData: string, q: string, shop: ShopFilter = null): Promise<AdminData | null> {
  if (!verifyAdmin(initData)) return null;
  const ids = await searchProductIds(db, q);
  const [counts, phones, posting, channel, contact, installments, sales, usdRate, interest] = await Promise.all([
    db.product.findMany({ select: { stock: true, active: true, externalShopId: true } }),
    db.product.findMany({
      where: {
        ...(ids ? { id: { in: ids } } : {}),
        ...(shop === "own" ? { externalShopId: null } : typeof shop === "number" ? { externalShopId: shop } : {}),
      },
      orderBy: { createdAt: "desc" },
      take: 60,
      select: {
        id: true, name: true, storage: true, color: true, price: true, oldPrice: true, priceUsd: true, stock: true, active: true, installment: true, externalShopId: true,
      },
    }),
    db.setting.findUnique({ where: { key: CHANNEL_POSTING_KEY } }),
    getChannel(db),
    getContactUsername(db),
    getInstallmentTerms(db),
    getSalesStats(db),
    getUsdRate(db),
    getInterestStats(db),
  ]);
  const shopCounts = new Map<number, number>();
  for (const { externalShopId: id } of counts) if (id !== null) shopCounts.set(id, (shopCounts.get(id) ?? 0) + 1);
  return {
    stats: {
      active: counts.filter((p) => p.active && p.stock > 0).length,
      sold: counts.filter((p) => p.active && p.stock === 0).length,
      hidden: counts.filter((p) => !p.active).length,
    },
    sales,
    interest,
    channel: channel && channelName(channel),
    channelOn: posting?.value !== "off",
    contact: contact ?? "",
    installments,
    usdRate,
    phones: phones.map(({ externalShopId, storage, color, ...p }) => ({
      ...p,
      specs: [storage, color].filter(Boolean).join(", "),
      shop: externalShopId === null ? null : shopName(externalShopId),
    })),
    shops: [...shopCounts].sort(([a], [b]) => a - b).map(([id, count]) => ({ id, name: shopName(id), count })),
  };
}

const refresh = () => revalidateTag("products", { expire: 0 });

export async function setSold(initData: string, id: string, sold: boolean) {
  if (!verifyAdmin(initData)) return false;
  const p = await db.$transaction(async (tx) => {
    const updated = await tx.product.update({
      where: { id },
      data: { stock: sold ? 0 : 1 },
      include: { seller: { select: { username: true } } },
    });
    await recordSale(tx, updated, sold);
    return updated;
  });
  await markChannelPost(p, sold);
  refresh();
  return true;
}

// Narxni o'zgartiradi. Narx tushsa, eski narx «Chegirma» bo'lib ko'rinadi
export async function setPrice(initData: string, id: string, money: Money) {
  if (!verifyAdmin(initData)) return false;
  if (!validMoney(money) || (money.currency === "USD" && !(await getUsdRate(db)))) return false;
  const p = await db.$transaction((tx) => changePrice(tx, id, money));
  await markChannelPost(p, p.stock === 0);
  refresh();
  return true;
}

export async function clearDiscount(initData: string, id: string) {
  if (!verifyAdmin(initData)) return false;
  await db.product.update({ where: { id }, data: NO_DISCOUNT });
  refresh();
  return true;
}

export async function setHidden(initData: string, id: string, hidden: boolean) {
  if (!verifyAdmin(initData)) return false;
  await db.product.update({ where: { id }, data: { active: !hidden } });
  refresh();
  return true;
}

export async function setInstallment(initData: string, id: string, on: boolean) {
  if (!verifyAdmin(initData)) return false;
  const p = await db.product.update({ where: { id }, data: { installment: on }, include: { seller: { select: { username: true } } } });
  await markChannelPost(p, p.stock === 0);
  refresh();
  return true;
}

export async function deletePhone(initData: string, id: string) {
  if (!verifyAdmin(initData)) return false;
  const p = await db.product.findUnique({ where: { id } });
  if (!p) return false;
  await deleteChannelPosts(p);
  await db.product.delete({ where: { id } });
  const imageIds = p.images.map(imageIdFromUrl).filter((i): i is string => !!i);
  if (imageIds.length) await db.image.deleteMany({ where: { id: { in: imageIds } } });
  refresh();
  return true;
}

// Yagona aloqa username'i ("Sotuvchiga yozish" shu odamga ochiladi)
export async function setContact(initData: string, username: string) {
  if (!verifyAdmin(initData)) return false;
  const u = username.trim().replace(/^@/, "").replace(/^https?:\/\/t\.me\//i, "");
  if (!/^[A-Za-z0-9_]{5,32}$/.test(u)) return false;
  await db.setting.upsert({ where: { key: CONTACT_KEY }, update: { value: u }, create: { key: CONTACT_KEY, value: u } });
  refresh();
  return true;
}

// Bo'lib to'lash shartlari: bo'sh ro'yxat hisoblagichni yashiradi
export async function setInstallments(initData: string, raw: InstallmentTerm[]) {
  if (!verifyAdmin(initData)) return false;
  const terms = checkTerms(raw);
  if (!terms) return false;
  const value = JSON.stringify(terms);
  await db.setting.upsert({ where: { key: INSTALLMENTS_KEY }, update: { value }, create: { key: INSTALLMENTS_KEY, value } });
  refresh();
  return true;
}

// Kurs o'zgarsa, dollarli telefonlarning so'mdagi narxi yangilanadi. Kanal e'lonlarini bot o'zi yangilaydi (bot/index.ts, syncChannelRate)
export async function setRate(initData: string, rate: number) {
  if (!verifyAdmin(initData)) return false;
  if (!Number.isInteger(rate) || rate < MIN_RATE || rate > MAX_RATE) return false;
  await setUsdRate(db, rate);
  refresh();
  return true;
}

export async function setChannel(initData: string, on: boolean) {
  if (!verifyAdmin(initData)) return false;
  await db.setting.upsert({
    where: { key: CHANNEL_POSTING_KEY },
    update: { value: on ? "on" : "off" },
    create: { key: CHANNEL_POSTING_KEY, value: on ? "on" : "off" },
  });
  return true;
}
