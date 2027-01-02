## 2027-01-02 — sotilgan telefon Mini App va kanalda «sotuvda» bo'lib qolmaydi
- **Nima:** (1) Mini App keshini yangilash (`refreshApp`) endi xato bo'lsa o'zi qayta urinadi: 15 soniya, 30, 1 daqiqa... 5 daqiqagacha, yangilanguncha. Bot ishga tushganda ham bir marta yangilaydi. (2) Kanal e'lonini tahrirlab bo'lmasa (botda ham, admin panelda ham), telefon navbatga tushadi (`src/lib/channel-resync.ts`, `Setting` jadvalidagi `channelResync` kaliti, migratsiya yo'q), bot uni har daqiqada hozirgi holati bilan qayta yangilaydi, bir soatdan keyin ham bo'lmasa adminlarga aytadi.
- **Nega:** avval ikkalasi ham bir marta urinilardi. Sayt qayta ishga tushayotganda yoki Telegram vaqtincha javob bermaganda sotilgan telefon Mini App'da 1 soatgacha, kanalda esa doim «sotuvda» ko'rinib qolardi, bot esa adminga «Saytda «Sotilgan» bo'ldi» deyaverardi.
- **Joylash:** migratsiya yo'q. Bot restart + sayt build va restart (admin paneldagi o'zgarish sayt kodida).
- **Qanday tekshirildi:** `tsc` va `eslint` toza; `npm test` (vaqtinchalik PostgreSQL, soxta Telegram) 119 dan 118 tasi o'tdi, yangi test: «Sotildi» kanalga yetmasa, keyin «SOTILDI» bo'ladi. Yiqilgan bittasi («yetkazib berish: hamma e'londa chiqadi...») o'zgarishsiz main'da ham shunday yiqiladi, alohida ishga tushirilsa o'tadi. Haqiqiy Telegram'da sinalmagan.

## 2027-01-02 — serverda yozilgan kod git'ga olindi: karta raqami so'ralmaydi, do'kon e'loni rasmini almashtirish
- **Nima:** serverdagi saqlanmagan 4 ta fayl alohida commit qilindi, keyin xatolari tuzatildi. «Ma'lumotnoma» karta raqami o'rniga faqat Ha/Yo'q so'raydi;
  tasdiq kutayotgan do'kon e'lonida «🖼 Rasmni almashtirish» tugmasi bor.
- **Tuzatildi:** eski javoblardagi karta raqami adminga shifr bo'lib chiqmaydi; so'ralmasa ham yozilgan karta raqami chatdan o'chadi; rasm
  kutilayotganda boshqa e'lon ochilsa, so'rovlar aralashmaydi; rasm almashayotganda e'lon tasdiqlansa, telefon rasmsiz qolmaydi.
- **Diqqat:** ilgari olingan to'liq karta raqamlari bazada shifrlangan holda turibdi. Do'kon e'lonni qayta yuborsa, admin qo'ygan rasm o'rniga do'konniki keladi.

## 2027-01-02 — «Xaridorlar qiziqishi»: admin statistikasida ko'rilgan va topilmagan telefonlar
- **Nima:** Mini App → Admin → Statistika: 7 va 30 kunda qaysi model necha kishi tomonidan ko'rilgan, necha kishi olmoqchi bo'lgan, nima qidirilib topilmagan.
- **Qanday:** `src/lib/interest.ts`, `Interest` jadvali. Sayt `POST /api/interest` orqali, bot «Olaman» bosilganda yozadi. Faqat Telegram imzolagan
  odam sanaladi, adminlar sanalmaydi. Ism va Telegram ID saqlanmaydi (kod bilan almashtiriladi), 90 kundan eskisi o'chadi.
- **Joylash:** MIGRATSIYA BOR (bitta yangi jadval) + `prisma generate` + sayt build + ikkala jarayonni restart.
- **Diqqat:** bot tokeni almashsa, odamlar kodi ham almashadi: o'sha davrda bitta odam ikki marta sanalishi mumkin.
- **Cheklov:** botdagi «Admin bilan bog'lanish» oddiy havola, uning bosilishini Telegram bildirmaydi; shuning uchun «Olaman»ning o'zi «olmoqchi» deb olinadi.

## 2027-01-02 — eski kanal postlariga premium emoji qo'yish skripti
- **Nima:** premium emoji faqat yangi yuborilgan yoki tahrirlangan xabarga qo'yiladi, eski kanal postlariga o'zi tegmaydi.
  `scripts/backfill-premium-emoji.ts` har bir postni hozirgi holati bilan qayta "edit" qiladi. Do'kon botlarida xuddi shu ish:
  dokon-botlar, `umumiy/scripts/backfill-premium-emoji.js`.
- **Birinchi ishga tushirish (serverda):** asosiy botda 32 postdan 31 tasi yangilandi, 1 tasi o'zgarishsiz, xato yo'q. 13 do'konda
  36 tasi yangilandi, 12 tasi xato: o'chirilgan post yoki uzilgan kanal, emojiga aloqasi yo'q.
- **Natija:** kanallarda premium emoji hali ko'rinmaydi (`premiumEmojiRights` da `"channel": false`), shaxsiy chatda ishlayapti.
  Kanal uchun botga Fragment username kerak.
- **Fragment username olingach:** skriptlarni IKKI MARTA ishga tushiring. `"channel": false` bunga xalaqit bermaydi: matn har safar
  sinab ko'riladi, o'tsa `true` bo'ladi, ikkinchi safar tugma belgilari ham almashadi.
- **Diqqat:** skriptlar foydalanuvchi so'rovi bilan saqlab qo'yildi, o'chirmang.

## 2027-01-01 — «Emojilar»: premium emojilar asosiy bot va 13 do'kon botida
- **Nima:** «⚙️ Boshqaruv» → «✨ Emojilar» yoki `/emojilar`. Emojilar bittalab chiqadi (`bot/emoji-list.ts`), admin premium emoji yoki ID yuboradi. Bitta ID hamma botga.
- **Qanday:** `bot/premium-emoji.ts` xabarni Telegram'ga yuborish paytida almashtiradi. Do'kon botlari ro'yxatni `POST /api/external/emojis` dan oladi. `Setting` jadvalida turadi, migratsiya yo'q.
- **Shart:** bot egasida Telegram Premium; kanalda ham chiqishi uchun Fragment username. Bo'lmasa oddiy emoji qoladi.
- **Diqqat:** bot matniga yangi emoji qo'shilsa, `bot/emoji-list.ts` ga ham qo'shing. Saytning admin panelidan tahrirlangan kanal postida emoji oddiy bo'ladi.

## 2026-12-31 — `.env` root nomidan tahrirlansa, egasini qaytarish kerak
- **Diqqat:** root nomidan saqlangan `.env` egasi `root:root` bo'lib qolishi mumkin. Shunda `claudeweb` uni o'qiy olmaydi va `node22: .env: not found` degan chalg'ituvchi xato chiqadi.
- **Yechim:** har safar tahrirdan keyin `chown claudeweb:claudeweb .env`.

## 2026-12-28 — 8-do'kon ("Mobile market") markaziy bot/saytga ulandi + sukuna-bot'da ham node22-shim tuzog'i topildi
- **Nima:** Yangi telefon savdo boti `Mobile market` (`SHOP_ID=8`, workspace/telefon
  savdo botlar oilasi) markaziy tizimga (`@Onlinephonerobot`) ulandi:
  `src/lib/external-shops.ts`ga `8: "Mobile market"` qo'shildi, `.env`ga
  `EXTERNAL_API_SECRET_8` yozildi (bot tarafdagi `.env` bilan bir xil qiymat).
  Shundan keyin ikkala jarayon ham qayta ishga tushirildi: `sukuna-bot`
  (`pm2 restart --update-env`, tsx orqali TS kodni to'g'ridan-to'g'ri o'qiydi —
  build shart emas) va `sukuna-site` (`next build --webpack` bilan qayta build
  + `pm2 restart --update-env`, chunki admin panelidagi do'kon nomi
  (`shopName()`) compiled bundle ichida).
- **Nega:** foydalanuvchi so'rovi — yangi botni "shu bot ichiga" (markaziy
  @Onlinephonerobot'ning "🏪 Botlar" ro'yxatiga) qo'shish kerak edi, oldingi
  sessiyada faqat kod o'zgartirilgan, build/restart qilinmagan edi.
