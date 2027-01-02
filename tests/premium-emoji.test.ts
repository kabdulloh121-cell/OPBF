// «Emojilar»: admin premium emoji qo'yadi, bot uni xabar va tugmalarda almashtiradi, do'kon botlari ro'yxatni oladi.
import { after, afterEach, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type AddressInfo } from "node:net";
import { once } from "node:events";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client";
import { EMOJIS } from "../bot/emoji-list";
import { Labels, premiumEmojiTransformer, type EmojiIds, type Rights } from "../bot/premium-emoji";
import { captionLength, escapeHtml } from "../src/lib/channel-post";
import { FakeTelegram } from "./fake-telegram";

const DATABASE_URL = process.env.TEST_DATABASE_URL;
if (!DATABASE_URL) throw new Error("TEST_DATABASE_URL berilmagan (testlar uchun alohida, bo'sh baza)");

const ADMIN = 1001;
const BUYER = 2001;
const SECRET = "umumiy-kalit-1234567890";
const ID = "5368324170671202286";
const ID2 = "5368324170671202287";
const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: DATABASE_URL }) });
let tg: FakeTelegram;
let root: string;
let port: number;
let bot: ChildProcess | null = null;

// ---------- Almashtirish qoidalari (Telegram'siz) ----------

type Reply = { ok: boolean; result?: unknown; error_code?: number; description?: string };
async function send(payload: Record<string, unknown>, { rights = {} as Rights, ids = { "✅": ID, "📊": ID2, "⚡": ID } as EmojiIds, method = "sendMessage", replies = [] as Reply[] } = {}) {
  const calls: Record<string, unknown>[] = [];
  const learned: Rights = {};
  const run = premiumEmojiTransformer({ ids: () => ids, rights: () => rights, learn: (k, v) => (learned[k] = v), labels: new Labels(["📊 Hisobot", "✅"]) });
  const prev = async (_: string, p: unknown) => (calls.push(p as Record<string, unknown>), replies.shift() ?? { ok: true, result: {} });
  const res = (await run(prev as never, method as never, { chat_id: ADMIN, ...payload } as never)) as Reply;
  return { calls, learned, res, first: calls[0] };
}
const tag = (e: string, id = ID) => `<tg-emoji emoji-id="${id}">${e}</tg-emoji>`;

test("HTML matnda faqat botning emojisi almashadi; kod, teg ichi va odam yozgani o'z holicha qoladi", async () => {
  const text = `✅ <b>⚡️ RAM</b> <code>✅</code> <a href="x?✅">a</a> ${escapeHtml("✅ meniki")} ✅‍🔥`;
  const { first } = await send({ text, parse_mode: "HTML" });
  assert.equal(first.text, `${tag("✅")} <b>${tag("⚡️")} RAM</b> <code>✅</code> <a href="x?✅">a</a> &#9989; meniki ✅‍🔥`);
});

test("Oddiy matnda belgilar joyi to'g'ri, eski belgilar saqlanadi; Markdown'ga tegilmaydi", async () => {
  const bold = { type: "bold", offset: 0, length: 2 };
  const { first } = await send({ text: "📊 a ✅", entities: [bold] });
  assert.deepEqual(first.entities, [bold, { type: "custom_emoji", offset: 0, length: 2, custom_emoji_id: ID2 }, { type: "custom_emoji", offset: 5, length: 1, custom_emoji_id: ID }]);
  const md = { chat_id: ADMIN, text: "✅", parse_mode: "MarkdownV2" };
  assert.deepEqual((await send(md)).first, md);
});

