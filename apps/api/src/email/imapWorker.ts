import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { prisma } from "../prisma";
import { syncCardsCsvSafe } from "../cardsCsv";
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

const formatLocalDate = (value: Date) =>
  new Intl.DateTimeFormat("es-MX", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false
  }).format(value);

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

const decodeHtmlEntities = (input: string) =>
  input
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">");

const cleanEmailBody = (value: unknown) => {
  if (typeof value !== "string") return "";
  const withoutScripts = value
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ");
  const withoutTags = withoutScripts.replace(/<\/?[^>]+>/g, " ");
  const decoded = decodeHtmlEntities(withoutTags);
  return decoded.replace(/\s+/g, " ").trim();
};

const startOfDayInTimeZone = (value: Date, timeZone: string) => {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  });
  const parts = dtf.formatToParts(value);
  const map: Record<string, string> = {};
  for (const part of parts) {
    if (part.type !== "literal") map[part.type] = part.value;
  }
  const utcBase = new Date(
    Date.UTC(
      Number(map.year),
      Number(map.month) - 1,
      Number(map.day),
      0,
      0,
      0
    )
  );
  const offsetMinutes = getTimeZoneOffsetMinutes(utcBase, timeZone);
  return new Date(utcBase.getTime() - offsetMinutes * 60 * 1000);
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
  if (!message?.source || !message.uid) {
    console.log("[imap] skipped message without source/uid", {
      uid: message?.uid ?? null
    });
    return { processed: false, ignored: false };
  }

  const parsed = await simpleParser(message.source);
  const subject = parsed.subject ?? "";
  const from = parsed.from?.value?.[0];
  const senderName = from?.name ?? "";
  const senderEmail = (from?.address ?? "").trim().toLowerCase();
  const receivedAt = parsed.date ?? new Date();
  const text = cleanEmailBody(parsed.text) || cleanEmailBody(parsed.html);
  const attachments = parsed.attachments ?? [];
  const uid = message.uid;
  const normalizedSubject = subject.trim();
  console.log("[imap] analyzing", {
    uid,
    subject: normalizedSubject,
    from: senderEmail,
    receivedAt: formatLocalDate(receivedAt)
  });

  const filterResult = rfqFilter({
    subject,
    body: text,
    fromEmail: senderEmail,
    attachments: attachments.map((attachment) => ({ filename: attachment.filename }))
  });

  if (!filterResult.passed) {
    console.log("[imap] ignored", {
      uid,
      subject,
      from: senderEmail,
      score: filterResult.score,
      reasons: filterResult.reasons
    });
    await markSeen(client, uid);
    return { processed: false, ignored: true };
  }

  const receivedAtWindowStart = new Date(receivedAt.getTime() - 1000);
  const receivedAtWindowEnd = new Date(receivedAt.getTime() + 1000);
  const existingCard = await prisma.card.findFirst({
    where: {
      source: "EMAIL",
      subject: normalizedSubject,
      senderEmail,
      receivedAt: {
        gte: receivedAtWindowStart,
        lte: receivedAtWindowEnd
      }
    },
    select: { id: true }
  });

  if (existingCard) {
    console.log("[imap] duplicate skipped", {
      uid,
      subject: normalizedSubject,
      from: senderEmail,
      receivedAt
    });
    await markSeen(client, uid);
    return { processed: false, ignored: true };
  }

  await prisma.card.create({
    data: {
      subject: normalizedSubject,
      senderName,
      senderEmail,
      body: text || null,
      receivedAt,
      status: "NEW",
      source: "EMAIL"
    }
  });
  await syncCardsCsvSafe();
  console.log("[imap] created card", {
    uid,
    subject,
    from: senderEmail,
    receivedAt: formatLocalDate(receivedAt)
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
  const IMAP_OP_TIMEOUT_MS = 20000;
  const IMAP_SOCKET_TIMEOUT_MS = 300000;
  const withTimeout = async <T>(promise: Promise<T>, label: string) => {
    return await new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`sync_timeout:${label}`));
      }, IMAP_OP_TIMEOUT_MS);
      promise
        .then((value) => {
          clearTimeout(timer);
          resolve(value);
        })
        .catch((error) => {
          clearTimeout(timer);
          reject(error);
        });
    });
  };
  const client = new ImapFlow({
    host: config.host,
    port: config.port,
    secure: config.secure,
    greetingTimeout: 8000,
    socketTimeout: IMAP_SOCKET_TIMEOUT_MS,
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
  let timedOut = false;
  let connectionError: Error | null = null;

  client.on("error", (error) => {
    errors += 1;
    connectionError = error;
    console.error("[imap] connection error", error);
    if (isNoConnectionError(error) || isInvalidMessageSetError(error)) {
      fatalError = true;
    }
    if ((error as { code?: string })?.code === "ETIMEOUT") {
      fatalError = true;
      timedOut = true;
    }
  });

  try {
    console.log(
      `[imap] Window sync start: ${formatLocalDate(from)} -> ${formatLocalDate(to)}`
    );
    await withTimeout(client.connect(), "connect");
    await withTimeout(client.mailboxOpen(config.mailbox), "mailboxOpen");
    const since = startOfDayInTimeZone(from, TIME_ZONE);
    const before = startOfDayInTimeZone(addDays(to, 1), TIME_ZONE);
    console.log(
      `[imap] Window search strategy: UID range + internalDate filter (fallback for server date-search issues)`
    );
    console.log(
      `[imap] Window date bounds (info): SINCE ${formatLocalDate(since)} BEFORE ${formatLocalDate(before)}`
    );

    const allUidsRaw = await withTimeout(
      client.search({ uid: "1:*" }, { uid: true }),
      "search"
    );
    const allUids = Array.isArray(allUidsRaw)
      ? allUidsRaw
      : allUidsRaw
        ? Array.from(allUidsRaw as Iterable<number>)
        : [];
    allUids.sort((a, b) => b - a);
    console.log(`[imap] Window UID candidates ${allUids.length}`);

    const candidateUids: number[] = [];
    for await (const meta of client.fetch(
      allUids,
      { uid: true, internalDate: true },
      { uid: true }
    )) {
      if (!meta.uid || !meta.internalDate) {
        continue;
      }
      if (meta.internalDate > from && meta.internalDate <= to) {
        candidateUids.push(meta.uid);
      }
    }
    candidateUids.sort((a, b) => b - a);
    fetched = candidateUids.length;
    console.log(`[imap] Window fetched ${candidateUids.length} messages`);

    for (const uid of candidateUids) {
      if (fatalError) {
        break;
      }
      console.log("[imap] fetch uid", { uid });
      let message: { uid?: number; source?: Buffer; internalDate?: Date } | null = null;
      try {
        message = await withTimeout(
          client.fetchOne(
            uid,
            {
              source: true,
              envelope: true,
              flags: true,
              internalDate: true
            },
            { uid: true }
          ),
          "fetchOne"
        );
      } catch (error) {
        errors += 1;
        console.error("[imap] error fetching uid", uid, error);
        if (isNoConnectionError(error) || isInvalidMessageSetError(error)) {
          fatalError = true;
          break;
        }
        if (error instanceof Error && error.message.startsWith("sync_timeout:")) {
          fatalError = true;
          timedOut = true;
          break;
        }
        continue;
      }
      if (!message?.uid || !message.internalDate) {
        console.log("[imap] skipped message without uid/internalDate", { uid });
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
  } catch (error) {
    errors += 1;
    console.error("[imap] sync window error", error);
    if (isNoConnectionError(error) || isInvalidMessageSetError(error)) {
      fatalError = true;
    }
    if (error instanceof Error && error.message.startsWith("sync_timeout:")) {
      fatalError = true;
      timedOut = true;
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

  if (timedOut) {
    throw new Error("sync_timeout");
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

