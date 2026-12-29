import { after } from "next/server";
import { z } from "zod";
import type { ExternalListing } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { externalDenied, validExternalSecret } from "@/lib/external-auth";
import { guessBrand } from "@/lib/text";
import { shopName } from "@/lib/external-shops";
import { acceptListing, type NewImage } from "@/lib/external-listings";
import { imageType } from "@/lib/image-type";
import { syncExternalPrice } from "@/lib/external-price";
import { closeAdminMessages } from "@/lib/external-pending";
import { MAX_PRICE, MAX_USD } from "@/lib/money";
import { pendingListingText, pendingListingButtons } from "@/lib/external-listing-view";
import { editTelegramMessage, sendTelegramMessage, sendTelegramPhoto, sendTelegramMediaGroup, externalAdminIds } from "@/lib/telegram-notify";

// "Telefon savdo botlari" oilasidagi mustaqil do'kon-bot shu yo'lga yangi e'lon
// yuborganda chaqiradi. Rasm+ma'lumot qabul qilinadi, @Onlinephonerobot adminlariga
// tasdiqlash so'rovi bilan yuboriladi. Hech narsa hali Mini App'ga/kanalga CHIQMAYDI —
// bot/index.ts'dagi "ext:approve" tugmasi bosilgandagina Product yaratiladi.
// Bir telefon qayta yuborilsa, ikkinchi e'lon ochilmaydi (qoidasi: src/lib/external-listings.ts).

const imageSchema = z.object({
  mimeType: z.string().min(1).max(100), // ishonilmaydi: turi faylning o'zidan aniqlanadi
  dataBase64: z.string().min(1),
});

// Uzun javob e'lonni qaytarib yubormasin: qisqartiriladi
const answer = z.string().transform((s) => s.slice(0, 120)).nullish();
const detailsSchema = z.object({
  platform: z.enum(["ios", "android"]).optional(), // yo'q bo'lsa, post matnini do'kon admini o'zi yozgan
  battery_condition: answer,
  condition: answer,
  repaired: answer,
  repaired_detail: answer,
  faceid: answer,
  truetone: answer,
  fingerprint: answer,
  kit: answer,
  kit_detail: answer,
  warranty: answer,
  imei_registered: answer,
  installment: answer,
  delivery: answer,
});

const listingSchema = z.object({
  shopId: z.number().int().min(1).max(999),
  shopName: z.string().min(1).max(60).optional(),
  externalPhoneId: z.number().int().min(1),
  name: z.string().min(1).max(120),
  brand: z.string().max(40).optional(),
  description: z.string().max(3000).optional(),
  price: z.number().int().min(1).max(MAX_PRICE),
  // price va markupAmount shu valyutada. Yozilmasa, so'm deb olinadi
  currency: z.enum(["UZS", "USD"]).optional(),
  markupMode: z.enum(["auto", "manual"]),
  markupAmount: z.number().int().min(0).max(100_000_000).optional(),
  storage: z.string().max(40).nullish(),
  ram: z.string().max(40).nullish(),
  color: z.string().max(60).nullish(),
  condition: z.enum(["NEW", "USED"]).nullish(),
  screen: z.string().max(60).nullish(),
  camera: z.string().max(120).nullish(),
  battery: z.string().max(60).nullish(),
  processor: z.string().max(60).nullish(),
  installment: z.boolean().optional(),
  details: detailsSchema.optional(),
  images: z.array(imageSchema).min(1).max(10),
});

// Ustama so'mda qolib ketsa (masalan 350 $ + 100 000), telefon noto'g'ri narxda chiqmasin
const bodySchema = listingSchema.refine((b) => b.currency !== "USD" || b.price + (b.markupAmount ?? 0) <= MAX_USD, {
  path: ["price"],
  message: "Dollardagi narx yoki ustama juda katta (ustama ham dollarda bo'lishi kerak)",
});

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

