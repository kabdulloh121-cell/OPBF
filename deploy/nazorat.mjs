// Nazorat: bot yoki sayt to'xtab qolsa, Telegram'ga xabar yuboradi. Cron har daqiqada ishga tushiradi:
//   * * * * * NAZORAT_CHAT_ID=<Telegram ID> PM2_HOME=<.pm2 papkasi> <node22> <sayt papkasi>/deploy/nazorat.mjs >> <log> 2>&1
// Qo'lda: `--holat` hozirgi holatni ko'rsatadi, `--sinov` Telegram'ga sinov xabari yuboradi (ikkalasi ham holatni o'zgartirmaydi).
//
// Kuzatiladi: sayt (bazasi bilan), asosiy bot (do'kon botlari yuboradigan porti ham) va PM2'dagi hamma do'kon boti (papkasidagi .env da SHOP_ID bori). Yangi qo'shilgan
// bot o'zi ro'yxatga kiradi. Har uzilish uchun ikkita xabar: to'xtaganda va tiklanganda.
// Ko'ra olmaydi: butun server yoki uning interneti o'chsa, bu skript ham ishlamaydi.
import { execFile } from "node:child_process";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const ROOT = process.env.NAZORAT_ROOT || path.join(import.meta.dirname, "..");
const PM2 = process.env.PM2_BIN || "/usr/local/bin/pm2";
const PM2_HOME = process.env.PM2_HOME || path.join(homedir(), ".pm2");
const STATE = process.env.NAZORAT_HOLAT || path.join(PM2_HOME, "nazorat-holat.json");
const SITE = "sukuna-site";
const MAIN = "sukuna-bot";
const SHOP_GATE = process.env.NAZORAT_DOKON; // sinov uchun; odatda asosiy botning .env idagi port
const SITE_LOCAL = process.env.NAZORAT_SAYT || "http://127.0.0.1:3221";

const FAILS = 2; // ketma-ket shuncha tekshiruv: yangilash paytidagi qisqa restart uchun xabar kelmaydi
const STUCK_FAILS = 6; // bot yoniq, lekin xabarlarni olmayapti: og'ir ishda ham bir-ikki daqiqa shunday bo'lishi mumkin
const LOOP_RESTARTS = 3; // 10 daqiqada shuncha qayta yonish = yiqilib-yonib turibdi
const MINUTE = 60_000;

