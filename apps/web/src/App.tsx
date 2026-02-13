import { useEffect, useMemo, useRef, useState } from "react";
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  pointerWithin,
  useDroppable,
  useSensor,
  useSensors
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  useSortable,
  verticalListSortingStrategy
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { type Lang, t } from "./i18n";

type HealthResponse = {
  ok: boolean;
};

type Card = {
  id: string;
  subject: string;
  senderName: string;
  senderEmail: string;
  body?: string | null;
  receivedAt: string;
  status: "NEW" | "CONTACTED" | "QUOTED" | "NEGOTIATION" | "WON" | "LOST";
  priority: "LOW" | "MEDIUM" | "HIGH";
  assignedAgent: string | null;
  lastContactAt: string | null;
  source: "EMAIL" | "MANUAL";
  createdAt: string;
  updatedAt: string;
};

type Comment = {
  id: string;
  cardId: string;
  text: string;
  createdAt: string;
};

type AccessRole = "admin" | "normal";

const statusKeys = ["NEW", "CONTACTED", "NEGOTIATION", "WON", "LOST"] as const;

const DEFAULT_API_URL = "http://localhost:3001";
const TIME_ZONE = "America/Monterrey";

type StatusKey = (typeof statusKeys)[number];

const toStatusKey = (status: Card["status"]): StatusKey =>
  status === "QUOTED" ? "CONTACTED" : status;

const normalizeOrder = (cards: Card[]) =>
  statusKeys.flatMap((key) => cards.filter((card) => toStatusKey(card.status) === key));

const buildStatusBuckets = (cards: Card[]) => {
  const buckets: Record<StatusKey, Card[]> = {
    NEW: [],
    CONTACTED: [],
    NEGOTIATION: [],
    WON: [],
    LOST: []
  };
  cards.forEach((card) => {
    buckets[toStatusKey(card.status)].push(card);
  });
  return buckets;
};

const formatDate = (value: string | null, lang: Lang) => {
  if (!value) return "-";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return "-";
  const locale = lang === "es" ? "es-MX" : "en-US";
  return parsed.toLocaleString(locale, { timeZone: TIME_ZONE });
};

const formatDaysNoFollowUp = (lang: Lang, card: Card) => {
  const base = card.lastContactAt ?? card.receivedAt;
  const parsed = new Date(base);
  if (Number.isNaN(parsed.getTime())) return "-";
  const diffMs = Date.now() - parsed.getTime();
  const days = Math.floor(diffMs / (1000 * 60 * 60 * 24));
  if (lang === "es") {
    return `${days} dia${days === 1 ? "" : "s"}`;
  }
  return `${days} day${days === 1 ? "" : "s"}`;
};

const formatPriority = (lang: Lang, value: Card["priority"]) => {
  if (value === "LOW") return t(lang, "priority_low");
  if (value === "HIGH") return t(lang, "priority_high");
  return t(lang, "priority_medium");
};

const decodeHtmlEntities = (input: string) =>
  input
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">");

const cleanBodyForDisplay = (value: string | null | undefined) => {
  if (!value) return "";
  const looksLikeHtml = /<[^>]+>/.test(value);
  if (!looksLikeHtml) return value.trim();
  const noScripts = value
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ");
  const noTags = noScripts.replace(/<\/?[^>]+>/g, " ");
  return decodeHtmlEntities(noTags).replace(/\s+/g, " ").trim();
};

const fetchWithTimeout = async (
  url: string,
  options: RequestInit | undefined,
  timeoutMs: number
) => {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timeoutId);
  }
};

type SortableCardProps = {
  card: Card;
  onOpen: (card: Card) => void;
  isDraggingRef: React.MutableRefObject<boolean>;
  lang: Lang;
};

