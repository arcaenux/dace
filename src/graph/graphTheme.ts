import type { EdgeCategory, NodeKindKey } from "./graphModel.ts";

/**
 * The Connections visual language, as pure data so it can be tested:
 * - Confirmed links are solid. Pending suggestions are never solid.
 * - Similar-meaning suggestions are violet dashes whose strength follows the
 *   stored similarity; rule-based suggestions are amber dots.
 * - Accepted suggestions are solid like any link, with a small mark in the
 *   colour of where they came from.
 * - Mentions ([[links]] in text) are the lightest solid line.
 * - Note kinds differ by shape, not by colour, so colour stays reserved for
 *   meaning (selection, suggestions).
 */

export type ColorRole = "neutral" | "strong" | "semantic" | "lexical" | "brand";
export type EdgeEmphasis = "path" | "highlight" | "normal" | "dim";
export type NodeEmphasis = "focus" | "near" | "normal" | "context" | "dim" | "faint";
export type NodeShape = "circle" | "square" | "diamond" | "ring";

export interface EdgeStyle {
  role: ColorRole;
  /** Screen pixels. */
  width: number;
  alpha: number;
  dash: number[];
  lineCap: "butt" | "round";
  arrow: boolean;
  /** Small mid-line mark for accepted suggestions. */
  originMark: ColorRole | null;
}

export interface CategoryInfo {
  label: string;
  /** One sentence for the legend and inspector. */
  description: string;
  confirmed: boolean;
}

export const CATEGORY_INFO: Record<EdgeCategory, CategoryInfo> = {
  explicit: {
    label: "Linked",
    description: "A connection saved between two notes.",
    confirmed: true,
  },
  mention: {
    label: "Mention",
    description: "One note links to the other with [[ ]] in its text.",
    confirmed: true,
  },
  accepted_semantic: {
    label: "Accepted · similar meaning",
    description: "Suggested by meaning and accepted by you. It is now a saved link.",
    confirmed: true,
  },
  accepted_lexical: {
    label: "Accepted suggestion",
    description: "A suggested link you accepted. It is now a saved link.",
    confirmed: true,
  },
  semantic: {
    label: "Similar meaning",
    description: "Found by the local meaning model. Not part of your notes until you accept it.",
    confirmed: false,
  },
  suggestion: {
    label: "Suggested link",
    description: "Suggested from shared context, such as the same document or group. Not saved until you accept it.",
    confirmed: false,
  },
};

export interface KindInfo {
  label: string;
  plural: string;
  shape: NodeShape;
}

export const KIND_INFO: Record<NodeKindKey, KindInfo> = {
  note: { label: "Note", plural: "Notes", shape: "circle" },
  source_note: { label: "Source note", plural: "Source notes", shape: "square" },
  concept: { label: "Concept", plural: "Concepts", shape: "diamond" },
  inbox: { label: "Inbox", plural: "Inbox", shape: "ring" },
};

/** Maps a similarity score onto a visible but honest opacity range. */
export function semanticAlpha(score: number | null): number {
  if (score === null) return 0.35;
  const t = Math.min(1, Math.max(0, (score - 0.3) / 0.6));
  return 0.3 + t * 0.6;
}

export function edgeStyle(category: EdgeCategory, emphasis: EdgeEmphasis, score: number | null, directed: boolean): EdgeStyle {
  let style: EdgeStyle;
  switch (category) {
    case "explicit":
      style = { role: "neutral", width: 1.4, alpha: 0.62, dash: [], lineCap: "butt", arrow: directed, originMark: null };
      break;
    case "accepted_semantic":
      style = { role: "neutral", width: 1.4, alpha: 0.62, dash: [], lineCap: "butt", arrow: directed, originMark: "semantic" };
      break;
    case "accepted_lexical":
      style = { role: "neutral", width: 1.4, alpha: 0.62, dash: [], lineCap: "butt", arrow: directed, originMark: "lexical" };
      break;
    case "mention":
      style = { role: "neutral", width: 1, alpha: 0.36, dash: [], lineCap: "butt", arrow: false, originMark: null };
      break;
    case "semantic":
      style = { role: "semantic", width: 1.3, alpha: semanticAlpha(score), dash: [6, 4], lineCap: "butt", arrow: false, originMark: null };
      break;
    case "suggestion":
      style = { role: "lexical", width: 1.6, alpha: 0.72, dash: [0.5, 4.5], lineCap: "round", arrow: false, originMark: null };
      break;
  }
  if (emphasis === "path") {
    return { ...style, role: "brand", width: 3, alpha: 1, dash: [], lineCap: "round" };
  }
  if (emphasis === "highlight") {
    return {
      ...style,
      role: style.role === "neutral" ? "strong" : style.role,
      width: style.width + 0.8,
      alpha: Math.min(1, Math.max(style.alpha, 0.75) + 0.15),
    };
  }
  if (emphasis === "dim") {
    return { ...style, alpha: style.alpha * 0.2, arrow: false, originMark: null };
  }
  return style;
}

