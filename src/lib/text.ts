// Kiritilgan qiymatlarni tahlil qilish (Telegram'ga bog'liq emas, alohida sinash mumkin)

// Telefon nomidan brendni taxmin qilish
const BRAND_HINTS: [RegExp, string][] = [
  [/\b(iphone|apple|ipad)\b/i, "Apple"],
  [/\b(samsung|galaxy)\b/i, "Samsung"],
  [/\b(xiaomi|redmi|poco|mi)\b/i, "Xiaomi"],
  [/\b(pixel|google)\b/i, "Google"],
  [/\b(honor)\b/i, "Honor"],
  [/\b(huawei)\b/i, "Huawei"],
  [/\b(realme)\b/i, "Realme"],
  [/\b(oppo)\b/i, "Oppo"],
  [/\b(vivo)\b/i, "Vivo"],
  [/\b(tecno)\b/i, "Tecno"],
  [/\b(infinix)\b/i, "Infinix"],
  [/\b(oneplus)\b/i, "OnePlus"],
  [/\b(nokia)\b/i, "Nokia"],
  [/\b(motorola|moto)\b/i, "Motorola"],
];

export function guessBrand(name: string): string | null {
  for (const [re, brand] of BRAND_HINTS) if (re.test(name)) return brand;
  return null;
}

// "/api/images/<id>" -> "<id>"
export function imageIdFromUrl(url: string): string | null {
  const m = /^\/api\/images\/([A-Za-z0-9_-]+)$/.exec(url);
  return m ? m[1] : null;
}

// Telegram username: "@name", "name" yoki "https://t.me/name" -> "name"
export function parseUsername(input: string): string | null {
  const v = input.trim().replace(/^https?:\/\/(t\.me|telegram\.me)\//i, "").replace(/^@/, "").replace(/[/?#].*$/, "");
  return /^[A-Za-z][A-Za-z0-9_]{4,31}$/.test(v) ? v : null;
}
