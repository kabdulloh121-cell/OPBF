// Premium emoji: admin «Emojilar» bo'limida ID bergan emojilar bot yuboradigan xabar va tugmalarda premium ko'rinishda chiqadi.
// Xabar matnlari o'zgartirilmaydi: almashtirish Telegram'ga yuborish paytida, bitta joyda (transformer) bo'ladi.
//
// Telegram sharti: bot egasida Premium bo'lsa, faqat shaxsiy chat va guruhlarda; kanalda ham chiqishi uchun botga Fragment'dan
// qo'shimcha username kerak. Huquq bo'lmasa, Telegram premium emojini tashlab, oddiysini qoldiradi. Buni javobdan bilamiz:
// tugmadagi emoji faqat shu turdagi chatda premium emoji o'tgani ko'ringandan keyin almashtiriladi.
// Telegram premium emojili xabarni qabul qilmasa, xabar oddiy emoji bilan qayta yuboriladi.
//
// Do'kon botlarida xuddi shu ish: dokon-botlar, src/premium-emoji.js. Ular ro'yxatni asosiy botdan oladi (bot/shop-server.ts).
import type { Transformer } from "grammy";
import type { PrismaClient } from "../src/generated/prisma/client";

const IDS_KEY = "premiumEmojis"; // {"✅": "5368324170671202286"}
const RIGHTS_KEY = "premiumEmojiRights"; // {"main": {...}, "3": {...}}: kalit do'kon raqami
const MAX_ENTITIES = 100; // Telegram bitta xabarda shunchasini hisobga oladi

export type EmojiIds = Record<string, string>;
export type Rights = { private?: boolean; channel?: boolean }; // yo'q: hali sinalmagan
type Entity = { type: string; offset: number; length: number; custom_emoji_id?: string };
type Json = Record<string, unknown>;

export const plainEmoji = (s: string) => s.replace(/\uFE0F/g, "");

// Ro'yxatdagi emojilarnigina topadi; murakkab emojining (👨‍👩‍👧, 👍🏽) bo'lagiga tegmaydi
function finder(ids: EmojiIds) {
  const any = Object.keys(ids).join("|"); // kalitlar faqat emoji: maxsus belgi yo'q
  return new RegExp(`(?<!\\u200D)(?:${any})\\uFE0F?(?![\\u200D\\u{1F3FB}-\\u{1F3FF}])`, "gu");
}

function decorateHtml(html: string, ids: EmojiIds, find: RegExp) {
  let room = MAX_ENTITIES - (html.match(/<[a-z]/gi)?.length ?? 0);
  let skip = 0; // <code>, <pre> va <tg-emoji> ichida premium emoji bo'lmaydi
  return html
    .split(/(<[^>]*>)/)
    .map((part) => {
      const tag = /^<(\/?)(code|pre|tg-emoji)\b/i.exec(part);
      if (tag) skip += tag[1] ? -1 : 1;
      if (skip > 0 || part.startsWith("<")) return part;
      return part.replace(find, (e) => (room-- > 0 ? `<tg-emoji emoji-id="${ids[plainEmoji(e)]}">${e}</tg-emoji>` : e));
    })
    .join("");
}

function plainEntities(text: string, old: Entity[], ids: EmojiIds, find: RegExp) {
  const busy = old.filter((e) => /^(code|pre|custom_emoji)$/.test(e.type));
  const found = [...text.matchAll(find)]
    .map((m) => ({ type: "custom_emoji", offset: m.index, length: m[0].length, custom_emoji_id: ids[plainEmoji(m[0])] }))
    .filter((n) => !busy.some((e) => n.offset < e.offset + e.length && e.offset < n.offset + n.length));
  return found.slice(0, Math.max(0, MAX_ENTITIES - old.length));
}

// text yoki caption; o'zgarmasa, o'sha obyektning o'zi qaytadi
function decorateText<T extends Json>(p: T, ids: EmojiIds, find: RegExp): T {
  for (const [field, list] of [["text", "entities"], ["caption", "caption_entities"]]) {
    const text = p[field];
    if (typeof text !== "string") continue;
    if (p.parse_mode === "HTML") {
      const html = decorateHtml(text, ids, find);
      return html === text ? p : { ...p, [field]: html };
    }
    if (p.parse_mode) return p;
    const old = (p[list] as Entity[] | undefined) ?? [];
    const added = plainEntities(text, old, ids, find);
    return added.length ? { ...p, [list]: [...old, ...added] } : p;
  }
  return p;
}

type Button = Json & { text: string; icon_custom_emoji_id?: string };
type Markup = Json & { inline_keyboard?: Button[][]; keyboard?: (Button | string)[][] };

// "✅ Tasdiqlash" -> belgisi premium, yozuvi "Tasdiqlash"
export function splitLabel(text: string, find: RegExp) {
  find.lastIndex = 0;
  const m = find.exec(text);
  const rest = m?.index === 0 ? text.slice(m[0].length).trim() : "";
  return m && rest ? { emoji: plainEmoji(m[0]), rest } : null;
}

