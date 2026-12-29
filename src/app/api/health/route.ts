import { connection } from "next/server";
import { db } from "@/lib/db";

// Nazorat skripti (deploy/nazorat.mjs) har daqiqada so'raydi: sayt ham, baza ham ishlayaptimi
export async function GET() {
  await connection();
  try {
    await db.$queryRaw`SELECT 1`;
    return Response.json({ ok: true });
  } catch (e) {
    console.error("[health] baza javob bermadi:", e instanceof Error ? e.message : e);
    return Response.json({ ok: false }, { status: 503 });
  }
}
