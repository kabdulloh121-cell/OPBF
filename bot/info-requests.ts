// «Ma'lumotnoma»: admin har mijozga yangi havola beradi. Havolani ochgan mijozdan bot avval naqd yoki muddatli to'lovni,
// keyin shunga mos savollarni so'raydi. Muddatli to'lovda birinchi savol MIB qarzi: bor bo'lsa, faqat naqd. Javoblar adminlarga boradi. Holat bazada: bot qayta yonsa ham davom etadi.
import { randomBytes } from "node:crypto";
import { InlineKeyboard, Keyboard, type Api, type Context } from "grammy";
import type { InfoRequest, PrismaClient } from "../src/generated/prisma/client";
import { escapeHtml } from "../src/lib/channel-post";
import { getInstallmentTerms } from "../src/lib/installments";
import { BUDGETS, DISTRICTS } from "./customer-forms";
import { readPhone } from "./read-phone";
import { seal, unseal } from "./secret-box";

const DAY_MS = 24 * 60 * 60 * 1000;
const KEEP_DAYS = 30; // javobsiz havola shuncha kundan keyin o'chadi
const PAGE = 8;
const CANCEL = "❌ Bekor qilish";
const DEFAULT_MONTHS = [3, 6, 12]; // Admin → Sozlamalar'da bo'lib to'lash shartlari kiritilmagan bo'lsa

const PAYMENTS = { cash: "💵 Naqd", installment: "💳 Muddatli to'lov" };
type Payment = keyof typeof PAYMENTS;
type Key = "mib" | "name" | "fullName" | "phone" | "district" | "wanted" | "budget" | "down" | "months" | "passport" | "birth" | "card" | "cardPhone";
type Answers = Partial<Record<Key, string>>;

const SAFE = "🔒 Muddatli to'lovni rasmiylashtirish uchun kerak, faqat do'kon admini ko'radi.";

// Savollar: so'zini, tartibini yoki o'zini o'zgartirish uchun shu ikki ro'yxat yetarli
const QUESTIONS: Record<Key, { ask: string; label: string; max: number }> = {
  mib: { ask: "MIBda (Majburiy ijro byurosida) qarzdorligingiz bormi?", label: "⚖️ MIBda qarzi:", max: 10 },
  fullName: { ask: "Ism va familiyangizni yozing. Masalan: Aziz Karimov", label: "👤", max: 80 },
  name: { ask: "Ismingiz?", label: "👤", max: 60 },
  phone: { ask: "Telefon raqamingiz? Pastdagi tugmani bosing yoki yozing.", label: "☎", max: 20 },
  district: { ask: "Qayerdansiz? Ro'yxatda bo'lmasa, yozing.", label: "📍", max: 60 },
  wanted: { ask: "Qanday telefon kerak? Masalan: iPhone 13, 128 GB, qora", label: "📱", max: 300 },
  budget: { ask: "Qancha pulga? Tanlang yoki yozing.", label: "💰", max: 60 },
  down: { ask: "Boshida qancha to'lay olasiz? Masalan: 2 mln", label: "💰 Boshida:", max: 60 },
  months: { ask: "Necha oyga bo'lib to'laysiz? Tanlang yoki yozing.", label: "📅 Muddat:", max: 60 },
  passport: { ask: `Pasport yoki ID karta seriyasi va raqami? Masalan: AB 1234567\n\n${SAFE} Rasm yubormang.`, label: "🪪 Pasport:", max: 20 },
  birth: { ask: "Tug'ilgan kun, oy, yilingiz? Masalan: 25.03.1995", label: "🎂 Tug'ilgan sana:", max: 20 },
  card: {
    ask: `Karta raqamingiz? 16 ta raqamni yozing.\n\n${SAFE}\n⚠️ Kartaning amal qilish muddati, CVV kodi yoki SMS kodni so'ramaymiz. Ularni hech kimga aytmang!`,
    label: "💳 Karta:",
    max: 40,
  },
  cardPhone: { ask: "Shu kartaga ulangan telefon raqami? Tugmani bosing yoki yozing.", label: "📲 Kartaga ulangan raqam:", max: 20 },
};
// Bazada shifrlanadi, adminga boshida yashirilgan ko'rinishda chiqadi, mijozning o'z xabari chatdan o'chiriladi
const SECRET: ReadonlySet<Key> = new Set<Key>(["passport", "birth", "card", "cardPhone"]);
const STEPS: Record<Payment, Key[]> = {
  cash: ["name", "phone", "district", "wanted", "budget"],
  installment: ["mib", "fullName", "phone", "district", "wanted", "down", "months", "passport", "birth", "card", "cardPhone"],
};

