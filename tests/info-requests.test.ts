// «Ma'lumotnoma»: havola orqali naqd/muddatli to'lov savollari. Haqiqiy PostgreSQL va soxta Telegram bilan (bot.test.ts kabi).
import { after, afterEach, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client";
import { hidePassports } from "../bot/safe-log";
import { FakeTelegram } from "./fake-telegram";

const DATABASE_URL = process.env.TEST_DATABASE_URL;
if (!DATABASE_URL) throw new Error("TEST_DATABASE_URL berilmagan (testlar uchun alohida, bo'sh baza)");

const ADMIN = 1001;
const ADMIN2 = 1002;
const BUYER = 2001;
const OTHER = 2002;
const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: DATABASE_URL }) });
let tg: FakeTelegram;
let root: string;
let bot: ChildProcess | null = null;

async function startBot() {
  const child = spawn(process.execPath, ["--import", "tsx", "bot/index.ts"], {
    env: {
      ...process.env,
      DATABASE_URL,
      TELEGRAM_BOT_TOKEN: "1:SINOV",
      TELEGRAM_ADMIN_IDS: `${ADMIN},${ADMIN2}`,
      TELEGRAM_CHANNEL_ID: "",
      TELEGRAM_API_ROOT: root,
      MINIAPP_URL: "https://sinov.example",
      SITE_URL: "",
      SITE_INTERNAL_URL: "",
      REVALIDATE_SECRET: "",
    },
  });
  bot = child;
  let log = "";
  child.stderr.on("data", (d) => (log += d));
  await new Promise<void>((resolve, reject) => {
    child.stdout.on("data", (d) => /Bot ishga tushdi/.test(String(d)) && resolve());
    child.on("exit", (code) => reject(new Error(`Bot to'xtadi (${code}): ${log}`)));
  });
}

async function stopBot() {
  const child = bot;
  bot = null;
  if (!child || child.exitCode !== null || child.signalCode) return;
  const done = new Promise((r) => child.on("exit", r));
  child.kill("SIGKILL");
  await done;
}

const say = async (uid: number, update: Record<string, unknown>, expect: RegExp, reader = uid) => {
  const at = tg.calls.length;
  tg.push(update);
  return tg.waitFor(reader, expect, at);
};
const text = (t: string, expect: RegExp) => say(BUYER, tg.text(BUYER, t), expect);
const press = (data: string, expect: RegExp) => say(BUYER, tg.press(BUYER, data), expect);
const buttons = (c: { body: Record<string, unknown> }) => JSON.stringify(c.body.reply_markup);
const until = async (ok: () => Promise<boolean>) => {
  for (let i = 0; i < 200 && !(await ok()); i++) await new Promise((r) => setTimeout(r, 20));
  assert.ok(await ok());
};
const alert = async (uid: number, data: string, expect: RegExp) => {
  const at = tg.calls.length;
  tg.push(tg.press(uid, data));
  await until(async () => tg.calls.slice(at).some((c) => c.method === "answerCallbackQuery" && expect.test(String(c.body.text))));
};

before(async () => {
  tg = new FakeTelegram();
  root = await tg.start();
});
beforeEach(async () => {
  for (const t of [db.product, db.image, db.botDraft, db.sellOffer, db.customerForm, db.infoRequest, db.externalListing, db.member, db.setting]) await (t as typeof db.image).deleteMany();
  tg.calls = [];
  tg.noUsername.clear();
  tg.dropMethods.clear();
  await startBot();
});
afterEach(stopBot);
after(async () => {
  tg.stop();
  await db.$disconnect();
});


async function newLink() {
  const c = await say(ADMIN, tg.press(ADMIN, "iq:link"), /Yangi havola tayyor/);
  assert.match(buttons(c), /t\.me\/share\/url/);
  return /start=q_([\w-]+)/.exec(String(c.body.text))![1];
}
const saved = (id: string) => db.infoRequest.findUniqueOrThrow({ where: { id } });
const start = (id: string, uid = BUYER, expect = /qanday olmoqchisiz/) => say(uid, tg.text(uid, `/start q_${id}`), expect);

