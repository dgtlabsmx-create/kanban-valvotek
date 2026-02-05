-- CreateTable
CREATE TABLE "EmailProcessed" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "messageId" TEXT,
    "processedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "mailbox" TEXT NOT NULL,
    "fingerprint" TEXT
);

-- CreateIndex
CREATE UNIQUE INDEX "EmailProcessed_messageId_key" ON "EmailProcessed"("messageId");

-- CreateIndex
CREATE UNIQUE INDEX "EmailProcessed_fingerprint_key" ON "EmailProcessed"("fingerprint");