test("Tugma faqat premium emoji o'tishi ma'lum chatda almashadi; panelda bot tanimaydigan yozuv qisqarmaydi", async () => {
  const inline = { inline_keyboard: [[{ text: "✅ Ha", callback_data: "a" }, { text: "✅", callback_data: "b" }]] };
  assert.deepEqual((await send({ text: "a", reply_markup: inline })).first.reply_markup, inline);
  assert.deepEqual((await send({ text: "a", reply_markup: inline }, { rights: { channel: true } })).first.reply_markup, inline);
  assert.deepEqual((await send({ text: "a", reply_markup: inline }, { rights: { private: true } })).first.reply_markup, {
    inline_keyboard: [[{ text: "Ha", callback_data: "a", icon_custom_emoji_id: ID }, { text: "✅", callback_data: "b" }]],
  });
  const panel = { keyboard: [["📊 Hisobot", "✅ Boshqa"], [{ text: "📊 Raqam", request_contact: true }]], resize_keyboard: true };
  assert.deepEqual((await send({ text: "a", reply_markup: panel }, { rights: { private: true } })).first.reply_markup, {
    keyboard: [[{ text: "Hisobot", icon_custom_emoji_id: ID2 }, "✅ Boshqa"], [{ text: "Raqam", request_contact: true, icon_custom_emoji_id: ID2 }]],
    resize_keyboard: true,
  });
});

test("Telegram qabul qilmasa, xabar oddiy emoji bilan boradi; o'tgan-o'tmagani javobdan o'rganiladi", async () => {
  const payload = { chat_id: ADMIN, text: "✅ Tayyor", reply_markup: { inline_keyboard: [[{ text: "✅ Ha", callback_data: "a" }]] } };
  const refused = await send(payload, { rights: { private: true }, replies: [{ ok: false, error_code: 400, description: "Bad Request: DOCUMENT_INVALID" }] });
  assert.equal(refused.calls.length, 2);
  assert.deepEqual(refused.calls[1], payload);
  assert.equal(refused.res.ok, true);
  assert.equal(refused.learned.private, false);

  for (const reply of [{ ok: false, error_code: 400, description: "Bad Request: message is not modified" }, { ok: false, error_code: 429, description: "Too Many Requests" }]) {
    assert.equal((await send(payload, { replies: [reply] })).calls.length, 1);
  }
  assert.equal((await send(payload)).learned.private, false);
  assert.equal((await send(payload, { replies: [{ ok: true, result: { entities: [{ type: "custom_emoji" }] } }] })).learned.private, true);
  assert.equal((await send({ chat_id: -100, caption: "✅" }, { method: "sendPhoto" })).learned.channel, false);
});

