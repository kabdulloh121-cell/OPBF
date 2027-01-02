import { z } from "zod";
import { isAdminId } from "@/lib/admin-auth";
import { db } from "@/lib/db";
import { telegramUserId } from "@/lib/init-data";
import { recordInterest, recordMiss } from "@/lib/interest";
import { allow, tooMany } from "@/lib/rate-limit";

const PER_MINUTE = 60; // bitta odamdan

const body = z.object({
  initData: z.string().max(4096),
  kind: z.enum(["view", "buy", "miss"]),
  value: z.string().min(1).max(300), // telefon slug'i yoki qidiruv matni
});

// Xaridor nimani ko'rgani va qidirgani. Faqat Telegram tasdiqlagan odam sanaladi, adminlar sanalmaydi
export async function POST(req: Request) {
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "So'rov noto'g'ri" }, { status: 400 });
  const { initData, kind, value } = parsed.data;
  const userId = telegramUserId(initData);
  const ignored = new Response(null, { status: 204 });
  if (userId === null || isAdminId(userId)) return ignored;
  if (!allow(`interest:${userId}`, PER_MINUTE)) return tooMany();

  if (kind === "miss") await recordMiss(db, userId, value);
  else {
    const product = await db.product.findFirst({ where: { slug: value, active: true }, select: { name: true, brand: true } });
    if (product) await recordInterest(db, userId, product, [kind]);
  }
  return ignored;
}
