# Telegram bot va Mini App

Tizim ikki qismdan iborat: **Mini App** (xaridorlar ko'radi, saytga hech kim kirmaydi) va **bot** (superadmin telefon qo'shadi va boshqaradi).

## Rollar

| Rol | Kim | Nima qila oladi |
| --- | --- | --- |
| **Superadmin** | `TELEGRAM_ADMIN_IDS` dagi odam | Telefon qo'shadi, narx/tavsifni o'zgartiradi, sotildi/o'chirish, kanal tugmasi, aloqa username'i |
| **Xaridor** | Boshqa hamma | Mini App'da ko'radi va «Sotuvchiga yozish» bosadi, botda «Telefonimni sotaman» orqali o'z telefonini taklif qiladi, xohlasa anketa to'ldiradi, admin yuborgan ma'lumotnoma havolasiga javob beradi |

Sotuvchilar va do'konlar yo'q: hamma telefonni bitta superadmin sotadi. Xaridor «Sotuvchiga yozish» ni bossa, **aloqa username'i**ga yoziladi.

## Qanday ishlaydi

1. Superadmin **➕ Yangi e'lon** orqali e'lon to'ldiradi (savollari va kanaldagi ko'rinishi do'kon botlari bilan bir xil). Telefon Mini App'ga qo'shiladi va (yoqilgan bo'lsa) umumiy kanalga e'lon tushadi.
2. Kanalga birinchi rasm va **«🛒 Olaman»** tugmasi chiqadi. Tugma bot chatini ochadi: bot o'sha telefonni rasmi va ma'lumotlari bilan yuboradi, ostida **«💬 Admin bilan bog'lanish»** (aloqa username'ining chati tayyor matn bilan ochiladi) va «🖼 Hamma rasmlar va batafsil» (Mini App'dagi telefon sahifasi). Aloqa username'i yo'q bo'lsa, tugma adminlarga xaridor haqida xabar yuboradi.
3. Mini App'da xaridor telefon sahifasidagi **«Sotuvchiga yozish»** ni bossa, aloqa username'ining Telegram chati ochiladi.

**Aloqa username'i**: ⚙️ Boshqaruv → «Aloqa username'ini o'zgartirish». O'zgarsa, Mini App va kanaldagi e'lonlar yangilanadi (kanalda sekin, fonda). Kiritilmagan bo'lsa, telefon egasining eski username'i ishlatiladi (eski ma'lumotlar buzilmaydi).

Superadmin huquqi faqat `TELEGRAM_ADMIN_IDS` dan olinadi: ID ro'yxatdan olib tashlanib, bot va Mini App qayta ishga tushirilsa, huquq ham yo'qoladi.

## Bo'lib to'lash hisoblagichi

Mini App → Admin → Sozlamalar → «Bo'lib to'lash shartlari»: har muddat (oy) uchun ustama foizini kiriting. Bu shartlar bo'lib to'lash yoqilgan hamma telefonga bir xil.

Bo'lib to'lash har telefon uchun ixtiyoriy va boshida o'chiq. Yoqish: «Tezkor» e'londa bot so'raydi, keyin esa botdagi 📋 Ro'yxat yoki Admin → Telefonlar orqali. Hisoblagich faqat hisoblaydi, to'lov qabul qilmaydi.

## Yangi e'lon

