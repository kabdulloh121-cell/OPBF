// Xaridor "Sotuvchiga yozish" bosganda ochiladigan yagona Telegram username (Setting jadvalida).
// Bo'sh bo'lsa, telefon egasining (Member) username'i ishlatiladi: eski ma'lumotlar buzilmaydi.
export const CONTACT_KEY = "contactUsername";

type SettingReader = {
  setting: { findUnique(args: { where: { key: string } }): Promise<{ value: string } | null> };
};

export async function getContactUsername(db: SettingReader): Promise<string | null> {
  const row = await db.setting.findUnique({ where: { key: CONTACT_KEY } });
  const v = row?.value?.trim().replace(/^@/, "");
  return v ? v : null;
}

// Har bir kanal e'loni oxiridagi doimiy qatorlar (botda «📝 Post sozlamalari»)
export const POST_SHOP_KEY = "postShop";
export const POST_PHONE_KEY = "postPhone";
export type Footer = { shop: string | null; username: string | null; phone: string | null };

// fallback: aloqa username'i kiritilmagan bo'lsa, telefon egasining username'i
export async function getFooter(db: SettingReader, fallback: string | null): Promise<Footer> {
  const [shop, username, phone] = await Promise.all([
    db.setting.findUnique({ where: { key: POST_SHOP_KEY } }),
    getContactUsername(db),
    db.setting.findUnique({ where: { key: POST_PHONE_KEY } }),
  ]);
  return { shop: shop?.value || null, username: username ?? fallback, phone: phone?.value || null };
}