const answersOf = (r: InfoRequest) => r.answers as Answers;
const stepsOf = (r: InfoRequest) => STEPS[r.payment as Payment] ?? [];
// "ab 1234567" -> "AB1234567". Tushunarsiz bo'lsa, null
export function readPassport(text: string) {
  const value = text.replace(/[\s№-]/g, "").toUpperCase();
  return /^[A-Z]{2}\d{7}$/.test(value) ? value : null;
}

// "5/3/95" emas, to'liq yil: "5.3.1995" -> "05.03.1995". Bunday sana bo'lmasa, null
export function readBirth(text: string) {
  const [, d, m, y] = /^(\d{1,2})[\s./-]+(\d{1,2})[\s./-]+(\d{4})$/.exec(text)?.map(Number) ?? [];
  const date = new Date(Date.UTC(y, m - 1, d));
  if (!y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d || y < 1920 || date.getTime() > Date.now()) return null;
  return `${String(d).padStart(2, "0")}.${String(m).padStart(2, "0")}.${y}`;
}

// "8600123412341234" -> "8600 1234 1234 1234". 16 ta raqamdan boshqa narsa bo'lsa, null
export function readCard(text: string) {
  const digits = text.replace(/[\s-]/g, "");
  return /^\d{16}$/.test(digits) ? digits.replace(/(\d{4})(?=\d)/g, "$1 ") : null;
}

const RETRY: Partial<Record<Key, string>> = {
  passport: "Tushunmadim. Ikki harf va yetti raqam yozing, masalan: AB 1234567",
  birth: "Tushunmadim. Kun, oy va yilni yozing, masalan: 25.03.1995",
  card: "Tushunmadim. Faqat kartadagi 16 ta raqamni yozing, boshqa narsa kerak emas.",
  phone: "Raqamni tushunmadim. Masalan: +998 90 123 45 67",
  cardPhone: "Raqamni tushunmadim. Masalan: +998 90 123 45 67",
};

// Oxirgi belgilaridan boshqasi yashiriladi
const masked = (key: Key, value: string) => (key === "birth" ? "••.••.••••" : `•••• ${value.slice(key === "passport" ? -3 : -4)}`);

type Notified = { chatId: number; messageId: number };

const nextKey = (r: InfoRequest) => stepsOf(r).find((k) => answersOf(r)[k] === undefined);
const sentDate = (d: Date) => new Intl.DateTimeFormat("ru-RU", { timeZone: "Asia/Tashkent", day: "2-digit", month: "2-digit", year: "numeric" }).format(d);

function resultText(r: InfoRequest, full: boolean) {
  const a = answersOf(r);
  const keys: Key[] = r.payment === "cash" && a.mib ? [...STEPS.cash, "mib"] : stepsOf(r);
  const lines = keys.map((k) => {
    const plain = SECRET.has(k) ? unseal(a[k] ?? "", `${r.id}:${k}`) : (a[k] ?? "");
    const value = plain === null ? "o'qib bo'lmadi" : escapeHtml(SECRET.has(k) && !full ? masked(k, plain) : plain);
    if (k !== "name" && k !== "fullName") return `${QUESTIONS[k].label} ${value}`;
    return `👤 <a href="tg://user?id=${r.telegramId}">${value}</a>${r.username ? `, @${escapeHtml(r.username)}` : ""}`;
  });
  return [`❓ <b>Ma'lumotnoma: ${r.payment === "cash" ? "naqd" : "muddatli to'lov"}</b>`, "", ...lines].join("\n");
}
function adminButtons(r: InfoRequest, full: boolean) {
  const kb = new InlineKeyboard();
  if (r.payment === "installment") kb.text(full ? "🙈 Yashirish" : "👁 Pasport va kartani ko'rish", `iq:${full ? "hide" : "full"}:${r.id}`).row();
  if (r.username) kb.url("✉️ Yozish", `https://t.me/${r.username}`);
  return kb.text("🗑 O'chirish", `iq:del:${r.id}`);
}

