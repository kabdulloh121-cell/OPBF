-- Do'kon o'zgartirgan narxlar: admin tasdiqlaguncha shu yerda kutadi. Mavjud jadvallarga tegmaydi
CREATE TABLE "ExternalPriceBatch" (
    "id" TEXT NOT NULL,
    "shopId" INTEGER NOT NULL,
    "shopName" TEXT NOT NULL,
    "notifiedMessages" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExternalPriceBatch_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ExternalPriceChange" (
    "id" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "price" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "result" TEXT,
    "reviewedBy" BIGINT,
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExternalPriceChange_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ExternalPriceChange_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ExternalPriceBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "ExternalPriceBatch_shopId_createdAt_idx" ON "ExternalPriceBatch"("shopId", "createdAt");
CREATE INDEX "ExternalPriceChange_batchId_idx" ON "ExternalPriceChange"("batchId");
CREATE INDEX "ExternalPriceChange_status_idx" ON "ExternalPriceChange"("status");
CREATE INDEX "ExternalPriceChange_productId_status_idx" ON "ExternalPriceChange"("productId", "status");
