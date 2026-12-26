// Do'kon-botlardan kelgan e'lonlarning bazadagi holati. Asosiy qoida: do'kondagi bitta telefon (shopId + externalPhoneId)
// bir vaqtda ko'pi bilan bitta joyda turadi: yo navbatda (pending), yo sotuvda (Product).
//
// Diqqat: bu faylni ham Next.js, ham bot (tsx) import qiladi, shuning uchun "server-only" yo'q.
import type { ExternalListing, Prisma, PrismaClient, Product } from "../generated/prisma/client";
import { changePrice, MAX_PRICE } from "./pricing";
import { recordSale } from "./sales";
import { imageIdFromUrl } from "./text";

type Tx = Prisma.TransactionClient;
export type ExternalKey = { shopId: number; externalPhoneId: number };
export type NewListing = Omit<Prisma.ExternalListingUncheckedCreateInput, "id" | "status" | "imageIds" | "notifiedMessages">;
export type NewImage = { mimeType: string; data: Uint8Array<ArrayBuffer> };

// Bitta telefon bo'yicha kelgan so'rovlar va tasdiqlash navbat bilan bajariladi (tranzaksiya tugaguncha),
// aks holda bir vaqtda kelgan ikki so'rov ikkita e'lon yaratishi mumkin
export async function lockExternalPhone(tx: Tx, { shopId, externalPhoneId }: ExternalKey) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${shopId}::int, ${externalPhoneId}::int)`;
}

export const onSale = ({ shopId, externalPhoneId }: ExternalKey) =>
  ({ externalShopId: shopId, externalPhoneId, stock: { gt: 0 } }) satisfies Prisma.ProductWhereInput;

const deleteImages = (tx: Tx, ids: string[]) => tx.image.deleteMany({ where: { id: { in: ids } } });
const productImageIds = (products: Pick<Product, "images">[]) =>
  products.flatMap((p) => p.images.map(imageIdFromUrl)).filter((id): id is string => !!id);

async function cancelPending(tx: Tx, { shopId, externalPhoneId }: ExternalKey) {
  const pending = await tx.externalListing.findMany({ where: { shopId, externalPhoneId, status: "pending" } });
  if (pending.length) {
    await tx.externalListing.updateMany({ where: { id: { in: pending.map((l) => l.id) } }, data: { status: "cancelled" } });
    await deleteImages(tx, pending.flatMap((l) => l.imageIds));
  }
  return pending;
}

async function sameListing(tx: Tx, old: ExternalListing, data: NewListing, images: NewImage[]) {
  const fields = Object.keys(data) as (keyof NewListing)[];
  if (old.imageIds.length !== images.length || fields.some((k) => old[k] !== data[k])) return false;
  const rows = await tx.image.findMany({ where: { id: { in: old.imageIds } } });
  return old.imageIds.every((id, i) => {
    const row = rows.find((r) => r.id === id);
    return !!row && Buffer.from(row.data).equals(images[i].data);
  });
}

export type AcceptResult =
  | { kind: "created"; listing: ExternalListing; replaced: ExternalListing[] } // replaced: shu telefonning navbatdagi eski e'lonlari
  | { kind: "pending"; id: string } // aynan shu e'lon navbatda turibdi (do'kon-bot qayta yuborgan)
  | { kind: "onSale"; id: string }; // telefon allaqachon tasdiqlangan va sotuvda

export async function acceptListing(db: PrismaClient, data: NewListing, images: NewImage[]): Promise<AcceptResult> {
  const imageIds: string[] = [];
  const dropImages = () => db.image.deleteMany({ where: { id: { in: imageIds } } }).catch(() => {});
  try {
    // Rasmlar katta bo'lishi mumkin: telefonni band qilib turmaslik uchun tranzaksiyadan oldin yoziladi
    for (const image of images) imageIds.push((await db.image.create({ data: image, select: { id: true } })).id);
    const result = await db.$transaction(
      async (tx): Promise<AcceptResult> => {
        await lockExternalPhone(tx, data);
        const product = await tx.product.findFirst({ where: onSale(data), select: { id: true } });
        if (product) return { kind: "onSale", id: product.id };
        const pending = await tx.externalListing.findFirst({
          where: { shopId: data.shopId, externalPhoneId: data.externalPhoneId, status: "pending" },
          orderBy: { createdAt: "desc" },
        });
        if (pending && (await sameListing(tx, pending, data, images))) return { kind: "pending", id: pending.id };
        const replaced = await cancelPending(tx, data);
        return { kind: "created", listing: await tx.externalListing.create({ data: { ...data, imageIds } }), replaced };
      },
      { timeout: 20_000 },
    );
    if (result.kind !== "created") await dropImages();
    return result;
  } catch (e) {
    await dropImages();
    throw e;
  }
}

// Do'kon "Sotildi" dedi: sotuvdagi hamma nusxasi yopiladi, navbatdagisi bekor bo'ladi
export function markExternalSold(db: PrismaClient, key: ExternalKey) {
  return db.$transaction(async (tx) => {
    await lockExternalPhone(tx, key);
    const cancelled = await cancelPending(tx, key);
    const where = onSale(key);
    const sold = await tx.product.findMany({ where, include: { seller: true }, orderBy: { createdAt: "desc" } });
    if (sold.length) {
      await tx.product.updateMany({ where: { id: { in: sold.map((p) => p.id) } }, data: { stock: 0 } });
      await recordSale(tx, sold[0], true); // nusxalar bitta telefon: sotuv ham bitta
    }
    const soldBefore =
      !sold.length && (await tx.product.count({ where: { externalShopId: key.shopId, externalPhoneId: key.externalPhoneId } })) > 0;
    return { sold, cancelled, soldBefore };
  });
}

// Do'kon telefonni sotmasdan olib tashladi: sotuvdagi nusxalari (bo'lmasa, sotilgani) o'chiriladi
export function removeExternal(db: PrismaClient, key: ExternalKey) {
  return db.$transaction(async (tx) => {
    await lockExternalPhone(tx, key);
    const cancelled = await cancelPending(tx, key);
    const all = await tx.product.findMany({ where: { externalShopId: key.shopId, externalPhoneId: key.externalPhoneId } });
    const active = all.filter((p) => p.stock > 0);
    const removed = active.length ? active : all;
    if (removed.length) {
      await tx.product.deleteMany({ where: { id: { in: removed.map((p) => p.id) } } });
      await deleteImages(tx, productImageIds(removed));
    }
    return { removed, cancelled };
  });
}

// Do'kon narxni o'zgartirdi (price: do'konning o'z narxi). Sotuvdagi telefonda ustama so'mda o'zgarmay qoladi,
// shuning uchun admin qo'lda qo'ygan ustama ham saqlanadi. Navbatdagi e'londa faqat narx almashadi
export function updateExternalPrice(db: PrismaClient, key: ExternalKey, price: number) {
  return db.$transaction(async (tx) => {
    await lockExternalPhone(tx, key);
    const pendingWhere = { shopId: key.shopId, externalPhoneId: key.externalPhoneId, status: "pending" };
    const changed = await tx.externalListing.updateMany({ where: { ...pendingWhere, price: { not: price } }, data: { price } });
    if (changed.count) return { kind: "pending" as const, listings: await tx.externalListing.findMany({ where: pendingWhere }) };

    const current = await tx.product.findFirst({ where: onSale(key), orderBy: { createdAt: "desc" } });
    const listing = current && (await tx.externalListing.findFirst({ where: { productId: current.id } }));
    if (!current || !listing) return { kind: "none" as const };
    const next = price + current.price - listing.price;
    if (listing.price === price || next <= 0 || next > MAX_PRICE) return { kind: "same" as const };
    await tx.externalListing.update({ where: { id: listing.id }, data: { price } });
    return { kind: "updated" as const, product: await changePrice(tx, current.id, next), before: current.price, shopName: listing.shopName };
  });
}
