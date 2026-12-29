// Sotuvlar tarixi: bot va admin panel "Sotildi" / "Yana sotuvda" bosilganda yozadi, statistika shundan olinadi
import type { Prisma } from "../generated/prisma/client";
import { rankModels, type ModelCount } from "./models";
import { getUsdRate } from "./usd";
import { usdToSom } from "./money";

const TOP = 10;
export const RECENT_DAYS = 30;

type Period = { total: number; top: ModelCount[] };
export type SalesStats = { recent: Period; all: Period };

type SaleDb = Pick<Prisma.TransactionClient, "sale" | "productCost" | "setting">;

// Tannarxni (UZS yoki USD) so'mga aylantiradi: hozirgi kurs bo'lmasa, konvertatsiya qilib bo'lmaydi (null)
async function costInSom(db: Pick<SaleDb, "setting">, cost: { value: number; currency: string } | null) {
  if (!cost) return null;
  if (cost.currency !== "USD") return cost.value;
  const rate = await getUsdRate(db);
  return rate ? usdToSom(cost.value, rate) : null;
}

export async function recordSale(
  db: SaleDb,
  product: { id: string; name: string; brand: string; price: number; externalShopId: number | null },
  sold: boolean,
) {
  if (!sold) {
    await db.sale.deleteMany({ where: { productId: product.id } });
    return;
  }
  const costRow = await db.productCost.findUnique({ where: { productId: product.id } });
  const cost = await costInSom(db, costRow);
  // Tugma ikki marta bosilsa, sotuv bitta bo'lib, birinchi vaqti/narxi bilan qoladi
  await db.sale.upsert({
    where: { productId: product.id },
    update: {},
    create: {
      productId: product.id,
      name: product.name,
      brand: product.brand,
      price: product.price,
      cost,
      external: product.externalShopId !== null,
    },
  });
}

export async function getSalesStats(db: Pick<Prisma.TransactionClient, "sale">): Promise<SalesStats> {
  const sales = await db.sale.findMany({
    orderBy: { soldAt: "desc" },
    select: { name: true, brand: true, soldAt: true },
  });
  const since = Date.now() - RECENT_DAYS * 24 * 60 * 60 * 1000;
  const recent = sales.filter((s) => s.soldAt.getTime() >= since);
  return {
    recent: { total: recent.length, top: rankModels(recent, TOP) },
    all: { total: sales.length, top: rankModels(sales, TOP) },
  };
}

// ---------- Hisobot (faqat asosiy botning o'z e'lonlari: externalShopId == null) ----------

export type ReportKind = "today" | "yesterday" | "week" | "month" | "lastmonth";

const TZ_OFFSET_MIN = 300; // Asia/Tashkent, DST yo'q
const MONTHS = ["Yanvar", "Fevral", "Mart", "Aprel", "May", "Iyun", "Iyul", "Avgust", "Sentabr", "Oktabr", "Noyabr", "Dekabr"];
const pad2 = (n: number) => String(n).padStart(2, "0");
const fmtDate = (y: number, m: number, d: number) => `${pad2(d)}.${pad2(m + 1)}.${y}`;

function periodBounds(kind: ReportKind, now: Date) {
  const off = TZ_OFFSET_MIN * 60_000;
  const local = new Date(now.getTime() + off);
  const y = local.getUTCFullYear();
  const m = local.getUTCMonth();
  const d = local.getUTCDate();
  const utcOfLocal = (yy: number, mm: number, dd: number) => new Date(Date.UTC(yy, mm, dd) - off);

  if (kind === "today") return { from: utcOfLocal(y, m, d), to: utcOfLocal(y, m, d + 1), label: `Bugun, ${fmtDate(y, m, d)}` };
  if (kind === "yesterday") {
    const p = new Date(Date.UTC(y, m, d - 1));
    return { from: utcOfLocal(y, m, d - 1), to: utcOfLocal(y, m, d), label: `Kecha, ${fmtDate(p.getUTCFullYear(), p.getUTCMonth(), p.getUTCDate())}` };
  }
  if (kind === "week") {
    const dow = (local.getUTCDay() + 6) % 7; // dushanba = 0
    const s = new Date(Date.UTC(y, m, d - dow));
    return { from: utcOfLocal(y, m, d - dow), to: utcOfLocal(y, m, d + 1), label: `Shu hafta, ${fmtDate(s.getUTCFullYear(), s.getUTCMonth(), s.getUTCDate())} – ${fmtDate(y, m, d)}` };
  }
  if (kind === "month") return { from: utcOfLocal(y, m, 1), to: utcOfLocal(y, m, d + 1), label: `${MONTHS[m]} ${y} (01–${pad2(d)})` };
  const p = new Date(Date.UTC(y, m - 1, 1));
  return { from: utcOfLocal(y, m - 1, 1), to: utcOfLocal(y, m, 1), label: `${MONTHS[p.getUTCMonth()]} ${p.getUTCFullYear()}` };
}

export type SoldItem = { name: string; price: number; cost: number | null; soldAt: Date };

export type SaleReport = {
  label: string;
  soldCount: number;
  revenue: number;
  cost: number;
  profit: number;
  unknownCost: number; // tannarxi noma'lum sotuvlar: cost va profit'ga kirmaydi
  topModels: ModelCount[];
  items: SoldItem[];
  stockCount: number;
  stockCost: number;
  stockUnknownCost: number;
  stockPrice: number;
};

type ReportDb = Pick<Prisma.TransactionClient, "sale" | "product" | "productCost" | "setting">;

export async function getSaleReport(db: ReportDb, kind: ReportKind, now = new Date()): Promise<SaleReport> {
  const { from, to, label } = periodBounds(kind, now);
  const sales = await db.sale.findMany({
    where: { external: false, soldAt: { gte: from, lt: to } },
    select: { name: true, brand: true, price: true, cost: true, soldAt: true },
    orderBy: { soldAt: "desc" },
  });
  const revenue = sales.reduce((s, x) => s + x.price, 0);
  // Tannarxi noma'lum telefonning butun narxi foyda bo'lib ko'rinmasin
  const known = sales.filter((x) => x.cost !== null);
  const cost = known.reduce((s, x) => s + x.cost!, 0);
  const profit = known.reduce((s, x) => s + x.price - x.cost!, 0);

  const stock = await db.product.findMany({
    where: { externalShopId: null, active: true, stock: { gt: 0 } },
    select: { id: true, price: true },
  });
  const stockCostRows = await db.productCost.findMany({
    where: { productId: { in: stock.map((p) => p.id) } },
    select: { value: true, currency: true },
  });
  let stockCost = 0;
  let stockUnknownCost = stock.length - stockCostRows.length;
  for (const c of stockCostRows) {
    const som = await costInSom(db, c);
    if (som === null) stockUnknownCost++;
    else stockCost += som;
  }

  return {
    label,
    soldCount: sales.length,
    revenue,
    cost,
    profit,
    unknownCost: sales.length - known.length,
    topModels: rankModels(sales, TOP),
    items: sales.map((s) => ({ name: s.name, price: s.price, cost: s.cost, soldAt: s.soldAt })),
    stockCount: stock.length,
    stockCost,
    stockUnknownCost,
    stockPrice: stock.reduce((s, p) => s + p.price, 0),
  };
}
