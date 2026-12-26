-- Dollarda qo'yilgan narx. price so'mda qolaveradi (kurs bo'yicha hisoblangan), eski telefonlarga ta'sir qilmaydi
ALTER TABLE "Product" ADD COLUMN "priceUsd" INTEGER, ADD COLUMN "oldPriceUsd" INTEGER;
ALTER TABLE "ExternalListing" ADD COLUMN "currency" TEXT NOT NULL DEFAULT 'UZS';
