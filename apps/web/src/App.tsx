import { useEffect, useMemo, useRef, useState } from "react";
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  closestCorners,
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

const statusKeys = ["NEW", "CONTACTED", "NEGOTIATION", "WON", "LOST"] as const;

const DEFAULT_API_URL = "http://localhost:3001";
const TIME_ZONE = "America/Monterrey";

type StatusKey = (typeof statusKeys)[number];

const normalizeOrder = (cards: Card[]) =>
  statusKeys.flatMap((key) => cards.filter((card) => card.status === key));

const buildStatusBuckets = (cards: Card[]) => {
  const buckets: Record<StatusKey, Card[]> = {
    NEW: [],
    CONTACTED: [],
    NEGOTIATION: [],
    WON: [],
    LOST: []
  };
  cards.forEach((card) => {
    if (card.status === "QUOTED") {
      buckets.CONTACTED.push(card);
      return;
    }
    buckets[card.status].push(card);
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
  } = useSortable({ id: card.id });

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
  const [lastFetchAt, setLastFetchAt] = useState<string | null>(null);
  const [syncing, setSyncing] = useState<boolean>(false);
  const [syncStatus, setSyncStatus] = useState<string>("");
  const [windowFrom, setWindowFrom] = useState<string>("");
  const [windowTo, setWindowTo] = useState<string>("");
  const [windowResult, setWindowResult] = useState<string>("");
  const [windowError, setWindowError] = useState<string | null>(null);
  const [windowSyncing, setWindowSyncing] = useState<boolean>(false);
  const apiUrl = import.meta.env.VITE_API_URL || DEFAULT_API_URL;

  const syncEnabled =
    String(import.meta.env.VITE_EMAIL_SYNC_ENABLED ?? "true") === "true";
  const autoRefreshEnabled =
    String(import.meta.env.VITE_AUTO_REFRESH ?? "true") === "true";
  const refreshIntervalMs =
    Number(import.meta.env.VITE_REFRESH_INTERVAL_MS ?? "15000") || 15000;
  const [syncMode, setSyncMode] = useState<"auto" | "manual">("manual");
  const isAutoMode = syncMode === "auto";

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
      setLastFetchAt(new Date().toISOString());
    } catch (error) {
      setCardsError(t(lang, "error_reaching_api"));
    } finally {
      setCardsLoading(false);
    }
  };

  const checkApi = async () => {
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

  const createSampleCard = async () => {
    try {
      await fetch(`${apiUrl}/cards`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subject: "Sample lead from demo",
          senderName: "Jane Doe",
          senderEmail: "jane.doe@example.com",
          source: "MANUAL"
        })
      });
      await loadCards();
    } catch (error) {
      setCardsError(t(lang, "error_reaching_api"));
    }
  };

  const clearCards = async () => {
    try {
      await fetch(`${apiUrl}/cards`, { method: "DELETE" });
      setCards([]);
    } catch (error) {
      setCardsError(t(lang, "error_reaching_api"));
    }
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

  const runSyncFlow = async () => {
    if (!syncEnabled) {
      setCardsError(t(lang, "sync_disabled"));
      return;
    }
    if (syncInFlightRef.current) return;
    syncInFlightRef.current = true;
    setSyncing(true);
    try {
      const res = await fetchWithTimeout(
        `${apiUrl}/sync/email`,
        { method: "POST" },
        30000
      );
      if (res.status === 400) {
        const errorBody = (await res.json()) as { error?: string };
        if (errorBody.error === "not_activated") {
          setSyncStatus(t(lang, "syncing"));
          return;
        }
      }
      if (res.status === 429) {
        setSyncStatus(t(lang, "syncing"));
        return;
      }
      const data = (await res.json()) as {
        processed: number;
        ignored: number;
        errors: number;
      };
      const summary = `${t(lang, "sync_label")}: ${data.processed} ${t(lang, "sync_processed")} / ${data.ignored} ${t(lang, "sync_ignored")}`;
      setCardsError(summary);
      setSyncStatus(summary);
      const since = lastFetchAt ?? new Date(0).toISOString();
      const nowIso = new Date().toISOString();
      const cardsRes = await fetch(
        `${apiUrl}/cards?since=${encodeURIComponent(since)}`
      );
      const newCards = (await cardsRes.json()) as Card[];
      if (newCards.length > 0) {
        setCards((prev) => {
          const map = new Map(prev.map((card) => [card.id, card]));
          newCards.forEach((card) => map.set(card.id, card));
          return normalizeOrder(Array.from(map.values()));
        });
      }
      setLastFetchAt(nowIso);
    } catch (error) {
      setCardsError(t(lang, "error_reaching_api"));
      setSyncStatus(t(lang, "error_reaching_api"));
    } finally {
      syncInFlightRef.current = false;
      setSyncing(false);
    }
  };

  const syncWindow = async (payload?: { from: string; to: string }) => {
    if (!syncEnabled) {
      setWindowError(t(lang, "error_reaching_api"));
      return false;
    }
    if (!isAutoMode && !payload) {
      return false;
    }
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
    if (!syncEnabled) {
      setCardsError(t(lang, "sync_disabled"));
      return;
    }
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

  const cardsByStatus = useMemo(() => buildStatusBuckets(cards), [cards]);

  const activeCard = activeId ? cards.find((card) => card.id === activeId) : null;

  const handleDragEnd = async (event: {
    active: { id: string };
    over: { id: string } | null;
  }) => {
    const activeCardId = event.active.id;
    const overId = event.over?.id;
    setActiveId(null);
    setTimeout(() => {
      isDraggingRef.current = false;
    }, 0);

    if (!overId) return;
    if (activeCardId === overId) return;

    const current = cards.find((card) => card.id === activeCardId);
    if (!current) return;

    const overCard = cards.find((card) => card.id === overId);
    const targetStatus: StatusKey | null = overCard
      ? overCard.status
      : typeof overId === "string" && overId.startsWith("column:")
        ? (overId.replace("column:", "") as StatusKey)
        : null;

    if (!targetStatus) return;

    if (current.status === targetStatus && overCard) {
      const statusCards = cards.filter((card) => card.status === current.status);
      const oldIndex = statusCards.findIndex((card) => card.id === current.id);
      const newIndex = statusCards.findIndex((card) => card.id === overCard.id);
      if (oldIndex !== -1 && newIndex !== -1) {
        const reordered = arrayMove(statusCards, oldIndex, newIndex);
        const nextCards = normalizeOrder([
          ...cards.filter((card) => card.status !== current.status),
          ...reordered
        ]);
        setCards(nextCards);
      }
      return;
    }

    const previousCards = cards;
    const buckets = buildStatusBuckets(cards);
    buckets[current.status] = buckets[current.status].filter(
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

    try {
      const res = await fetch(`${apiUrl}/cards/${current.id}/move`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: targetStatus })
      });
      if (!res.ok) {
        throw new Error("Failed to move");
      }
      const updated = (await res.json()) as Card;
      setCards((prev) =>
        prev.map((cardItem) => (cardItem.id === updated.id ? updated : cardItem))
      );
    } catch (error) {
      setCards(previousCards);
      setCardsError(t(lang, "move_error"));
    }
  };

  useEffect(() => {
    loadCards();
  }, []);

  useEffect(() => {
    if (!autoRefreshEnabled || !syncEnabled || !isAutoMode) return;
    const interval = setInterval(() => {
      syncWindow();
    }, refreshIntervalMs);
    return () => clearInterval(interval);
  }, [autoRefreshEnabled, refreshIntervalMs, lastFetchAt, syncEnabled, isAutoMode]);

  return (
    <div className="page">
      <main className="card">
        <h1>{t(lang, "app_title")}</h1>
        <p>{t(lang, "app_subtitle")}</p>
        <label style={{ marginRight: 12 }}>
          {t(lang, "sync_mode")}
          <select
            value={syncMode}
            onChange={(event) =>
              setSyncMode(event.target.value === "manual" ? "manual" : "auto")
            }
            style={{ marginLeft: 8 }}
          >
            <option value="auto">{t(lang, "sync_mode_auto")}</option>
            <option value="manual">{t(lang, "sync_mode_manual")}</option>
          </select>
        </label>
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
        <button onClick={checkApi} disabled={status === "loading"}>
          {status === "loading" ? t(lang, "checking") : t(lang, "check_api")}
        </button>
        {syncMode !== "auto" && (
          <>
            <input
              type="datetime-local"
              value={windowFrom}
              onChange={(event) => setWindowFrom(event.target.value)}
              style={{ marginLeft: 12 }}
              placeholder={t(lang, "from_t1")}
            />
            <input
              type="datetime-local"
              value={windowTo}
              onChange={(event) => setWindowTo(event.target.value)}
              style={{ marginLeft: 12 }}
              placeholder={t(lang, "to_t2")}
            />
          </>
        )}
        <button
          onClick={syncWindow}
          style={{ marginLeft: 12 }}
          disabled={!syncEnabled || windowSyncing || !isAutoMode}
        >
          {t(lang, "sync_window")}
        </button>
        <button onClick={createSampleCard} style={{ marginLeft: 12 }}>
          {t(lang, "create_sample")}
        </button>
        <button onClick={clearCards} style={{ marginLeft: 12 }}>
          {t(lang, "clear_cards")}
        </button>

        <div className="result">
          {status === "idle" && <span>{t(lang, "result_idle")}</span>}
          {status === "error" && (
            <span className="error">{t(lang, "error_reaching_api")}</span>
          )}
          {status === "done" && result && (
            <pre>{JSON.stringify(result, null, 2)}</pre>
          )}
          {syncStatus && <div className="muted">{syncStatus}</div>}
          {windowResult && <div className="muted">{windowResult}</div>}
          {windowError && <div className="error">{windowError}</div>}
        </div>

        <section className="cards">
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
              disabled={!syncEnabled || windowSyncing || isAutoMode}
            >
              {windowSyncing ? t(lang, "syncing") : t(lang, "sync_window")}
            </button>
          </div>
          <h2>{t(lang, "kanban_title")}</h2>
          {cardsLoading && <div>{t(lang, "loading_cards")}</div>}
          {cardsError && <div className="error">{cardsError}</div>}
          {!cardsLoading && !cardsError && cards.length === 0 && (
            <div>{t(lang, "no_cards")}</div>
          )}
          {!cardsLoading && cards.length > 0 && (
            <DndContext
              sensors={sensors}
              collisionDetection={closestCorners}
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
                  {selectedCard.body || t(lang, "no_email_body")}
                </pre>
              </div>

              {saveError && <div className="error">{saveError}</div>}
              <button onClick={saveCard} disabled={saving} type="button">
                {saving ? t(lang, "saving") : t(lang, "save")}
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
