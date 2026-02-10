"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.syncCardsCsvSafe = exports.syncCardsCsv = void 0;
const promises_1 = __importDefault(require("node:fs/promises"));
const node_path_1 = __importDefault(require("node:path"));
const prisma_1 = require("./prisma");
const CSV_HEADERS = [
    "id",
    "subject",
    "senderName",
    "senderEmail",
    "receivedAt",
    "status",
    "priority",
    "assignedAgent",
    "lastContactAt",
    "source",
    "createdAt",
    "updatedAt"
];
const csvPath = node_path_1.default.resolve(__dirname, "..", "data", "cards_live.csv");
const escapeCsvValue = (value) => `"${value.replace(/"/g, "\"\"")}"`;
const toCsvValue = (value) => {
    if (value === null || value === undefined) {
        return "";
    }
    if (value instanceof Date) {
        return escapeCsvValue(value.toISOString());
    }
    return escapeCsvValue(String(value));
};
const syncCardsCsv = async () => {
    const cards = await prisma_1.prisma.card.findMany({
        orderBy: { receivedAt: "desc" }
    });
    const rows = cards.map((card) => CSV_HEADERS.map((header) => toCsvValue(card[header])).join(","));
    const csvContent = [CSV_HEADERS.join(","), ...rows].join("\n");
    await promises_1.default.mkdir(node_path_1.default.dirname(csvPath), { recursive: true });
    await promises_1.default.writeFile(csvPath, csvContent, "utf8");
};
exports.syncCardsCsv = syncCardsCsv;
const syncCardsCsvSafe = async () => {
    try {
        await (0, exports.syncCardsCsv)();
    }
    catch (error) {
        console.warn("[csv] failed to sync cards_live.csv", error);
    }
};
exports.syncCardsCsvSafe = syncCardsCsvSafe;
