const DEFAULT_SUBJECT_KEYWORDS = ["rfq", "request for quote", "quotation", "quote", "pricing"];
const DEFAULT_BODY_KEYWORDS = ["rfq", "quote", "quotation", "pricing", "request"];
const DEFAULT_ATTACHMENT_EXTS = ["pdf", "xlsx", "xls", "docx"];

type FilterConfig = {
  subjectKeywords: string[];
  bodyKeywords: string[];
  blockedSubjectKeywords: string[];
  blockedBodyKeywords: string[];
  allowedDomains: string[];
  blockedDomains: string[];
  attachmentExts: string[];
  minScore: number;
};

type RfqFilterInput = {
  subject?: string | null;
  body?: string | null;
  fromEmail?: string | null;
  attachments?: { filename?: string | null }[];
};

type RfqFilterResult = {
  passed: boolean;
  score: number;
  reasons: string[];
};

const parseCsv = (value: string | undefined, fallback: string[]) => {
  if (!value) return fallback;
  const items = value
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
  return items.length > 0 ? items : fallback;
};

const parseCsvOptional = (value: string | undefined) => {
  if (!value) return [];
  return value
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
};

const getConfig = (): FilterConfig => ({
  subjectKeywords: parseCsv(process.env.RFQ_SUBJECT_KEYWORDS, DEFAULT_SUBJECT_KEYWORDS),
  bodyKeywords: parseCsv(process.env.RFQ_BODY_KEYWORDS, DEFAULT_BODY_KEYWORDS),
  blockedSubjectKeywords: parseCsvOptional(process.env.RFQ_BLOCKED_SUBJECT_KEYWORDS),
  blockedBodyKeywords: parseCsvOptional(process.env.RFQ_BLOCKED_BODY_KEYWORDS),
  allowedDomains: parseCsvOptional(process.env.RFQ_ALLOWED_FROM_DOMAINS),
  blockedDomains: parseCsvOptional(process.env.RFQ_BLOCKED_FROM_DOMAINS),
  attachmentExts: parseCsv(process.env.RFQ_ATTACHMENT_EXTS, DEFAULT_ATTACHMENT_EXTS),
  minScore: Number(process.env.RFQ_MIN_SCORE ?? "2") || 2
});

const extractDomain = (email?: string | null) => {
  if (!email) return "";
  const atIndex = email.lastIndexOf("@");
  if (atIndex === -1) return "";
  return email.slice(atIndex + 1).toLowerCase();
};

export const rfqFilter = (input: RfqFilterInput): RfqFilterResult => {
  const config = getConfig();
  const reasons: string[] = [];
  const subject = (input.subject ?? "").toLowerCase();
  const body = (input.body ?? "").toLowerCase();
  const fromDomain = extractDomain(input.fromEmail);

  const blockedSubjectHit = config.blockedSubjectKeywords.some((kw) =>
    subject.includes(kw)
  );
  if (blockedSubjectHit) {
    return { passed: false, score: 0, reasons: ["blocked_subject_keyword"] };
  }

  const blockedBodyHit = config.blockedBodyKeywords.some((kw) => body.includes(kw));
  if (blockedBodyHit) {
    return { passed: false, score: 0, reasons: ["blocked_body_keyword"] };
  }

  if (config.blockedDomains.includes(fromDomain)) {
    return { passed: false, score: 0, reasons: ["blocked_domain"] };
  }

  if (config.allowedDomains.length > 0 && !config.allowedDomains.includes(fromDomain)) {
    return { passed: false, score: 0, reasons: ["not_in_allowed_domains"] };
  }

  let score = 0;

  const subjectHit = config.subjectKeywords.some((kw) => subject.includes(kw));
  if (subjectHit) {
    score += 2;
    reasons.push("subject_keyword");
  }

  let bodyHits = 0;
  for (const kw of config.bodyKeywords) {
    if (body.includes(kw)) {
      bodyHits += 1;
    }
  }
  if (bodyHits > 0) {
    const bodyScore = Math.min(bodyHits, 3);
    score += bodyScore;
    reasons.push(`body_keywords:${bodyHits}`);
  }

  const hasAllowedAttachment =
    (input.attachments ?? []).some((attachment) => {
      const name = attachment.filename ?? "";
      const ext = name.split(".").pop()?.toLowerCase() ?? "";
      return ext && config.attachmentExts.includes(ext);
    });
  if (hasAllowedAttachment) {
    score += 1;
    reasons.push("attachment_match");
  }

  if (score >= config.minScore) {
    return { passed: true, score, reasons };
  }

  return { passed: false, score, reasons: [...reasons, "score_below_threshold"] };
};