export class InfoRequests {
  constructor(
    private db: Pick<PrismaClient, "infoRequest" | "setting">,
    private api: Api,
    private adminIds: ReadonlySet<number>,
  ) {}

  async cleanup() {
    await this.db.infoRequest.deleteMany({ where: { status: { not: "done" }, createdAt: { lt: new Date(Date.now() - KEEP_DAYS * DAY_MS) } } });
  }

  // ---------- Admin ----------

  async menu(ctx: Context) {
    await ctx.reply("❓ <b>Ma'lumotnoma</b>\n\n🔗 Havola: mijozga yuborasiz, bot undan o'zi so'raydi.\n👥 Mijozlar: javob berganlar ro'yxati.", {
      parse_mode: "HTML",
      reply_markup: new InlineKeyboard().text("🔗 Havola", "iq:link").text("👥 Mijozlar", "iq:list"),
    });
  }

  // Har bosilganda yangi havola
  async link(ctx: Context, botUsername: string) {
    const id = randomBytes(12).toString("base64url");
    await this.db.infoRequest.create({ data: { id, createdBy: BigInt(ctx.from!.id) } });
    const link = `https://t.me/${botUsername}?start=q_${id}`;
    const share = `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent("Bir necha qisqa savolga javob bering:")}`;
    await ctx.reply(`✅ Yangi havola tayyor:\n${link}\n\nU bitta mijoz uchun, ${KEEP_DAYS} kun ishlaydi. Boshqa mijozga yangisini oling.`, {
      link_preview_options: { is_disabled: true },
      reply_markup: new InlineKeyboard().url("📤 Mijozga yuborish", share).row().text("🔗 Yana havola", "iq:link"),
    });
  }

  // Javob berganlar: yangilari tepada, bosilsa javoblari ochiladi
  async list(ctx: Context, page = 0, edit = false) {
    const where = { status: "done" };
    const total = await this.db.infoRequest.count({ where });
    const last = Math.max(0, Math.ceil(total / PAGE) - 1);
    page = Math.min(page, last);
    const rows = await this.db.infoRequest.findMany({ where, orderBy: [{ answeredAt: "desc" }, { id: "asc" }], skip: page * PAGE, take: PAGE });
    const kb = new InlineKeyboard();
    for (const r of rows) kb.text(`${answersOf(r).fullName ?? answersOf(r).name} · ${r.payment === "cash" ? "Naqd" : "Muddatli"} · ${sentDate(r.answeredAt!)}`, `iq:view:${r.id}`).row();
    if (page > 0) kb.text("⬅️ Yangiroq", `iq:list:${page - 1}`);
    if (page < last) kb.text("Eskiroq ➡️", `iq:list:${page + 1}`);
    const text = total ? `👥 Mijozlar: ${total} ta. Javoblarini ko'rish uchun bosing.` : "👥 Hozircha hech kim javob bermagan.";
    if (edit) await ctx.editMessageText(text, { reply_markup: kb }).catch(() => {});
    else await ctx.reply(text, { reply_markup: kb });
  }

  // Adminga yuborilgan har bir nusxa eslab qolinadi: mijoz o'chirilsa, chatdagi javoblari (pasporti ham) yo'qoladi
  private async show(adminId: number, r: InfoRequest): Promise<Notified> {
    const m = await this.api.sendMessage(adminId, resultText(r, false), { parse_mode: "HTML", reply_markup: adminButtons(r, false) });
    return { chatId: adminId, messageId: m.message_id };
  }

  private async remember(id: string, sent: Notified[]) {
    const r = await this.db.infoRequest.findUnique({ where: { id } });
    if (r) await this.db.infoRequest.update({ where: { id }, data: { messages: [...(r.messages as Notified[]), ...sent] } });
  }