- **MUHIM TOPILMA (tuzoq):** `sukuna-bot`ni oddiy `pm2 restart sukuna-bot
  --update-env` bilan ishga tushirish BOTNI YIQITDI (33 marta crash-loop,
  `node: bad option: --env-file=.env` xatosi bilan) — chunki jarayon
  `bash -c "node --env-file=.env ... tsx ... bot/index.ts"` ko'rinishida
  ishga tushirilgan va `node` so'zini PATH orqali topadi; tizimning eski
  Node v12.22.9'i `--env-file` flagini tushunmaydi. **2026-12-25'dagi
  "Diqqat" yozuvi bu tuzoqni faqat `sukuna-site` uchun hujjatlashtirgan
  edi — aslida `sukuna-bot` ham xuddi shu tarzda ishga tushirilgan va
  xuddi shu tuzoqqa ega ekani endi tasdiqlandi.** To'g'ri format:
  `PATH="/tmp/node22-shim:$PATH" pm2 restart sukuna-bot --update-env`
  (bir xil qoida `sukuna-site` uchun ham amal qiladi). **IKKALASI HAM —
  `sukuna-bot` VA `sukuna-site` — har doim shu shim bilan restart
  qilinishi kerak**, oddiy `pm2 restart <nom>` emas.
- **Qanday tekshirildi:** `sukuna-bot`ni shim bilan qayta ishga tushirgandan
  keyin loglarda yangi "Bot ishga tushdi: @Onlinephonerobot..." yozuvi
  (fayl mtime yangilangani bilan tasdiqlandi) va `pm2 describe` → `status:
  online`, `unstable restarts: 0`. `sukuna-site`: `next build --webpack`
  xatosiz (TypeScript tekshiruvi ham o'tdi), shim bilan restart, `curl
  http://127.0.0.1:3221/` → 200, error logda faqat eski (ahamiyatsiz)
  "package-lock.json ignored" ogohlantirishi, yangi xato yo'q. Ikkalasi
  ham `pm2 save` bilan saqlandi.
- **Diqqat (keyingi safar):** yangi do'kon-bot qo'shilganda (yoki
  `external-shops.ts`/`.env` o'zgarganda), `sukuna-bot` VA `sukuna-site`
  ikkalasini ham **albatta** `PATH="/tmp/node22-shim:$PATH"` bilan qayta
  ishga tushiring — oddiy `pm2 restart` ikkalasini ham yiqitadi. `sukuna-site`
  uchun bundan oldin `next build --webpack` ham kerak (kod/admin UI o'zgargan
  bo'lsa); `sukuna-bot` uchun build shart emas (tsx to'g'ridan-to'g'ri TS
  o'qiydi).

## 2026-12-25 — Mini App butunlay stilsiz chiqayotgan bug tuzatildi (Tailwind CSS webpack build bilan ishlamayotgan edi)

- **Nima:** `postcss.config.mjs` (yangi fayl) qo'shildi, `@tailwindcss/postcss@4.3.3` `npm22 install -D` bilan o'rnatildi (`package.json`/`package-lock.json` yangilandi). `.next` keshi to'liq tozalanib (`rm -rf .next`), `node22 node_modules/.bin/next build --webpack` bilan qayta build qilindi, `sukuna-site` PM2 jarayoni `PATH="/tmp/node22-shim:$PATH" pm2 restart sukuna-site --update-env` bilan qayta ishga tushirildi.
- **Nega:** Foydalanuvchi botning "🛍 Mini App" tugmasini bosganda rasm/narx/tugma noto'g'ri (stilsiz, yalang'och HTML) ko'rinayotganini skrinshot bilan ko'rsatdi. Sabab: bu loyiha VPS'dagi Node v12 worker-spawn bagi tufayli har doim `next build --webpack` (Turbopack emas) bilan build qilinadi, lekin `next.config.ts`dagi Tailwind CSS loader faqat `turbopack.rules` ichida yozilgan edi — bu sozlama FAQAT Turbopack build uchun ishlaydi, webpack uni butunlay e'tiborsiz qoldiradi. `postcss.config.*` fayli umuman yo'q edi, shuning uchun webpack build paytida Tailwind hech qachon ishga tushmagan — natijada chiqarilgan CSS faylida faqat shrift/rang o'zgaruvchilari (`@theme`) bor edi, lekin `rounded-3xl`, `bg-accent`, `object-contain` kabi haqiqiy dizayn sinflarining BIRORTASI yo'q edi. Bu muammo build paytida doim takrorlanadi (keyingi istalgan `next build --webpack` ham `postcss.config.mjs` bo'lmasa xuddi shunday siniq CSS chiqaradi).
- **Qanday tekshirildi:** Build oldidan `.next/static/css/*.css` faylida `grep -c "rounded-3xl"` → 0 (buzilgan holat tasdiqlandi). Tuzatishdan keyin yangi CSS faylida (`5c5164a77d2796bf.css`, eski `bfee36e9e29843c3.css`dan farqli hash) `rounded-3xl`/`bg-accent`/`object-contain`/`aspect-` hammasi ≥1 marta uchradi. Jonli saytda (`curl https://telefonuz.duckdns.org/`) yangi CSS fayl 200 bilan to'g'ri hajmda (23219 bayt) qaytdi, bosh sahifa va `/phones/one-plus-ace-5-12-256-oq` ikkalasi ham 200. `pm2 describe sukuna-site` → `unstable restarts: 0`, `pm2 save` bilan saqlandi.
- **Diqqat (keyingi safar):** `sukuna-site`ni **hech qachon** oddiy `pm2 restart sukuna-site --update-env` bilan ishga tushirmang — bu jarayon `bash -c "node node_modules/next/dist/bin/next start ..."` ko'rinishida ishga tushirilgan va `node` so'zini PATH orqali topadi; agar PATH'da `/tmp/node22-shim` oldinga qo'yilmasa, tizimning eski Node v12.22.9'i ishlatilib, `SyntaxError: Unexpected token '?'` bilan abadiy crash-loop qiladi. Har doim `PATH="/tmp/node22-shim:$PATH" pm2 restart sukuna-site --update-env` ishlating. Shuningdek, bu loyihada `next build` paytida `.next/` keshi eskirgan CSS/JS hash'larini saqlab qolishi mumkin — kod o'zgarishi (ayniqsa `postcss.config`/Tailwind bilan bog'liq) build natijasida ko'rinmasa, avval `rm -rf .next` bilan to'liq tozalab qayta build qiling.
