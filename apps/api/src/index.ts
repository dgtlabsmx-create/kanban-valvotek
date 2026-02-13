import express from "express";
import dotenv from "dotenv";
import fs from "node:fs/promises";
import { prisma } from "./prisma";
import { cardsCsvPath, syncCardsCsv, syncCardsCsvSafe } from "./cardsCsv";
import {
  getImapConfig,
  getMailboxKey,
  isSyncInProgress,
  syncImapOnce,
  syncImapWindow
} from "./email/imapWorker";

dotenv.config();

const app = express();
const port = Number(process.env.PORT) || 3001;
const adminAccessKey = process.env.ADMIN_ACCESS_KEY?.trim() ?? "";

app.use(express.json());

// Allow the Vite dev server to call the API from a different origin
app.use((_req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  if (_req.method === "OPTIONS") {
    res.sendStatus(204);
    return;
  }
  next();
});

app.get("/health", (_req, res) => {
  res.json({ ok: true });
});

app.post("/access/resolve", (req, res) => {
  const key = typeof req.body?.key === "string" ? req.body.key.trim() : "";
  if (!adminAccessKey) {
    res.status(500).json({ error: "access_keys_not_configured" });
    return;
  }
  if (!key) {
    res.status(400).json({ error: "missing_key" });
    return;
  }
  if (key === adminAccessKey) {
    res.json({ role: "admin" });
    return;
  }
  res.status(401).json({ error: "invalid_key" });
});

const cardStatusValues = ["NEW", "CONTACTED", "NEGOTIATION", "WON", "LOST"] as const;
const priorityValues = ["LOW", "MEDIUM", "HIGH"] as const;
const sourceValues = ["EMAIL", "MANUAL"] as const;

type CardStatus = (typeof cardStatusValues)[number];
type Priority = (typeof priorityValues)[number];
type Source = (typeof sourceValues)[number];

const isInList = <T extends string>(value: unknown, list: readonly T[]): value is T =>
  typeof value === "string" && list.includes(value as T);

const parseDate = (value: unknown) => {
  if (typeof value !== "string") return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
};

const normalizeText = (value: unknown, maxLength: number) => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLength) return null;
  return trimmed;
};

app.get("/cards", async (req, res) => {
  const since = req.query.since as string | undefined;
  let createdAtFilter: Date | null = null;
  if (since) {
    const parsed = new Date(since);
    if (Number.isNaN(parsed.getTime())) {
      res.status(400).json({ error: "Invalid since" });
      return;
    }
    createdAtFilter = parsed;
  }

  const cards = await prisma.card.findMany({
    where: createdAtFilter ? { createdAt: { gt: createdAtFilter } } : undefined,
    orderBy: { receivedAt: "desc" }
  });
  res.json(cards);
});

app.get("/cards/export.csv", async (_req, res) => {
  try {
    await syncCardsCsv();
    await fs.access(cardsCsvPath);
    res.download(cardsCsvPath, "cards_live.csv");
  } catch (error) {
    res.status(500).json({ error: "csv_export_failed" });
  }
});

app.delete("/cards", async (_req, res) => {
  await prisma.card.deleteMany();
  await syncCardsCsvSafe();
  res.status(204).send();
});

app.delete("/cards/:id", async (req, res) => {
  const { id } = req.params;
  try {
    await prisma.$transaction([
      prisma.comment.deleteMany({ where: { cardId: id } }),
      prisma.card.delete({ where: { id } })
    ]);
    await syncCardsCsvSafe();
    res.status(204).send();
  } catch {
    res.status(404).json({ error: "Card not found" });
  }
});

app.post("/cards", async (req, res) => {
  const { subject, senderName, senderEmail, receivedAt, source, body } = req.body ?? {};

  if (
    typeof subject !== "string" ||
    typeof senderName !== "string" ||
    typeof senderEmail !== "string"
  ) {
    res.status(400).json({ error: "Invalid payload" });
    return;
  }

  const receivedAtValue = receivedAt ? parseDate(receivedAt) : new Date();
  if (!receivedAtValue) {
    res.status(400).json({ error: "Invalid receivedAt" });
    return;
  }

  let sourceValue: Source = "MANUAL";
  if (source !== undefined) {
    if (!isInList(source, sourceValues)) {
      res.status(400).json({ error: "Invalid source" });
      return;
    }
    sourceValue = source;
  }

  const normalizedSubject = subject.trim();
  const normalizedSenderEmail = senderEmail.trim().toLowerCase();
  const duplicateWindowStart = new Date(receivedAtValue.getTime() - 2 * 60 * 1000);
  const duplicateWindowEnd = new Date(receivedAtValue.getTime() + 2 * 60 * 1000);
  const duplicate = await prisma.card.findFirst({
    where: {
      source: sourceValue,
      subject: normalizedSubject,
      senderEmail: normalizedSenderEmail,
      receivedAt: {
        gte: duplicateWindowStart,
        lte: duplicateWindowEnd
      }
    }
  });

  if (duplicate) {
    res.status(200).json(duplicate);
    return;
  }

  const card = await prisma.card.create({
    data: {
      subject: normalizedSubject,
      senderName,
      senderEmail: normalizedSenderEmail,
      body: typeof body === "string" && body.trim() ? body.trim() : null,
      receivedAt: receivedAtValue,
      source: sourceValue
    }
  });

  await syncCardsCsvSafe();
  res.status(201).json(card);
});