  async view(ctx: Context, id: string) {
    const r = await this.db.infoRequest.findUnique({ where: { id } });
    if (r?.status !== "done") return void (await ctx.reply("Bu mijoz o'chirilgan."));
    await this.remember(id, [await this.show(ctx.from!.id, r)]);
  }

  // Xabarning o'zida ochadi va yashiradi: to'liq raqamlar chatda ortiqcha nusxa bo'lib qolmaydi
  async reveal(ctx: Context, id: string, full: boolean) {
    const r = await this.db.infoRequest.findUnique({ where: { id } });
    if (r?.status !== "done") return void (await ctx.reply("Bu mijoz o'chirilgan."));
    await ctx.editMessageText(resultText(r, full), { parse_mode: "HTML", reply_markup: adminButtons(r, full) }).catch(() => {});
  }

  // "del": so'raydi, "keep": qaytaradi, "delok": o'chiradi
  async remove(ctx: Context, action: string, id: string) {
    const r = await this.db.infoRequest.findUnique({ where: { id } });
    if (!r) return void (await ctx.editMessageText("🗑 Mijoz ma'lumoti o'chirilgan.").catch(() => {}));
    if (action !== "delok") {
      const ask = new InlineKeyboard().text("🗑 Ha, butunlay o'chirish", `iq:delok:${id}`).text("Yo'q", `iq:keep:${id}`);
      return void (await ctx.editMessageReplyMarkup({ reply_markup: action === "del" ? ask : adminButtons(r, false) }).catch(() => {}));
    }
    await this.db.infoRequest.deleteMany({ where: { id } });
    const { fullName, name } = answersOf(r);
    let left = 0;
    for (const m of r.messages as Notified[]) {
      await this.api.editMessageText(m.chatId, m.messageId, "🗑 Mijoz ma'lumoti o'chirildi.").catch(() => left++);
    }
    const note = left ? ` ⚠️ Chatdagi ${left} ta xabarni tozalab bo'lmadi, uni qo'lda o'chiring.` : "";
    await ctx.reply(`🗑 ${fullName ?? name}: ma'lumoti bazadan o'chirildi.${note}`);
  }

  // ---------- Mijoz ----------

  // Boshqa ish boshlansa, savollar to'xtaydi; yozilgan javoblar qoladi va havola bilan davom etadi
  async pause(uid: number) {
    const { count } = await this.db.infoRequest.updateMany({ where: { telegramId: BigInt(uid), status: "open" }, data: { status: "paused" } });
    return count > 0;
  }

  // Havola shu odamga ochiqmi: hali hech kim ishlatmagan yoki aynan shu odam ishlatgan. Yopiq bo'lsa, sababi qaytadi
  private async available(ctx: Context, id: string) {
    const r = await this.db.infoRequest.findUnique({ where: { id } });
    if (!r) return "Bu havola eskirgan. Do'kondan yangisini so'rang.";
    if (r.telegramId !== null && r.telegramId !== BigInt(ctx.from!.id)) return "Bu havolani boshqa odam ishlatgan. Do'kondan yangisini so'rang.";
    if (r.status === "done") return "✅ Siz bu savollarga javob bergansiz. Rahmat!";
    return r;
  }

  // Mijoz havolani ochdi
  async open(ctx: Context, id: string, staff: boolean) {
    if (staff) return void (await ctx.reply("Bu havola mijoz uchun. Uni mijozga yuboring: savollar unda ochiladi."));
    const r = await this.available(ctx, id);
    if (typeof r === "string") return void (await ctx.reply(r));
    if (answersOf(r).mib === "Bor") return this.onlyCash(ctx, id);
    await ctx.reply("Salom! Telefonni qanday olmoqchisiz?\n\nJavobingizni faqat do'kon admini ko'radi.", {
      reply_markup: new InlineKeyboard().text(PAYMENTS.cash, `info:cash:${id}`).text(PAYMENTS.installment, `info:installment:${id}`),
    });
  }