function SortableCard({ card, onOpen, isDraggingRef, lang }: SortableCardProps) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging
  } = useSortable({
    id: card.id,
    data: {
      type: "card",
      status: toStatusKey(card.status)
    }
  });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1
  };

  return (
    <button
      ref={setNodeRef}
      style={style}
      className="kanban-card"
      type="button"
      onClick={() => {
        if (isDraggingRef.current) return;
        onOpen(card);
      }}
      {...attributes}
      {...listeners}
    >
      <div className="card-header">
        <div className="card-subject">{card.subject}</div>
      </div>
      <div className="card-meta">
        <span>{card.senderName}</span>
        <span>{card.senderEmail}</span>
      </div>
      <div className="card-meta">
        <span>{t(lang, "received")}: {formatDate(card.receivedAt, lang)}</span>
        <span>{t(lang, "priority")}: {formatPriority(lang, card.priority)}</span>
      </div>
      <div className="card-meta">
        <span>{t(lang, "assigned")}: {card.assignedAgent ?? "-"}</span>
        <span>{t(lang, "last_contact")}: {formatDate(card.lastContactAt, lang)}</span>
      </div>
      <div className="card-meta">
        <span>{t(lang, "days_no_follow_up")}: {formatDaysNoFollowUp(lang, card)}</span>
      </div>
    </button>
  );
}

type ColumnProps = {
  status: StatusKey;
  label: string;
  cards: Card[];
  onOpen: (card: Card) => void;
  isOver: boolean;
  isDraggingRef: React.MutableRefObject<boolean>;
  lang: Lang;
};

function Column({ status, label, cards, onOpen, isOver, isDraggingRef, lang }: ColumnProps) {
  return (
    <div className={`kanban-column${isOver ? " is-over" : ""}`}>
      <div className="kanban-header">
        <span className="kanban-title">{label}</span>
        <span className="kanban-subtitle">{status}</span>
        <span className="kanban-count">{cards.length}</span>
      </div>
      <SortableContext items={cards.map((card) => card.id)} strategy={verticalListSortingStrategy}>
        <div className="kanban-cards">
          {cards.length === 0 && <div className="kanban-empty">{t(lang, "empty_column")}</div>}
          {cards.map((card) => (
            <SortableCard
              key={card.id}
              card={card}
              onOpen={onOpen}
              isDraggingRef={isDraggingRef}
              lang={lang}
            />
          ))}
        </div>
      </SortableContext>
    </div>
  );
}

