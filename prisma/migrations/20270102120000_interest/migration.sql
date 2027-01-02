-- Xaridorlar qiziqishi: ko'rilgan telefonlar va topilmagan qidiruvlar. Mavjud jadvallarga tegmaydi
CREATE TABLE "Interest" (
    "day" DATE NOT NULL,
    "kind" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "visitor" TEXT NOT NULL,
    "label" TEXT NOT NULL,

    CONSTRAINT "Interest_pkey" PRIMARY KEY ("day", "kind", "key", "visitor")
);
