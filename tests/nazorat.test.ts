// Nazorat skripti: soxta PM2, sayt va Telegram bilan (bazasiz)
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

const dir = mkdtempSync(path.join(tmpdir(), "nazorat-"));
const at = (...p: string[]) => path.join(dir, ...p);
let server: Server;
let base = "";
let site = 200;
let gate = "";
let telegramDown = false;
let sent: { chat_id: string; text: string }[] = [];
let pending: Record<string, number> = {};
let badTokens = new Set<string>();
let procs: Record<string, { status: string; restarts: number }> = {};

function writePm2() {
  const list = Object.entries(procs).map(([name, p]) => ({
    name,
    pm2_env: { status: p.status, restart_time: p.restarts, pm_cwd: name.startsWith("sukuna") ? at("sukuna") : at(name) },
  }));
  writeFileSync(at("list.json"), `[PM2] eslatma\n${JSON.stringify(list)}\n`);
}

// Skriptni bir marta ishga tushiradi (cron'dagi bir daqiqa); `minutes` holatni o'shancha daqiqa oldinga suradi
async function minute(times = 1, ...args: string[]) {
  let out = "";
  const env = { ...process.env, NAZORAT_ROOT: at("sukuna"), NAZORAT_HOLAT: at("holat.json"), NAZORAT_SAYT: base, NAZORAT_DOKON: gate, NAZORAT_CHAT_ID: "77", PM2_HOME: dir, PM2_BIN: at("pm2") };
  for (let i = 0; i < times; i++) {
    writePm2();
    if (existsSync(at("holat.json"))) {
      const s = readFileSync(at("holat.json"), "utf8").replace(/\b1\d{12}\b/g, (n) => String(Number(n) - 60_000));
      writeFileSync(at("holat.json"), s);
    }
    out = await new Promise<string>((resolve) => {
      execFile(process.execPath, ["deploy/nazorat.mjs", ...args], { env }, (_e, stdout, stderr) => resolve(stdout + stderr));
    });
  }
  return out;
}

before(async () => {
  server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const [, token, method] = /^\/bot([^/]+)\/(\w+)/.exec(req.url!) ?? [];
    if (!token) return res.writeHead(site).end("{}");
    if (telegramDown) return req.socket.destroy();
    const answer = (code: number, json: unknown) => res.writeHead(code, { "Content-Type": "application/json" }).end(JSON.stringify(json));
    if (badTokens.has(token)) return answer(401, { ok: false, error_code: 401, description: "Unauthorized" });
    if (method === "sendMessage") sent.push(JSON.parse(body));
    answer(200, { ok: true, result: method === "getWebhookInfo" ? { url: "", pending_update_count: pending[token] ?? 0 } : {} });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  for (const d of ["sukuna", "mbromobile", "Mobile market", "boshqa-loyiha"]) mkdirSync(at(d));
  writeFileSync(at("sukuna", ".env"), `TELEGRAM_BOT_TOKEN="ASOSIY"\nTELEGRAM_API_ROOT=${base}\nMINIAPP_URL="${base}"\nTELEGRAM_ADMIN_IDS="5,6"\n`);
  writeFileSync(at("mbromobile", ".env"), "BOT_TOKEN=T1\nSHOP_ID=1\nADMIN_IDS=9, 77\n");
  writeFileSync(at("Mobile market", ".env"), "BOT_TOKEN='T8' # izoh\nSHOP_ID=8\n");
  writeFileSync(at("boshqa-loyiha", ".env"), "BOT_TOKEN=X\n");
  writeFileSync(at("pm2"), `#!/bin/sh\ncat "${at("list.json")}"\n`);
  chmodSync(at("pm2"), 0o755);
});

beforeEach(() => {
  site = 200;
  gate = base;
  telegramDown = false;
  sent = [];
  pending = {};
  badTokens = new Set();
  procs = Object.fromEntries(["sukuna-site", "sukuna-bot", "mbromobile", "Mobile market", "boshqa-loyiha"].map((n) => [n, { status: "online", restarts: 4 }]));
  rmSync(at("holat.json"), { force: true });
  writeFileSync(at("pm2.pid"), String(process.pid));
});

after(() => {
  server.close();
  rmSync(dir, { recursive: true });
});

test("hammasi joyida: xabar yo'q; ro'yxatga sayt, asosiy bot va do'kon botlari kiradi", async () => {
  await minute(3);
  assert.equal(sent.length, 0);
  const out = await minute(1, "--holat");
  assert.equal(out.match(/🟢/g)?.length, 5);
  assert.match(out, /Mobile market/);
  assert.doesNotMatch(out, /boshqa-loyiha/);
});

