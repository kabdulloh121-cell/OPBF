-- O'sha do'konning o'z bazasidagi telefon ID'si ("Sotildi" xabarini to'g'ri Product'ga bog'lash uchun)
ALTER TABLE "Product" ADD COLUMN "externalPhoneId" INTEGER;

DROP INDEX IF EXISTS "Product_externalShopId_idx";
CREATE INDEX "Product_externalShopId_externalPhoneId_idx" ON "Product"("externalShopId", "externalPhoneId");

-- 7 ta mustaqil do'kon-botdan kelgan, hali tasdiqlanmagan e'lonlar navbati
CREATE TABLE "ExternalListing" (
    "id" TEXT NOT NULL,
    "shopId" INTEGER NOT NULL,
    "shopName" TEXT NOT NULL,
    "externalPhoneId" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "brand" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "price" INTEGER NOT NULL,
    "markupMode" TEXT NOT NULL,
    "markupAmount" INTEGER NOT NULL DEFAULT 0,
    "storage" TEXT,
    "ram" TEXT,
    "color" TEXT,
    "condition" TEXT,
    "screen" TEXT,
    "camera" TEXT,
    "battery" TEXT,
    "processor" TEXT,
    "installment" BOOLEAN NOT NULL DEFAULT false,
    "imageIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" TEXT NOT NULL DEFAULT 'pending',
    "productId" TEXT,
    "reviewedBy" BIGINT,
    "reviewedAt" TIMESTAMP(3),
    "notifiedMessages" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExternalListing_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ExternalListing_status_idx" ON "ExternalListing"("status");
CREATE INDEX "ExternalListing_shopId_externalPhoneId_idx" ON "ExternalListing"("shopId", "externalPhoneId");
