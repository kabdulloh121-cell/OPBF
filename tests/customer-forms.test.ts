// Mijozlar anketasi. Haqiqiy PostgreSQL va soxta Telegram bilan (bot.test.ts kabi).
import { after, afterEach, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client";
import { FakeTelegram } from "./fake-telegram";

const DATABASE_URL = process.env.TEST_DATABASE_URL;
if (!DATABASE_URL) throw new Error("TEST_DATABASE_URL berilmagan (testlar uchun alohida, bo'sh baza)");

const ADMIN = 1001;
const ADMIN2 = 1002;
const BUYER = 2001;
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
  for (const t of [db.product, db.image, db.botDraft, db.sellOffer, db.customerForm, db.externalListing, db.member, db.setting]) await (t as typeof db.image).deleteMany();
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

const notices = (at: number) => tg.calls.slice(at).filter((c) => c.method === "sendMessage" && /Mijoz anketasi/.test(String(c.body.text)));
const saved = () => db.customerForm.findUnique({ where: { telegramId: BigInt(BUYER) } });

async function fill(wanted: string) {
  await say(BUYER, tg.contact(BUYER, "998901112233"), /Qayerdansiz/);
  await press("form:district:4", /Qanday telefon/);
  await text(wanted, /Qancha pulga/);
  await press("form:budget:1", /Tekshiring/);
}

test("anketa to'ldiriladi, hamma adminga boradi va «Anketalar»da turadi", async () => {
  assert.match(buttons(await text("/start", /Salom/)), /form:start/);
  await press("form:start", /Ismingiz/);
  await text("Ali <b>", /raqamingiz/);
  await say(BUYER, tg.contact(BUYER, "998901112233", 5), /tushunmadim/);
  await fill("iPhone 13 & qora");
  const at = tg.calls.length;
  tg.push(tg.press(BUYER, "form:confirm"));
  const c = await tg.waitFor(ADMIN, /Mijoz anketasi/, at);
  await tg.waitFor(ADMIN2, /Mijoz anketasi/, at);
  assert.match(String(c.body.text), /Ali &lt;b&gt;<\/b>, @user_2001\n☎ \+998901112233\n📍 Quva\n📱 Qidiryapti: iPhone 13 &amp; qora\n💰 2–4 mln/);
  assert.match(buttons(c), /t\.me\/user_2001/);
  const list = await say(ADMIN, tg.text(ADMIN, "📝 Anketalar"), /Anketalar: 1 ta/);
  assert.match(String(list.body.text), /Quva/);
});

test("qayta to'ldirilsa, bitta anketa qoladi va admin xabari yangilanadi; mijoz o'chira oladi", async () => {
  await press("form:start", /Ismingiz/);
  await press("form:name:tg", /raqamingiz/);
  await fill("Redmi 12");
  await say(BUYER, tg.press(BUYER, "form:confirm"), /Mijoz anketasi/, ADMIN2);
  await until(async () => !!(await saved())?.notifiedAt);
  assert.match(buttons(await press("form:start", /Sizning anketangiz[^]*Redmi 12/)), /form:delete/);
  await press("form:new", /Ismingiz/);
  await text("Vali", /raqamingiz/);
  await text("/bekor", /Bekor qilindi/);
  assert.equal((await saved())?.wanted, "Redmi 12"); // bekor qilinsa, avvalgisi turadi
  await press("form:new", /Ismingiz/);
  await text("Vali", /raqamingiz/);
  await fill("Samsung S23");
  let at = tg.calls.length;
  tg.push(tg.press(BUYER, "form:confirm"));
  await tg.waitCount("editMessageText", 2, at);
  assert.equal(notices(at).length, 0);
  assert.equal((await saved())?.wanted, "Samsung S23");
  at = tg.calls.length;
  tg.push(tg.press(BUYER, "form:delete"));
  await tg.waitFor(ADMIN, /anketasini o'chirdi/, at);
  assert.equal(await db.customerForm.count(), 0);
});

test("savollarni o'tkazib yuborish mumkin, username'i yo'q odam raqamini yozishi shart", async () => {
  await press("form:start", /Ismingiz/);
  await press("form:name:tg", /raqamingiz/);
  await text("⏭ O'tkazib yuborish", /Qayerdansiz/);
  await press("form:district:skip", /Qanday telefon/);
  await press("form:wanted:skip", /Qancha pulga/);
  await press("form:budget:skip", /Tekshiring/);
  await text("/start", /Salom/);
  assert.equal(await db.customerForm.count(), 0); // /start chala anketani o'chiradi
  tg.noUsername.add(BUYER);
  await press("form:start", /Ismingiz/);
  assert.doesNotMatch(buttons(await press("form:name:tg", /raqamingiz/)), /tkazib/);
  await text("⏭ O'tkazib yuborish", /tushunmadim/);
  await text("90 111 22 33", /Qayerdansiz/);
});

test("bot qayta yonsa, anketa davom etadi; «Telefonimni sotaman» bilan aralashmaydi; ro'yxatni xaridor ocholmaydi", async () => {
  await press("form:start", /Ismingiz/);
  await text("Ali", /raqamingiz/);
  await stopBot();
  await startBot();
  await alert(BUYER, "form:budget:1", /eskirgan/);
  await text("901112233", /Qayerdansiz/);
  await press("sell:start", /rasmlarini yuboring/);
  assert.equal(await db.customerForm.count(), 0);
  await press("form:start", /Ismingiz/);
  assert.equal(await db.sellOffer.count(), 0);
  await alert(BUYER, "forms:0", /Ruxsat yo'q/);
});

test("ro'yxat 5 tadan chiqadi, yangisi tepada", async () => {
  await db.customerForm.createMany({
    data: Array.from({ length: 7 }, (_, i) => ({ telegramId: BigInt(i + 1), name: `Mijoz${i + 1}`, phone: "+998901112233", sentAt: new Date(2026, 0, i + 1) })),
  });
  const first = await say(ADMIN, tg.text(ADMIN, "📝 Anketalar"), /Anketalar: 7 ta/);
  assert.match(String(first.body.text), /1\. 07\.01\.2026[^]*Mijoz7[^]*Mijoz3/);
  assert.doesNotMatch(String(first.body.text), /Mijoz2/);
  assert.match(String((await say(ADMIN, tg.press(ADMIN, "forms:1"), /6\. /)).body.text), /Mijoz2[^]*Mijoz1/);
});