test("Ro'yxat: takror yo'q, asosiy botning hamma emojisi bor; odam yozgan emoji uzunlikni buzmaydi", () => {
  const listed = new Set(EMOJIS.map((e) => e.emoji));
  assert.equal(listed.size, EMOJIS.length);
  const files = [
    ...readdirSync("bot").filter((f) => f !== "emoji-list.ts").map((f) => `bot/${f}`),
    ...["channel-post", "external-listing-view", "external-prices", "listing-details", "sales"].map((f) => `src/lib/${f}.ts`),
  ];
  const missing = new Set<string>();
  for (const f of files) {
    const code = readFileSync(f, "utf8").replace(/^\s*(\/\/|\*|\/\*).*$/gm, "").replace(/\/\/ .*$/gm, "").replaceAll("⭐", "");
    for (const [e] of code.matchAll(/(?![\u2190-\u21ff©®™#*\d])\p{Extended_Pictographic}/gu)) if (!listed.has(e)) missing.add(`${e} (${f})`);
  }
  assert.deepEqual([...missing], []);
  assert.equal(captionLength(escapeHtml("🔥 a ✅ <b>")), "🔥 a ✅ <b>".length);
});

// ---------- Botning o'zi ----------

async function startBot() {
  const child = spawn(process.execPath, ["--import", "tsx", "bot/index.ts"], {
    env: {
      ...process.env,
      DATABASE_URL, TELEGRAM_BOT_TOKEN: "1:SINOV", TELEGRAM_ADMIN_IDS: String(ADMIN), TELEGRAM_CHANNEL_ID: "", TELEGRAM_API_ROOT: root,
      MINIAPP_URL: "https://sinov.example", SITE_URL: "", SITE_INTERNAL_URL: "", REVALIDATE_SECRET: "", SHOP_API_PORT: String(port), EXTERNAL_API_SECRET: SECRET,
    },
  });
  bot = child;
  let log = "";
  child.stderr.on("data", (d) => (log += d));
  await new Promise<void>((resolve, reject) => {
    let out = "";
    child.stdout.on("data", (d) => ((out += d), /Bot ishga tushdi/.test(out) && /uchun tayyor/.test(out) && resolve()));
    child.on("exit", (code) => reject(new Error(`Bot to'xtadi (${code}): ${log}`)));
  });
}
async function stopBot() {
  const child = bot;
  bot = null;
  if (!child || child.exitCode !== null) return;
  child.kill("SIGKILL");
  await once(child, "exit");
}
const say = (update: Record<string, unknown>, expect: RegExp, reader = ADMIN) => {
  const at = tg.calls.length;
  tg.push(update);
  return tg.waitFor(reader, expect, at);
};
const press = (data: string, expect: RegExp) => say(tg.press(ADMIN, data), expect);
const write = (text: string, expect: RegExp) => say(tg.text(ADMIN, text), expect);
const markup = (c: { body: Record<string, unknown> }) => JSON.stringify(c.body.reply_markup);
const shop = (body: unknown, secret = SECRET) =>
  fetch(`http://127.0.0.1:${port}/api/external/emojis`, { method: "POST", headers: { "x-external-secret": secret }, body: JSON.stringify(body) });

before(async () => {
  tg = new FakeTelegram();
  root = await tg.start();
  const s = createServer().listen(0, "127.0.0.1");
  await once(s, "listening");
  port = (s.address() as AddressInfo).port;
  s.close();
});
beforeEach(async () => {
  await db.setting.deleteMany();
  await db.botDraft.deleteMany();
  tg.calls = [];
  tg.premium = "ok";
  tg.premiumIds = new Set([ID, ID2]);
});
afterEach(stopBot);
after(async () => {
  tg.stop();
  await db.$disconnect();
});

test("Admin emojini almashtiradi: ID tekshiriladi, xabar, panel va do'kon botlari yangilanadi", { timeout: 60_000 }, async () => {
  await startBot();
  assert.match(markup(await write("⚙️ Boshqaruv", /Boshqaruv/)), /em:at:0/);
  await press("em:at:0", /1\/106/);
  const i = EMOJIS.findIndex((e) => e.emoji === "📊");
  await press(`em:set:${i}`, /premium emojini yuboring/);
  await write("salom", /premium emoji emas/);
  await write("999999999999", /topilmadi/);
  await write(ID, /Saqlandi: 📊/);
  await tg.waitFor(ADMIN, new RegExp(`${i + 2}/106`)); // keyingisi o'zi chiqadi
  // Premium emojining o'zini yuborsa ham bo'ladi
  const j = EMOJIS.findIndex((e) => e.emoji === "✅");
  await press(`em:set:${j}`, /premium emojini yuboring/);
  const own = tg.text(ADMIN, "👍");
  await say({ message: { ...own.message, entities: [{ type: "custom_emoji", offset: 0, length: 2, custom_emoji_id: ID2 }] } }, /Saqlandi: ✅/);

  const start = await write("/start", /Salom/);
  assert.match(String(start.body.text), new RegExp(`<tg-emoji emoji-id="${ID}">📊</tg-emoji>`));
  assert.match(markup(start), new RegExp(`"text":"Hisobot","icon_custom_emoji_id":"${ID}"`));
  await write("Hisobot", /Hisobot: /); // premium tugma emojisiz yozuv yuboradi

  const r = await shop({ shopId: 3, rights: { private: false } });
  assert.deepEqual(await r.json(), { ok: true, emojis: { "📊": ID, "✅": ID2 } });
  assert.equal((await shop({ shopId: 3 }, "notogri-kalit-000000")).status, 403);
  assert.match(String((await press("em:all:0", /2 tasi premium/)).body.text), /Premium yo'q: quvaapplebot/);

  // Qayta ishga tushsa ham saqlanadi, oddiysiga qaytarsa bo'ladi
  await stopBot();
  await startBot();
  await press(`em:off:${i}`, /Hozir:/);
  assert.deepEqual((await (await shop({ shopId: 1 })).json()).emojis, { "✅": ID2 });
});

test("Huquq bo'lmasa: tugmalar eskicha qoladi, admin ogohlantiriladi, xabarlar boraveradi", { timeout: 60_000 }, async () => {
  tg.premium = "dropped";
  await startBot();
  const i = EMOJIS.findIndex((e) => e.emoji === "📊");
  await press(`em:set:${i}`, /premium emojini yuboring/);
  await write(ID, /Premium bo'lishi kerak/);
  assert.match(markup(await write("/start", /Salom/)), /"📊 Hisobot"/);
  tg.premium = "refused";
  const at = tg.calls.length;
  await write("/start", /Salom/);
  await tg.waitCount("sendMessage", 2, at);
  assert.doesNotMatch(String(tg.calls.at(-1)!.body.text), /tg-emoji/);
  // Xaridor bo'limni ocholmaydi
  tg.push(tg.press(BUYER, "em:at:0"));
  await tg.waitCount("answerCallbackQuery", 2);
  assert.equal(tg.calls.some((c) => c.body.chat_id === BUYER), false);
});

test("Eski kanal postlari: huquq «yo'q» deb yozilgan bo'lsa ham skript qayta sinaydi, ikkinchi safar tugma ham almashadi", { timeout: 60_000 }, async () => {
  await db.product.deleteMany();
  await db.member.deleteMany();
  const seller = await db.member.create({ data: { telegramId: BigInt(ADMIN), name: "Sotuvchi" } });
  await db.product.create({ data: { slug: "eski", name: "iPhone 13", brand: "Apple", price: 5_000_000, condition: "USED", stock: 1, sellerId: seller.telegramId, telegramMessageIds: [77] } });
  await db.setting.createMany({
    data: [
      { key: "premiumEmojis", value: JSON.stringify({ "🛒": ID, "💰": ID2 }) },
      { key: "premiumEmojiRights", value: JSON.stringify({ main: { private: true, channel: false }, 3: { private: true } }) },
    ],
  });
  const run = async () => {
    const at = tg.calls.length;
    const child = spawn(process.execPath, ["--import", "tsx", "scripts/backfill-premium-emoji.ts"], {
      env: { ...process.env, DATABASE_URL, TELEGRAM_BOT_TOKEN: "1:SINOV", TELEGRAM_CHANNEL_ID: "-100500", TELEGRAM_API_ROOT: root },
    });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    const [code] = await once(child, "exit");
    assert.equal(code, 0, out);
    assert.match(out, /1 yangilandi, 0 o'zgarishsiz, 0 xato/);
    return tg.calls.slice(at).find((c) => c.method === "editMessageCaption")!;
  };
  const rights = async () => JSON.parse((await db.setting.findUniqueOrThrow({ where: { key: "premiumEmojiRights" } })).value);

  tg.premium = "dropped"; // Fragment username hali yo'q
  await run();
  assert.equal((await rights()).main.channel, false);

  tg.premium = "ok"; // username olindi
  const first = await run();
  assert.equal(first.body.message_id, 77);
  assert.match(String(first.body.caption), new RegExp(`<tg-emoji emoji-id="${ID2}">💰</tg-emoji>`));
  assert.match(markup(first), /🛒 Olaman/);
  assert.deepEqual(await rights(), { main: { private: true, channel: true }, 3: { private: true } });
  assert.match(markup(await run()), new RegExp(`"text":"Olaman".*"icon_custom_emoji_id":"${ID}"`));
});
