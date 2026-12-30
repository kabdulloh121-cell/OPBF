-- Mijozlar anketasi: xaridor botda to'ldiradi, admin ko'radi. Mavjud jadvallarga tegmaydi
CREATE TABLE "CustomerForm" (
    "telegramId" BIGINT NOT NULL,
    "name" TEXT NOT NULL DEFAULT '',
    "username" TEXT,
    "phone" TEXT,
    "district" TEXT,
    "wanted" TEXT,
    "budget" TEXT,
    "sentAt" TIMESTAMP(3),
    "draft" JSONB,
    "notifiedAt" TIMESTAMP(3),
    "notifiedMessages" JSONB NOT NULL DEFAULT '[]',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CustomerForm_pkey" PRIMARY KEY ("telegramId")
);

CREATE INDEX "CustomerForm_sentAt_idx" ON "CustomerForm"("sentAt");
