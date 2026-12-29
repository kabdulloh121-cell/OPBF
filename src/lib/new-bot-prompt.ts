// "🏪 Botlar" → "➕ Yangi bot qo'shish" bosilganda, admin papka nomi/token/admin ID
// kiritgandan keyin shu matn tuziladi va Telegram xabari sifatida adminga beriladi.
// Admin shu matnni nusxalab, serverdagi Claude Code (yoki shunga o'xshash AI) chatiga
// tashlaydi — haqiqiy fayl/pm2 ishlarini O'SHA AI bajaradi, bu bot server fayllariga
// umuman tegmaydi. EXTERNAL_API_SECRET ataylab bu yerga yozilMAYDI (Telegram orqali
// maxfiy kalitni tarqatmaslik uchun) — AI har bot uchun alohida kalitni serverning
// o'zida yaratib, ikkala .env fayliga yozadi.
export function buildNewBotPrompt({
  folder,
  token,
  adminId,
  shopId,
}: {
  folder: string;
  token: string;
  adminId: number;
  shopId: number;
}) {
  return `Telefon savdo botlari oilasiga yangi (${shopId}-chi) botni qo'sh:

1. "/root/vps/claudeweb/workspace/mbromobile" asosiy nusxadan kerakli fayllarni (src/, scripts/, test/, README.md, NAMUNALAR.md, VPS-PROMPT.md, .gitignore, ecosystem.config.js, package.json, package-lock.json, .env.example) "/root/vps/claudeweb/workspace/${folder}" papkasiga nusxala, bo'sh data/ papka och.
2. package.json va ecosystem.config.js dagi nomni "${folder}" qil.
3. Yangi .env yoz:
   BOT_TOKEN=${token}
   ADMIN_IDS=${adminId}
   SHOP_ID=${shopId}
   SUKUNA_API_URL=http://127.0.0.1:3222
   EXTERNAL_API_SECRET=<"openssl rand -hex 32" bilan yangi kalit yarat. AYNAN SHU qiymatni /root/vps/claudeweb/sukuna/.env fayliga EXTERNAL_API_SECRET_${shopId}= qatori qilib ham yoz. Kalitni javobingda ko'rsatma>
4. npm22 ci bilan o'rnat (better-sqlite3 qurilishida xato chiqsa, /tmp/node22-shim trikidan foydalan — "workspace/telefon savdo botlar/CLAUDE.md"da yozilgan).
5. node22 --test test/*.test.js bilan tekshir — hammasi o'tishi kerak.
6. pm2 start ecosystem.config.js bilan ishga tushir, pm2 save qil.
7. "/root/vps/claudeweb/sukuna/src/lib/external-shops.ts" dagi EXTERNAL_SHOPS ro'yxatiga qo'sh: ${shopId}: "${folder}" (shundan keyin sukuna-site qayta build qilinib, sukuna-site va sukuna-bot --update-env bilan restart qilinsa, "🏪 Botlar" ro'yxatida to'g'ri nom chiqadi).
8. "workspace/telefon savdo botlar/CLAUDE.md"dagi jadval, "scripts/sync-src.sh" TARGETS va "scripts/status.sh" BOTS ro'yxatlariga, va asosiy "/root/vps/claudeweb/CLAUDE.md" botlar jadvaliga ham shu yangi botni qo'sh.`;
}
