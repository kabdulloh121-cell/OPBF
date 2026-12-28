-- Do'kon botlaridagi kabi e'lon: qo'shimcha javoblar (Face ID, komplekt, IMEI...) va tannarx. Eski telefonlarga ta'sir qilmaydi
ALTER TABLE "Product" ADD COLUMN "details" JSONB;

CREATE TABLE "ProductCost" (
    "productId" TEXT NOT NULL,
    "value" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,

    CONSTRAINT "ProductCost_pkey" PRIMARY KEY ("productId")
);

ALTER TABLE "ProductCost" ADD CONSTRAINT "ProductCost_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;
