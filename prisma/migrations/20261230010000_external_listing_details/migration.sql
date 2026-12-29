-- Do'kon botidan kelgan to'liq javoblar (holat, komplekt, kafolat, IMEI...). Eski e'lonlarda bo'sh qoladi
ALTER TABLE "ExternalListing" ADD COLUMN "details" JSONB;
