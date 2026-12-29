// «Telefonimni sotaman»: xaridor botda telefonini taklif qiladi, taklif adminlarga boradi.
// Chala taklif ham bazada turadi: bot qayta ishga tushsa, suhbat to'xtagan joyidan davom etadi.
import { InlineKeyboard, Keyboard, type Api, type Context } from "grammy";
import type { PrismaClient, SellOffer } from "../src/generated/prisma/client";
import { escapeHtml } from "../src/lib/channel-post";
import { formatMoney, moneyChoices, parseMoney, type Currency, type Money } from "../src/lib/money";
import { formatPrice } from "../src/lib/format";
import { STORAGE } from "./listing-fields";

const MAX_PHOTOS = 5;
const MAX_WAITING = 3; // bir odamning javob kutayotgan takliflari
const MAX_PER_DAY = 5; // bir odam bir kunda yuboradigan takliflar
const DAY_MS = 24 * 60 * 60 * 1000;
const DRAFT_AGE_MS = 7 * DAY_MS;

export const SELL_BUTTON = { text: "💵 Telefonimni sotaman", callback_data: "sell:start" };

type Db = Pick<PrismaClient, "sellOffer">;
type Notified = { adminId: number; messageId: number };

const offerMoney = (o: SellOffer): Money | null => (o.price ? { currency: o.currency as Currency, value: o.price } : null);

function offerLines(o: SellOffer) {
  const money = offerMoney(o);
  return [
    `📱 <b>${escapeHtml(o.model ?? "")}</b>${o.storage ? `, ${escapeHtml(o.storage)}` : ""}`,
    `✨ ${escapeHtml(o.condition ?? "")}`,
    `💰 So'ragan narxi: <b>${money ? formatMoney(money) : "aytmagan, bizdan so'rayapti"}</b>`,
  ];
}

export function offerText(o: SellOffer, by?: string) {
  const who = [escapeHtml(o.firstName), o.username && `@${escapeHtml(o.username)}`, o.phone && `☎ ${escapeHtml(o.phone)}`].filter(Boolean).join(", ");
  const lines = ["💵 <b>Telefon taklif qilishdi</b>", "", ...offerLines(o), `👤 ${who}`];
  const name = by ? ` (${escapeHtml(by)})` : "";
  if (o.status === "rejected") lines.push("", `❌ Kerak emas deb javob berildi${name}.`);
  if (o.status === "bought") lines.push("", `✅ Sotib olindi${name}.`);
  return lines.join("\n");
}

export function offerButtons(o: SellOffer) {
  const kb = new InlineKeyboard();
  if (o.username && o.status !== "rejected") kb.url("✉️ Yozish", `https://t.me/${o.username}`);
  if (o.status === "new") kb.text("❌ Kerak emas", `offer:no:${o.id}`).row().text("➕ Sotib oldim, e'longa qo'yish", `offer:buy:${o.id}`);
  if (o.status === "bought") kb.row().text("➕ E'longa qo'yish", `offer:buy:${o.id}`); // e'lon bekor qilingan bo'lsa, qayta boshlash uchun
  return kb;
}

// Taklifni rasmlari bilan bitta adminga yuboradi, tugmali xabar raqamini qaytaradi
export async function sendOffer(api: Api, chatId: number, o: SellOffer) {
  if (o.photos.length > 1) await api.sendMediaGroup(chatId, o.photos.map((media) => ({ type: "photo" as const, media })));
  else if (o.photos.length) await api.sendPhoto(chatId, o.photos[0]);
  const m = await api.sendMessage(chatId, offerText(o), { parse_mode: "HTML", reply_markup: offerButtons(o) });
  return m.message_id;
}

export class SellOffers {
  private photoTimers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(
    private db: Db,
    private api: Api,
    private adminIds: ReadonlySet<number>,
  ) {}

  private draft(uid: number) {
    return this.db.sellOffer.findFirst({ where: { telegramId: BigInt(uid), status: "draft" } });
  }

  // /start yoki «Bekor qilish»: chala taklif o'chadi. Bor bo'lgan bo'lsa, true
  async drop(uid: number) {
    const { count } = await this.db.sellOffer.deleteMany({ where: { telegramId: BigInt(uid), status: "draft" } });
    return count > 0;
  }

  async cleanup() {
    await this.db.sellOffer.deleteMany({ where: { status: "draft", createdAt: { lt: new Date(Date.now() - DRAFT_AGE_MS) } } });
  }

