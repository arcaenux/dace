import { FC, useEffect, useMemo, useState } from "react";
import { ArrowRight, BookOpen, FileText, Focus, Library, Network, Plus } from "lucide-react";
import * as knowledgeApi from "../knowledge/knowledgeApi";
import { KnowledgeRecordSummary } from "../knowledge/types";
import { stripMarkdownPreview } from "../knowledge/markdownFormat.ts";
import { attachmentDisplayTitle, type LibrarySource } from "../attachments/types.ts";
import { lazy, Suspense } from "react";
import { loadDailyReviewExtra } from "../extras/registry.ts";
import { useSettings } from "../settings/SettingsContext.tsx";
const DailyReviewExtra = lazy(() => loadDailyReviewExtra().then((m) => ({ default: m.DailyReviewExtra })));

interface WorkspaceIntroProps {
  sources: LibrarySource[];
  onOpenCommands: () => void;
  onOpenShortcuts: () => void;
  onEnterFocus: () => void;
  onOpenKnowledgeDesk: () => void;
  onNewRecord?: () => void;
  onOpenReader: () => void;
  onOpenGraph: () => void;
  onOpenRecord: (id: string) => void;
  onExportBackup: () => void;
  onRestoreBackup: () => void;
  onOpenLibrary: () => void;
  onOpenSource: (attachmentId: string) => void;
}

const formatRelativeTime = (timestamp?: string): string => {
  if (!timestamp) return "Recently";
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "Recently";

  const now = new Date();
  if (date.toDateString() === now.toDateString()) {
    return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return "Yesterday";
  return date.toLocaleDateString([], { month: "short", day: "numeric" });
};

/** Re-render on the minute boundary only; the clock never shows seconds. */
function useMinuteClock(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let interval: number | undefined;
    const align = window.setTimeout(() => {
      setNow(new Date());
      interval = window.setInterval(() => setNow(new Date()), 60_000);
    }, 60_000 - (Date.now() % 60_000) + 50);
    return () => {
      window.clearTimeout(align);
      if (interval !== undefined) window.clearInterval(interval);
    };
  }, []);
  return now;
}