test("bot to'xtasa bitta xabar, tiklansa bitta xabar; qisqa restart uchun xabar yo'q", async () => {
  procs.mbromobile.status = "stopped";
  await minute();
  procs.mbromobile.status = "online";
  await minute();
  assert.equal(sent.length, 0, "bir daqiqalik uzilish");

  procs.mbromobile.status = "errored";
  await minute(10);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].chat_id, "77");
  assert.match(sent[0].text, /🔴 Ishlamay qoldi[^]*Do'kon boti: mbromobile: to'xtagan \(errored\)/);
  procs.mbromobile.status = "online";
  await minute(5);
  assert.equal(sent.length, 2);
  assert.match(sent[1].text, /🟢 Yana ishlayapti[^]*mbromobile: 10 daqiqa ishlamadi/);
});

test("bir vaqtda to'xtaganlar bitta xabarda; keyin to'xtagani alohida", async () => {
  procs["sukuna-bot"].status = "stopped";
  procs["Mobile market"].status = "stopped";
  await minute(2);
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /Asosiy bot[^]*Mobile market/);
  delete procs.mbromobile;
  await minute(3);
  assert.equal(sent.length, 2);
  assert.match(sent[1].text, /mbromobile: PM2 ro'yxatida yo'q/);
  assert.doesNotMatch(sent[1].text, /Mobile market/);
});

test("yiqilib-yonib turgan bot PM2'da «online» ko'rinsa ham topiladi", async () => {
  await minute(2);
  procs["sukuna-bot"].restarts += 1; // yangilash paytidagi bitta restart
  await minute(2);
  assert.equal(sent.length, 0);
  for (let i = 0; i < 5; i++) {
    procs["sukuna-bot"].restarts += 5;
    await minute();
  }
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /qayta-qayta yonyapti/);
  await minute(15);
  assert.equal(sent.length, 2);
  assert.match(sent[1].text, /Yana ishlayapti/);
});

test("sayt yoki baza javob bermasa xabar keladi", async () => {
  site = 503;
  await minute(3);
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /Sayt: baza javob bermayapti/);
});

test("yoniq, lekin javob bermayotgan bot va ishlamaydigan token topiladi", async () => {
  pending.T1 = 2;
  await minute(5);
  assert.equal(sent.length, 0, "og'ir ish bir necha daqiqa cho'zilishi mumkin");
  await minute(2);
  assert.match(sent[0].text, /mbromobile: yoniq, lekin xabarlarga javob bermayapti/);
  badTokens.add("T8");
  await minute(2);
  assert.match(sent[1].text, /Mobile market: tokeni ishlamayapti/);
});

test("asosiy botning tokeni ishlamasa, xabar do'kon boti orqali keladi", async () => {
  badTokens.add("ASOSIY");
  await minute(3);
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /Asosiy bot \(sukuna-bot\): tokeni ishlamayapti/);
});

test("xabar yetmasa, keyin yetkaziladi; tokenlar chiqmaydi", async () => {
  procs.mbromobile.status = "stopped";
  telegramDown = true;
  const out = await minute(3);
  assert.match(out, /Xabar yuborilmadi/);
  assert.doesNotMatch(out + readFileSync(at("holat.json"), "utf8"), /ASOSIY|T1|T8/);
  telegramDown = false;
  await minute(2);
  assert.equal(sent.length, 1);
});

test("PM2 o'chsa bitta xabar, `pm2` chaqirilmaydi; qaytgach botlar haqida ortiqcha xabar yo'q", async () => {
  await minute();
  writeFileSync(at("pm2.pid"), "99999999");
  await minute(4);
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /PM2 \(hamma bot va sayt\): ishlamayapti/);
  writeFileSync(at("pm2.pid"), String(process.pid));
  await minute(3);
  assert.equal(sent.length, 2);
  assert.match(sent[1].text, /Yana ishlayapti/);
});

test("asosiy bot yoniq, lekin do'kon botlarini qabul qilmayapti: xabar keladi; hali eski bot ishlayotgan bo'lsa, kelmaydi", async () => {
  gate = "http://127.0.0.1:1";
  await minute(3);
  assert.equal(sent.length, 0, "port hali biror marta ochilmagan");
  gate = base;
  await minute();
  gate = "http://127.0.0.1:1";
  await minute(3);
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /Asosiy bot \(sukuna-bot\): yoniq, lekin do'kon botlaridan hech narsa qabul qilmayapti/);
  gate = base;
  await minute();
  assert.match(sent[1].text, /Yana ishlayapti/);
});
