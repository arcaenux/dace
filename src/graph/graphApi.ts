import { invoke } from "@tauri-apps/api/core";
import { isTauriEnvironment } from "../focus/tauriWindow.ts";
import type { StoredPosition } from "./graphLayout.ts";

/**
 * Connections-specific backend calls: saved Atlas positions (kept in the
 * library database's settings table) and the evidence behind a meaning
 * suggestion. The browser preview keeps positions in localStorage instead.
 */

const PREVIEW_POSITIONS_KEY = "dace.connections.positions.v1";

type PositionRecord = Record<string, StoredPosition>;

function readPreviewPositions(): PositionRecord {
  try {
    return JSON.parse(window.localStorage.getItem(PREVIEW_POSITIONS_KEY) || "{}") as PositionRecord;
  } catch {
    return {};
  }
}

export async function loadGraphPositions(): Promise<Map<string, StoredPosition>> {
  const raw = isTauriEnvironment() ? await invoke<PositionRecord>("get_graph_positions") : readPreviewPositions();
  const positions = new Map<string, StoredPosition>();
  for (const [id, value] of Object.entries(raw ?? {})) {
    if (value && Number.isFinite(value.x) && Number.isFinite(value.y)) positions.set(id, { x: value.x, y: value.y, g: value.g });
  }
  return positions;
}

/** Merges `changes` into the saved layout, or replaces it when `replace`. */
export async function saveGraphPositions(changes: Map<string, StoredPosition>, replace = false): Promise<void> {
  const payload: PositionRecord = {};
  for (const [id, point] of changes) {
    if (Number.isFinite(point.x) && Number.isFinite(point.y)) payload[id] = { x: point.x, y: point.y, ...(point.g ? { g: point.g } : {}) };
  }
  if (isTauriEnvironment()) {
    await invoke<number>("save_graph_positions", { positions: payload, replace });
    return;
  }
  try {
    const next = replace ? payload : { ...readPreviewPositions(), ...payload };
    window.localStorage.setItem(PREVIEW_POSITIONS_KEY, JSON.stringify(next));
  } catch {
    // Browser storage is optional in the preview.
  }
}

export interface SemanticLinkExplanation {
  score: number | null;
  state: string | null;
  best_similarity: number | null;
  from_passage: string | null;
  to_passage: string | null;
  from_indexed: boolean;
  to_indexed: boolean;
  from_current: boolean;
  to_current: boolean;
}

/** Closest indexed passages behind a meaning suggestion; null in the preview. */
export async function explainSemanticLink(fromId: string, toId: string): Promise<SemanticLinkExplanation | null> {
  if (!isTauriEnvironment()) return null;
  return await invoke<SemanticLinkExplanation>("explain_semantic_link", { fromId, toId });
}
