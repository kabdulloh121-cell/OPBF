// "Sotuvchiga yozish": sotuvchining Telegram lichkasini tayyor matn bilan ochadi.
export function productQuestion(p: { name: string; storage?: string | null; color?: string | null }) {
  return `Salom! ${p.name}${p.storage ? ` ${p.storage}` : ""}${p.color ? `, ${p.color}` : ""} haqida so'ramoqchi edim.`;
}

export function sellerChatUrl(username: string | null | undefined, text: string): string | null {
  if (!username) return null;
  return `https://t.me/${username}?text=${encodeURIComponent(text)}`;
}
