-- "Telefon savdo botlari" oilasidagi 7 ta mustaqil do'kon-botdan qaysi birida
-- joylangani (1-7, null = shu yerda to'g'ridan-to'g'ri qo'shilgan). Hozircha faqat
-- tuzilma, hech qanday jonli ulanish yo'q (kelajakda ishlatiladi).
ALTER TABLE "Product" ADD COLUMN "externalShopId" INTEGER;

CREATE INDEX "Product_externalShopId_idx" ON "Product"("externalShopId");