test("muddatli to'lov: savollar beriladi, hamma adminga boradi va «Mijozlar»da turadi", async () => {
  assert.match(buttons(await say(ADMIN, tg.text(ADMIN, "❓ Ma'lumotnoma"), /Ma'lumotnoma/)), /iq:link.*iq:list/);
  const id = await newLink();
  assert.notEqual(await newLink(), id); // har safar yangi
  await start(id);
  await press(`info:installment:${id}`, /1\/7\. Ismingiz/);
  await text("Ali <b>", /2\/7\. Telefon raqamingiz/);
  await text("salom", /tushunmadim/);
  await say(BUYER, tg.contact(BUYER, "998901112233"), /3\/7\. Qayerdansiz/);
  await press(`info:a:${id}:district:Quva`, /4\/7\. Qanday telefon/);
  await text("iPhone 13 & qora", /5\/7\. Boshida/);
  assert.match(buttons(await text("2 mln", /6\/7\. Necha oyga/)), /3 oy.*6 oy.*12 oy/);
  await alert(BUYER, `info:a:${id}:months:99 oy`, /eskirgan/);
  await alert(BUYER, `info:a:${id}:district:Quva`, /eskirgan/);
  assert.match(String((await press(`info:a:${id}:months:6 oy`, /7\/7\. Pasport/)).body.text), /Faqat do'kon admini ko'radi/);
  await text("AB 123", /Ikki harf va yetti raqam/);
  let at = tg.calls.length;
  tg.push(tg.text(BUYER, "ab 1234567"));
  await tg.waitFor(BUYER, /Rahmat/, at);
  const c = await tg.waitFor(ADMIN, /muddatli to'lov/, at);
  await tg.waitFor(ADMIN2, /muddatli to'lov/, at);
  assert.match(String(c.body.text), /Ali &lt;b&gt;<\/a>, @user_2001\n☎ \+998901112233\n📍 Quva\n📱 iPhone 13 &amp; qora\n💰 Boshida: 2 mln\n📅 Muddat: 6 oy\n🪪 Pasport: AB1234567$/);
  assert.match(buttons(c), /t\.me\/user_2001/);
  assert.match(buttons(await say(ADMIN, tg.press(ADMIN, "iq:list"), /Mijozlar: 1 ta/)), new RegExp(`Muddatli.*iq:view:${id}`));
  await say(ADMIN, tg.press(ADMIN, `iq:view:${id}`), /Muddat: 6 oy/);
  await until(async () => ((await saved(id)).messages as unknown[]).length === 3);
  await start(id, BUYER, /javob bergansiz/);
  await text("salom", /Salom! Bu telefonlar bozori/); // tugagach, bot odatdagidek ishlaydi
  // O'chirish: avval so'raydi, keyin bazadan va uchala nusxadan o'chiradi
  at = tg.calls.length;
  tg.push(tg.press(ADMIN, `iq:del:${id}`));
  await tg.waitCount("editMessageReplyMarkup", 1, at);
  assert.equal(await db.infoRequest.count({ where: { id } }), 1);
  at = tg.calls.length;
  await say(ADMIN, tg.press(ADMIN, `iq:delok:${id}`), /bazadan o'chirildi\.$/);
  assert.equal(tg.calls.slice(at).filter((c) => c.method === "editMessageText").length, 3);
  assert.equal(await db.infoRequest.count({ where: { id } }), 0);
});

test("pasport raqami logga tushmaydi", () => {
  assert.equal(hidePassports("xato: Pasport: AB1234567, ab 7654321 tugadi"), "xato: Pasport: <PASPORT YASHIRILDI>, <PASPORT YASHIRILDI> tugadi");
});

test("naqd: qayta yonsa davom etadi; boshqa odamga va adminga ochilmaydi", async () => {
  const id = await newLink();
  await start(id, ADMIN, /mijoz uchun/);
  await start(id, OTHER);
  await start(id);
  await press(`info:cash:${id}`, /1\/5\. Ismingiz/);
  await alert(OTHER, `info:cash:${id}`, /boshqa odam/);
  await start(id, OTHER, /boshqa odam/);
  await press(`info:a:${id}:name:tg`, /2\/5/);
  await stopBot();
  await startBot();
  await text("901112233", /3\/5/);
  await text("Toshkent", /4\/5/);
  await text("Redmi", /5\/5/);
  await say(BUYER, tg.press(BUYER, `info:a:${id}:budget:2–4 mln`), /naqd<\/b>[^]*U2001[^]*Toshkent[^]*2–4 mln/, ADMIN);
  await start("yoqbunday", BUYER, /eskirgan/);
});

test("to'xtatilsa, havola bilan davom etadi; boshqa suhbatlar bilan aralashmaydi; muddatlar sozlamadan", async () => {
  await db.setting.create({ data: { key: "installmentTerms", value: JSON.stringify([{ months: 4, percent: 10 }]) } });
  const id = await newLink();
  await start(id);
  await press(`info:cash:${id}`, /Ismingiz/);
  await text("Ali", /raqamingiz/);
  await text("❌ Bekor qilish", /To'xtatildi/);
  await text("salom", /Bu telefonlar bozori/);
  await start(id);
  await press(`info:installment:${id}`, /2\/7/); // turini almashtirdi, ismi qayta so'ralmaydi
  await press("form:start", /1\/5\. Ismingiz/);
  await text("Vali", /2\/5/);
  assert.equal((await saved(id)).status, "paused");
  await start(id);
  await press(`info:installment:${id}`, /2\/7/);
  assert.equal(await db.customerForm.count(), 0);
  await text("901112233", /3\/7/);
  await text("Quva", /4\/7/);
  await text("iPhone", /5\/7/);
  assert.match(buttons(await press(`info:a:${id}:down:To'lovsiz`, /6\/7/)), /4 oy/);
  await text("/start", /Bu telefonlar bozori/);
  assert.equal((await saved(id)).status, "paused");
});

test("xaridor admin tugmalarini ishlata olmaydi; eski javobsiz havola o'chadi", async () => {
  await alert(BUYER, "iq:link", /Ruxsat yo'q/);
  await alert(BUYER, "iq:list", /Ruxsat yo'q/);
  await db.infoRequest.create({ data: { id: "eski", createdBy: BigInt(ADMIN), createdAt: new Date(Date.now() - 31 * 86400e3) } });
  await stopBot();
  await startBot();
  assert.equal(await db.infoRequest.count(), 0);
});
