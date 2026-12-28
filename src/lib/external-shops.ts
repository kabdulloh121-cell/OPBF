// "Telefon savdo botlari" oilasidagi 13 ta mustaqil do'kon-bot. ID'lar shu botlarning
// o'z `.env`idagi SHOP_ID bilan mos (workspace/telefon savdo botlar/CLAUDE.md'ga qarang).
export const EXTERNAL_SHOPS: Record<number, string> = {
  1: "mbromobile",
  2: "million-mobile",
  3: "quvaapplebot",
  4: "quvasamsungbot",
  5: "Telefonchiquvabot",
  6: "Quvabrendbot",
  7: "samsungchi",
  8: "Mobile market",
  9: "Sahiy mobile",
  10: "Magnitmobile",
  11: "Abu Mobile",
  12: "Imax Quva",
  13: "Master Quva",
};

export function shopName(shopId: number) {
  return EXTERNAL_SHOPS[shopId] ?? `Do'kon #${shopId}`;
}
