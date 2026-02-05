import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import crypto from "crypto";
import { prisma } from "../prisma";
import { rfqFilter } from "./rfqFilter";

type SyncResult = {
  processed: number;
  ignored: number;
  errors: number;
  lastUidBefore: number;
  lastUidAfter: number;
  fetched: number;
};

type ImapConfig = {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  mailbox: string;
  pollSeconds: number;
};

let isSyncing = false;

const getImapConfig = (): ImapConfig | null => {
  const host = process.env.IMAP_HOST ?? "";
  const user = process.env.IMAP_USER ?? "";
  const pass = process.env.IMAP_PASS ?? "";
  if (!host || !user || !pass) {
    return null;
  }
  const port = Number(process.env.IMAP_PORT ?? "993") || 993;
  const secure = (process.env.IMAP_SECURE ?? "true").toLowerCase() !== "false";
  const mailbox = process.env.IMAP_MAILBOX ?? "INBOX";
  const pollSeconds = Number(process.env.IMAP_POLL_SECONDS ?? "60") || 60;
  return { host, port, secure, user, pass, mailbox, pollSeconds };
};

const buildFingerprint = (input: {
  subject: string;
  senderEmail: string;
  receivedAt: Date;
  attachmentCount: number;
}) => {
  const raw = `${input.subject.trim().toLowerCase()}|${input.senderEmail.toLowerCase()}|${input.receivedAt.toISOString()}|${input.attachmentCount}`;
  return crypto.createHash("sha256").update(raw).digest("hex");
};

const markSeen = async (client: ImapFlow, uid: number) => {
  try {
    await client.messageFlagsAdd(uid, ["\\Seen"]);
  } catch (error) {
    console.warn("[imap] failed to mark seen", uid);
  }
};

const processMessage = async (client: ImapFlow, uid: number, mailbox: string) => {
  const message = await client.fetchOne(uid, { source: true, envelope: true, flags: true });
  if (!message?.source) return { processed: false, ignored: false };

  const parsed = await simpleParser(message.source);
  const subject = parsed.subject ?? "";
  const from = parsed.from?.value?.[0];
  const senderName = from?.name ?? "";
  const senderEmail = from?.address ?? "";
  const receivedAt = parsed.date ?? new Date();
  const text = parsed.text ?? parsed.html ?? "";
  const attachments = parsed.attachments ?? [];

  const messageId = parsed.messageId ?? "";
  const attachmentCount = attachments.length;

  if (messageId) {
    const existing = await prisma.emailProcessed.findUnique({
      where: { messageId }
    });
    if (existing) {
      await markSeen(client, uid);
      return { processed: false, ignored: true };
    }
  }

  const fingerprint = messageId
    ? null
    : buildFingerprint({ subject, senderEmail, receivedAt, attachmentCount });

  if (fingerprint) {
    const existing = await prisma.emailProcessed.findUnique({
      where: { fingerprint }
    });
    if (existing) {
      await markSeen(client, uid);
      return { processed: false, ignored: true };
    }
  }

  const filterResult = rfqFilter({
    subject,
    body: text,
    fromEmail: senderEmail,
    attachments: attachments.map((attachment) => ({ filename: attachment.filename }))
  });

  if (!filterResult.passed) {
    await prisma.emailProcessed.create({
      data: {
        messageId: messageId || null,
        fingerprint: fingerprint || null,
        mailbox
      }
    });
    await markSeen(client, uid);
    return { processed: false, ignored: true };
  }

  await prisma.card.create({
    data: {
      subject,
      senderName,
      senderEmail,
      receivedAt,
      status: "NEW",
      source: "EMAIL"
    }
  });

  await prisma.emailProcessed.create({
    data: {
      messageId: messageId || null,
      fingerprint: fingerprint || null,
      mailbox
    }
  });

  await markSeen(client, uid);
  return { processed: true, ignored: false };
};

export const syncImapOnce = async (): Promise<SyncResult> => {
  const config = getImapConfig();
  if (!config) {
    console.warn("[imap] missing config, skipping sync");
    return {
      processed: 0,
      ignored: 0,
      errors: 1,
      lastUidBefore: 0,
      lastUidAfter: 0,
      fetched: 0
    };
  }

  const mailboxKey = `${config.user}|${config.mailbox}`;
  const mailboxState = await prisma.mailboxState.findUnique({
    where: { mailboxKey }
  });
  const lastUidBefore = mailboxState?.lastUid ?? 0;

  if (isSyncing) {
    return {
      processed: 0,
      ignored: 0,
      errors: 0,
      lastUidBefore,
      lastUidAfter: lastUidBefore,
      fetched: 0
    };
  }

  isSyncing = true;
  console.log(`[imap] Sync start: lastUid=${lastUidBefore}`);
  const client = new ImapFlow({
    host: config.host,
    port: config.port,
    secure: config.secure,
    logger: false,
    auth: {
      user: config.user,
      pass: config.pass
    }
  });

  let processed = 0;
  let ignored = 0;
  let errors = 0;
  let fetched = 0;
  let lastUidAfter = lastUidBefore;

  try {
    await client.connect();
    await client.mailboxOpen(config.mailbox);
    const searchQuery = { uid: `${lastUidBefore + 1}:*` };
    const uids = await client.search(searchQuery);
    const sortedUids = [...uids].sort((a, b) => a - b);
    fetched = sortedUids.length;
    if (fetched > 0) {
      console.log(
        `[imap] Fetched ${fetched} emails (UID ${sortedUids[0]}..${
          sortedUids[sortedUids.length - 1]
        })`
      );
    } else {
      console.log("[imap] Fetched 0 emails");
    }

    for (const uid of sortedUids) {
      try {
        const result = await processMessage(client, uid, config.mailbox);
        if (result.processed) processed += 1;
        if (result.ignored) ignored += 1;
        lastUidAfter = Math.max(lastUidAfter, uid);
      } catch (error) {
        errors += 1;
        console.error("[imap] error processing uid", uid, error);
      }
    }
    console.log(`[imap] Processed ${processed}, ignored ${ignored}`);
  } catch (error) {
    errors += 1;
    console.error("[imap] sync error", error);
  } finally {
    isSyncing = false;
    try {
      await client.logout();
    } catch (error) {
      console.warn("[imap] logout error");
    }
  }

  if (lastUidAfter !== lastUidBefore) {
    await prisma.mailboxState.upsert({
      where: { mailboxKey },
      update: { lastUid: lastUidAfter },
      create: { mailboxKey, lastUid: lastUidAfter }
    });
  } else if (!mailboxState) {
    await prisma.mailboxState.create({
      data: { mailboxKey, lastUid: lastUidBefore }
    });
  }

  console.log(`[imap] Sync end: lastUid=${lastUidAfter}`);
  return { processed, ignored, errors, lastUidBefore, lastUidAfter, fetched };
};

export const startImapWorker = () => {
  console.warn("[imap] startImapWorker disabled; use POST /sync/email");
};
