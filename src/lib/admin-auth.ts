import "server-only";

import { telegramUserId } from "./init-data";

function adminIds() {
  return new Set(
    (process.env.TELEGRAM_ADMIN_IDS ?? "")
      .split(/[,\s]+/)
      .filter(Boolean)
      .map(Number)
      .filter(Number.isSafeInteger),
  );
}

export const isAdminId = (id: number) => adminIds().has(id);

// initData haqiqiy va foydalanuvchi superadmin ekanini tekshiradi
export function verifyAdmin(initData: string | null | undefined): boolean {
  const id = telegramUserId(initData);
  return id !== null && isAdminId(id);
}
