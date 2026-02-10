"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const dotenv_1 = __importDefault(require("dotenv"));
const prisma_1 = require("./prisma");
const cardsCsv_1 = require("./cardsCsv");
const imapWorker_1 = require("./email/imapWorker");
dotenv_1.default.config();
const app = (0, express_1.default)();
const port = Number(process.env.PORT) || 3001;
app.use(express_1.default.json());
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
const cardStatusValues = ["NEW", "CONTACTED", "NEGOTIATION", "WON", "LOST"];
const priorityValues = ["LOW", "MEDIUM", "HIGH"];
const sourceValues = ["EMAIL", "MANUAL"];
const isInList = (value, list) => typeof value === "string" && list.includes(value);
const parseDate = (value) => {
    if (typeof value !== "string")
        return null;
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
};
const normalizeText = (value, maxLength) => {
    if (typeof value !== "string")
        return null;
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > maxLength)
        return null;
    return trimmed;
};
app.get("/cards", async (req, res) => {
    const since = req.query.since;
    let createdAtFilter = null;
    if (since) {
        const parsed = new Date(since);
        if (Number.isNaN(parsed.getTime())) {
            res.status(400).json({ error: "Invalid since" });
            return;
        }
        createdAtFilter = parsed;
    }
    const cards = await prisma_1.prisma.card.findMany({
        where: createdAtFilter ? { createdAt: { gt: createdAtFilter } } : undefined,
        orderBy: { receivedAt: "desc" }
    });
    res.json(cards);
});
app.delete("/cards", async (_req, res) => {
    await prisma_1.prisma.card.deleteMany();
    await (0, cardsCsv_1.syncCardsCsvSafe)();
    res.status(204).send();
});
app.delete("/cards/:id", async (req, res) => {
    const { id } = req.params;
    try {
        await prisma_1.prisma.$transaction([
            prisma_1.prisma.comment.deleteMany({ where: { cardId: id } }),
            prisma_1.prisma.card.delete({ where: { id } })
        ]);
        await (0, cardsCsv_1.syncCardsCsvSafe)();
        res.status(204).send();
    }
    catch {
        res.status(404).json({ error: "Card not found" });
    }
});
app.post("/cards", async (req, res) => {
    const { subject, senderName, senderEmail, receivedAt, source, body } = req.body ?? {};
    if (typeof subject !== "string" ||
        typeof senderName !== "string" ||
        typeof senderEmail !== "string") {
        res.status(400).json({ error: "Invalid payload" });
        return;
    }
    const receivedAtValue = receivedAt ? parseDate(receivedAt) : new Date();
    if (!receivedAtValue) {
        res.status(400).json({ error: "Invalid receivedAt" });
        return;
    }
    let sourceValue = "MANUAL";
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
    const duplicate = await prisma_1.prisma.card.findFirst({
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
    const card = await prisma_1.prisma.card.create({
        data: {
            subject: normalizedSubject,
            senderName,
            senderEmail: normalizedSenderEmail,
            body: typeof body === "string" && body.trim() ? body.trim() : null,
            receivedAt: receivedAtValue,
            source: sourceValue
        }
    });
    await (0, cardsCsv_1.syncCardsCsvSafe)();
    res.status(201).json(card);
});
app.patch("/cards/:id", async (req, res) => {
    const { id } = req.params;
    const { priority, assignedAgent, lastContactAt, status } = req.body ?? {};
    const data = {};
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
        }
        else if (typeof assignedAgent === "string") {
            data.assignedAgent = assignedAgent;
        }
        else {
            res.status(400).json({ error: "Invalid assignedAgent" });
            return;
        }
    }
    if (lastContactAt !== undefined) {
        if (lastContactAt === null) {
            data.lastContactAt = null;
        }
        else {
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
    const card = await prisma_1.prisma.card.update({
        where: { id },
        data
    });
    await (0, cardsCsv_1.syncCardsCsvSafe)();
    res.json(card);
});
app.patch("/cards/:id/move", async (req, res) => {
    const { id } = req.params;
    const { status } = req.body ?? {};
    if (!isInList(status, cardStatusValues)) {
        res.status(400).json({ error: "Invalid status" });
        return;
    }
    const card = await prisma_1.prisma.card.update({
        where: { id },
        data: { status }
    });
    await (0, cardsCsv_1.syncCardsCsvSafe)();
    res.json(card);
});
app.get("/cards/:id/comments", async (req, res) => {
    const { id } = req.params;
    const card = await prisma_1.prisma.card.findUnique({ where: { id } });
    if (!card) {
        res.status(404).json({ error: "Card not found" });
        return;
    }
    const comments = await prisma_1.prisma.comment.findMany({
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
    const card = await prisma_1.prisma.card.findUnique({ where: { id } });
    if (!card) {
        res.status(404).json({ error: "Card not found" });
        return;
    }
    const comment = await prisma_1.prisma.comment.create({
        data: {
            cardId: id,
            text
        }
    });
    res.status(201).json(comment);
});
app.post("/sync/email", async (_req, res) => {
    if ((0, imapWorker_1.isSyncInProgress)()) {
        res.status(429).json({ error: "sync_in_progress" });
        return;
    }
    const config = (0, imapWorker_1.getImapConfig)();
    if (!config) {
        res.status(400).json({ error: "not_configured" });
        return;
    }
    const mailboxKey = (0, imapWorker_1.getMailboxKey)(config);
    const mailboxState = await prisma_1.prisma.mailboxState.findUnique({
        where: { mailboxKey }
    });
    if (!mailboxState || !mailboxState.isActivated) {
        res.status(400).json({ error: "not_activated" });
        return;
    }
    const result = await (0, imapWorker_1.syncImapOnce)();
    res.json(result);
});
app.post("/sync/email/window", async (req, res) => {
    if ((0, imapWorker_1.isSyncInProgress)()) {
        res.status(429).json({ error: "sync_in_progress" });
        return;
    }
    try {
        const body = req.body ?? {};
        const from = typeof body.from === "string" || body.from === null ? body.from : undefined;
        const to = typeof body.to === "string" || body.to === null ? body.to : undefined;
        const result = await (0, imapWorker_1.syncImapWindow)(from ?? null, to ?? null);
        res.json(result);
    }
    catch (error) {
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
    void (0, cardsCsv_1.syncCardsCsvSafe)();
});