export default function App() {
  const [lang, setLang] = useState<Lang>(() => {
    const stored = localStorage.getItem("lang");
    return stored === "en" ? "en" : "es";
  });
  const [status, setStatus] = useState<string>("idle");
  const [result, setResult] = useState<HealthResponse | null>(null);
  const [cards, setCards] = useState<Card[]>([]);
  const [cardsLoading, setCardsLoading] = useState<boolean>(false);
  const [cardsError, setCardsError] = useState<string | null>(null);
  const [selectedCard, setSelectedCard] = useState<Card | null>(null);
  const [formStatus, setFormStatus] = useState<Card["status"]>("NEW");
  const [formPriority, setFormPriority] = useState<Card["priority"]>("MEDIUM");
  const [formAssignedAgent, setFormAssignedAgent] = useState<string>("");
  const [formLastContactAt, setFormLastContactAt] = useState<string>("");
  const [saving, setSaving] = useState<boolean>(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [comments, setComments] = useState<Comment[]>([]);
  const [commentsLoading, setCommentsLoading] = useState<boolean>(false);
  const [commentsError, setCommentsError] = useState<string | null>(null);
  const [newComment, setNewComment] = useState<string>("");
  const [commentSaving, setCommentSaving] = useState<boolean>(false);
  const [commentError, setCommentError] = useState<string | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const isDraggingRef = useRef<boolean>(false);
  const syncInFlightRef = useRef<boolean>(false);
  const [windowFrom, setWindowFrom] = useState<string>("");
  const [windowTo, setWindowTo] = useState<string>("");
  const [windowResult, setWindowResult] = useState<string>("");
  const [windowError, setWindowError] = useState<string | null>(null);
  const [windowSyncing, setWindowSyncing] = useState<boolean>(false);
  const [accessRole, setAccessRole] = useState<AccessRole>("normal");
  const [accessKey, setAccessKey] = useState<string>("");
  const [accessLoading, setAccessLoading] = useState<boolean>(false);
  const [accessError, setAccessError] = useState<string | null>(null);
  const [showAdminPrompt, setShowAdminPrompt] = useState<boolean>(false);
  const apiUrl = import.meta.env.VITE_API_URL || DEFAULT_API_URL;


  useEffect(() => {
    localStorage.setItem("lang", lang);
  }, [lang]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } })
  );

  const loadCards = async () => {
    setCardsLoading(true);
    setCardsError(null);
    try {
      const res = await fetch(`${apiUrl}/cards`);
      const data = (await res.json()) as Card[];
      setCards(normalizeOrder(data));
    } catch (error) {
      setCardsError(t(lang, "error_reaching_api"));
    } finally {
      setCardsLoading(false);
    }
  };

  const checkApi = async () => {
    if (status !== "idle") {
      setStatus("idle");
      setResult(null);
      return;
    }
    setStatus("loading");
    setResult(null);
    try {
      const res = await fetch(`${apiUrl}/health`);
      const data = (await res.json()) as HealthResponse;
      setResult(data);
      setStatus("done");
    } catch (error) {
      setStatus("error");
    }
  };

  const resolveAccess = async () => {
    const key = accessKey.trim();
    if (!key) {
      setAccessError(t(lang, "access_invalid"));
      return;
    }
    setAccessLoading(true);
    setAccessError(null);
    try {
      const res = await fetch(`${apiUrl}/access/resolve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key })
      });
      if (!res.ok) {
        throw new Error("invalid");
      }
      const data = (await res.json()) as { role: AccessRole };
      setAccessRole(data.role);
      setShowAdminPrompt(false);
      setAccessKey("");
    } catch {
      setAccessError(t(lang, "access_invalid"));
    } finally {
      setAccessLoading(false);
    }
  };

  const clearAccess = () => {
    setAccessRole("normal");
    setAccessError(null);
    setAccessKey("");
    setShowAdminPrompt(false);
  };

  const downloadCardsCsv = () => {
    window.open(`${apiUrl}/cards/export.csv`, "_blank", "noopener,noreferrer");
  };

  const openCard = (card: Card) => {
    setSelectedCard(card);
    setFormStatus(card.status);
    setFormPriority(card.priority);
    setFormAssignedAgent(card.assignedAgent ?? "");
    setFormLastContactAt(
      card.lastContactAt ? card.lastContactAt.slice(0, 16) : ""
    );
    setSaveError(null);
    setComments([]);
    setNewComment("");
    loadComments(card.id);
  };

  const closeModal = () => {
    setSelectedCard(null);
    setComments([]);
    setNewComment("");
    setSaveError(null);
    setCommentError(null);
  };

  const loadComments = async (cardId: string) => {
    setCommentsLoading(true);
    setCommentsError(null);
    try {
      const res = await fetch(`${apiUrl}/cards/${cardId}/comments`);
      const data = (await res.json()) as Comment[];
      setComments(data);
    } catch (error) {
      setCommentsError(t(lang, "error_reaching_api"));
    } finally {
      setCommentsLoading(false);
    }
  };

  const saveCard = async () => {
    if (!selectedCard) return;
    setSaving(true);
    setSaveError(null);
    try {
      const body = {
        status: formStatus,
        priority: formPriority,
        assignedAgent: formAssignedAgent.trim() || null,
        lastContactAt: formLastContactAt
          ? new Date(formLastContactAt).toISOString()
          : null
      };
      const res = await fetch(`${apiUrl}/cards/${selectedCard.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
      });
      if (!res.ok) {
        throw new Error("Failed to save");
      }
      const updated = (await res.json()) as Card;
      setCards((prev) =>
        prev.map((cardItem) => (cardItem.id === updated.id ? updated : cardItem))
      );
      setSelectedCard(null);
    } catch (error) {
      setSaveError(t(lang, "error_reaching_api"));
    } finally {
      setSaving(false);
    }
  };

  const deleteCard = async () => {
    if (!selectedCard) return;
    if (!window.confirm(t(lang, "delete_confirm"))) return;
    setSaving(true);
    setSaveError(null);
    try {
      const res = await fetch(`${apiUrl}/cards/${selectedCard.id}`, {
        method: "DELETE"
      });
      if (!res.ok) {
        throw new Error("Failed to delete");
      }
      setCards((prev) => prev.filter((cardItem) => cardItem.id !== selectedCard.id));
      closeModal();
    } catch (error) {
      setSaveError(t(lang, "delete_failed"));
    } finally {
      setSaving(false);
    }
  };

  const addComment = async () => {
    if (!selectedCard) return;
    const text = newComment.trim();
    if (!text) {
      setCommentError(t(lang, "add_comment"));
      return;
    }
    setCommentSaving(true);
    setCommentError(null);
    try {
      const res = await fetch(`${apiUrl}/cards/${selectedCard.id}/comments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text })
      });
      if (!res.ok) {
        throw new Error("Failed to add comment");
      }
      setNewComment("");
      await loadComments(selectedCard.id);
    } catch (error) {
      setCommentError(t(lang, "error_reaching_api"));
    } finally {
      setCommentSaving(false);
    }
  };

  const syncWindow = async (payload?: { from: string; to: string }) => {
    if (syncInFlightRef.current) return false;
    syncInFlightRef.current = true;
    setWindowSyncing(true);
    setWindowError(null);
    setWindowResult("");
    try {
      const body = payload
        ? payload
        : undefined;
      const res = await fetchWithTimeout(
        `${apiUrl}/sync/email/window`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: body ? JSON.stringify(body) : undefined
        },
        30000
      );
      if (res.status === 429) {
        setWindowResult(t(lang, "syncing"));
        return false;
      }
      if (!res.ok) {
        const errorBody = (await res.json()) as { error?: string };
        setWindowError(errorBody.error ?? t(lang, "error_reaching_api"));
        return false;
      }
      const data = (await res.json()) as {
        from: string;
        to: string;
        fetched: number;
        processed: number;
        ignored: number;
      };
      setWindowResult(
        `${t(lang, "sync_window")}: ${formatDate(data.from, lang)} -> ${formatDate(
          data.to,
          lang
        )} | ${t(lang, "fetched")} ${data.fetched} | +${data.processed} / ${t(
          lang,
          "ignored"
        )} ${data.ignored}`
      );
      return true;
    } catch (error) {
      setWindowError(t(lang, "error_reaching_api"));
      return false;
    } finally {
      syncInFlightRef.current = false;
      setWindowSyncing(false);
    }
  };

  const syncWindowManual = async () => {
    const fromValue = windowFrom.trim();
    const toValue = windowTo.trim();
    if (!fromValue || !toValue) {
      setCardsError(t(lang, "window_required"));
      return;
    }
    const fromDate = new Date(fromValue);
    const toDate = new Date(toValue);
    if (Number.isNaN(fromDate.getTime()) || Number.isNaN(toDate.getTime())) {
      setCardsError(t(lang, "window_invalid"));
      return;
    }
    if (fromDate >= toDate) {
      setCardsError(t(lang, "window_order"));
      return;
    }
    setCardsError(null);
    const ok = await syncWindow({
      from: windowFrom.trim(),
      to: windowTo.trim()
    });
    if (ok) {
      await loadCards();
    }
  };

  const syncSinceLast = async () => {
    setCardsError(null);
    const ok = await syncWindow();
    if (ok) {
      await loadCards();
    }
  };

  const cardsByStatus = useMemo(() => buildStatusBuckets(cards), [cards]);

  const activeCard = activeId ? cards.find((card) => card.id === activeId) : null;

  const handleDragEnd = (event: {
    active: { id: string | number };
    over: { id: string | number; data?: { current?: { status?: StatusKey } } } | null;
  }) => {
    const activeCardId = String(event.active.id);
    const overId = event.over?.id ? String(event.over.id) : null;
    setActiveId(null);
    setTimeout(() => {
      isDraggingRef.current = false;
    }, 0);

    if (!overId) return;
    if (activeCardId === overId) return;

    const current = cards.find((card) => card.id === activeCardId);
    if (!current) return;

    const overCard = cards.find((card) => card.id === overId);
    const targetStatusFromData = event.over?.data?.current?.status;
    const targetStatus: StatusKey | null = targetStatusFromData
      ? targetStatusFromData
      : overCard
        ? toStatusKey(overCard.status)
      : typeof overId === "string" && overId.startsWith("column:")
        ? (overId.replace("column:", "") as StatusKey)
        : null;

    if (!targetStatus) return;

    // Normalize current status to handle "QUOTED" -> "CONTACTED"
    const currentStatus: StatusKey = toStatusKey(current.status);

    if (currentStatus === targetStatus && overCard) {
      const statusCards = cards.filter((card) => {
        const s = toStatusKey(card.status);
        return s === currentStatus;
      });
      const oldIndex = statusCards.findIndex((card) => card.id === current.id);
      const newIndex = statusCards.findIndex((card) => card.id === overCard.id);
      if (oldIndex !== -1 && newIndex !== -1) {
        const reordered = arrayMove(statusCards, oldIndex, newIndex);
        const nextCards = normalizeOrder([
          ...cards.filter((card) => {
            const s = toStatusKey(card.status);
            return s !== currentStatus;
          }),
          ...reordered
        ]);
        setCards(nextCards);
      }
      return;
    }

    const previousCards = cards;
    const buckets = buildStatusBuckets(cards);
    buckets[currentStatus] = buckets[currentStatus].filter(
      (card) => card.id !== current.id
    );
    const targetList = buckets[targetStatus];
    const insertIndex = overCard
      ? targetList.findIndex((card) => card.id === overCard.id)
      : -1;
    const movedCard = { ...current, status: targetStatus };
    if (insertIndex === -1) {
      targetList.push(movedCard);
    } else {
      targetList.splice(insertIndex, 0, movedCard);
    }
    buckets[targetStatus] = targetList;
    const optimistic = normalizeOrder(
      statusKeys.flatMap((key) => buckets[key])
    );
    setCards(optimistic);

    // Fire async operation in background without awaiting
    fetch(`${apiUrl}/cards/${current.id}/move`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: targetStatus })
    })
      .then(async (res) => {
        if (!res.ok) {
          throw new Error("Failed to move");
        }
        const updated = (await res.json()) as Card;
        setCards((prev) =>
          prev.map((cardItem) => (cardItem.id === updated.id ? updated : cardItem))
        );
      })
      .catch(() => {
        setCards(previousCards);
        setCardsError(t(lang, "move_error"));
      });
  };

  useEffect(() => {
    void loadCards();
  }, []);

  const isAdmin = accessRole === "admin";

  return (
    <div className="page">
      <main className="card">
        <h1>{t(lang, "app_title")}</h1>
        <p>{t(lang, "app_subtitle")}</p>
        <label style={{ marginRight: 12 }}>
          {t(lang, "language_label")}
          <select
            value={lang}
            onChange={(event) => setLang(event.target.value === "en" ? "en" : "es")}
            style={{ marginLeft: 8 }}
          >
            <option value="es">{t(lang, "language_es")}</option>
            <option value="en">{t(lang, "language_en")}</option>
          </select>
        </label>
        {!isAdmin && (
          <button onClick={() => setShowAdminPrompt((prev) => !prev)} type="button">
            {t(lang, "admin_button")}
          </button>
        )}
        {!isAdmin && showAdminPrompt && (
          <>
            <label style={{ marginLeft: 12 }}>
              {t(lang, "access_key")}
              <input
                type="password"
                value={accessKey}
                onChange={(event) => setAccessKey(event.target.value)}
                placeholder={t(lang, "access_key_placeholder")}
                style={{ marginLeft: 8 }}
              />
            </label>
            <button
              type="button"
              onClick={resolveAccess}
              disabled={accessLoading}
              style={{ marginLeft: 12 }}
            >
              {accessLoading ? t(lang, "access_loading") : t(lang, "access_submit")}
            </button>
          </>
        )}
        {isAdmin && (
          <>
            <button onClick={checkApi} disabled={status === "loading"}>
              {status === "loading"
                ? t(lang, "checking")
                : status === "idle"
                  ? t(lang, "check_api")
                  : t(lang, "hide_api")}
            </button>
            <button onClick={downloadCardsCsv} type="button" style={{ marginLeft: 12 }}>
              {t(lang, "download_csv")}
            </button>
            <div className="result">
              {status === "idle" && <span>{t(lang, "result_idle")}</span>}
              {status === "error" && (
                <span className="error">{t(lang, "error_reaching_api")}</span>
              )}
              {status === "done" && result && (
                <pre>{JSON.stringify(result, null, 2)}</pre>
              )}
              {windowResult && <div className="muted">{windowResult}</div>}
              {windowError && <div className="error">{windowError}</div>}
            </div>
          </>
        )}
        {isAdmin && (
          <button onClick={clearAccess} type="button" style={{ marginLeft: 12 }}>
            {t(lang, "admin_logout")}
          </button>
        )}
        {!isAdmin && accessError && <div className="error">{accessError}</div>}

        <section className="cards">
          {isAdmin && (
            <div className="window-panel">
              <label className="window-field">
                {t(lang, "from_t1")}
                <input
                  type="datetime-local"
                  value={windowFrom}
                  onChange={(event) => setWindowFrom(event.target.value)}
                />
              </label>
              <label className="window-field">
                {t(lang, "to_t2")}
                <input
                  type="datetime-local"
                  value={windowTo}
                  onChange={(event) => setWindowTo(event.target.value)}
                />
              </label>
              <button
                onClick={syncWindowManual}
                disabled={windowSyncing}
              >
                {windowSyncing ? t(lang, "syncing") : t(lang, "sync_window")}
              </button>
              <button
                onClick={syncSinceLast}
                disabled={windowSyncing}
                style={{ marginLeft: 12 }}
              >
                {windowSyncing ? t(lang, "syncing") : t(lang, "sync_since_last")}
              </button>
            </div>
          )}
          <h2>{t(lang, "kanban_title")}</h2>
          {cardsLoading && <div>{t(lang, "loading_cards")}</div>}
          {cardsError && <div className="error">{cardsError}</div>}
          {!cardsLoading && !cardsError && cards.length === 0 && (
            <div>{t(lang, "no_cards")}</div>
          )}
          {!cardsLoading && cards.length > 0 && (
            <DndContext
              sensors={sensors}
              collisionDetection={pointerWithin}
              onDragStart={(event) => {
                isDraggingRef.current = true;
                setActiveId(String(event.active.id));
              }}
              onDragCancel={() => {
                isDraggingRef.current = false;
                setActiveId(null);
              }}
              onDragEnd={handleDragEnd}
            >
              <div className="kanban">
                {statusKeys.map((key) => (
                  <DroppableColumn
                    key={key}
                    status={key}
                    label={t(lang, `status_${key}`)}
                    cards={cardsByStatus[key]}
                    onOpen={openCard}
                    isDraggingRef={isDraggingRef}
                    lang={lang}
                  />
                ))}
              </div>
              <DragOverlay>
                {activeCard ? (
                  <div className="kanban-card overlay-card">
                    <div className="card-subject">{activeCard.subject}</div>
                    <div className="card-meta">
                      <span>{activeCard.senderName}</span>
                      <span>{activeCard.senderEmail}</span>
                    </div>
                  </div>
                ) : null}
              </DragOverlay>
            </DndContext>
          )}
        </section>
      </main>

      {selectedCard && (
        <div className="modal-overlay" onClick={closeModal}>
          <div className="modal" onClick={(event) => event.stopPropagation()}>
            <div className="modal-header">
              <div>
                <h3>{selectedCard.subject}</h3>
                <p>
                  {selectedCard.senderName} - {selectedCard.senderEmail}
                </p>
              </div>
              <button className="modal-close" onClick={closeModal} type="button">
                x
              </button>
            </div>

            <div className="modal-body">
              <div className="form-grid">
                <label>
                  {t(lang, "status_label")}
                  <select
                    value={formStatus}
                    onChange={(event) =>
                      setFormStatus(event.target.value as Card["status"])
                    }
                  >
                    {statusKeys.map((key) => (
                      <option key={key} value={key}>
                        {t(lang, `status_${key}`)}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  {t(lang, "priority_label")}
                  <select
                    value={formPriority}
                    onChange={(event) =>
                      setFormPriority(event.target.value as Card["priority"])
                    }
                  >
                    <option value="LOW">{t(lang, "priority_low")}</option>
                    <option value="MEDIUM">{t(lang, "priority_medium")}</option>
                    <option value="HIGH">{t(lang, "priority_high")}</option>
                  </select>
                </label>
                <label>
                  {t(lang, "assigned_agent")}
                  <input
                    value={formAssignedAgent}
                    onChange={(event) => setFormAssignedAgent(event.target.value)}
                    placeholder={t(lang, "assigned_agent_placeholder")}
                  />
                </label>
                <label>
                  {t(lang, "last_contact_at")}
                  <input
                    type="datetime-local"
                    value={formLastContactAt}
                    onChange={(event) => setFormLastContactAt(event.target.value)}
                  />
                </label>
                <div className="readonly-field">
                  {t(lang, "days_no_follow_up")}
                  <span>{formatDaysNoFollowUp(lang, selectedCard)}</span>
                </div>
                <div className="readonly-field">
                  {t(lang, "received_at")}
                  <span>{formatDate(selectedCard.receivedAt, lang)}</span>
                </div>
              </div>

              <div className="email-body">
                <div className="email-body-title">{t(lang, "email_body")}</div>
                <pre className="email-body-content">
                  {cleanBodyForDisplay(selectedCard.body) || t(lang, "no_email_body")}
                </pre>
              </div>

              {saveError && <div className="error">{saveError}</div>}
              <button onClick={saveCard} disabled={saving} type="button">
                {saving ? t(lang, "saving") : t(lang, "save")}
              </button>
              <button onClick={deleteCard} disabled={saving} type="button">
                {t(lang, "delete_card")}
              </button>
            </div>

            <div className="modal-comments">
              <h4>{t(lang, "comments")}</h4>
              {commentsLoading && <div>{t(lang, "loading_cards")}</div>}
              {commentsError && <div className="error">{commentsError}</div>}
              {!commentsLoading && comments.length === 0 && (
                <div className="muted">{t(lang, "no_comments")}</div>
              )}
              {comments.length > 0 && (
                <ul className="comment-list">
                  {comments.map((comment) => (
                    <li key={comment.id} className="comment-item">
                      <div>{comment.text}</div>
                      <span className="comment-date">
                        {formatDate(comment.createdAt, lang)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              <textarea
                value={newComment}
                onChange={(event) => setNewComment(event.target.value)}
                placeholder={t(lang, "add_comment")}
                rows={3}
              />
              {commentError && <div className="error">{commentError}</div>}
              <button
                onClick={addComment}
                disabled={commentSaving}
                type="button"
              >
                {commentSaving ? t(lang, "adding_comment") : t(lang, "add_comment")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

type DroppableColumnProps = {
  status: StatusKey;
  label: string;
  cards: Card[];
  onOpen: (card: Card) => void;
  isDraggingRef: React.MutableRefObject<boolean>;
  lang: Lang;
};

function DroppableColumn({ status, label, cards, onOpen, isDraggingRef, lang }: DroppableColumnProps) {
  const { setNodeRef, isOver } = useDroppable({
    id: `column:${status}`,
    data: { type: "column", status }
  });

  return (
    <div ref={setNodeRef} className="kanban-column-wrapper">
      <Column
        status={status}
        label={label}
        cards={cards}
        onOpen={onOpen}
        isOver={isOver}
        isDraggingRef={isDraggingRef}
        lang={lang}
      />
    </div>
  );
}
