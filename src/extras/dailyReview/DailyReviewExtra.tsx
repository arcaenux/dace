import { useCallback, useEffect, useState } from "react";
import { listDueReviewItems, gradeReviewItem, type ReviewItem } from "./reviewApi.ts";

const GRADES = ["again", "hard", "good", "easy"] as const;

interface DailyReviewExtraProps {
  /** Show the first-run explanation inside the compact review card. */
  showIntroNotice?: boolean;
  onKeepIntro?: () => void;
  onDisable?: () => void;
}

export function DailyReviewExtra({
  showIntroNotice = false,
  onKeepIntro,
  onDisable,
}: DailyReviewExtraProps) {
  const [items, setItems] = useState<ReviewItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [index, setIndex] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    void listDueReviewItems()
      .then((due) => {
        setItems(due);
        setIndex(0);
        setRevealed(false);
      })
      .catch(() => {
        setItems([]);
      })
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const item = items[index];

  const grade = async (rating: string) => {
    if (!item || busy) return;
    setBusy(true);
    try {
      await gradeReviewItem(item.item_type, item.item_id, rating);
      setRevealed(false);
      load();
    } catch {
      // Leave the answer visible so the grade can be tried again.
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className={`daily-review${collapsed ? " is-collapsed" : ""}`} aria-label="Daily review">
      <header className="daily-review-head">
        <div className="daily-review-heading">
          <span className="home-eyebrow">Daily review</span>
          {!loading && items.length > 0 && (
            <span className="daily-review-count">{items.length} due</span>
          )}
        </div>
        {item && (
          <button
            type="button"
            className="daily-review-hide"
            aria-expanded={!collapsed}
            onClick={() => setCollapsed((value) => !value)}
          >
            {collapsed ? "Show" : "Hide"}
          </button>
        )}
      </header>

      {showIntroNotice && (
        <div className="daily-review-intro">
          <p>Saved highlights, concepts and question cards return here when they are due.</p>
          <div className="daily-review-intro-actions">
            <button type="button" onClick={onKeepIntro}>Keep on</button>
            <button type="button" onClick={onDisable}>Turn off</button>
          </div>
        </div>
      )}

      {loading ? (
        <p className="daily-review-empty">Checking what is due…</p>
      ) : !item ? (
        <p className="daily-review-empty">Nothing due today.</p>
      ) : collapsed ? null : (
        <div className="daily-review-body">
          <p className="daily-review-prompt">{item.prompt}</p>
          {revealed && <p className="daily-review-answer">{item.answer}</p>}
          {!revealed ? (
            <button type="button" className="daily-review-reveal" onClick={() => setRevealed(true)}>
              Reveal answer
            </button>
          ) : (
            <div className="daily-review-grades" role="group" aria-label="Grade this review item">
              {GRADES.map((gradeName) => (
                <button
                  key={gradeName}
                  type="button"
                  disabled={busy}
                  onClick={() => void grade(gradeName)}
                >
                  {gradeName[0].toUpperCase() + gradeName.slice(1)}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