- **✍️ Qo'lda**: rasm → model → post matni → narx → tannarx. Menyusiz rasm yuborilsa, shu usul boshlanadi.
- **📱 Tezkor**: iOS yoki Android → rasm → xotira, RAM (faqat Android), holat, komplekt, IMEI va h.k. Savollar `bot/listing-fields.ts` da, do'kon botlaridan (`dokon-botlar`) olingan: u yerda o'zgarsa, bu yerda ham yangilang.
- Kanaldagi post ko'rinishi `src/lib/channel-post.ts` da. O'zgarsa, `bot/index.ts` dagi `POST_STYLE` ni oshiring: bot sotuvdagi e'lonlarni kanalda o'zi yangilaydi (har biri 3 soniya).
- Eski do'kon e'lonida xato yozuv bo'lsa: 📋 Ro'yxat → «Tavsifini o'zgartirish». `Komplekt: ...`, `Kafolat: ...`, `IMEI: ...` qatorlari oxirida tursa, postda xususiyatlar qatoriga chiqadi.
- Tannarx alohida jadvalda (`ProductCost`), faqat botda adminga ko'rinadi. Kanalga va Mini App'ga chiqmaydi.
- **📝 Post sozlamalari** (📣 Kanalga e'lon ichida va e'lonni ko'rib chiqishda): har post oxiridagi do'kon nomi, username va telefon. «🚚 Yetkazib berish» hamma telefonga bitta yozuv (boshida «O'zbekiston bo'ylab»), kanal postida va saytda chiqadi; `-` yozilsa o'chadi. Telefonning o'zida «Yo'q» tanlangan bo'lsa, «Yo'q» chiqadi.
- Kanal ulangan bo'lsa, 1024 belgidan uzun post joylanmaydi (Telegram chegarasi).

## «Telefonimni sotaman»

- Xaridor `/start` ostidagi tugmani bosadi: rasm (1–5) → model → xotira → holati → narx (yoki «Narxini siz ayting») → yuborish. Username'i yo'q odamdan telefon raqami so'raladi.
- Taklif hamma superadminga rasmlari bilan boradi: **Yozish**, **Kerak emas** (egasiga bot javob yozadi), **Sotib oldim, e'longa qo'yish** (rasm, model va xotira tayyor e'lon boshlanadi, tannarx va sotuv narxini admin yozadi). Birinchi bosgan admin hisoblanadi.
- Javobsiz takliflar «📨 Kutilayotgan e'lonlar»da turadi. Bir odam bir vaqtda 3 ta, bir kunda 5 ta taklif yubora oladi. Superadminda bu tugma chiqmaydi.

## Mijozlar anketasi

- Xaridor `/start` ostidagi «📝 Anketa to'ldirish»ni bosadi: ism → telefon raqami → tuman → qidirayotgan telefoni → puli → yuborish. Anketa ixtiyoriy. Ismdan boshqa savollarni o'tkazib yuborish mumkin, faqat username'i yo'q odam raqamini yozishi shart (aks holda u bilan bog'lanib bo'lmaydi).
- Bir odamda bitta anketa bo'ladi. U tugmani yana bossa, anketasini ko'radi, qaytadan to'ldiradi yoki o'chiradi.
- Anketa hamma superadminga xabar bo'lib boradi va «📝 Anketalar»da turadi (yangisi tepada, 5 tadan). Bir kun ichida qayta to'ldirilsa, yangi xabar bormaydi, eskisi yangilanadi. Kod: `bot/customer-forms.ts`, jadval: `CustomerForm`.

## Ma'lumotnoma

- Superadmin «❓ Ma'lumotnoma»ni bosadi, ikkita tugma chiqadi: «🔗 Havola» (har bosilganda yangi havola) va «👥 Mijozlar» (javob berganlar ro'yxati).
- Havola bitta mijoz uchun: to'lov turini birinchi tanlagan odamniki bo'ladi, boshqalarga ochilmaydi. Javobsiz havola 30 kundan keyin o'chadi.
- Mijoz avval «Naqd» yoki «Muddatli to'lov»ni tanlaydi. Naqd: ism, raqam, tuman, telefon, puli. Muddatli: birinchi savol MIB qarzi («Bor» bo'lsa, muddatli to'lov berilmaydi, faqat naqd taklif qilinadi), keyin ism-familiya, raqam, tuman, telefon, boshlang'ich to'lov, necha oy (Admin → Sozlamalar'dagi bo'lib to'lash shartlaridan, kiritilmagan bo'lsa 3, 6, 12), pasport, tug'ilgan sana, karta raqami va unga ulangan telefon.
- Kartaning amal qilish muddati, CVV va SMS kod hech qachon so'ralmaydi.
- Pasport, tug'ilgan sana, karta va unga ulangan raqam bazada shifrlangan (`bot/secret-box.ts`). Kalit serverdagi `.info-key` faylida, bot uni o'zi yaratadi; u bazaga, zaxiraga va GitHub'ga tushmaydi. Fayl yo'qolsa, eski javoblardagi shu ma'lumotlarni o'qib bo'lmaydi: server ko'chirilsa, uni ham olib o'ting.
- Adminga bu ma'lumotlar yashirilgan holda boradi, «👁 Pasport va kartani ko'rish» ochadi, «🙈 Yashirish» yopadi. Mijozning o'zi yozgan xabar chatdan o'chiriladi. Bot logida pasport va karta raqami yashiriladi.
- «🗑 O'chirish» mijozni bazadan va adminlar chatidagi nusxalardan o'chiradi.
- To'xtatsa yoki boshqa ish boshlasa, havolani yana bosib shu joyidan davom etadi. Javoblar hamma superadminga boradi.
- «Anketalar»dan farqi: anketani mijoz o'zi boshlaydi. Kod: `bot/info-requests.ts` (savollar `QUESTIONS` va `STEPS`da), jadval: `InfoRequest`.

## Do'kon botlari

- 13 ta do'kon boti faqat shu bot bilan ishlaydi, saytga o'zi hech narsa yozmaydi (`bot/shop-server.ts`).
- Yangi telefon va sotuvdagi telefonning yangi narxi admin tasdiqlagach saytga chiqadi. Tasdiqlanguncha saytda eski narx turadi. Ustama saqlanadi.
- Bir do'konning kutayotgan narxlari bitta xabarga yig'iladi (8 tagacha): har birini alohida yoki hammasini birdan tasdiqlash mumkin. Narx yana o'zgarsa, o'sha xabar yangilanadi. Do'kon eski narxiga qaytarsa yoki telefon sotilsa, so'rov o'zi yopiladi.
- «Sotildi» va «Sotuvdan olindi» darhol bajariladi, adminlarga xabar boradi.
- Javobsiz so'rovlar «📨 Kutilayotgan e'lonlar»da turadi. Bot o'chib yonsa, yetmay qolgan so'rovlarni o'zi yuboradi.

## Dollar narxi

- Narxni so'mda (`12,5 mln`) yoki dollarda (`350$`) yozish mumkin. Valyutasiz kichik son (`350`, `1200`) yozilsa, bot so'mmi yoki dollarmi deb so'raydi.
- Kursni admin o'zi kiritadi: `/kurs`, ⚙️ Boshqaruv → «Dollar kursi» yoki Mini App → Admin → Sozlamalar. Kurs kiritilmaguncha dollarda narx qo'yib bo'lmaydi (bot shu joyda kursni so'raydi).
- Xaridor ikkala narxni ko'radi: `350 $ ≈ 4 235 000 so'm` (1 000 so'mgacha yaxlitlanadi). Filtr, tartiblash va bo'lib to'lash hisobi so'mdagi narx bo'yicha ishlaydi.
- Kurs o'zgarsa, dollarli telefonlarning so'mdagi narxi darhol, kanaldagi e'lonlari birin-ketin (har biri 3 soniya) yangilanadi. So'mda narxlangan telefonlar o'zgarmaydi. Kurs o'zgarishi «Chegirma» chiqarmaydi: chegirma dollardagi narx tushganda chiqadi.
- Do'kon-botlar asosiy botga narxni valyutasi bilan yuboradi (`currency: "USD"` bo'lsa, ustama ham dollarda). Yozilmasa, so'm deb olinadi; 100 000 dan kichik bo'lsa, narxni admin aniqlaydi.
- Navbatdagi e'lonning valyutasi almashsa, avtomatik ustama bekor bo'ladi: yakuniy narxni admin yozadi.

## Bir vaqtda ishlash va qayta ishga tushish

- Turli odamlarning xabarlari parallel bajariladi: bir admin rasm yuklayotganda boshqalar kutmaydi. Bitta odamning xabarlari esa yuborilgan tartibda bajariladi.
- Boshlangan, hali joylanmagan e'lon bazada (`BotDraft`) saqlanadi. Bot qayta ishga tushsa, suhbat to'xtagan joyidan davom etadi. Joylash paytida uzilgan bo'lsa, bot «Joylash» tugmasini qayta yuboradi. 7 kundan eski chala e'lon o'chiriladi.

## Kanalga e'lon: ulash, yoqish va o'chirish

Kanal ulash: 📣 Kanalga e'lon → «Kanal ulash» → «Kanalni tanlash». Telegram botni tanlangan kanalga o'zi admin qiladi, serverga tegish shart emas. Tugma ochilmasa, botni kanalga qo'lda admin qilib, `@kanal_nomi` ni yozish ham mumkin. Boshqa kanal ulansa, eski kanaldagi e'lonlar endi yangilanmaydi.

Yoqish/o'chirish ham shu yerda. O'chiq bo'lsa, telefon baribir Mini App'ga qo'shiladi, faqat kanalga e'lon qilinmaydi. Avval tushgan e'lonlar «Sotildi» va «O'chirish» da baribir yangilanadi.

## 1. Bot, kanal va Mini App'ni tayyorlash

1. [@BotFather](https://t.me/BotFather) ga `/newbot` yozing, **token**ni oling.
2. **Mini App**: BotFather → `/mybots` → botingiz → **Bot Settings → Configure Mini App** (yoki **Menu Button**) → Mini App manzili sifatida `MINIAPP_URL` ni (https, subdomen) kiriting. Shundan keyin `t.me/bot_username?startapp=...` havolalari Mini App'ni ochadi. Qisqa nom berib (`/newapp`) `t.me/bot/NOM` ko'rinishini ishlatsangiz, `.env` ga `MINIAPP_SHORT_NAME` ni yozing.
3. Kanalni bot ishga tushgach ulang: 📣 Kanalga e'lon → «Kanal ulash». Botga kerakli ruxsatlar: *Xabar joylash*, *Xabarlarni tahrirlash*, *Xabarlarni o'chirish*.
4. O'z Telegram ID raqamingiz: [@userinfobot](https://t.me/userinfobot). Uni `TELEGRAM_ADMIN_IDS` ga yozing.

## 2. Serverda `.env`

`.env.example` dagi hamma qiymatlarni to'ldiring (`MINIAPP_URL`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_ADMIN_IDS`, `REVALIDATE_SECRET`, `NEXT_PUBLIC_BOT_USERNAME`).