  waiting() {
    return this.db.sellOffer.findMany({ where: { status: "new" }, orderBy: { sentAt: "asc" }, take: 20 });
  }

  // Xaridorning xabari yoki tugmasi shu suhbatga tegishli bo'lsa, javob beradi va true qaytaradi
  async handle(ctx: Context): Promise<boolean> {
    const uid = ctx.from!.id;
    const data = ctx.callbackQuery?.data;
    if (data !== undefined) {
      if (!data.startsWith("sell:")) return false;
      await this.button(ctx, data.slice(5));
      return true;
    }
    const o = ctx.message && (await this.draft(uid));
    if (!o) return false;
    await this.answer(ctx, o);
    return true;
  }

  private async overLimit(uid: number) {
    const telegramId = BigInt(uid);
    const [waiting, today] = await Promise.all([
      this.db.sellOffer.count({ where: { telegramId, status: "new" } }),
      this.db.sellOffer.count({ where: { telegramId, sentAt: { gt: new Date(Date.now() - DAY_MS) } } }),
    ]);
    if (waiting >= MAX_WAITING) return `Sizning ${waiting} ta taklifingiz ko'rib chiqilyapti. Javobini kuting, keyin yana yuborasiz.`;
    return today >= MAX_PER_DAY ? "Bugun yetarlicha taklif yubordingiz. Ertaga yana yuborishingiz mumkin." : null;
  }

  private async button(ctx: Context, action: string) {
    const uid = ctx.from!.id;
    if (action === "start") {
      await ctx.answerCallbackQuery();
      const limit = await this.overLimit(uid);
      if (limit) return void (await ctx.reply(limit));
      await this.drop(uid);
      const o = await this.db.sellOffer.create({ data: { telegramId: BigInt(uid) } });
      return this.ask(ctx, o);
    }
    if (action === "cancel") {
      await ctx.answerCallbackQuery();
      await ctx.editMessageReplyMarkup().catch(() => {});
      return this.cancel(ctx);
    }
    const o = await this.draft(uid);
    const [step, a, b] = action.split(":");
    // Tugma o'z savoliniki: eski savolning tugmasi hozirgisiga javob bo'lib qolmaydi
    if (!o || o.step !== step) return void (await ctx.answerCallbackQuery({ text: "Bu tugma eskirgan" }));

    if (step === "photos" && o.photos.length) await this.next(ctx, o, { step: "model" });
    else if (step === "storage" && a === "skip") await this.next(ctx, o, { storage: null, step: "condition" });
    else if (step === "storage" && STORAGE[Number(a)]) await this.next(ctx, o, { storage: STORAGE[Number(a)], step: "condition" });
    else if (step === "price" && a === "ask") await this.next(ctx, o, { price: null, currency: null, ...this.afterPrice(ctx) });
    else if (step === "price") {
      const money = moneyChoices(Number(b)).find((m) => m.currency === a);
      if (money) await this.next(ctx, o, { price: money.value, currency: money.currency, ...this.afterPrice(ctx) });
    } else if (step === "confirm") return this.send(ctx, o);
    await ctx.answerCallbackQuery();
    await ctx.editMessageReplyMarkup().catch(() => {});
  }

  private async cancel(ctx: Context) {
    const had = await this.drop(ctx.from!.id);
    await ctx.reply(had ? "Bekor qilindi." : "Bekor qiladigan ish yo'q.", { reply_markup: { remove_keyboard: true } });
  }

  // Username bo'lsa, admin shu orqali yozadi. Bo'lmasa, telefon raqami so'raladi
  private afterPrice(ctx: Context) {
    const username = ctx.from!.username ?? null;
    return { username, step: username ? "confirm" : "phone" };
  }

  private async next(ctx: Context, o: SellOffer, data: Partial<Omit<SellOffer, "notifiedMessages">>) {
    await this.ask(ctx, await this.db.sellOffer.update({ where: { id: o.id }, data }));
  }

