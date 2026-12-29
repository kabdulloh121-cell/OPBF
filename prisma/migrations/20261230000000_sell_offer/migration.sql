-- «Telefonimni sotaman»: xaridor botda taklif qilgan telefonlar. Mavjud jadvallarga tegmaydi
CREATE TABLE "SellOffer" (
    "id" TEXT NOT NULL,
    "telegramId" BIGINT NOT NULL,
    "firstName" TEXT NOT NULL DEFAULT '',
    "username" TEXT,
    "phone" TEXT,
    "step" TEXT NOT NULL DEFAULT 'photos',
    "photos" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "model" TEXT,
    "storage" TEXT,
    "condition" TEXT,
    "price" INTEGER,
    "currency" TEXT,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "sentAt" TIMESTAMP(3),
    "reviewedBy" BIGINT,
    "reviewedAt" TIMESTAMP(3),
    "notifiedMessages" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SellOffer_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "SellOffer_telegramId_status_idx" ON "SellOffer"("telegramId", "status");
CREATE INDEX "SellOffer_status_sentAt_idx" ON "SellOffer"("status", "sentAt");