  // MIBda qarzi bor odamga muddatli to'lov yo'q
  private async onlyCash(ctx: Context, id: string) {
    await ctx.reply("MIBda qarzdorlik bo'lsa, muddatli to'lovga bera olmaymiz. Telefonni naqd olishingiz mumkin.", {
      reply_markup: new InlineKeyboard().text("💵 Naqd olaman", `info:cash:${id}`),
    });
  }

  // Xabar yoki tugma ma'lumotnomaga tegishli bo'lsa, javob beradi va true qaytaradi
  async handle(ctx: Context): Promise<boolean> {
    const data = ctx.callbackQuery?.data;
    if (data !== undefined) {
      const m = /^info:(cash|installment|stop|a):([\w-]+)(?::(\w+):(.+))?$/.exec(data);
      if (!m) return false;
      await this.button(ctx, m[1], m[2], m[3], m[4]);
      return true;
    }
    if (!ctx.message) return false;
    const r = await this.db.infoRequest.findFirst({ where: { telegramId: BigInt(ctx.from!.id), status: "open" } });
    if (!r) return false;
    await this.answer(ctx, r);
    return true;
  }

  private async button(ctx: Context, action: string, id: string, key?: string, value?: string) {
    const r = await this.available(ctx, id);
    if (typeof r === "string") return void (await ctx.answerCallbackQuery({ text: r, show_alert: true }));
    if (action === "cash" || action === "installment") {
      if (action === "cash" || answersOf(r).mib !== "Bor") return this.begin(ctx, id, action);
      await ctx.answerCallbackQuery();
      return this.onlyCash(ctx, id);
    }
    const step = nextKey(r);
    // Tugma o'z savoliniki: eski savolning tugmasi hozirgisiga javob bo'lib qolmaydi
    if (r.status !== "open" || (action === "a" && step !== key)) return void (await ctx.answerCallbackQuery({ text: "Bu tugma eskirgan" }));
    if (action === "stop") {
      await ctx.answerCallbackQuery();
      await ctx.editMessageReplyMarkup().catch(() => {});
      return this.stop(ctx);
    }
    const text = step === "name" ? ctx.from!.first_name.slice(0, QUESTIONS.name.max) : (await this.options(step!, r)).find((o) => o === value);
    if (!text) return void (await ctx.answerCallbackQuery({ text: "Bu tugma eskirgan" }));
    await ctx.answerCallbackQuery({ text });
    await ctx.editMessageReplyMarkup().catch(() => {});
    return this.save(ctx, r, step!, step === "cardPhone" ? text.replace(/^\D*/, "+") : text);
  }

  private async begin(ctx: Context, id: string, payment: Payment) {
    const uid = BigInt(ctx.from!.id);
    await this.pause(ctx.from!.id);
    // Ikki odam bir vaqtda bossa ham, havola faqat birinchisiniki bo'ladi
    const { count } = await this.db.infoRequest.updateMany({
      where: { id, status: { not: "done" }, OR: [{ telegramId: null }, { telegramId: uid }] },
      data: { telegramId: uid, payment, status: "open" },
    });
    if (!count) return void (await ctx.answerCallbackQuery({ text: "Bu havolani boshqa odam ishlatgan.", show_alert: true }));
    await ctx.answerCallbackQuery({ text: PAYMENTS[payment] });
    await ctx.editMessageReplyMarkup().catch(() => {});
    // Oldin to'xtatgan bo'lsa, yozgan javoblari qayta so'ralmaydi
    await this.proceed(ctx, await this.db.infoRequest.findUniqueOrThrow({ where: { id } }));
  }

  private async stop(ctx: Context) {
    const had = await this.pause(ctx.from!.id);
    await ctx.reply(had ? "To'xtatildi. Havolani yana bossangiz, shu joyidan davom etadi." : "Bekor qiladigan ish yo'q.", { reply_markup: { remove_keyboard: true } });
  }

  private async options(key: Key, r: InfoRequest): Promise<string[]> {
    if (key === "district") return DISTRICTS;
    if (key === "budget") return BUDGETS;
    if (key === "down") return ["To'lovsiz"];
    if (key === "mib") return ["Yo'q", "Bor"];
    if (key === "cardPhone") return [`☎ ${answersOf(r).phone}`]; // ko'pincha o'sha raqam: bir bosishda
    if (key !== "months") return [];
    const terms = await getInstallmentTerms(this.db);
    return (terms.length ? terms.map((t) => t.months) : DEFAULT_MONTHS).map((m) => `${m} oy`);
  }

