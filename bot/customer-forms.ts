// Mijozlar anketasi: xaridor xohlasa to'ldiradi, adminlarga xabar boradi va «📝 Anketalar»da turadi.
// Chala javoblar bazada: bot qayta ishga tushsa, suhbat to'xtagan joyidan davom etadi.
import { InlineKeyboard, Keyboard, type Api, type Context } from "grammy";
import { Prisma, type CustomerForm, type PrismaClient } from "../src/generated/prisma/client";
import { escapeHtml } from "../src/lib/channel-post";
import { readPhone } from "./read-phone";

const DAY_MS = 24 * 60 * 60 * 1000;
const PAGE = 5;
const SKIP = "⏭ O'tkazib yuborish";
const CANCEL = "❌ Bekor qilish";

export const FORM_BUTTON = { text: "📝 Anketa to'ldirish", callback_data: "form:start" };

export const DISTRICTS = [
  "Farg'ona shahri", "Marg'ilon", "Qo'qon", "Quvasoy", "Quva", "Toshloq", "Oltiariq", "Rishton", "Bag'dod", "Buvayda",
  "Beshariq", "Dang'ara", "Furqat", "Qo'shtepa", "So'x", "Uchko'prik", "Yozyovon", "O'zbekiston tumani", "Farg'ona tumani",
];
export const BUDGETS = ["2 mln gacha", "2–4 mln", "4–7 mln", "7–12 mln", "12 mlndan ko'p"];

type Step = "name" | "phone" | "district" | "wanted" | "budget" | "confirm";
type Draft = { step: Step; name?: string; phone?: string | null; district?: string | null; wanted?: string | null; budget?: string | null };
type Answers = Pick<CustomerForm, "phone" | "district" | "wanted" | "budget"> & { name: string };
type Notified = { adminId: number; messageId: number };

const STEPS: Step[] = ["name", "phone", "district", "wanted", "budget", "confirm"];
const MAX_LENGTH = { name: 60, district: 60, wanted: 300, budget: 60 };

const answersOf = (d: Draft): Answers => ({
  name: d.name ?? "",
  phone: d.phone ?? null,
  district: d.district ?? null,
  wanted: d.wanted ?? null,
  budget: d.budget ?? null,
});

function formLines(f: Answers, username: string | null) {
  return [
    `👤 <b>${escapeHtml(f.name)}</b>${username ? `, @${escapeHtml(username)}` : ""}`,
    f.phone && `☎ ${escapeHtml(f.phone)}`,
    f.district && `📍 ${escapeHtml(f.district)}`,
    f.wanted && `📱 Qidiryapti: ${escapeHtml(f.wanted)}`,
    f.budget && `💰 ${escapeHtml(f.budget)}`,
  ].filter((l): l is string => !!l);
}

const adminText = (f: CustomerForm) => ["📝 <b>Mijoz anketasi</b>", "", ...formLines(f, f.username)].join("\n");
const adminButtons = (f: CustomerForm) => (f.username ? new InlineKeyboard().url("✉️ Yozish", `https://t.me/${f.username}`) : undefined);
const sentDate = (d: Date) => new Intl.DateTimeFormat("ru-RU", { timeZone: "Asia/Tashkent", day: "2-digit", month: "2-digit", year: "numeric" }).format(d);

export class CustomerForms {
  constructor(
    private db: Pick<PrismaClient, "customerForm">,
    private api: Api,
    private adminIds: ReadonlySet<number>,
  ) {}

  private find(uid: number) {
    return this.db.customerForm.findUnique({ where: { telegramId: BigInt(uid) } });
  }

  // Chala javoblarni o'chiradi, yuborilgan anketa qoladi. Chala anketa bor bo'lgan bo'lsa, true
  async drop(uid: number) {
    const telegramId = BigInt(uid);
    const { count } = await this.db.customerForm.updateMany({ where: { telegramId, draft: { not: Prisma.DbNull } }, data: { draft: Prisma.DbNull } });
    await this.db.customerForm.deleteMany({ where: { telegramId, sentAt: null } });
    return count > 0;
  }

  async cleanup() {
    await this.db.customerForm.deleteMany({ where: { sentAt: null, updatedAt: { lt: new Date(Date.now() - 7 * DAY_MS) } } });
  }

  // Xabar yoki tugma anketaga tegishli bo'lsa, javob beradi va true qaytaradi
  async handle(ctx: Context): Promise<boolean> {
    const data = ctx.callbackQuery?.data;
    if (data !== undefined) {
      if (!data.startsWith("form:")) return false;
      await this.button(ctx, data.slice(5));
      return true;
    }
    const draft = ctx.message && ((await this.find(ctx.from!.id))?.draft as Draft | null | undefined);
    if (!draft) return false;
    await this.answer(ctx, draft);
    return true;
  }