  private async ask(ctx: Context, o: SellOffer) {
    const cancel = InlineKeyboard.text("❌ Bekor qilish", "sell:cancel");
    if (o.step === "photos") {
      return void (await ctx.reply(`📷 Telefoningiz rasmlarini yuboring (1–${MAX_PHOTOS} ta): oldi, orqasi va tirnalgan joyi bo'lsa, o'sha yeri.`, {
        reply_markup: new InlineKeyboard([[cancel]]),
      }));
    }
    if (o.step === "model") return void (await ctx.reply("📱 Modeli? Masalan: iPhone 13 Pro yoki Samsung Galaxy S23"));
    if (o.step === "storage") {
      const rows = [];
      for (let i = 0; i < STORAGE.length; i += 4) rows.push(STORAGE.slice(i, i + 4).map((s, k) => InlineKeyboard.text(s, `sell:storage:${i + k}`)));
      rows.push([InlineKeyboard.text("Bilmayman", "sell:storage:skip")]);
      return void (await ctx.reply("💾 Xotirasi?", { reply_markup: new InlineKeyboard(rows) }));
    }
    if (o.step === "condition") {
      return void (await ctx.reply(
        "✨ Holatini yozing: batareyasi necha foiz, ta'mirlanganmi, tirnalgan joyi bormi, qutisi bormi.\n\nMasalan: batareya 88%, ta'mirlanmagan, qutisi bor",
      ));
    }
    if (o.step === "price") {
      return void (await ctx.reply("💰 Qanchaga sotmoqchisiz? Masalan: 4,8 mln yoki 350$", {
        reply_markup: new InlineKeyboard().text("🤝 Narxini siz ayting", "sell:price:ask"),
      }));
    }
    if (o.step === "phone") {
      return void (await ctx.reply("☎ Siz bilan bog'lanish uchun raqamingizni yuboring: pastdagi tugmani bosing yoki yozing.", {
        reply_markup: new Keyboard().requestContact("📲 Raqamimni yuborish").resized().oneTime(),
      }));
    }
    const contact = o.username ? `@${escapeHtml(o.username)}` : escapeHtml(o.phone ?? "");
    await ctx.reply(["Tekshiring:", "", `📷 Rasmlar: ${o.photos.length} ta`, ...offerLines(o), `👤 Sizga yozamiz: ${contact}`].join("\n"), {
      parse_mode: "HTML",
      reply_markup: new InlineKeyboard().text("✅ Yuborish", "sell:confirm").row().text("🔄 Qaytadan", "sell:start").add(cancel),
    });
  }

  private async answer(ctx: Context, o: SellOffer) {
    const text = ctx.message!.text?.trim();
    if (text && /^(\/bekor|\/cancel|❌ Bekor qilish)$/.test(text)) return this.cancel(ctx);
    if (text?.startsWith("/")) return this.ask(ctx, o); // boshqa buyruq javob deb olinmasin
    if (ctx.message!.photo) return this.photo(ctx, o);
    if (o.step === "phone") return this.phone(ctx, o, text);
    if (o.step === "photos") {
      if (ctx.message!.document) return void (await ctx.reply("Rasmni fayl emas, oddiy rasm qilib yuboring."));
      if (!o.photos.length || !text) return void (await ctx.reply("Avval telefon rasmini yuboring 📷"));
      o = { ...o, step: "model" }; // rasmlardan keyin to'g'ridan-to'g'ri model yozildi
    }
    if (o.step === "confirm") return void (await ctx.reply("Yuqoridagi tugmalardan birini bosing: «✅ Yuborish», «🔄 Qaytadan» yoki «❌ Bekor qilish»."));
    if (!text) return this.ask(ctx, o);
    const tooLong = (max: number) => ctx.reply(`Qisqaroq yozing: ko'pi bilan ${max} belgi.`);
    if (o.step === "model") {
      if (text.length < 2) return void (await ctx.reply("Modelini to'liqroq yozing. Masalan: iPhone 13 Pro"));
      if (text.length > 40) return void (await tooLong(40));
      return this.next(ctx, o, { model: text, step: "storage" });
    }
    if (o.step === "storage") {
      if (text.length > 20) return void (await tooLong(20));
      return this.next(ctx, o, { storage: text, step: "condition" });
    }
    if (o.step === "condition") {
      if (text.length > 500) return void (await tooLong(500));
      return this.next(ctx, o, { condition: text, step: "price" });
    }
    const money = parseMoney(text);
    if (!money) return void (await ctx.reply("Narxni tushunmadim. Masalan: 4 800 000, 4,8 mln yoki 350$"));
    if (!("unclear" in money)) return this.next(ctx, o, { price: money.value, currency: money.currency, ...this.afterPrice(ctx) });
    const kb = new InlineKeyboard();
    for (const m of moneyChoices(money.unclear)) kb.text(formatMoney(m), `sell:price:${m.currency}:${money.unclear}`);
    await ctx.reply(`🤔 ${formatPrice(money.unclear)}: bu so'mmi yoki dollarmi?`, { reply_markup: kb });
  }