  private async ask(ctx: Context, r: InfoRequest, key: Key) {
    const steps = stepsOf(r);
    const text = `${steps.indexOf(key) + 1}/${steps.length}. ${QUESTIONS[key].ask}`;
    if (key === "phone") {
      return void (await ctx.reply(text, { reply_markup: new Keyboard().requestContact("📲 Raqamimni yuborish").row().text(CANCEL).resized() }));
    }
    const kb = new InlineKeyboard();
    if (key === "name") kb.text(ctx.from!.first_name.slice(0, QUESTIONS.name.max), `info:a:${r.id}:name:tg`);
    const options = await this.options(key, r);
    options.forEach((o, i) => (i % 2 ? kb : kb.row()).text(o, `info:a:${r.id}:${key}:${o}`));
    await ctx.reply(text, { reply_markup: kb.row().text(CANCEL, `info:stop:${r.id}`) });
  }

  private async answer(ctx: Context, r: InfoRequest) {
    const text = ctx.message!.text?.trim();
    const key = nextKey(r);
    if (text && (text === CANCEL || /^\/(bekor|cancel)$/.test(text))) return this.stop(ctx);
    if (!key) return this.proceed(ctx, r);
    if (text?.startsWith("/")) return this.ask(ctx, r, key); // boshqa buyruq javob deb olinmasin
    const read = { passport: readPassport, birth: readBirth, card: readCard }[key as string];
    const value = key === "phone" || key === "cardPhone" ? readPhone(ctx) : read && text ? read(text) : undefined;
    // Pasport va karta chatda ham qolmasin; noto'g'ri yozilgani ham
    const erased = SECRET.has(key) && (await ctx.deleteMessage().then(() => true, () => false));
    if (value === null) return void (await ctx.reply(RETRY[key]!));
    if (value !== undefined) {
      const note = erased ? "✅ Qabul qilindi. Xavfsizlik uchun xabaringizni chatdan o'chirdim." : SECRET.has(key) ? "✅ Qabul qilindi. Shu xabaringizni chatdan o'chirib qo'ying." : "✅ Raqam qabul qilindi.";
      await ctx.reply(note, { reply_markup: { remove_keyboard: true } });
      return this.save(ctx, r, key, value);
    }
    if (!text) return this.ask(ctx, r, key);
    if (key === "mib") return this.ask(ctx, r, key); // faqat tugma bilan
    const { max } = QUESTIONS[key];
    if (text.length > max) return void (await ctx.reply(`Qisqaroq yozing: ko'pi bilan ${max} belgi.`));
    return this.save(ctx, r, key, text);
  }

  private async save(ctx: Context, r: InfoRequest, key: Key, value: string) {
    const answers = { ...answersOf(r), [key]: SECRET.has(key) ? seal(value, `${r.id}:${key}`) : value };
    const debt = key === "mib" && value === "Bor";
    const saved = await this.db.infoRequest.update({ where: { id: r.id }, data: { answers, ...(debt && { status: "paused" }) } });
    return debt ? this.onlyCash(ctx, r.id) : this.proceed(ctx, saved);
  }

  // Keyingi savol yoki, hammasiga javob bo'lsa, yakun
  private async proceed(ctx: Context, r: InfoRequest) {
    const key = nextKey(r);
    if (key) return this.ask(ctx, r, key);
    const done = await this.db.infoRequest.update({ where: { id: r.id }, data: { status: "done", answeredAt: new Date(), username: ctx.from!.username ?? null } });
    await ctx.reply("✅ Rahmat! Admin sizga yozadi.");
    const sent: Notified[] = [];
    for (const adminId of this.adminIds) {
      try {
        sent.push(await this.show(adminId, done));
      } catch (e) {
        console.error("Ma'lumotnomani adminga yuborib bo'lmadi:", e instanceof Error ? e.message : e); // «Mijozlar»da baribir turadi
      }
    }
    await this.remember(done.id, sent);
  }
}
