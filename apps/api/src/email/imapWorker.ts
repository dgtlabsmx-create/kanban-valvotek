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

type WindowSyncResult = {
  from: string;
  to: string;
  fetched: number;
  processed: number;
  ignored: number;
};

const TIME_ZONE = "America/Monterrey";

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

export const getImapConfig = (): ImapConfig | null => {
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

export const getMailboxKey = (config: ImapConfig) =>
  `${config.user.toLowerCase()}|${config.mailbox}`;

const buildFingerprint = (input: {
  subject: string;
  senderEmail: string;
  receivedAt: Date;
  attachmentCount: number;
}) => {
  const raw = `${input.subject.trim().toLowerCase()}|${input.senderEmail.toLowerCase()}|${input.receivedAt.toISOString()}|${input.attachmentCount}`;
  return crypto.createHash("sha256").update(raw).digest("hex");
};

const getTimeZoneOffsetMinutes = (date: Date, timeZone: string) => {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  });
  const parts = dtf.formatToParts(date);
  const map: Record<string, string> = {};
  for (const part of parts) {
    if (part.type !== "literal") map[part.type] = part.value;
  }
  const asUtc = Date.UTC(
    Number(map.year),
    Number(map.month) - 1,
    Number(map.day),
    Number(map.hour),
    Number(map.minute),
    Number(map.second)
  );
  return (asUtc - date.getTime()) / 60000;
};

const parseInputDate = (value: unknown) => {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") return null;
  const hasTz = /z$|[+-]\d{2}:?\d{2}$/i.test(value);
  if (hasTz) {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  const match = value.match(
    /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/
  );
  if (!match) return null;
  const [, y, m, d, hh, mm, ss] = match;
  const utcBase = new Date(
    Date.UTC(
      Number(y),
      Number(m) - 1,
      Number(d),
      Number(hh),
      Number(mm),
      Number(ss ?? "0")
    )
  );
  const offsetMinutes = getTimeZoneOffsetMinutes(utcBase, TIME_ZONE);
  return new Date(utcBase.getTime() - offsetMinutes * 60 * 1000);
};

const startOfDay = (value: Date) => {
  const date = new Date(value);
  date.setHours(0, 0, 0, 0);
  return date;
};

const addDays = (value: Date, days: number) => {
  const date = new Date(value);
  date.setDate(date.getDate() + days);
  return date;
};

const markSeen = async (client: ImapFlow, uid: number) => {
  try {
    await client.messageFlagsAdd(uid, ["\\Seen"], { uid: true });
  } catch (error) {
    console.warn("[imap] failed to mark seen", uid);
  }
};

const isNoConnectionError = (error: unknown) => {
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: string }).code;
  return code === "NoConnection";
};

const isInvalidMessageSetError = (error: unknown) => {
  if (!error || typeof error !== "object") return false;
  const message = (error as { message?: string }).message ?? "";
  return message.includes("Invalid messageset");
};