const readEnv = (dir) => {
  try {
    return Object.fromEntries(
      readFileSync(path.join(dir, ".env"), "utf8")
        .split("\n")
        .map((l) => l.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^#]*))/))
        .filter(Boolean)
        .map((m) => [m[1], (m[2] ?? m[3] ?? m[4]).trim()]),
    );
  } catch {
    return {};
  }
};

const env = readEnv(ROOT);
const TOKEN = env.TELEGRAM_BOT_TOKEN ?? "";
const API = (env.TELEGRAM_API_ROOT || "https://api.telegram.org").replace(/\/+$/, "");
const CHAT = process.env.NAZORAT_CHAT_ID || (env.TELEGRAM_ADMIN_IDS ?? "").split(/[,\s]+/)[0];
const PUBLIC = (env.MINIAPP_URL ?? "").replace(/\/+$/, "");

async function telegram(token, method, body) {
  const res = await fetch(`${API}/bot${token}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
    signal: AbortSignal.timeout(10_000),
  });
  return res.json();
}

// Asosiy botning tokeni ishlamay qolsa, xabar shu odam admin bo'lgan do'kon boti orqali ketadi
let spareTokens = [];

// Xabar: yetmasa false (keyingi daqiqada qayta uriniladi). Xato matnida token bo'lishi mumkin, shuning uchun yozilmaydi
async function tell(text) {
  for (const token of [TOKEN, ...spareTokens.slice(0, 2)]) {
    try {
      const r = await telegram(token, "sendMessage", { chat_id: CHAT, text });
      if (r.ok) return true;
      console.error(`Xabar yuborilmadi: ${r.description}`);
    } catch {
      console.error("Xabar yuborilmadi: Telegram bilan aloqa yo'q");
      return false;
    }
  }
  return false;
}

// null = PM2'ning o'zi ishlamayapti. Bunda `pm2 jlist` chaqirilmaydi: u yangi, bo'sh PM2 ochib yuborardi
async function processes() {
  try {
    process.kill(Number(readFileSync(path.join(PM2_HOME, "pm2.pid"), "utf8")), 0);
  } catch (e) {
    if (e.code !== "EPERM") return null;
  }
  const { stdout } = await promisify(execFile)(PM2, ["jlist"], { env: { ...process.env, PM2_HOME }, timeout: 20_000, maxBuffer: 50e6 });
  const line = stdout.split("\n").find((l) => l.startsWith("[{") || l.trim() === "[]");
  if (!line) throw new Error("pm2 jlist javobi tushunarsiz");
  return JSON.parse(line).map((p) => ({ name: p.name, status: p.pm2_env.status, restarts: p.pm2_env.restart_time ?? 0, dir: p.pm2_env.pm_cwd }));
}

async function opens(base) {
  try {
    const res = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(15_000) });
    return res.ok ? null : res.status === 503 ? "baza javob bermayapti" : `xato qaytaryapti (${res.status})`;
  } catch {
    return "javob bermayapti";
  }
}

// Sayt server ichidan ham, internetdan ham tekshiriladi: qayerda uzilgani ko'rinsin
async function siteProblem() {
  const [inside, outside] = await Promise.all([opens(SITE_LOCAL), PUBLIC ? opens(PUBLIC) : null]);
  if (inside) return inside;
  return outside ? "server ichida ishlayapti, lekin internetdan ochilmayapti (nginx, domen yoki sertifikat)" : null;
}

// Bot PM2'da yoniq bo'lsa ham xabarlarni olmayotgan bo'lishi mumkin: Telegram'da olinmagan xabarlar yig'ilib qoladi
async function botProblem(token) {
  if (!token) return null;
  try {
    const r = await telegram(token, "getWebhookInfo");
    if (r.error_code === 401 || r.error_code === 404) return { text: "tokeni ishlamayapti", need: FAILS };
    if (r.ok && r.result.pending_update_count > 0) return { text: "yoniq, lekin xabarlarga javob bermayapti", need: STUCK_FAILS };
  } catch {
    // Telegram bilan aloqa yo'q: bot aybdormi, bilib bo'lmaydi
  }
  return null;
}

// Do'kon botlari asosiy botga shu port orqali yuboradi. Port hali biror marta ochilmagan bo'lsa (yangilash paytidagi
// eski bot), xabar berilmaydi
async function gateProblem(row, wasOpen) {
  const why = await opens(SHOP_GATE || `http://127.0.0.1:${env.SHOP_API_PORT || 3222}`);
  row.gate = !why || wasOpen;
  return why && wasOpen ? { text: "yoniq, lekin do'kon botlaridan hech narsa qabul qilmayapti", need: FAILS } : null;
}

const readState = () => {
  try {
    return JSON.parse(readFileSync(STATE, "utf8"));
  } catch {
    return {};
  }
};

// Natija: [{ name, label, problem: { text, need } | null, restarts }]
async function check(state, now) {
  const list = await processes().catch((e) => {
    console.error("PM2 javob bermadi:", e.message);
    return null;
  });
  if (!list) return [{ name: "pm2", label: "PM2 (hamma bot va sayt)", problem: { text: "ishlamayapti", need: FAILS } }];

  const shops = list.filter((p) => ![SITE, MAIN].includes(p.name) && readEnv(p.dir).SHOP_ID);
  spareTokens = shops.map((p) => readEnv(p.dir)).filter((e) => e.BOT_TOKEN && (e.ADMIN_IDS ?? "").split(/[,\s]+/).includes(CHAT)).map((e) => e.BOT_TOKEN);
  const known = Object.keys(state).filter((n) => state[n].shop);
  const names = [SITE, MAIN, ...new Set([...shops.map((p) => p.name), ...known])];
  const results = await Promise.all(
    names.map(async (name) => {
      const p = list.find((x) => x.name === name);
      const label = name === SITE ? "Sayt" : name === MAIN ? "Asosiy bot (sukuna-bot)" : `Do'kon boti: ${name}`;
      const row = { name, label, shop: ![SITE, MAIN].includes(name), problem: null };
      if (!p) return { ...row, problem: { text: "PM2 ro'yxatida yo'q", need: FAILS } };
      row.restarts = [...(state[name]?.restarts ?? []).filter(([at, n]) => now - at < 10 * MINUTE && n <= p.restarts), [now, p.restarts]];
      if (p.status !== "online" && p.status !== "launching") return { ...row, problem: { text: `to'xtagan (${p.status})`, need: FAILS } };
      if (p.restarts - row.restarts[0][1] >= LOOP_RESTARTS) return { ...row, problem: { text: "yiqilib, qayta-qayta yonyapti", need: 1 } };
      if (name === SITE) {
        const text = await siteProblem();
        return { ...row, problem: text && { text, need: FAILS } };
      }
      if (name === MAIN) {
        const gate = await gateProblem(row, !!state[name]?.gate);
        return { ...row, problem: (await botProblem(TOKEN)) ?? gate };
      }
      return { ...row, problem: await botProblem(readEnv(p.dir).BOT_TOKEN) };
    }),
  );
  return [{ name: "pm2", label: "PM2 (hamma bot va sayt)", problem: null }, ...results];
}

const clock = (at) => new Intl.DateTimeFormat("ru-RU", { timeZone: "Asia/Tashkent", hour: "2-digit", minute: "2-digit" }).format(at);
function lasted(ms) {
  const m = Math.max(1, Math.round(ms / MINUTE));
  return m < 60 ? `${m} daqiqa` : `${Math.floor(m / 60)} soat ${m % 60} daqiqa`;
}

async function run() {
  const now = Date.now();
  const state = readState();
  const results = await check(state, now);
  const next = {};
  const down = [];
  const up = [];
  for (const r of results) {
    const old = state[r.name] ?? {};
    const row = { shop: r.shop, restarts: r.restarts, gate: r.gate ?? old.gate };
    if (r.problem) {
      row.fails = (old.fails ?? 0) + 1;
      row.since = old.since ?? now;
      row.told = old.told;
      // Ro'yxatdan ataylab o'chirilgan bot: bir kundan keyin unutiladi
      if (r.shop && !r.restarts && row.told && now - row.since > 24 * 60 * MINUTE) continue;
      if (!row.told && row.fails >= r.problem.need) down.push({ ...r, row });
    } else if (old.told) {
      row.told = old.told; // tiklanish xabari yetguncha eslab turiladi
      row.since = old.since;
      up.push({ ...r, row });
    }
    next[r.name] = row;
  }
  // PM2 o'chiq payt botlar tekshirilmaydi: ular haqidagi eslatma yo'qolmasin
  if (results.length === 1) for (const n of Object.keys(state)) next[n] ??= state[n];

  if (down.length) {
    const lines = down.map((d) => `• ${d.label}: ${d.problem.text} (${clock(d.row.since)} dan beri)`);
    if (await tell(`🔴 Ishlamay qoldi\n\n${lines.join("\n")}\n\nTiklangach yana yozaman.`)) for (const d of down) d.row.told = true;
  }
  if (up.length) {
    const lines = up.map((u) => `• ${u.label}: ${lasted(now - u.row.since)} ishlamadi`);
    if (await tell(`🟢 Yana ishlayapti\n\n${lines.join("\n")}`)) for (const u of up) u.row.told = u.row.since = undefined;
  }
  writeFileSync(`${STATE}.yangi`, JSON.stringify(next), { mode: 0o600 });
  renameSync(`${STATE}.yangi`, STATE);
}

if (process.argv[2] === "--holat") {
  for (const r of await check(readState(), Date.now())) console.log(`${r.problem ? "🔴" : "🟢"} ${r.label}${r.problem ? `: ${r.problem.text}` : ""}`);
} else if (process.argv[2] === "--sinov") {
  const ok = await tell("✅ Nazorat ulandi. Bot yoki sayt to'xtab qolsa, shu yerga yozaman.");
  console.log(ok ? "Sinov xabari yetdi" : "Sinov xabari YETMADI");
  process.exitCode = ok ? 0 : 1;
} else {
  await run().catch((e) => {
    console.error("Nazorat xatosi:", e.message);
    process.exitCode = 1;
  });
}
