-- CreateTable
CREATE TABLE "MailboxState" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "mailboxKey" TEXT NOT NULL,
    "lastUid" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" DATETIME NOT NULL
);

-- CreateIndex
CREATE UNIQUE INDEX "MailboxState_mailboxKey_key" ON "MailboxState"("mailboxKey");
