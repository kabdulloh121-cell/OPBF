-- Hisobot botda ishga tushgach ham sayt eski kod bilan turgan: shu orada saytdan o'tgan sotuvlar
-- (admin paneli va do'kon botlari) narxsiz va do'kon belgisisiz yozilgan. Ular Product'dan to'ldiriladi.
UPDATE "Sale" s
SET "cost" = c."value"
FROM "ProductCost" c
WHERE c."productId" = s."productId" AND s."price" = 0 AND s."cost" IS NULL AND c."currency" <> 'USD';

UPDATE "Sale" s
SET "price" = p."price", "external" = (p."externalShopId" IS NOT NULL)
FROM "Product" p
WHERE p."id" = s."productId" AND s."price" = 0;