export async function POST(req: Request) {
  const denied = externalDenied(req, "listing");
  if (denied) return denied;
  const secret = req.headers.get("x-external-secret");
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return Response.json({ error: "Ma'lumot noto'g'ri", details: parsed.error.flatten() }, { status: 400 });
  }
  if (!validExternalSecret(secret, parsed.data.shopId)) return Response.json({ error: "Ruxsat yo'q" }, { status: 403 });
  const body = parsed.data;

  const buffers: Buffer[] = [];
  const images: NewImage[] = [];
  for (const img of body.images) {
    const buf = Buffer.from(img.dataBase64, "base64");
    if (buf.length === 0 || buf.length > MAX_IMAGE_BYTES) {
      return Response.json({ error: "Rasm hajmi noto'g'ri (bo'sh yoki 10 MB dan katta)" }, { status: 400 });
    }
    const mimeType = imageType(buf);
    if (!mimeType) return Response.json({ error: "Bu fayl rasm emas (JPEG, PNG yoki WebP kerak)" }, { status: 400 });
    buffers.push(buf);
    images.push({ mimeType, data: new Uint8Array(buf) });
  }

  try {
    const result = await acceptListing(
      db,
      {
        shopId: body.shopId,
        shopName: body.shopName || shopName(body.shopId),
        externalPhoneId: body.externalPhoneId,
        name: body.name,
        brand: body.brand || guessBrand(body.name) || "Boshqa",
        description: body.description ?? "",
        price: body.price,
        currency: body.currency ?? "UZS",
        markupMode: body.markupMode,
        markupAmount: body.markupMode === "auto" ? (body.markupAmount ?? 0) : 0,
        storage: body.storage ?? null,
        ram: body.ram ?? null,
        color: body.color ?? null,
        condition: body.condition ?? null,
        screen: body.screen ?? null,
        camera: body.camera ?? null,
        battery: body.battery ?? null,
        processor: body.processor ?? null,
        installment: body.installment ?? false,
        details: body.details,
      },
      images,
    );
    if (result.kind === "pending") return Response.json({ ok: true, id: result.id, note: "bu e'lon allaqachon navbatda" });
    if (result.kind === "onSale") {
      // Do'kon narxini o'zgartirib qayta yuborgan bo'lishi mumkin
      const note = await syncExternalPrice(db, { shopId: body.shopId, externalPhoneId: body.externalPhoneId }, body.price, body.currency);
      return Response.json({ ok: true, id: result.id, note: `bu telefon allaqachon sotuvda, ${note}` });
    }

    // Adminlarga xabar javobdan keyin ketadi: Telegram sekin bo'lsa ham do'kon-bot kutib qolmaydi va e'lonni qayta yubormaydi
    after(() => notifyAdmins(result.listing, result.replaced, buffers).catch((e) => console.error("[external] adminlarga xabar:", e instanceof Error ? e.message : e)));
    return Response.json({ ok: true, id: result.listing.id });
  } catch (e) {
    console.error("[external] yangi e'lonni qabul qilib bo'lmadi:", e instanceof Error ? e.message : e);
    return Response.json({ error: "Ichki xato" }, { status: 500 });
  }
}

async function notifyAdmins(listing: ExternalListing, replaced: ExternalListing[], photos: Buffer[]) {
  await closeAdminMessages(replaced, "replaced");
  const text = pendingListingText(listing);
  const buttons = pendingListingButtons(listing);
  const notified: { adminId: number; messageId: number }[] = [];
  for (const adminId of externalAdminIds()) {
    try {
      if (photos.length === 1) await sendTelegramPhoto(adminId, photos[0]);
      else await sendTelegramMediaGroup(adminId, photos);
      const msg = await sendTelegramMessage(adminId, text, buttons);
      notified.push({ adminId, messageId: msg.message_id });
    } catch (e) {
      console.error(`[external] admin ${adminId} ga xabar yuborilmadi:`, e instanceof Error ? e.message : e);
    }
  }
  const now = await db.externalListing.update({ where: { id: listing.id }, data: { notifiedMessages: notified } });
  // Xabar ketayotganda e'lon bekor bo'lgan yoki narxi o'zgargan bo'lishi mumkin
  if (now.status === "cancelled") await closeAdminMessages([now], "cancelled");
  else if (now.status === "pending" && (now.price !== listing.price || now.currency !== listing.currency)) {
    for (const n of notified) await editTelegramMessage(n.adminId, n.messageId, pendingListingText(now), pendingListingButtons(now)).catch(() => {});
  }
}