function decorateMarkup(markup: Markup | undefined, ids: EmojiIds, find: RegExp, labels: Labels) {
  let changed = false;
  const change = <B extends Button | string>(panel: boolean) => (b: B): B | Button => {
    const button: Button = typeof b === "string" ? { text: b } : b;
    const cut = button.icon_custom_emoji_id ? null : splitLabel(button.text, find);
    // Pastki panel tugmasi bosilganda uning yozuvi xabar bo'lib keladi: faqat bot tanib oladigan yozuvlar qisqaradi
    const answers = panel && !button.request_contact && !button.request_chat;
    if (!cut || (answers && labels.full(cut.rest) !== button.text)) return b;
    changed = true;
    return { ...button, text: cut.rest, icon_custom_emoji_id: ids[cut.emoji] };
  };
  const next: Markup = { ...markup };
  if (markup?.inline_keyboard) next.inline_keyboard = markup.inline_keyboard.map((row) => row.map(change<Button>(false)));
  if (markup?.keyboard) next.keyboard = markup.keyboard.map((row) => row.map(change<Button | string>(true)));
  return changed ? next : null;
}

// Pastki paneldagi premium tugma bosilsa, emojisiz yozuv keladi ("Hisobot"): uni asl yozuvga qaytaradi ("📊 Hisobot")
export class Labels {
  private short = new Map<string, string>();
  constructor(labels: Iterable<string>) {
    for (const l of labels) this.short.set(l.replace(/^\p{Extended_Pictographic}\uFE0F?\s*/u, ""), l);
  }
  full(text: string) {
    return this.short.get(text);
  }
}

const kindOf = (chat: unknown): keyof Rights => (typeof chat === "number" && chat > 0 ? "private" : "channel");

type Sent = { entities?: Entity[]; caption_entities?: Entity[]; reply_markup?: Markup };
const hasPremium = (m: Sent) => [...(m.entities ?? []), ...(m.caption_entities ?? [])].some((e) => e.type === "custom_emoji");
const hasIcon = (m?: Markup) => !!m?.inline_keyboard?.some((row) => row.some((b) => b.icon_custom_emoji_id));

type Hooks = { ids(): EmojiIds; rights(): Rights; learn(kind: keyof Rights, works: boolean): void; labels: Labels };

export function premiumEmojiTransformer({ ids, rights, learn, labels }: Hooks): Transformer {
  return async (prev, method, payload, signal) => {
    const map = ids();
    if (!/^(send|edit)(Message|Photo|Video|MediaGroup)/.test(method) || !Object.keys(map).length) return prev(method, payload, signal);

    const find = finder(map);
    const kind = kindOf((payload as Json).chat_id);
    const original = payload as Json;
    let next = decorateText(original, map, find);
    if (Array.isArray(next.media)) {
      const media = (next.media as Json[]).map((m) => decorateText(m, map, find));
      if (media.some((m, i) => m !== (original.media as Json[])[i])) next = { ...next, media };
    }
    const textChanged = next !== original;
    const markup = rights()[kind] ? decorateMarkup(original.reply_markup as Markup | undefined, map, find, labels) : null;
    if (markup) next = { ...next, reply_markup: markup };
    if (next === original) return prev(method, payload, signal);

    const res = await prev(method, next as typeof payload, signal);
    if (!res.ok) {
      if (res.error_code !== 400 || /not modified/i.test(res.description)) return res;
      const plain = await prev(method, payload, signal);
      if (plain.ok) {
        console.warn(`Premium emoji o'tmadi, oddiysi bilan yuborildi (${method}): ${res.description}`);
        if (markup) learn(kind, false);
      }
      return plain;
    }
    const sent = (Array.isArray(res.result) ? res.result : [res.result]) as Sent[];
    if (typeof sent[0] === "object") {
      if (hasIcon(markup ?? undefined) && !sent.some((m) => hasIcon(m.reply_markup))) learn(kind, false);
      else if (textChanged) learn(kind, sent.some(hasPremium));
    }
    return res;
  };
}

export class PremiumEmojis {
  private map: EmojiIds = {};
  private seen: Record<string, Rights> = {};
  private writing: Promise<unknown> = Promise.resolve();

  constructor(private db: PrismaClient) {}

  async load() {
    const rows = await this.db.setting.findMany({ where: { key: { in: [IDS_KEY, RIGHTS_KEY] } } });
    const read = (key: string) => JSON.parse(rows.find((r) => r.key === key)?.value ?? "{}");
    this.map = read(IDS_KEY);
    this.seen = read(RIGHTS_KEY);
  }

  // Ketma-ket yoziladi: eski holat yangisining ustiga tushmasin
  private save(key: string, value: () => unknown) {
    const run = this.writing.then(async () => {
      const text = JSON.stringify(value());
      await this.db.setting.upsert({ where: { key }, update: { value: text }, create: { key, value: text } });
    });
    this.writing = run.catch(() => {});
    return run;
  }

  ids = () => this.map;
  rights = (who: string | number = "main"): Rights => this.seen[who] ?? {};

  async set(emoji: string, id: string | null) {
    const before = this.map;
    const next = { ...before };
    if (id) next[emoji] = id;
    else delete next[emoji];
    this.map = next;
    try {
      await this.save(IDS_KEY, () => this.map);
    } catch (e) {
      this.map = before;
      throw e;
    }
  }

  learn(who: string | number, rights: Rights) {
    const old = this.rights(who);
    const next = { ...old, ...rights };
    if (old.private === next.private && old.channel === next.channel) return;
    this.seen = { ...this.seen, [who]: next };
    this.save(RIGHTS_KEY, () => this.seen).catch((e) => console.error("Emoji holatini saqlab bo'lmadi:", e instanceof Error ? e.message : e));
  }

  transformer(labels: Labels) {
    return premiumEmojiTransformer({ ids: this.ids, rights: () => this.rights(), learn: (kind, works) => this.learn("main", { [kind]: works }), labels });
  }
}
