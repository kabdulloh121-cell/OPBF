// Diqqat: bu fayl Next.js API route'lari TOMONIDAN HAM, bot/index.ts (tsx, Next.js'dan
// tashqarida) TOMONIDAN HAM import qilinadi — shuning uchun "server-only" import qilinMAYDI
// (u faqat Next.js bundler ichida ishlaydi, tsx orqali to'g'ridan-to'g'ri ishga tushirilganda
// "Cannot find module" xatosi beradi).
import { formatPrice } from "./format";
import { escapeHtml } from "./channel-post";
import { shopName } from "./external-shops";

export type ExternalListingLike = {
  id: string;
  shopId: number;
  shopName: string;
  name: string;
  storage: string | null;
  color: string | null;
  condition: string | null;
  price: number;
  markupMode: string;
  markupAmount: number;
};

export function finalPrice(l: Pick<ExternalListingLike, "price" | "markupMode" | "markupAmount">) {
  return l.markupMode === "auto" ? l.price + l.markupAmount : null; // null = qo'lda tasdiqlashda kiritiladi
}

export function pendingListingText(l: ExternalListingLike, status?: "approved" | "rejected" | "cancelled" | "removed" | "replaced" | "duplicate", by?: string) {
  const lines = [`📨 <b>Yangi e'lon</b> — <b>${escapeHtml(l.shopName || shopName(l.shopId))}</b> dan (🏪 #${l.shopId})`, ""];
  lines.push(`📱 ${escapeHtml(l.name)}`);
  const specs = [l.storage, l.color, l.condition].filter(Boolean).map((s) => escapeHtml(String(s)));
  if (specs.length) lines.push(specs.join("  ·  "));
  lines.push(`💰 Narxi (do'konda): <b>${formatPrice(l.price)} so'm</b>`);
  const fp = finalPrice(l);
  if (fp !== null) lines.push(`🔼 Ustama: avtomatik +${formatPrice(l.markupAmount)} so'm → markazda <b>${formatPrice(fp)} so'm</b> bo'ladi`);
  else lines.push("🔼 Ustama: qo'lda kiritiladi — tasdiqlaganda narx so'raladi");
  if (status === "approved") lines.push("", `✅ Tasdiqlandi${by ? ` (${escapeHtml(by)})` : ""}.`);
  else if (status === "rejected") lines.push("", `❌ Rad etildi${by ? ` (${escapeHtml(by)})` : ""}.`);
  else if (status === "cancelled") lines.push("", "⚠️ Bekor qilindi — telefon tasdiqlanishdan oldin sotilgan.");
  else if (status === "removed") lines.push("", "⚠️ Bekor qilindi — do'kon telefonni sotuvdan olgan.");
  else if (status === "replaced") lines.push("", "🔄 Do'kon bu e'lonni yangiladi — yangi xabarni tasdiqlang.");
  else if (status === "duplicate") lines.push("", "ℹ️ Bu telefon allaqachon sotuvda — takror e'lon yopildi.");
  return lines.join("\n");
}

export function pendingListingButtons(l: Pick<ExternalListingLike, "id" | "markupMode">) {
  const approve =
    l.markupMode === "auto"
      ? { text: "✅ Tasdiqlash", callback_data: `ext:approve:${l.id}` }
      : { text: "✏️ Narx kiritib tasdiqlash", callback_data: `ext:approve:${l.id}` };
  return [[approve], [{ text: "❌ Rad etish", callback_data: `ext:reject:${l.id}` }]];
}

export function priceChangedText(p: { name: string; price: number }, before: number, shop: string) {
  return `💰 <b>${escapeHtml(p.name)}</b> (${escapeHtml(shop)}): do'kon narxni o'zgartirdi.\n${formatPrice(before)} → <b>${formatPrice(p.price)} so'm</b>`;
}