  private async button(ctx: Context, action: string) {
    const uid = ctx.from!.id;
    const form = await this.find(uid);
    if (action === "start" && form?.sentAt) {
      await ctx.answerCallbackQuery();
      await this.drop(uid);
      return void (await ctx.reply(["Sizning anketangiz:", "", ...formLines(form, null)].join("\n"), {
        parse_mode: "HTML",
        reply_markup: new InlineKeyboard().text("🔄 Qaytadan to'ldirish", "form:new").row().text("🗑 Anketamni o'chirish", "form:delete"),
      }));
    }
    if (action === "start" || action === "new") {
      await ctx.answerCallbackQuery();
      await ctx.reply("📝 5 ta qisqa savol. Javobingizni faqat do'kon admini ko'radi, sizga mos telefon bo'lsa yozadi.");
      return this.next(ctx, { step: "name" });
    }
    if (action === "cancel") {
      await ctx.answerCallbackQuery();
      await ctx.editMessageReplyMarkup().catch(() => {});
      return this.cancel(ctx);
    }
    if (action === "delete") {
      await this.db.customerForm.deleteMany({ where: { telegramId: BigInt(uid) } });
      await ctx.answerCallbackQuery();
      await ctx.editMessageText("🗑 Anketangiz o'chirildi.").catch(() => {});
      if (form) await this.editNotices(form, "🗑 Mijoz anketasini o'chirdi.");
      return;
    }
    const d = form?.draft as Draft | null | undefined;
    const [step, a] = action.split(":");
    // Tugma o'z savoliniki: eski savolning tugmasi hozirgisiga javob bo'lib qolmaydi
    if (!d || d.step !== step) return void (await ctx.answerCallbackQuery({ text: "Bu tugma eskirgan" }));
    if (step === "confirm") return this.send(ctx, d);
    const option =
      step === "name" ? ctx.from!.first_name.slice(0, MAX_LENGTH.name) : step === "district" ? DISTRICTS[Number(a)] : step === "budget" ? BUDGETS[Number(a)] : undefined;
    const value = a === "skip" && step !== "name" ? null : option;
    if (value === undefined) return void (await ctx.answerCallbackQuery({ text: "Bu tugma eskirgan" }));
    await ctx.answerCallbackQuery(value ? { text: value } : undefined);
    await ctx.editMessageReplyMarkup().catch(() => {});
    await this.next(ctx, this.filled(d, value));
  }

  private filled(d: Draft, value: string | null): Draft {
    return { ...d, [d.step]: value, step: STEPS[STEPS.indexOf(d.step) + 1] };
  }

  private async next(ctx: Context, draft: Draft) {
    const telegramId = BigInt(ctx.from!.id);
    await this.db.customerForm.upsert({ where: { telegramId }, update: { draft }, create: { telegramId, draft } });
    await this.ask(ctx, draft);
  }

  private async cancel(ctx: Context) {
    const had = await this.drop(ctx.from!.id);
    await ctx.reply(had ? "Bekor qilindi." : "Bekor qiladigan ish yo'q.", { reply_markup: { remove_keyboard: true } });
  }

  private async ask(ctx: Context, d: Draft) {
    const cancel = InlineKeyboard.text(CANCEL, "form:cancel");
    const skip = InlineKeyboard.text(SKIP, `form:${d.step}:skip`);
    const reply = (text: string, rows: ReturnType<typeof InlineKeyboard.text>[][]) => ctx.reply(text, { reply_markup: new InlineKeyboard(rows) });
    const grid = (options: string[], width: number) => {
      const rows = [];
      for (let i = 0; i < options.length; i += width) rows.push(options.slice(i, i + width).map((o, k) => InlineKeyboard.text(o, `form:${d.step}:${i + k}`)));
      return rows;
    };
    if (d.step === "name") {
      return void (await reply("1/5. Ismingiz? Yozing yoki tugmani bosing.", [[InlineKeyboard.text(ctx.from!.first_name.slice(0, MAX_LENGTH.name), "form:name:tg")], [cancel]]));
    }
    if (d.step === "phone") {
      const kb = new Keyboard().requestContact("📲 Raqamimni yuborish").row();
      // Username'i yo'q odam bilan faqat raqam orqali bog'lanish mumkin
      if (ctx.from!.username) kb.text(SKIP);
      return void (await ctx.reply("2/5. Telefon raqamingiz? Pastdagi tugmani bosing yoki yozing.", { reply_markup: kb.text(CANCEL).resized() }));
    }
    if (d.step === "district") return void (await reply("3/5. Qayerdansiz? Ro'yxatda bo'lmasa, yozing.", [...grid(DISTRICTS, 2), [skip]]));
    if (d.step === "wanted") return void (await reply("4/5. Qanday telefon qidiryapsiz? Masalan: iPhone 13, 128 GB, qora", [[skip]]));
    if (d.step === "budget") return void (await reply("5/5. Qancha pulga? Tanlang yoki yozing.", [...grid(BUDGETS, 2), [skip]]));
    await ctx.reply(["Tekshiring:", "", ...formLines(answersOf(d), null)].join("\n"), {
      parse_mode: "HTML",
      reply_markup: new InlineKeyboard().text("✅ Yuborish", "form:confirm").row().text("🔄 Qaytadan", "form:new").add(cancel),
    });
  }