export const WorkspaceIntro: FC<WorkspaceIntroProps> = ({
  onOpenCommands,
  onEnterFocus,
  onOpenKnowledgeDesk,
  onNewRecord,
  onOpenReader,
  onOpenGraph,
  onOpenRecord,
  onOpenLibrary,
  onOpenSource,
  sources,
}) => {
  const settingsContext = useSettings();
  const { settings } = settingsContext;
  const [showReviewNotice, setShowReviewNotice] = useState(() => localStorage.getItem("dace.daily-review-notice.v1") !== "seen");
  const [recent, setRecent] = useState<KnowledgeRecordSummary[]>([]);
  const [hasLoaded, setHasLoaded] = useState(false);

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const list = await knowledgeApi.listRecords(undefined, 6, 0);
        if (mounted) setRecent(list.slice(0, 6));
      } catch {
        if (mounted) setRecent([]);
      } finally {
        if (mounted) setHasLoaded(true);
      }
    })();
    return () => {
      mounted = false;
    };
  }, []);

  const recentSources = useMemo(
    () =>
      sources
        .filter((source) => source.status === "reading" && source.last_opened_at)
        .sort((a, b) => (b.last_opened_at ?? "").localeCompare(a.last_opened_at ?? ""))
        .slice(0, 3),
    [sources]
  );

  const now = useMinuteClock();
  const hours = now.getHours();
  const greeting = hours < 5 ? "Working late" : hours < 12 ? "Good morning" : hours < 18 ? "Good afternoon" : "Good evening";

  const { clock, dayPeriod } = useMemo(() => {
    const parts = new Intl.DateTimeFormat([], { hour: "numeric", minute: "2-digit" }).formatToParts(now);
    return {
      clock: parts
        .filter((part) => part.type !== "dayPeriod")
        .map((part) => part.value)
        .join("")
        .trim(),
      dayPeriod: parts.find((part) => part.type === "dayPeriod")?.value ?? "",
    };
  }, [now]);

  const weekday = now.toLocaleDateString([], { weekday: "long" });
  const longDate = now.toLocaleDateString([], { day: "numeric", month: "long", year: "numeric" });
  const startWriting = onNewRecord || onOpenKnowledgeDesk;

  const [latest, ...others] = recent;
  const spaces = [
    { id: "library", title: "Library", icon: Library, action: onOpenLibrary },
    { id: "desk", title: "Desk", icon: BookOpen, action: onOpenKnowledgeDesk },
    { id: "reader", title: "Reader", icon: FileText, action: onOpenReader },
    { id: "graph", title: "Graph", icon: Network, action: onOpenGraph },
  ];

  return (
    <div className="home-workspace home-clean">
      <span className="sr-only">DACE — A SPACE FOR LEARNING</span>

      <div className="home-layout">
        {showReviewNotice && <aside className="home-review-notice" aria-label="Daily review introduction"><span>Daily review brings saved highlights, concepts and question cards back when they are due.</span><button type="button" onClick={() => { localStorage.setItem("dace.daily-review-notice.v1", "seen"); setShowReviewNotice(false); }}>Keep on</button><button type="button" onClick={() => { void settingsContext.update((current) => ({ ...current, extras: { ...current.extras, dailyReview: false } })); localStorage.setItem("dace.daily-review-notice.v1", "seen"); setShowReviewNotice(false); }}>Turn off</button></aside>}
        {!settingsContext.loading && settings.extras.dailyReview && <Suspense fallback={<p>Loading daily review…</p>}><DailyReviewExtra /></Suspense>}
        {/* Left: the time, big and bold, with the date beneath it. */}
        <section className="home-clock" aria-label="Today">
          <span className="home-greeting">{greeting}</span>
          <time className="home-time" dateTime={now.toISOString()} aria-label={`${clock} ${dayPeriod}`.trim()}>
            {clock}
            {dayPeriod && <span className="home-ampm">{dayPeriod}</span>}
          </time>
          <p className="home-date">
            <span className="home-weekday">{weekday}</span>
            <span className="home-longdate">{longDate}</span>
          </p>

          <div className="home-quick">
            <button type="button" className="home-pill is-primary" onClick={startWriting}>
              <Plus size={14} strokeWidth={2} aria-hidden="true" />
              New note
            </button>
            <button type="button" className="home-pill" onClick={onEnterFocus} title="Distraction-free Focus Space (F11)">
              <Focus size={14} strokeWidth={1.7} aria-hidden="true" />
              Focus
            </button>
            <button type="button" className="home-pill is-ghost" onClick={onOpenCommands} title="Command palette">
              Commands <kbd>Ctrl K</kbd>
            </button>
          </div>
        </section>

        {/* Right: one clean zone — continue, recent, spaces. */}
        <section className="home-zone" aria-label="Pick up where you left off">
          {recentSources.length > 0 && (
            <div className="home-block">
              <div className="home-block-head">
                <span className="home-eyebrow">Continue reading</span>
                <button type="button" className="home-link" onClick={onOpenLibrary}>
                  Library
                </button>
              </div>
              <ul className="home-recent">
                {recentSources.map((source) => (
                  <li key={source.id}>
                    <button type="button" onClick={() => onOpenSource(source.id)}>
                      <span className="home-recent-title">{attachmentDisplayTitle(source)}</span>
                      <time className="home-record-time" dateTime={source.last_opened_at || source.created_at}>
                        {source.last_page && source.page_count
                          ? `p. ${source.last_page} / ${source.page_count}`
                          : formatRelativeTime(source.last_opened_at || source.created_at)}
                      </time>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {latest ? (
            <button type="button" className="home-continue" onClick={() => onOpenRecord(latest.id)}>
              <span className="home-eyebrow">Continue writing</span>
              <span className="home-continue-title">{latest.title.trim() || "Untitled"}</span>
              {latest.preview && (
                <span className="home-continue-preview">{stripMarkdownPreview(latest.preview)}</span>
              )}
              <span className="home-continue-foot">
                <time className="home-record-time" dateTime={latest.updated_at}>
                  Edited {formatRelativeTime(latest.updated_at)}
                </time>
                <ArrowRight size={14} strokeWidth={1.7} aria-hidden="true" />
              </span>
            </button>
          ) : (
            hasLoaded && (
              <button type="button" className="home-continue is-empty" onClick={startWriting}>
                <span className="home-eyebrow">A blank page</span>
                <span className="home-continue-title">Start your first note</span>
                <span className="home-continue-preview">
                  Capture a thought, then connect it to sources in the reader.
                </span>
                <span className="home-continue-foot">
                  <span>Ctrl N</span>
                  <ArrowRight size={14} strokeWidth={1.7} aria-hidden="true" />
                </span>
              </button>
            )
          )}

          {others.length > 0 && (
            <div className="home-block">
              <div className="home-block-head">
                <span className="home-eyebrow">Recent</span>
                <button type="button" className="home-link" onClick={onOpenKnowledgeDesk}>
                  All notes
                </button>
              </div>
              <ul className="home-recent">
                {others.slice(0, 4).map((rec) => (
                  <li key={rec.id}>
                    <button type="button" onClick={() => onOpenRecord(rec.id)}>
                      <span className="home-recent-title">{rec.title.trim() || "Untitled"}</span>
                      <time className="home-record-time" dateTime={rec.updated_at}>
                        {formatRelativeTime(rec.updated_at)}
                      </time>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <nav className="home-spaces" aria-label="Workspaces">
            {spaces.map(({ id, title, icon: Icon, action }) => (
              <button key={id} type="button" className="home-space" onClick={action}>
                <Icon size={15} strokeWidth={1.6} aria-hidden="true" />
                {title}
              </button>
            ))}
          </nav>
        </section>
      </div>
    </div>
  );
};
