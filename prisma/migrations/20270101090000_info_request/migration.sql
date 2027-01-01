-- «Ma'lumotnoma»: admin havola beradi, mijoz naqd/muddatli to'lov va davomiga javob beradi. Mavjud jadvallarga tegmaydi
CREATE TABLE "InfoRequest" (
    "id" TEXT NOT NULL,
    "createdBy" BIGINT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'new',
    "telegramId" BIGINT,
    "username" TEXT,
    "payment" TEXT,
    "answers" JSONB NOT NULL DEFAULT '{}',
    "messages" JSONB NOT NULL DEFAULT '[]',
    "answeredAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InfoRequest_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "InfoRequest_telegramId_status_idx" ON "InfoRequest"("telegramId", "status");
CREATE INDEX "InfoRequest_status_answeredAt_idx" ON "InfoRequest"("status", "answeredAt");