  private async answer(ctx: Context, d: Draft) {
    const text = ctx.message!.text?.trim();
    if (text && (text === CANCEL || /^\/(bekor|cancel)$/.test(text))) return this.cancel(ctx);
    if (text?.startsWith("/")) return this.ask(ctx, d); // boshqa buyruq javob deb olinmasin
    if (d.step === "phone") {
      const skipped = text === SKIP && !!ctx.from!.username;
      const phone = skipped ? null : readPhone(ctx);
      if (!skipped && !phone) return void (await ctx.reply("Raqamni tushunmadim. Masalan: +998 90 123 45 67"));
      await ctx.reply(phone ? "✅ Raqam qabul qilindi." : "Xo'p, raqamsiz davom etamiz.", { reply_markup: { remove_keyboard: true } });
      return this.next(ctx, this.filled(d, phone));
    }
    if (d.step === "confirm") return void (await ctx.reply("Yuqoridagi tugmalardan birini bosing: «✅ Yuborish», «🔄 Qaytadan» yoki «❌ Bekor qilish»."));
    if (!text) return this.ask(ctx, d);
    const max = MAX_LENGTH[d.step];
    if (text.length > max) return void (await ctx.reply(`Qisqaroq yozing: ko'pi bilan ${max} belgi.`));
    return this.next(ctx, this.filled(d, text));
  }

  private async send(ctx: Context, d: Draft) {
    const telegramId = BigInt(ctx.from!.id);
    const form = await this.db.customerForm.update({
      where: { telegramId },
      data: { ...answersOf(d), username: ctx.from!.username ?? null, sentAt: new Date(), draft: Prisma.DbNull },
    });
    await ctx.answerCallbackQuery();
    await ctx.editMessageReplyMarkup().catch(() => {});
    await ctx.reply("✅ Rahmat, anketangiz qabul qilindi.");
    // Bir kun ichida qayta to'ldirilsa, adminlarga yangi xabar bormaydi, eskisi yangilanadi
    if (form.notifiedAt && Date.now() - form.notifiedAt.getTime() < DAY_MS) return this.editNotices(form, adminText(form), adminButtons(form));
    const notified: Notified[] = [];
    for (const adminId of this.adminIds) {
      try {
        const m = await this.api.sendMessage(adminId, adminText(form), { parse_mode: "HTML", reply_markup: adminButtons(form) });
        notified.push({ adminId, messageId: m.message_id });
      } catch (e) {
        console.error("Anketani adminga yuborib bo'lmadi:", e instanceof Error ? e.message : e); // «Anketalar»da baribir turadi
      }
    }
    if (notified.length) await this.db.customerForm.update({ where: { telegramId }, data: { notifiedMessages: notified, notifiedAt: new Date() } });
  }

  private async editNotices(form: CustomerForm, text: string, reply_markup?: InlineKeyboard) {
    for (const n of form.notifiedMessages as Notified[]) {
      await this.api.editMessageText(n.adminId, n.messageId, text, { parse_mode: "HTML", reply_markup }).catch((e) => {
        if (!/not modified/i.test(String(e))) console.error("Anketa xabarini yangilab bo'lmadi:", e instanceof Error ? e.message : e);
      });
    }
  }

  // Admin uchun ro'yxat: yangilari tepada
  async list(ctx: Context, page = 0, edit = false) {
    const where = { sentAt: { not: null } };
    const total = await this.db.customerForm.count({ where });
    const last = Math.max(0, Math.ceil(total / PAGE) - 1);
    page = Math.min(page, last);
    const forms = await this.db.customerForm.findMany({ where, orderBy: [{ sentAt: "desc" }, { telegramId: "asc" }], skip: page * PAGE, take: PAGE });
    const text = total
      ? [`📝 <b>Anketalar: ${total} ta</b>`, ...forms.map((f, i) => [`${page * PAGE + i + 1}. ${sentDate(f.sentAt!)}`, ...formLines(f, f.username)].join("\n"))].join("\n\n")
      : "📝 Hozircha anketa yo'q.";
    const nav = [];
    if (page > 0) nav.push(InlineKeyboard.text("⬅️ Yangiroq", `forms:${page - 1}`));
    if (page < last) nav.push(InlineKeyboard.text("Eskiroq ➡️", `forms:${page + 1}`));
    const extra = { parse_mode: "HTML" as const, reply_markup: new InlineKeyboard(nav.length ? [nav] : []) };
    if (edit) await ctx.editMessageText(text, extra).catch(() => {});
    else await ctx.reply(text, extra);
  }
}
