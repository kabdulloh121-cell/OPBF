# Serverga qo'yish (Ubuntu/Debian VPS)

Kerak: Node.js 20+, PostgreSQL (yoki Neon/Supabase), nginx, pm2, git. Subdomen A-yozuvi server IP'siga qaratilgan bo'lsin.

1. **Kod**: `git clone https://github.com/Aslbek3/sukuna_2.git && cd sukuna_2 && npm install`
2. **.env**: `cp .env.example .env`, `nano .env` va to'ldiring: `DATABASE_URL`, `MINIAPP_URL` (https subdomen), `REVALIDATE_SECRET` (`openssl rand -hex 24`), `NEXT_PUBLIC_BOT_USERNAME`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_ADMIN_IDS`, `SITE_INTERNAL_URL=http://localhost:3000`. Token faqat serverda turadi.
3. **Zaxira** (mavjud baza bo'lsa, majburiy): `./deploy/backup.sh`
4. **Build** (migratsiyani ham bajaradi): `npm run build`
5. **Ishga tushirish**: `pm2 start deploy/ecosystem.config.cjs && pm2 save && pm2 startup`
6. **nginx + https**: `deploy/nginx.conf.example` ni `/etc/nginx/sites-available/miniapp` ga nusxalab, domenni yozing, `ln -s` bilan yoqing, `sudo nginx -t && sudo systemctl reload nginx`, keyin `sudo certbot --nginx -d <subdomen>`.
7. **BotFather**: `/mybots` → bot → Bot Settings → Configure Mini App (yoki Menu Button) → `MINIAPP_URL`.
8. **Tekshirish** (haqiqiy Telegram'da): bot `/start`, Mini App ochilishi, Admin tabi (faqat superadmin), sotuvchi havolasi, telefon qo'shish, kanalga e'lon, «Sotuvchiga yozish».

## Nazorat: to'xtab qolsa Telegram'ga xabar

`deploy/nazorat.mjs` har daqiqada saytni (bazasi bilan), asosiy botni va PM2'dagi hamma do'kon botini tekshiradi. Ikki daqiqa ishlamasa, bitta xabar yuboradi, tiklansa yana bitta. Yangi do'kon boti o'zi ro'yxatga kiradi. Butun server yoki uning interneti o'chsa, xabar kelmaydi.

- Hozirgi holat: `node deploy/nazorat.mjs --holat`. Sinov xabari: `node deploy/nazorat.mjs --sinov`.
- Cron qatori fayl boshida yozilgan (`NAZORAT_CHAT_ID`: xabar boradigan Telegram ID, `PM2_HOME`: PM2 papkasi).

## Do'kon botlari

Do'kon botlari saytga ulanmaydi. Ular asosiy botga yuboradi: `http://127.0.0.1:3222` (`SHOP_API_PORT`), faqat shu serverning ichidan ochiladi, nginx'ga qo'shilmaydi. Bot to'xtab tursa, do'kon botlari o'zgarishlarni o'zida saqlab, keyin qayta yuboradi. Tekshirish: `curl -s http://127.0.0.1:3222/api/health`.

## Cheklovlar

- Do'kon botlaridan faqat JPEG, PNG va WebP rasm olinadi, turi faylning o'zidan aniqlanadi (`src/lib/image-type.ts`).
- Bitta manzildan bir daqiqada 3000 ta so'rov, shundan 600 tasi qidiruv (`src/proxy.ts`). Bitta do'kon kalitidan 60 ta e'lon va 200 ta boshqa so'rov (asosiy botda, `bot/shop-server.ts`). Oshsa, 429 qaytadi.
- Manzil nginx yozadigan `X-Forwarded-For` dan olinadi. nginx uni yozmasa, xaridorlar cheklanmaydi.

Yangilash: `git pull && npm install && ./deploy/backup.sh && npm run build && pm2 restart all`.
Loglar: `pm2 logs phone-bot`. Bir token bilan faqat bitta bot jarayoni bo'lsin.
