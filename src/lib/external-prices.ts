// Do'kon sotuvdagi telefonning narxini o'zgartirsa, sayt narxi darhol o'zgarmaydi: admin asosiy botda tasdiqlaydi.
// Bitta telefonda bitta kutayotgan narx bo'ladi (yana o'zgarsa, o'sha yozuv yangilanadi). Bir do'konning kutayotgan
// narxlari bitta xabarga (batch) yig'iladi: do'kon ketma-ket o'nta narxni o'zgartirsa ham adminga o'nta xabar bormaydi.
import { createHash } from "node:crypto";
import type { ExternalListing, ExternalPriceChange, Prisma, PrismaClient, Product } from "../generated/prisma/client";
import { escapeHtml } from "./channel-post";
import { lockExternalPhone, onSale, unclearPrice, type ExternalKey } from "./external-listings";
import { formatPrice } from "./format";
import { formatMoney, ownMoney, SMALL_PRICE, validMoney, type Currency, type Money } from "./money";
import { changePrice } from "./pricing";

type Tx = Prisma.TransactionClient;
export const BATCH_SIZE = 8; // bitta xabardagi telefonlar

const shopText = (m: { price: number; currency: string }) =>
  unclearPrice(m) ? `${formatPrice(m.price)} (so'mmi yoki dollarmi, noaniq)` : formatMoney({ currency: m.currency as Currency, value: m.price });

