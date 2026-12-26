import { z } from "zod";
import { db } from "@/lib/db";
import { validExternalSecret } from "@/lib/external-auth";
import { syncExternalPrice } from "@/lib/external-price";

// Do'kon-bot egasi telefon narxini o'zgartirsa, shu yo'lga do'konning YANGI narxini (ustamasiz) yuboradi.
// Sotuvdagi telefonda ustama saqlanib, Mini App va kanal yangilanadi. Navbatdagi e'londa narx almashadi.
const bodySchema = z.object({
  shopId: z.number().int().min(1).max(999),
  externalPhoneId: z.number().int().min(1),
  price: z.number().int().min(1).max(2_000_000_000),
});

export async function POST(req: Request) {
  const secret = req.headers.get("x-external-secret");
  if (!validExternalSecret(secret)) return Response.json({ error: "Ruxsat yo'q" }, { status: 403 });
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return Response.json({ error: "Ma'lumot noto'g'ri", details: parsed.error.flatten() }, { status: 400 });
  }
  const { price, ...key } = parsed.data;
  if (!validExternalSecret(secret, key.shopId)) return Response.json({ error: "Ruxsat yo'q" }, { status: 403 });
  return Response.json({ ok: true, note: await syncExternalPrice(db, key, price) });
}
