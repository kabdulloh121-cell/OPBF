// Narx va valyuta: yozilgan matnni tushunish, tekshirish va ko'rsatish. Bot, Mini App va admin panel bitta qoidada ishlaydi.
import { formatPrice } from "./format";

export type Currency = "UZS" | "USD";
export type Money = { currency: Currency; value: number };

export const MIN_PRICE = 10_000;
export const MAX_PRICE = 2_000_000_000;
export const MIN_USD = 10;
export const MAX_USD = 20_000;
export const MIN_RATE = 5_000;
export const MAX_RATE = 50_000;

// Valyutasi yozilmagan va bundan kichik son so'mda telefon narxi bo'la olmaydi: dollar yoki «ming» tushib qolgan
export const SMALL_PRICE = 100_000;

const limits = { UZS: [MIN_PRICE, MAX_PRICE], USD: [MIN_USD, MAX_USD] } as const;

export function validMoney(m: Money) {
  const limit = limits[m.currency];
  return !!limit && Number.isInteger(m.value) && m.value >= limit[0] && m.value <= limit[1];
}

const USD_WORD = /\$|\busd\b|dol+[aoe]r\w*|дол+\p{L}*|у\.?\s?е\.?|\by\.?\s?e\b\.?/gu;
const SOM_WORD = /so['ʻʼ‘’`]?m|сўм|сум|sum|uzs/g;
const MILLION = /mln|million|млн/g;
const THOUSAND = /ming|минг|тыс|k\b/g;

// "12 500 000", "12.500.000", "1,200" -> butun son; "12,5" -> 12.5
function parseNumber(s: string): number | null {
  const t = s.replace(/\s/g, "");
  if (/^\d{1,3}([.,]\d{3})+$/.test(t)) return Number(t.replace(/[.,]/g, ""));
  return /^\d+([.,]\d+)?$/.test(t) ? Number(t.replace(",", ".")) : null;
}

// Natija: narx; { unclear } — valyutasi noaniq kichik son, odamdan so'rash kerak; null — tushunarsiz.
// "12,5 mln", "850 ming", "5 000 000 so'm" -> so'm; "350$", "$1,200", "350 dollar" -> dollar; "350", "1200" -> noaniq
export function parseMoney(input: string): Money | { unclear: number } | null {
  const has = (re: RegExp) => input.toLowerCase().search(re) >= 0;
  const usd = has(USD_WORD);
  const som = has(SOM_WORD);
  if (usd && som) return null;
  const mult = has(MILLION) ? 1_000_000 : has(THOUSAND) ? 1_000 : 1;
  const digits = input.toLowerCase().replace(USD_WORD, "").replace(SOM_WORD, "").replace(MILLION, "").replace(THOUSAND, "").trim();
  // "12,500 mln" kabi yozuvda vergul doim kasr belgisi
  const number = mult > 1 && /^\d+[.,]\d+$/.test(digits) ? Number(digits.replace(",", ".")) : parseNumber(digits);
  if (number === null) return null;
  const value = Math.round(number * mult);
  if (!usd && !som && mult === 1 && value < SMALL_PRICE) {
    return Number.isInteger(number) && moneyChoices(value).length ? { unclear: value } : null;
  }
  const money: Money = { currency: usd ? "USD" : "UZS", value };
  return validMoney(money) ? money : null;
}

// Noaniq son nimani anglatishi mumkin: 350 -> 350 $ yoki 350 000 so'm («ming» tushib qolgan)
export function moneyChoices(value: number): Money[] {
  const choices: Money[] = [
    { currency: "USD", value },
    { currency: "UZS", value: value * 1000 },
  ];
  return value >= 50 ? choices.filter(validMoney) : [];
}

export function parseRate(input: string): number | null {
  const value = parseNumber(input.toLowerCase().replace(SOM_WORD, "").trim());
  const rate = value === null ? 0 : Math.round(value);
  return rate >= MIN_RATE && rate <= MAX_RATE ? rate : null;
}

// Kurs bo'yicha so'mdagi taxminiy narx, 1 000 so'mgacha yaxlitlanadi
export const usdToSom = (usd: number, rate: number) => Math.round((usd * rate) / 1000) * 1000;

export const formatMoney = (m: Money) => (m.currency === "USD" ? `${formatPrice(m.value)} $` : `${formatPrice(m.value)} so'm`);

export type Priced = { price: number; priceUsd?: number | null };

export const ownMoney = (p: Priced): Money => (p.priceUsd ? { currency: "USD", value: p.priceUsd } : { currency: "UZS", value: p.price });

// "350 $ ≈ 4 445 000 so'm" yoki "5 000 000 so'm"
export const priceText = (p: Priced) => (p.priceUsd ? `${formatPrice(p.priceUsd)} $ ≈ ${formatPrice(p.price)} so'm` : `${formatPrice(p.price)} so'm`);
