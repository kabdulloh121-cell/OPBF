import { z } from "zod";
import { db } from "@/lib/db";
import { validExternalSecret } from "@/lib/external-auth";
import { guessBrand } from "@/lib/text";
import { shopName } from "@/lib/external-shops";
import { acceptListing } from "@/lib/external-listings";
import { closeAdminMessages } from "@/lib/external-pending";
import { pendingListingText, pendingListingButtons } from "@/lib/external-listing-view";
import { sendTelegramMessage, sendTelegramPhoto, sendTelegramMediaGroup, externalAdminIds } from "@/lib/telegram-notify";

// "Telefon savdo botlari" oilasidagi 7 ta mustaqil do'kon-bot shu yo'lga yangi e'lon
// yuborganda chaqiradi. Rasm+ma'lumot qabul qilinadi, @Onlinephonerobot adminlariga
// tasdiqlash so'rovi bilan yuboriladi. Hech narsa hali Mini App'ga/kanalga CHIQMAYDI —
// bot/index.ts'dagi "ext:approve" tugmasi bosilgandagina Product yaratiladi.
// Bir telefon qayta yuborilsa, ikkinchi e'lon ochilmaydi (qoidasi: src/lib/external-listings.ts).

const imageSchema = z.object({
  mimeType: z.string().min(1).max(100),
  dataBase64: z.string().min(1),
});

const bodySchema = z.object({
  shopId: z.number().int().min(1).max(999),
  shopName: z.string().min(1).max(60).optional(),
  externalPhoneId: z.number().int().min(1),
  name: z.string().min(1).max(120),
  brand: z.string().max(40).optional(),
  description: z.string().max(3000).optional(),
  price: z.number().int().min(1).max(2_000_000_000),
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
  images: z.array(imageSchema).min(1).max(10),
});

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

export async function POST(req: Request) {
  if (!validExternalSecret(req.headers.get("x-external-secret"))) {
    return Response.json({ error: "Ruxsat yo'q" }, { status: 403 });
  }
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return Response.json({ error: "Ma'lumot noto'g'ri", details: parsed.error.flatten() }, { status: 400 });
  }
  const body = parsed.data;

  const buffers: Buffer[] = [];
  for (const img of body.images) {
    const buf = Buffer.from(img.dataBase64, "base64");
    if (buf.length === 0 || buf.length > MAX_IMAGE_BYTES) {
      return Response.json({ error: "Rasm hajmi noto'g'ri (bo'sh yoki 10 MB dan katta)" }, { status: 400 });
    }
    buffers.push(buf);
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
      },
      buffers.map((b, i) => ({ mimeType: body.images[i].mimeType, data: new Uint8Array(b) })),
    );
    if (result.kind === "pending") return Response.json({ ok: true, id: result.id, note: "bu e'lon allaqachon navbatda" });
    if (result.kind === "onSale") return Response.json({ ok: true, id: result.id, note: "bu telefon allaqachon sotuvda" });

    const { listing, replaced } = result;
    await closeAdminMessages(replaced, "replaced");

    const text = pendingListingText(listing);
    const buttons = pendingListingButtons(listing);
    const notified: { adminId: number; messageId: number }[] = [];
    for (const adminId of externalAdminIds()) {
      try {
        if (buffers.length === 1) await sendTelegramPhoto(adminId, buffers[0]);
        else await sendTelegramMediaGroup(adminId, buffers);
        const msg = await sendTelegramMessage(adminId, text, buttons);
        notified.push({ adminId, messageId: msg.message_id });
      } catch (e) {
        console.error(`[external] admin ${adminId} ga xabar yuborilmadi:`, e instanceof Error ? e.message : e);
      }
    }
    await db.externalListing.update({ where: { id: listing.id }, data: { notifiedMessages: notified } });

    return Response.json({ ok: true, id: listing.id });
  } catch (e) {
    console.error("[external] yangi e'lonni qabul qilib bo'lmadi:", e instanceof Error ? e.message : e);
    return Response.json({ error: "Ichki xato" }, { status: 500 });
  }
}