const processMessage = async (
  client: ImapFlow,
  message: { source?: Buffer; uid?: number },
  mailbox: string
) => {
  if (!message?.source || !message.uid) return { processed: false, ignored: false };

  const parsed = await simpleParser(message.source);
  const subject = parsed.subject ?? "";
  const from = parsed.from?.value?.[0];
  const senderName = from?.name ?? "";
  const senderEmail = from?.address ?? "";
  const receivedAt = parsed.date ?? new Date();
  const text = parsed.text ?? parsed.html ?? "";
  const attachments = parsed.attachments ?? [];
  const uid = message.uid;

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

  const mailboxKey = getMailboxKey(config);
  const mailboxState = await prisma.mailboxState.findUnique({
    where: { mailboxKey }
  });
  const lastUidBefore = mailboxState?.lastUid ?? 0;
  if (!mailboxState || !mailboxState.isActivated) {
    return {
      processed: 0,
      ignored: 0,
      errors: 1,
      lastUidBefore,
      lastUidAfter: lastUidBefore,
      fetched: 0
    };
  }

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
  console.log("[imap] Using UID fetch");
  console.log(`[imap] Sync start: lastUid=${lastUidBefore}`);
  const client = new ImapFlow({
    host: config.host,
    port: config.port,
    secure: config.secure,
    greetingTimeout: 16000,
    socketTimeout: 60000,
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
  let fatalError = false;

  try {
    await client.connect();
    await client.mailboxOpen(config.mailbox);
    const searchQuery = { uid: `${lastUidBefore + 1}:*` };
    const uids = await client.search(searchQuery, { uid: true });
    const newUids = [...uids].filter((uid) => uid > lastUidBefore).sort((a, b) => a - b);
    fetched = newUids.length;

    if (fetched === 0) {
      console.log(
        `[imap] Fetched 0 emails (no new mail since UID ${lastUidBefore})`
      );
    } else {
      const minUid = newUids[0];
      const maxUid = newUids[newUids.length - 1];
      console.log(`[imap] Fetched ${fetched} emails (UID ${minUid}..${maxUid})`);

      for await (const message of client.fetch(
        newUids,
        {
          source: true,
          envelope: true,
          flags: true
        },
        { uid: true }
      )) {
        if (!message.uid) {
          continue;
        }
        try {
          const result = await processMessage(client, message, config.mailbox);
          if (result.processed) processed += 1;
          if (result.ignored) ignored += 1;
          lastUidAfter = Math.max(lastUidAfter, message.uid);
        } catch (error) {
          errors += 1;
          console.error("[imap] error processing uid", message.uid, error);
          if (isNoConnectionError(error) || isInvalidMessageSetError(error)) {
            console.error("[imap] fatal imap error, stopping current sync loop");
            fatalError = true;
            break;
          }
        }
      }
    }

    console.log(`[imap] Processed ${processed}, ignored ${ignored}`);
  } catch (error) {
    errors += 1;
    console.error("[imap] sync error", error);
    if (isNoConnectionError(error) || isInvalidMessageSetError(error)) {
      fatalError = true;
    }
  } finally {
    isSyncing = false;
    try {
      if (client && client.usable) {
        await client.logout();
      }
    } catch (error) {
      console.warn("[imap] logout error");
    }
  }

  if (!fatalError) {
    await prisma.mailboxState.upsert({
      where: { mailboxKey },
      update: {
        lastUid: lastUidAfter,
        lastSyncAt: new Date()
      },
      create: {
        mailboxKey,
        lastUid: lastUidAfter,
        isActivated: true,
        activatedAt: mailboxState?.activatedAt ?? new Date(),
        lastSyncAt: new Date()
      }
    });
  }

  console.log(`[imap] Sync end: lastUid=${lastUidAfter}`);
  return { processed, ignored, errors, lastUidBefore, lastUidAfter, fetched };
};

export const syncImapWindow = async (
  fromInput: string | null,
  toInput: string | null
): Promise<WindowSyncResult> => {
  const config = getImapConfig();
  if (!config) {
    throw new Error("missing_config");
  }

  if (isSyncing) {
    throw new Error("sync_in_progress");
  }

  const mailboxKey = getMailboxKey(config);
  const now = new Date();
  const windowState = await prisma.emailSyncWindow.findUnique({
    where: { mailboxKey }
  });

  let from = parseInputDate(fromInput) ?? windowState?.lastRefreshAt ?? now;
  let to = parseInputDate(toInput) ?? now;

  if (from >= to) {
    // keep a minimal window to avoid backfill and allow validation to pass
    from = new Date(to.getTime() - 1);
  }

  if (from >= to) {
    throw new Error("invalid_window");
  }

  isSyncing = true;
  const client = new ImapFlow({
    host: config.host,
    port: config.port,
    secure: config.secure,
    greetingTimeout: 16000,
    socketTimeout: 60000,
    logger: false,
    auth: {
      user: config.user,
      pass: config.pass
    }
  });

  let fetched = 0;
  let processed = 0;
  let ignored = 0;
  let errors = 0;
  let fatalError = false;

  try {
    await client.connect();
    await client.mailboxOpen(config.mailbox);
    const since = startOfDay(from);
    const before = startOfDay(addDays(to, 1));
    const uids = await client.search({ since, before }, { uid: true });
    const uidList = Array.isArray(uids)
      ? uids
      : uids
        ? Array.from(uids as Iterable<number>)
        : [];
    uidList.sort((a, b) => a - b);
    fetched = uidList.length;

    if (uidList.length > 0) {
      for await (const message of client.fetch(
        uidList,
        {
          source: true,
          envelope: true,
          flags: true,
          internalDate: true
        },
        { uid: true }
      )) {
        if (!message.uid || !message.internalDate) {
          continue;
        }
        const internalDate = message.internalDate;
        if (!(internalDate > from && internalDate <= to)) {
          continue;
        }
        try {
          const result = await processMessage(client, message, config.mailbox);
          if (result.processed) processed += 1;
          if (result.ignored) ignored += 1;
        } catch (error) {
          errors += 1;
          console.error("[imap] error processing uid", message.uid, error);
          if (isNoConnectionError(error) || isInvalidMessageSetError(error)) {
            fatalError = true;
            break;
          }
        }
      }
    }
  } catch (error) {
    errors += 1;
    console.error("[imap] sync window error", error);
    if (isNoConnectionError(error) || isInvalidMessageSetError(error)) {
      fatalError = true;
    }
  } finally {
    isSyncing = false;
    try {
      if (client && client.usable) {
        await client.logout();
      }
    } catch (error) {
      console.warn("[imap] logout error");
    }
  }

  if (!fatalError) {
    await prisma.emailSyncWindow.upsert({
      where: { mailboxKey },
      update: { lastRefreshAt: to },
      create: { mailboxKey, lastRefreshAt: to }
    });
  }

  return {
    from: from.toISOString(),
    to: to.toISOString(),
    fetched,
    processed,
    ignored
  };
};

export const startImapWorker = () => {
  console.warn("[imap] startImapWorker disabled; use POST /sync/email");
};

export const isSyncInProgress = () => isSyncing;

export const activateMailbox = async () => {
  const config = getImapConfig();
  if (!config) {
    console.warn("[imap] missing config, cannot activate");
    return { activated: false, lastUid: 0 };
  }

  const mailboxKey = getMailboxKey(config);
  const client = new ImapFlow({
    host: config.host,
    port: config.port,
    secure: config.secure,
    greetingTimeout: 16000,
    socketTimeout: 60000,
    logger: false,
    auth: {
      user: config.user,
      pass: config.pass
    }
  });

  try {
    await client.connect();
    const mailbox = await client.mailboxOpen(config.mailbox);
    const maxUid = Math.max((mailbox.uidNext ?? 1) - 1, 0);
    await prisma.mailboxState.upsert({
      where: { mailboxKey },
      update: {
        lastUid: maxUid,
        isActivated: true,
        activatedAt: new Date()
      },
      create: {
        mailboxKey,
        lastUid: maxUid,
        isActivated: true,
        activatedAt: new Date()
      }
    });
    return { activated: true, lastUid: maxUid };
  } finally {
    try {
      if (client && client.usable) {
        await client.logout();
      }
    } catch {
      // ignore
    }
  }
};