`REVALIDATE_SECRET` Mini App va bot uchun bitta bo'lishi kerak: bot o'zgartirish qilganda Mini App keshini darhol yangilaydi.

## 3. Yangilash va ishga tushirish (VPS)

```bash
cd /sayt/papkasi
git pull
npm install
# Avval bazadan zaxira nusxa oling (pg_dump)!
npx prisma migrate deploy   # yangi migratsiya bo'lsa (avval zaxira nusxa oling)
npm run build
pm2 restart phone-bazaar    # Mini App (nomi sizda boshqacha bo'lishi mumkin)

# Botni alohida jarayon sifatida:
pm2 start npm --name phone-bot -- run bot
pm2 save
pm2 logs phone-bot          # "Bot ishga tushdi: @..." chiqishi kerak
```

Mini App uchun domen/subdomen va **https** (Nginx + Let's Encrypt) kerak, Telegram http'ni qabul qilmaydi. Bot esa **long polling** bilan ishlaydi: webhook yoki ochiq port kerak emas. Bir token bilan faqat **bitta** bot jarayoni ishlashi kerak (aks holda Telegram 409 xato beradi).

## 4. Botdan foydalanish

Tugmalar xabar yozish maydoni ostidagi panelda turadi. E'lon to'ldirilayotganda panelda faqat «❌ Bekor qilish» qoladi, tugagach asosiy panel qaytadi. Asosiy panelni yozish maydonidagi to'rt katakli belgi yopadi va ochadi. Panel ham, belgi ham ko'rinmasa, `/start` yuboring.

| Tugma / buyruq | Kimga | Nima qiladi |
| --- | --- | --- |
| ➕ Yangi e'lon, `/yangi` | superadmin | Qo'lda yoki Tezkor → rasm → savollar → ko'rib chiqish → **Kanalga joylash** |
| 📋 Ro'yxat, `/royxat` | superadmin | Oxirgi 20 ta telefon: **Narxini o'zgartirish**, **Tavsifini o'zgartirish**, **Bo'lib to'lashni yoqish/o'chirish**, **Sotildi**, **Yana sotuvda**, **O'chirish** (kanal e'loni ham yangilanadi) |
| ⚙️ Boshqaruv | superadmin | Aloqa username'i va dollar kursi |
| 📣 Kanalga e'lon | superadmin | Kanal ulash yoki almashtirish, e'lonni yoqish/o'chirish |
| 🛍 Mini App | superadmin | Mini App'ni (Admin bo'limi bilan) ochadigan tugma yuboradi |
| 🛍 Telefonlarni ko'rish | xaridor | Mini App'ni ochadi |
| 💵 Telefonimni sotaman | xaridor | Telefonini adminlarga taklif qiladi |
| 📝 Anketa to'ldirish | xaridor | Ismi, raqami, tumani va qidirayotgan telefonini adminlarga qoldiradi |
| 📝 Anketalar | superadmin | Mijozlar anketalari |
| `/kurs`, `/kurs 12100` | superadmin | Dollar kursini o'zgartiradi |
| ℹ️ Yordam, `/help` | superadmin | Qisqa yo'riqnoma |
| Telefon nomini yozish | superadmin | Shu nom bo'yicha qidiradi |
| ❌ Bekor qilish, `/bekor` | superadmin | Joriy ishni bekor qiladi |

Rasmlar 1–10 ta, albom qilib yuborsa ham bo'ladi (oddiy rasm qilib, fayl emas). Narx: `12 500 000`, `12500000`, `12,5 mln`, `850 ming` yoki `350$`. Albomli e'longa Telegram tugma qo'yishga ruxsat bermaydi, shuning uchun havolalar matnda bo'ladi.
