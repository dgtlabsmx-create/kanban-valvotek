-- CreateTable
CREATE TABLE "EmailSyncWindow" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "mailboxKey" TEXT NOT NULL,
    "lastRefreshAt" DATETIME NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateIndex
CREATE UNIQUE INDEX "EmailSyncWindow_mailboxKey_key" ON "EmailSyncWindow"("mailboxKey");