app.patch("/cards/:id", async (req, res) => {
  const { id } = req.params;
  const { priority, assignedAgent, lastContactAt, status } = req.body ?? {};

  const data: {
    priority?: Priority;
    assignedAgent?: string | null;
    lastContactAt?: Date | null;
    status?: CardStatus;
  } = {};

  if (priority !== undefined) {
    if (!isInList(priority, priorityValues)) {
      res.status(400).json({ error: "Invalid priority" });
      return;
    }
    data.priority = priority;
  }

  if (assignedAgent !== undefined) {
    if (assignedAgent === null) {
      data.assignedAgent = null;
    } else if (typeof assignedAgent === "string") {
      data.assignedAgent = assignedAgent;
    } else {
      res.status(400).json({ error: "Invalid assignedAgent" });
      return;
    }
  }

  if (lastContactAt !== undefined) {
    if (lastContactAt === null) {
      data.lastContactAt = null;
    } else {
      const parsed = parseDate(lastContactAt);
      if (!parsed) {
        res.status(400).json({ error: "Invalid lastContactAt" });
        return;
      }
      data.lastContactAt = parsed;
    }
  }

  if (status !== undefined) {
    if (!isInList(status, cardStatusValues)) {
      res.status(400).json({ error: "Invalid status" });
      return;
    }
    data.status = status;
  }

  const card = await prisma.card.update({
    where: { id },
    data
  });

  await syncCardsCsvSafe();
  res.json(card);
});

app.patch("/cards/:id/move", async (req, res) => {
  const { id } = req.params;
  const { status } = req.body ?? {};

  if (!isInList(status, cardStatusValues)) {
    res.status(400).json({ error: "Invalid status" });
    return;
  }

  const card = await prisma.card.update({
    where: { id },
    data: { status }
  });

  await syncCardsCsvSafe();
  res.json(card);
});

app.get("/cards/:id/comments", async (req, res) => {
  const { id } = req.params;
  const card = await prisma.card.findUnique({ where: { id } });
  if (!card) {
    res.status(404).json({ error: "Card not found" });
    return;
  }

  const comments = await prisma.comment.findMany({
    where: { cardId: id },
    orderBy: { createdAt: "asc" }
  });
  res.json(comments);
});

app.post("/cards/:id/comments", async (req, res) => {
  const { id } = req.params;
  const text = normalizeText(req.body?.text, 2000);
  if (!text) {
    res.status(400).json({ error: "Invalid text" });
    return;
  }

  const card = await prisma.card.findUnique({ where: { id } });
  if (!card) {
    res.status(404).json({ error: "Card not found" });
    return;
  }

  const comment = await prisma.comment.create({
    data: {
      cardId: id,
      text
    }
  });
  res.status(201).json(comment);
});

app.post("/sync/email", async (_req, res) => {
  if (isSyncInProgress()) {
    res.status(429).json({ error: "sync_in_progress" });
    return;
  }
  const config = getImapConfig();
  if (!config) {
    res.status(400).json({ error: "not_configured" });
    return;
  }
  const mailboxKey = getMailboxKey(config);
  const mailboxState = await prisma.mailboxState.findUnique({
    where: { mailboxKey }
  });
  if (!mailboxState || !mailboxState.isActivated) {
    res.status(400).json({ error: "not_activated" });
    return;
  }
  const result = await syncImapOnce();
  res.json(result);
});

app.post("/sync/email/window", async (req, res) => {
  if (isSyncInProgress()) {
    res.status(429).json({ error: "sync_in_progress" });
    return;
  }
  try {
    const body = req.body ?? {};
    const from = typeof body.from === "string" || body.from === null ? body.from : undefined;
    const to = typeof body.to === "string" || body.to === null ? body.to : undefined;
    const result = await syncImapWindow(from ?? null, to ?? null);
    res.json(result);
  } catch (error) {
    if (error instanceof Error) {
      if (error.message === "missing_config") {
        res.status(400).json({ error: "not_configured" });
        return;
      }
      if (error.message === "invalid_window") {
        res.status(400).json({ error: "invalid_window" });
        return;
      }
      if (error.message === "sync_timeout") {
        res.status(504).json({ error: "sync_timeout" });
        return;
      }
      if (error.message === "sync_in_progress") {
        res.status(429).json({ error: "sync_in_progress" });
        return;
      }
    }
    res.status(500).json({ error: "sync_failed" });
  }
});

app.listen(port, () => {
  console.log(`API listening on http://localhost:${port}`);
  void syncCardsCsvSafe();
});
