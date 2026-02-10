import fs from "node:fs/promises";
import path from "node:path";
import { prisma } from "./prisma";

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
] as const;

export const cardsCsvPath = path.resolve(__dirname, "..", "data", "cards_live.csv");

const escapeCsvValue = (value: string) => `"${value.replace(/"/g, "\"\"")}"`;

const toCsvValue = (value: unknown) => {
  if (value === null || value === undefined) {
    return "";
  }
  if (value instanceof Date) {
    return escapeCsvValue(value.toISOString());
  }
  return escapeCsvValue(String(value));
};

export const syncCardsCsv = async () => {
  const cards = await prisma.card.findMany({
    orderBy: { receivedAt: "desc" }
  });

  const rows = cards.map((card) =>
    CSV_HEADERS.map((header) => toCsvValue(card[header])).join(",")
  );

  const csvContent = [CSV_HEADERS.join(","), ...rows].join("\n");
  await fs.mkdir(path.dirname(cardsCsvPath), { recursive: true });
  await fs.writeFile(cardsCsvPath, csvContent, "utf8");
};

export const syncCardsCsvSafe = async () => {
  try {
    await syncCardsCsv();
  } catch (error) {
    console.warn("[csv] failed to sync cards_live.csv", error);
  }
};
