-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_MailboxState" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "mailboxKey" TEXT NOT NULL,
    "lastUid" INTEGER NOT NULL DEFAULT 0,
    "activatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSyncAt" DATETIME,
    "isActivated" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" DATETIME NOT NULL
);
INSERT INTO "new_MailboxState" ("id", "lastUid", "mailboxKey", "updatedAt") SELECT "id", "lastUid", "mailboxKey", "updatedAt" FROM "MailboxState";
DROP TABLE "MailboxState";
ALTER TABLE "new_MailboxState" RENAME TO "MailboxState";
CREATE UNIQUE INDEX "MailboxState_mailboxKey_key" ON "MailboxState"("mailboxKey");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
