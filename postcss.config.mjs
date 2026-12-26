// webpack bilan build qilinganda (`next build --webpack`, VPS'dagi Turbopack worker-spawn
// bagi tufayli) Tailwind faqat shu PostCSS plagini orqali ishlaydi — next.config.ts dagi
// `turbopack.rules` faqat Turbopack build uchun, webpack'ga ta'sir qilmaydi.
const config = {
  plugins: ["@tailwindcss/postcss"],
};

export default config;
