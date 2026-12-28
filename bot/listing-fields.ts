// Yangi e'lon savollari: matni, tartibi va tugmalari do'kon botlari bilan bir xil (dokon-botlar, mbromobile/src/bot.js).
// U yerda savol o'zgarsa, shu faylni ham yangilang.
import type { Draft } from "./drafts";

export type Answers = Record<string, string | null | undefined>;

export type Field = {
  key: string;
  label: string; // «Tahrirlash» tugmasidagi nomi
  ask: string | ((a: Answers) => string);
  options?: string[] | ((a: Answers) => string[]);
  required?: boolean;
  max?: number;
  unit?: "%" | "mAh"; // faqat son yozilsa, qo'shib qo'yiladi
  condition?: (a: Answers) => boolean; // bajarilmasa, savol berilmaydi
};

const STORAGE = ["16 GB", "32 GB", "64 GB", "128 GB", "256 GB", "512 GB", "1 TB", "2 TB"];
const RAM_IOS = ["3 GB", "4 GB", "6 GB", "8 GB", "12 GB"];
const RAM_ANDROID = ["1 GB", "2 GB", "3 GB", "4 GB", "6 GB", "8 GB", "12 GB", "16 GB", "24 GB"];
const WORKS = ["✅ Ishlaydi", "❌ Ishlamaydi"];
const YES_NO = ["Bor", "Yo'q"];
const IOS_MODELS = ["iPhone 11", "iPhone 12", "iPhone 13", "iPhone 13 Pro", "iPhone 14", "iPhone 14 Pro", "iPhone 15", "iPhone 15 Pro", "iPhone 16", "iPhone 16 Pro Max"];
const ANDROID_BRANDS = ["Samsung", "Xiaomi", "Redmi", "Poco", "Honor", "Vivo", "Oppo", "Realme", "Tecno", "Infinix"];

// iPhone modeli -> RAM va protsessor taklifi. Topilmasa, bot taklif qilmaydi
const APPLE_SPECS: Record<string, [ram: string, cpu: string]> = {
  iphone16promax: ["8 GB", "A18 Pro"],
  iphone16pro: ["8 GB", "A18 Pro"],
  iphone16plus: ["8 GB", "A18"],
  iphone16: ["8 GB", "A18"],
  iphone15promax: ["8 GB", "A17 Pro"],
  iphone15pro: ["8 GB", "A17 Pro"],
  iphone15plus: ["6 GB", "A16 Bionic"],
  iphone15: ["6 GB", "A16 Bionic"],
  iphone14promax: ["6 GB", "A16 Bionic"],
  iphone14pro: ["6 GB", "A16 Bionic"],
  iphone14plus: ["6 GB", "A15 Bionic"],
  iphone14: ["6 GB", "A15 Bionic"],
  iphone13promax: ["6 GB", "A15 Bionic"],
  iphone13pro: ["6 GB", "A15 Bionic"],
  iphone13: ["4 GB", "A15 Bionic"],
  iphone13mini: ["4 GB", "A15 Bionic"],
  iphone12promax: ["6 GB", "A14 Bionic"],
  iphone12pro: ["6 GB", "A14 Bionic"],
  iphone12: ["4 GB", "A14 Bionic"],
  iphone12mini: ["4 GB", "A14 Bionic"],
  iphone11promax: ["4 GB", "A13 Bionic"],
  iphone11pro: ["4 GB", "A13 Bionic"],
  iphone11: ["4 GB", "A13 Bionic"],
  iphonexsmax: ["4 GB", "A12 Bionic"],
  iphonexs: ["4 GB", "A12 Bionic"],
  iphonexr: ["3 GB", "A12 Bionic"],
  iphonex: ["3 GB", "A11 Bionic"],
  iphone8plus: ["3 GB", "A11 Bionic"],
  iphone8: ["2 GB", "A11 Bionic"],
  iphonese2022: ["4 GB", "A15 Bionic"],
  iphonese3: ["4 GB", "A15 Bionic"],
  iphonese2020: ["3 GB", "A13 Bionic"],
  iphonese2: ["3 GB", "A13 Bionic"],
};
const appleSpecs = (a: Answers) => APPLE_SPECS[(a.model ?? "").toLowerCase().replace(/[^a-z0-9]/g, "")];

const PRICE: Field = {
  key: "price",
  label: "Narxi",
  required: true,
  ask: "💰 Sotuv narxi? So'mda yoki dollarda. Masalan: 8 500 000, 8.5 mln yoki 350$",
};
const COST: Field = {
  key: "cost",
  label: "Tannarx",
  required: true,
  ask: "🔒 Tannarx — o'zingiz necha pulga olgansiz?\nBu faqat foydani hisoblash uchun, kanalga va Mini App'ga chiqmaydi.",
};
const STORAGE_FIELD: Field = { key: "storage", label: "Xotira", options: STORAGE, max: 20, ask: "💾 Xotira?" };
const COLOR: Field = { key: "color", label: "Rangi", max: 40, ask: "🎨 Rangi?" };

