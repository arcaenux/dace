import type { WorkspaceActivityId } from "../core/types";

export const WORKSPACE_ACTIVITIES: readonly WorkspaceActivityId[] = [
  "workspace",
  "library",
  "knowledge-desk",
  "reader",
  "knowledge-graph",
  "terminal",
  "settings",
] as const;

export function isWorkspaceActivity(value: unknown): value is WorkspaceActivityId {
  return typeof value === "string" && (WORKSPACE_ACTIVITIES as readonly string[]).includes(value);
}

export const ACTIVITY_NAMES: Record<WorkspaceActivityId, string> = {
  workspace: "Home",
  library: "Library",
  "knowledge-desk": "Knowledge Desk",
  reader: "Reader",
  "knowledge-graph": "Knowledge Graph",
  terminal: "Terminal",
  settings: "Settings",
};

// The curve is drawn for a 640px-tall rail. On shorter windows the icons are
// pulled up so the last one stays clear of the footer buttons.
const LOWEST_NODE_Y = 528;
const FOOTER_CLEARANCE = 100;

export function railScale(height: number): number {
  if (!height) return 1;
  return Math.max(0.6, Math.min(1, (height - FOOTER_CLEARANCE) / LOWEST_NODE_Y));
}

/** Parses a URL hash such as `#reader` into a workspace activity. */
export function activityFromHash(hash: string): WorkspaceActivityId | null {
  if (typeof hash !== "string") return null;
  const value = hash.replace(/^#/, "").split("?")[0];
  return isWorkspaceActivity(value) ? value : null;
}

/** Canonical hash for an activity. */
export function hashForActivity(activity: WorkspaceActivityId): string {
  return `#${activity}`;
}
