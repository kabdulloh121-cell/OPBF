ALTER TABLE "Sale" ADD COLUMN "price" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Sale" ADD COLUMN "cost" INTEGER;
ALTER TABLE "Sale" ADD COLUMN "external" BOOLEAN NOT NULL DEFAULT false;

-- Eski yozuvlar uchun narx/tashqi-do'kon belgisini joriy Product'dan to'ldirish (bo'lsa).
-- Product o'chirilgan bo'lsa, price=0/external=false default holida qoladi (tannarx hech qachon bilib bo'lmaydi).
UPDATE "Sale" s
SET "price" = p."price", "external" = (p."externalShopId" IS NOT NULL)
FROM "Product" p
WHERE p."id" = s."productId";

UPDATE "Sale" s
SET "cost" = CASE WHEN c."currency" = 'USD' THEN NULL ELSE c."value" END
FROM "ProductCost" c
WHERE c."productId" = s."productId";
