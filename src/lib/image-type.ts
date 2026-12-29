// Rasm turi yuboruvchining so'ziga qarab emas, faylning o'ziga qarab aniqlanadi. null = bu rasm emas (yoki qabul qilinmaydigan tur)
export function imageType(data: Uint8Array): "image/jpeg" | "image/png" | "image/webp" | null {
  const at = (offset: number, ...bytes: number[]) => bytes.every((b, i) => data[offset + i] === b);
  if (at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  return null;
}

// Brauzerga rasm sifatida beriladigan turlar. SVG — faqat namuna (seed) rasmlari
const SERVED = new Set(["image/jpeg", "image/png", "image/webp", "image/svg+xml"]);

export function imageHeaders(mimeType: string) {
  return {
    // Ilgari saqlangan begona tur (masalan text/html) sahifa bo'lib ochilmaydi
    "Content-Type": SERVED.has(mimeType) ? mimeType : "application/octet-stream",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    "Cache-Control": "public, max-age=31536000, immutable",
  };
}
