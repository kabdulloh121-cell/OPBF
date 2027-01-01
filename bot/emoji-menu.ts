// «Emojilar» bo'limi (faqat admin): botlardagi emojilar bittalab chiqadi, «Yangilash» bosilib premium emoji yuboriladi yoki ID'si yoziladi.
import { GrammyError, InlineKeyboard, type Api, type Context } from "grammy";
import { EMOJIS } from "./emoji-list";
import type { PremiumEmojis, Rights } from "./premium-emoji";
import { EXTERNAL_SHOPS } from "../src/lib/external-shops";

const GRID = 42; // bitta sahifada
const ROW = 6;
// Almashtirilmaydigan, oddiy ko'rinishi (bot/premium-emoji.ts faqat belgining o'zini almashtiradi)
const ordinary = (emoji: string) => [...emoji].map((c) => `&#${c.codePointAt(0)};`).join("");
const extra = (kb: InlineKeyboard) => ({ parse_mode: "HTML" as const, reply_markup: kb });

export class EmojiMenu {
  constructor(private emojis: PremiumEmojis, private api: Api) {}

  // Boshqa xabarni tahrirlab (edit) yoki yangi xabar qilib ko'rsatadi
  private async show(ctx: Context, text: string, kb: InlineKeyboard, edit: boolean) {
    if (edit) {
      try {
        return void (await ctx.editMessageText(text, extra(kb)));
      } catch (e) {
        if (e instanceof GrammyError && /not modified/i.test(e.description)) return;
      }
    }
    await ctx.reply(text, extra(kb));
  }

  async card(ctx: Context, index: number, edit = false) {
    const total = EMOJIS.length;
    const i = ((index % total) + total) % total;
    const { emoji, main, shop } = EMOJIS[i];
    const id = this.emojis.ids()[emoji];
    const lines = [
      `<b>Emojilar</b>: ${i + 1}/${total}`,
      "",
      id ? `Oddiysi: ${ordinary(emoji)}\nPremium: ${emoji}\nID: <code>${id}</code>` : `Hozir: ${ordinary(emoji)} (oddiy)`,
      "",
      main && `Asosiy botda: ${main}`,
      shop && `Do'kon botlarida: ${shop}`,
    ].filter((l, n, all) => l !== "" || all[n - 1] !== "");
    if (id && this.emojis.rights().private === false) lines.push("", NO_PREMIUM);
    const kb = new InlineKeyboard().text("🔄 Yangilash", `em:set:${i}`);
    if (id) kb.row().text("Oddiysiga qaytarish", `em:off:${i}`);
    kb.row().text("⬅️", `em:at:${(i - 1 + total) % total}`).text("Hammasi", `em:all:${Math.floor(i / GRID)}`).text("➡️", `em:at:${(i + 1) % total}`);
    await this.show(ctx, lines.join("\n"), kb, edit);
  }

  async grid(ctx: Context, page: number, edit = false) {
    const pages = Math.ceil(EMOJIS.length / GRID);
    const p = Math.min(Math.max(page, 0), pages - 1);
    const ids = this.emojis.ids();
    const kb = new InlineKeyboard();
    EMOJIS.slice(p * GRID, (p + 1) * GRID).forEach(({ emoji }, n) => {
      if (n && n % ROW === 0) kb.row();
      kb.text(ids[emoji] ? `${emoji}⭐` : emoji, `em:at:${p * GRID + n}`);
    });
    kb.row();
    for (let n = 0; n < pages; n++) kb.text(n === p ? `· ${n + 1} ·` : `${n + 1}`, `em:all:${n}`);
    const done = EMOJIS.filter(({ emoji }) => ids[emoji]).length;
    await this.show(ctx, [`<b>Emojilar</b>: ${EMOJIS.length} ta, ${done} tasi premium (⭐)`, "", ...this.status(done)].join("\n").trim(), kb, edit);
  }

  // Qaysi botda premium emoji haqiqatan chiqyapti
  private status(done: number) {
    if (!done) return ["O'zgartirmoqchi bo'lgan emojini bosing."];
    const word = (r: Rights) => (r.private === undefined ? "hali sinalmagan" : r.private ? "ishlayapti" : "chiqmayapti, egasida Premium yo'q");
    const groups = new Map<string, string[]>();
    for (const [id, name] of Object.entries(EXTERNAL_SHOPS)) {
      const w = word(this.emojis.rights(id));
      groups.set(w, [...(groups.get(w) ?? []), name]);
    }
    const channel = this.emojis.rights().channel;
    return [
      `Asosiy bot: ${word(this.emojis.rights())}`,
      ...(channel === false ? ["Asosiy bot kanali: chiqmayapti, botga Fragment username kerak"] : channel ? ["Asosiy bot kanali: ishlayapti"] : []),
      "",
      "<b>Do'kon botlari</b>",
      ...[...groups].map(([w, names]) => `${w}: ${names.length === Object.keys(EXTERNAL_SHOPS).length ? "hammasi" : names.join(", ")}`),
    ];
  }

  ask(i: number) {
    const emoji = EMOJIS[i]?.emoji;
    return emoji ? `${ordinary(emoji)} o'rniga premium emojini yuboring yoki uning ID raqamini yozing.\nMasalan: <code>5368324170671202286</code>` : null;
  }

  // true: qabul qilindi va keyingi emoji ko'rsatildi; false: javob hali kutilyapti
  async take(ctx: Context, i: number) {
    const row = EMOJIS[i];
    const text = ctx.message?.text?.trim() ?? "";
    const sent = new Set(ctx.message?.entities?.flatMap((e) => (e.type === "custom_emoji" ? [e.custom_emoji_id] : [])));
    if (sent.size > 1) return this.no(ctx, "Bitta premium emoji yuboring.");
    const id = [...sent][0] ?? /^\d{5,20}$/.exec(text)?.[0];
    if (!id) return this.no(ctx, "Bu premium emoji emas. Premium emojining o'zini yuboring yoki faqat ID raqamini yozing.");
    try {
      const [sticker] = await this.api.getCustomEmojiStickers([id]);
      if (sticker?.custom_emoji_id !== id) return this.no(ctx, "Bunday ID'li premium emoji topilmadi. Raqamni tekshirib, qayta yuboring.");
    } catch (e) {
      if (e instanceof GrammyError && e.error_code === 400) return this.no(ctx, "Bunday ID'li premium emoji topilmadi. Raqamni tekshirib, qayta yuboring.");
      return this.no(ctx, "Telegram javob bermadi. Birozdan keyin qayta yuboring.");
    }
    await this.emojis.set(row.emoji, id);
    // Shu xabarning o'zi sinov: premium emoji o'tmasa, buni Telegram javobidan bilamiz
    await ctx.reply(`Saqlandi: ${row.emoji}\nDo'kon botlarida 1–2 daqiqada almashadi.`);
    if (this.emojis.rights().private === false) await ctx.reply(NO_PREMIUM);
    await this.card(ctx, i + 1);
    return true;
  }

  private async no(ctx: Context, text: string) {
    await ctx.reply(text);
    return false;
  }

  async off(ctx: Context, i: number) {
    const row = EMOJIS[i];
    if (row) await this.emojis.set(row.emoji, null);
    await this.card(ctx, i, true);
  }
}

const NO_PREMIUM =
  "Diqqat: bu botda premium emoji chiqmayapti, odamlar oddiysini ko'ryapti. Botni @BotFather'da ochgan akkauntda Telegram Premium bo'lishi kerak. Premium yoqilgach, o'zi chiqa boshlaydi.";
