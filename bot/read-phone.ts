import type { Context } from "grammy";

// Yuborilgan kontakt yoki yozilgan raqam: "+998901234567". Tushunarsiz bo'lsa yoki birovning kontakti yuborilsa, null
export function readPhone(ctx: Context) {
  const contact = ctx.message?.contact;
  const raw = contact ? (contact.user_id === ctx.from!.id ? contact.phone_number : "") : (ctx.message?.text ?? "");
  const digits = raw.replace(/[\s()+-]/g, "");
  return /^\d{9,15}$/.test(digits) ? `+${digits.length === 9 ? "998" : ""}${digits}` : null;
}