// Do'konning yangi narxi (ustamasiz) keldi. Hali tasdiqlanmagan e'londa narx shu yerning o'zida almashadi:
// uni admin baribir tasdiqlaydi. Sotuvdagi telefonda esa tasdiq so'raladi
export function requestPrice(db: PrismaClient, key: ExternalKey, price: number, given?: Currency) {
  return db.$transaction(async (tx) => {
    // Do'kon valyutani yozmasa ham, bu telefon dollarda ekani avvaldan ma'lum bo'lsa, kichik son dollar deb olinadi
    const currencyFor = (l: { currency: string }): Currency => given ?? (l.currency === "USD" && price < SMALL_PRICE ? "USD" : "UZS");
    await lockExternalPhone(tx, key);
    const pending = await tx.externalListing.findMany({ where: { shopId: key.shopId, externalPhoneId: key.externalPhoneId, status: "pending" } });
    const outdated = pending.filter((l) => l.price !== price || l.currency !== currencyFor(l));
    if (outdated.length) {
      const listings = [];
      for (const l of outdated) {
        const currency = currencyFor(l);
        // Valyuta almashsa, eski ustama (masalan 100 000 so'm) yangi narxga qo'shilib ketmasin: yakuniy narxni admin yozadi
        const markup = currency === l.currency ? {} : { markupMode: "manual", markupAmount: 0 };
        listings.push(await tx.externalListing.update({ where: { id: l.id }, data: { price, currency, ...markup } }));
      }
      return { kind: "listing" as const, listings };
    }

    const product = await tx.product.findFirst({ where: onSale(key), orderBy: { createdAt: "desc" } });
    const listing = product && (await tx.externalListing.findFirst({ where: { productId: product.id } }));
    if (!product || !listing) return { kind: pending.length ? ("same" as const) : ("none" as const) };
    const currency = currencyFor(listing);
    const open = await tx.externalPriceChange.findFirst({ where: { productId: product.id, status: "pending" } });
    // Avval valyutasiz kelgan «350» endi «350 $» bo'lib kelsa ham narx o'sha: admin uni tasdiqlashda aniqlagan
    if (listing.price === price && (listing.currency === currency || unclearPrice(listing))) {
      if (!open) return { kind: "same" as const };
      await tx.externalPriceChange.update({ where: { id: open.id }, data: { status: "cancelled", result: "do'kon eski narxiga qaytardi" } });
      return { kind: "reverted" as const, batchId: open.batchId };
    }
    if (open) {
      if (open.price !== price || open.currency !== currency) {
        await tx.externalPriceChange.update({ where: { id: open.id }, data: { price, currency } });
      }
      return { kind: "waiting" as const, batchId: open.batchId };
    }
    // Do'kon bo'yicha navbat (telefon raqamlari 1 dan boshlanadi): bir vaqtda kelgan ikki narx ikkita xabar ochmasin
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${key.shopId}::int, 0)`;
    const last = await tx.externalPriceBatch.findFirst({
      where: { shopId: key.shopId, changes: { some: { status: "pending" } } },
      orderBy: { createdAt: "desc" },
      include: { _count: { select: { changes: true } } },
    });
    const batch =
      last && last._count.changes < BATCH_SIZE
        ? last
        : await tx.externalPriceBatch.create({ data: { shopId: key.shopId, shopName: listing.shopName } });
    const name = [product.name, product.storage].filter(Boolean).join(" · ");
    await tx.externalPriceChange.create({ data: { batchId: batch.id, productId: product.id, name, price, currency } });
    return { kind: "waiting" as const, batchId: batch.id };
  });
}

// Tasdiqlansa, saytda qanday narx chiqadi: ustama (admin qo'lda qo'ygani ham) saqlanadi.
// null: valyuta almashgan yoki noaniq, narxni admin yozadi
function nextPrice(change: Pick<ExternalPriceChange, "price" | "currency">, product: Product, listing: ExternalListing): Money | null {
  const own = ownMoney(product);
  const next: Money = { currency: own.currency, value: change.price + own.value - listing.price };
  const comparable = change.currency === listing.currency && change.currency === own.currency;
  return comparable && !unclearPrice(listing) && !unclearPrice(change) && validMoney(next) ? next : null;
}

const hash = (...parts: unknown[]) => createHash("sha1").update(JSON.stringify(parts)).digest("hex").slice(0, 8);

// Tugmada admin ko'rgan narxlarning belgisi turadi: orada narx o'zgargan bo'lsa, admin ko'rmagan narx tasdiqlanmaydi
const seen = (change: ExternalPriceChange, product: Product, next: Money | null) => hash(change.price, change.currency, ownMoney(product), next);

async function open(tx: Tx | PrismaClient, change: ExternalPriceChange) {
  if (change.status !== "pending") return null;
  const product = await tx.product.findFirst({ where: { id: change.productId, stock: { gt: 0 } } });
  const listing = product && (await tx.externalListing.findFirst({ where: { productId: product.id } }));
  if (!product || !listing) return null;
  const next = nextPrice(change, product, listing);
  return { product, listing, next, tag: seen(change, product, next) };
}

type Buttons = { text: string; callback_data: string }[][];
const MARKS: Record<string, string> = { approved: "✅", rejected: "❌", cancelled: "⚪️" };

// Adminga boradigan xabar: kutayotganlari ham, hal bo'lganlari ham shu yerda ko'rinadi
export async function priceBatchView(db: PrismaClient, batchId: string) {
  const batch = await db.externalPriceBatch.findUnique({ where: { id: batchId }, include: { changes: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] } } });
  if (!batch) return null;
  const rows = [];
  for (const change of batch.changes) rows.push({ change, now: await open(db, change) });
  const waiting = rows.flatMap(({ change, now }, i) => (now ? [{ change, ...now, n: i + 1 }] : []));

  const lines = [`💰 <b>${escapeHtml(batch.shopName)}</b> narxni o'zgartirdi.`];
  if (waiting.length) lines.push("Tasdiqlaguningizcha saytda eski narx turadi.");
  for (const [i, { change, now }] of rows.entries()) {
    const name = `${rows.length > 1 ? `${i + 1}. ` : ""}<b>${escapeHtml(change.name)}</b>`;
    if (!now) {
      lines.push("", `${MARKS[change.status] ?? "⚪️"} ${name}: ${escapeHtml(change.result ?? "telefon endi sotuvda emas")}`);
      continue;
    }
    const current = formatMoney(ownMoney(now.product));
    lines.push("", `📱 ${name}`, `Do'konda: ${shopText(now.listing)} → ${shopText(change)}`);
    lines.push(now.next ? `Saytda: ${current} → <b>${formatMoney(now.next)}</b>` : `Saytda: ${current} → ✏️ yangi narxni o'zingiz yozasiz`);
  }

  const one = waiting.length === 1;
  const buttons: Buttons = waiting.flatMap(({ change, next, tag, n }) => {
    const label = (icon: string, text: string) => (one ? `${icon} ${text}` : `${icon} ${n}`);
    const approve = next ? [{ text: label("✅", "Tasdiqlash"), callback_data: `xp:ok:${change.id}:${tag}` }] : [];
    const other = [
      { text: label("✏️", "Boshqa narx"), callback_data: `xp:ed:${change.id}:${tag}` },
      { text: label("❌", "Rad etish"), callback_data: `xp:no:${change.id}:${tag}` },
    ];
    return one && next ? [approve, other] : [[...approve, ...other]];
  });
  const ready = waiting.filter((w) => w.next);
  if (ready.length > 1) buttons.push([{ text: `✅ Hammasini tasdiqlash (${ready.length})`, callback_data: `xp:all:${batchId}:${hash(...ready.map((w) => w.tag))}` }]);
  return { batch, text: lines.join("\n"), buttons, waiting: waiting.length, ready };
}

export type Reviewer = { id: number; name: string };
// "changed": admin ko'rgan narx endi boshqa; "gone": telefon sotilgan yoki narx allaqachon ko'rib chiqilgan
export type PriceReview = { kind: "changed" | "gone"; batchId?: string } | { kind: "rejected" | "approved"; batchId: string; productId: string };

export function reviewPrice(db: PrismaClient, id: string, tag: string, by: Reviewer, answer: "approve" | "reject" | Money): Promise<PriceReview> {
  return db.$transaction(async (tx): Promise<PriceReview> => {
    const found = await tx.externalPriceChange.findUnique({ where: { id }, include: { batch: true } });
    const product = found && (await tx.product.findUnique({ where: { id: found.productId }, select: { externalPhoneId: true } }));
    if (!found || !product?.externalPhoneId) return { kind: "gone", batchId: found?.batchId };
    const { batchId } = found;
    await lockExternalPhone(tx, { shopId: found.batch.shopId, externalPhoneId: product.externalPhoneId });
    const change = await tx.externalPriceChange.findUniqueOrThrow({ where: { id } });
    const now = await open(tx, change);
    if (!now) return { kind: "gone", batchId };
    if (now.tag !== tag) return { kind: "changed", batchId };
    const money = answer === "approve" ? now.next : answer === "reject" ? null : answer;
    if (answer === "approve" && !money) return { kind: "changed", batchId };
    const before = formatMoney(ownMoney(now.product));
    const review = { reviewedBy: BigInt(by.id), reviewedAt: new Date() };
    if (!money) {
      await tx.externalPriceChange.update({ where: { id }, data: { status: "rejected", result: `rad etildi, ${before} qoldi (${by.name})`, ...review } });
      return { kind: "rejected", batchId, productId: now.product.id };
    }
    await changePrice(tx, now.product.id, money);
    // Do'kon noaniq narx yuborgan bo'lsa, valyutasini admin yozgan narx aniqlaydi: keyingi narxlar ham shunday tushuniladi
    const currency = unclearPrice(change) && money.currency === "USD" ? "USD" : change.currency;
    await tx.externalListing.update({ where: { id: now.listing.id }, data: { price: change.price, currency } });
    await tx.externalPriceChange.update({ where: { id }, data: { status: "approved", result: `${before} → ${formatMoney(money)} (${by.name})`, ...review } });
    return { kind: "approved", batchId, productId: now.product.id };
  });
}

// «Hammasini tasdiqlash»: ro'yxat admin ko'rganidek bo'lsagina. Orada bittasi o'zgarib qolsa, faqat o'sha qoladi
export async function approveBatch(db: PrismaClient, batchId: string, tag: string, by: Reviewer) {
  const view = await priceBatchView(db, batchId);
  if (!view || !view.ready.length) return { kind: "gone" as const };
  if (hash(...view.ready.map((w) => w.tag)) !== tag) return { kind: "changed" as const };
  const productIds: string[] = [];
  for (const w of view.ready) {
    const r = await reviewPrice(db, w.change.id, w.tag, by, "approve");
    if (r.kind === "approved") productIds.push(r.productId);
  }
  return { kind: "approved" as const, productIds };
}

// Telefon sotilgan, o'chirilgan yoki olib tashlangan bo'lsa, kutayotgan narxi ham yopiladi. Yopilgan xabarlarning raqamini qaytaradi
export async function closeSoldPrices(db: PrismaClient) {
  const waiting = await db.externalPriceChange.findMany({ where: { status: "pending" }, select: { id: true, productId: true } });
  if (!waiting.length) return [];
  const products = await db.product.findMany({ where: { id: { in: waiting.map((w) => w.productId) } }, select: { id: true, stock: true } });
  const stock = new Map(products.map((p) => [p.id, p.stock]));
  const closed: string[] = [];
  for (const { id, productId } of waiting) {
    if ((stock.get(productId) ?? 0) > 0) continue;
    const result = stock.has(productId) ? "telefon sotildi" : "telefon sotuvdan olindi";
    const rows = await db.externalPriceChange.updateManyAndReturn({ where: { id, status: "pending" }, data: { status: "cancelled", result } });
    closed.push(...rows.map((r) => r.batchId));
  }
  return [...new Set(closed)];
}