  private async photo(ctx: Context, o: SellOffer) {
    if (o.step !== "photos") return void (await ctx.reply("Rasmlar qabul qilingan. Hozir yuqoridagi savolga javob bering."));
    if (o.photos.length >= MAX_PHOTOS) return;
    await this.db.sellOffer.update({ where: { id: o.id }, data: { photos: { push: ctx.message!.photo!.at(-1)!.file_id } } });
    // Albomdagi har bir rasmga alohida javob bermaslik uchun biroz kutamiz
    clearTimeout(this.photoTimers.get(o.id));
    const uid = ctx.from!.id;
    this.photoTimers.set(
      o.id,
      setTimeout(() => {
        this.photoTimers.delete(o.id);
        this.photosNotice(uid, o.id).catch((e) => console.error("Rasm haqida yozib bo'lmadi:", e instanceof Error ? e.message : e));
      }, 1200),
    );
  }

  private async photosNotice(uid: number, id: string) {
    const o = await this.db.sellOffer.findUnique({ where: { id } });
    if (o?.status !== "draft" || o.step !== "photos") return;
    const more = o.photos.length < MAX_PHOTOS ? "Yana yuboring yoki davom eting." : "Ko'pi bilan shuncha.";
    await this.api.sendMessage(uid, `✅ ${o.photos.length} ta rasm qabul qilindi. ${more}`, {
      reply_markup: new InlineKeyboard().text("➡️ Davom etish", "sell:photos"),
    });
  }

  private async phone(ctx: Context, o: SellOffer, text?: string) {
    const contact = ctx.message!.contact;
    // Boshqa odamning kontakti yuborilsa, qabul qilinmaydi
    const raw = contact ? (contact.user_id === ctx.from!.id ? contact.phone_number : "") : (text ?? "");
    const digits = raw.replace(/[\s()+-]/g, "");
    if (!/^\d{9,15}$/.test(digits)) return void (await ctx.reply("Raqamni tushunmadim. Masalan: +998 90 123 45 67"));
    await ctx.reply("✅ Raqam qabul qilindi.", { reply_markup: { remove_keyboard: true } });
    return this.next(ctx, o, { phone: `+${digits.length === 9 ? "998" : ""}${digits}`, step: "confirm" });
  }

  private async send(ctx: Context, o: SellOffer) {
    const limit = await this.overLimit(ctx.from!.id);
    if (limit) return void (await ctx.answerCallbackQuery({ text: limit, show_alert: true }));
    const sent = await this.db.sellOffer.update({
      where: { id: o.id },
      data: { status: "new", sentAt: new Date(), firstName: ctx.from!.first_name },
    });
    await ctx.answerCallbackQuery();
    await ctx.editMessageReplyMarkup().catch(() => {});
    await ctx.reply("✅ Yuborildi. Ko'rib chiqib, sizga yozamiz.");
    const notified: Notified[] = [];
    for (const adminId of this.adminIds) {
      try {
        notified.push({ adminId, messageId: await sendOffer(this.api, adminId, sent) });
      } catch (e) {
        // Taklif yo'qolmaydi: «Kutilayotgan e'lonlar» ro'yxatida turadi
        console.error("Taklifni adminga yuborib bo'lmadi:", e instanceof Error ? e.message : e);
      }
    }
    await this.db.sellOffer.update({ where: { id: o.id }, data: { notifiedMessages: notified } });
  }

  // Admin javobi. Ikki admin bir vaqtda bossa, birinchisi hisoblanadi: ikkinchisiga null qaytadi
  async review(id: string, status: "rejected" | "bought", admin: { id: number; first_name: string }) {
    const [o] = await this.db.sellOffer.updateManyAndReturn({
      where: { id, status: "new" },
      data: { status, reviewedBy: BigInt(admin.id), reviewedAt: new Date() },
    });
    if (!o) return null;
    for (const n of o.notifiedMessages as Notified[]) {
      await this.api
        .editMessageText(n.adminId, n.messageId, offerText(o, admin.first_name), { parse_mode: "HTML", reply_markup: offerButtons(o) })
        .catch((e) => console.error("Taklif xabarini yangilab bo'lmadi:", e instanceof Error ? e.message : e));
    }
    return o;
  }

  // Egasiga javob. Botni bloklagan bo'lsa, false
  async tellRejected(o: SellOffer) {
    try {
      await this.api.sendMessage(Number(o.telegramId), `Rahmat! ${o.model} bo'yicha taklifingizni ko'rdik, hozircha ololmaymiz.`);
      return true;
    } catch {
      return false;
    }
  }
}