/** Opacity applied to a whole node (fill, stroke and label). */
export const NODE_ALPHA: Record<NodeEmphasis, number> = {
  focus: 1,
  near: 1,
  normal: 1,
  context: 0.85,
  dim: 0.3,
  faint: 0.1,
};

export interface GraphPalette {
  bg: string;
  surface: string;
  neutral: string;
  strong: string;
  semantic: string;
  lexical: string;
  brand: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  /** Opaque island tint, pre-mixed with the background to avoid alpha build-up. */
  island: string;
  islandEdge: string;
}

/** Accepts `#rgb`, `#rrggbb`, `rgb(...)` or `r, g, b`; returns "r, g, b". */
export function toRgbTriplet(color: string, fallback: string): string {
  const value = color.trim();
  if (!value) return fallback;
  const hex = value.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hex) {
    const digits = hex[1].length === 3 ? hex[1].split("").map((c) => c + c).join("") : hex[1];
    return [0, 2, 4].map((i) => parseInt(digits.slice(i, i + 2), 16)).join(", ");
  }
  const rgb = value.match(/rgba?\(([^)]+)\)/i);
  const parts = (rgb ? rgb[1] : value).split(",").slice(0, 3).map((part) => Number(part.trim()));
  return parts.length === 3 && parts.every(Number.isFinite) ? parts.join(", ") : fallback;
}

export function mixRgb(a: string, b: string, t: number): string {
  const pa = a.split(",").map(Number);
  const pb = b.split(",").map(Number);
  return pa.map((value, i) => Math.round(value + (pb[i] - value) * t)).join(", ");
}

export function rgba(triplet: string, alpha: number): string {
  return `rgba(${triplet}, ${Math.max(0, Math.min(1, alpha)).toFixed(3)})`;
}

/** Reads the semantic token layer so the canvas follows light and dark mode. */
export function readGraphPalette(): GraphPalette {
  const styles = getComputedStyle(document.documentElement);
  const token = (name: string) => styles.getPropertyValue(name);
  const bg = toRgbTriplet(token("--bg-app-rgb"), "11, 15, 23");
  const surface = toRgbTriplet(token("--bg-surface-rgb"), "17, 23, 34");
  const neutral = toRgbTriplet(token("--neutral-500-rgb"), "120, 113, 108");
  const textPrimary = toRgbTriplet(token("--text-primary"), "226, 232, 242");
  return {
    bg,
    surface,
    neutral,
    strong: mixRgb(neutral, textPrimary, 0.55),
    semantic: toRgbTriplet(token("--accent-violet"), "167, 139, 250"),
    lexical: toRgbTriplet(token("--status-warning"), "251, 191, 36"),
    brand: toRgbTriplet(token("--brand-blue-rgb"), "25, 123, 250"),
    textPrimary,
    textSecondary: toRgbTriplet(token("--text-secondary"), "196, 205, 219"),
    textMuted: toRgbTriplet(token("--text-muted"), "161, 161, 170"),
    island: mixRgb(bg, neutral, 0.06),
    islandEdge: mixRgb(bg, neutral, 0.16),
  };
}

export function roleColor(palette: GraphPalette, role: ColorRole): string {
  return palette[role];
}