// Ikkala turda bir xil keladigan savollar
const CONDITION: Field[] = [
  {
    key: "condition",
    label: "Holati",
    options: ["Yangi (ochilmagan)", "Ideal 10/10", "Yaxshi", "O'rtacha"],
    max: 60,
    ask: "✨ Holati? Tanlang yoki o'zingiz yozing (masalan: 9/10).",
  },
  { key: "repaired", label: "Ta'mir", options: ["Yo'q", "Ha"], max: 60, ask: "🛠 Ta'mirlanganmi?" },
  {
    key: "repaired_detail",
    label: "Nimasi almashgan",
    max: 100,
    condition: (a) => a.repaired === "Ha",
    ask: "Nimasi almashgan? (masalan: ekran, batareya)",
  },
];
const KIT_TO_DELIVERY: Field[] = [
  { key: "kit", label: "Komplekt", options: ["Full komplekt", "Kam komplekt"], max: 20, ask: "📦 Karobka va komplekt?" },
  {
    key: "kit_detail",
    label: "Nimasi yo'q",
    max: 100,
    condition: (a) => a.kit === "Kam komplekt",
    ask: "Nimasi yo'q? (masalan: zaryadlovchi yo'q)",
  },
  {
    key: "imei_registered",
    label: "IMEI",
    options: ["Ha", "Yo'q"],
    max: 10,
    ask: "📄 IMEI ro'yxatdan o'tganmi? (to'liq raqamini yozmang, faqat Ha/Yo'q)",
  },
  PRICE,
  { key: "installment", label: "Bo'lib to'lash", options: YES_NO, max: 10, ask: "💳 Bo'lib to'lash bormi?" },
  { key: "delivery", label: "Yetkazish", options: YES_NO, max: 10, ask: "🚚 Yetkazib berish bormi?" },
];

const IOS_FIELDS: Field[] = [
  { key: "model", label: "Modeli", required: true, max: 40, options: IOS_MODELS, ask: "Modeli? (masalan: iPhone 13 Pro)" },
  STORAGE_FIELD,
  {
    key: "ram",
    label: "RAM",
    max: 20,
    ask: (a) => {
      const specs = appleSpecs(a);
      return specs
        ? `⚡️ RAM? Taklif qilaman: ${specs[0]} (${a.model} uchun odatiy). Tasdiqlang yoki boshqasini tanlang.`
        : "⚡️ RAM? Modelini aniqlay olmadim — o'zingiz tanlang yoki yozing.";
    },
    options: (a) => [...new Set([...(appleSpecs(a)?.slice(0, 1) ?? []), ...RAM_IOS])],
  },
  COLOR,
  { key: "battery", label: "Batareya", max: 10, unit: "%", ask: "🔋 Batareya sig'imi (Battery Health)? % da, masalan: 89" },
  ...CONDITION,
  { key: "faceid", label: "Face ID", options: WORKS, max: 20, ask: "🔐 Face ID ishlaydimi?" },
  { key: "truetone", label: "True Tone", options: WORKS, max: 20, ask: "True Tone ishlaydimi?" },
  ...KIT_TO_DELIVERY,
  {
    key: "processor",
    label: "Protsessor",
    max: 40,
    ask: (a) => {
      const specs = appleSpecs(a);
      return specs
        ? `🧠 Protsessor? Taklif qilaman: ${specs[1]} (${a.model} uchun odatiy). Tasdiqlang yoki o'zingiz yozing.`
        : "🧠 Protsessor? Modelini aniqlay olmadim — o'zingiz yozing (masalan: A15 Bionic).";
    },
    options: (a) => appleSpecs(a)?.slice(1) ?? [],
  },
  COST,
];

const ANDROID_FIELDS: Field[] = [
  { key: "model", label: "Modeli", required: true, max: 60, options: ANDROID_BRANDS, ask: "Brendi va modeli? (masalan: Samsung Galaxy S23)" },
  STORAGE_FIELD,
  { key: "ram", label: "RAM", options: RAM_ANDROID, max: 20, ask: "⚡️ RAM?" },
  COLOR,
  { key: "battery", label: "Batareya", max: 20, unit: "mAh", ask: "🔋 Batareya sig'imi? mAh da, masalan: 5000" },
  { key: "battery_condition", label: "Batareya holati", options: ["Zo'r", "Yaxshi", "O'rtacha", "Almashgan"], max: 40, ask: "🔋 Batareya holati?" },
  ...CONDITION,
  { key: "fingerprint", label: "Barmoq izi", options: WORKS, max: 20, ask: "👆 Barmoq izi skaneri ishlaydimi?" },
  ...KIT_TO_DELIVERY,
  {
    key: "processor",
    label: "Protsessor",
    options: ["Snapdragon", "Exynos", "Dimensity", "Helio"],
    max: 60,
    ask: "🧠 Protsessori? Aniq modeli bilan yozing (masalan: Snapdragon 8 Gen 3) — bir xil modelning protsessori turlicha bo'lishi mumkin, albatta aniq yozing.",
  },
  COST,
];

const MANUAL_FIELDS: Field[] = [
  {
    key: "model",
    label: "Modeli",
    required: true,
    max: 60,
    ask: "Telefon modelini yozing (masalan: OPPO Find X7 Ultra, iPhone 13 Pro). Postda katta harflar bilan chiqadi.",
  },
  {
    key: "description",
    label: "Matni",
    required: true,
    max: 3000,
    ask: "✍️ Post matnini butunlay o'zingiz yozing — xususiyatlar, tavsif, xohlagan tartibda.\n\nNarxni va aloqa (do'kon/@username/telefon) ma'lumotini bu yerga yozmang — ular pastda alohida qo'shiladi.",
  },
  PRICE,
  COST,
];

export const fieldsFor = ({ platform }: Pick<Draft, "platform">) =>
  platform === "android" ? ANDROID_FIELDS : platform === "ios" ? IOS_FIELDS : MANUAL_FIELDS;

export const optionsFor = (field: Field, answers: Answers) => (typeof field.options === "function" ? field.options(answers) : (field.options ?? []));

// «89» -> «89%», «5000» -> «5000 mAh»
export function withUnit(field: Field, text: string) {
  if (field.unit === "%") return text.replace(/^(\d{1,3})\s*%?$/, "$1%");
  if (field.unit === "mAh") return text.replace(/^(\d{3,6})\s*(?:mah)?$/i, "$1 mAh");
  return text;
}
