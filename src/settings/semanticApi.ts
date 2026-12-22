import { invoke } from "@tauri-apps/api/core";
import { isTauriEnvironment } from "../focus/tauriWindow.ts";

export interface SemanticStatus {
  active: boolean;
  paused: boolean;
  linkingEnabled: boolean;
  modelReady: boolean;
  phase: string;
  message: string;
  processed: number;
  total: number;
}

const IDLE_STATUS: SemanticStatus = {
  active: false,
  paused: false,
  linkingEnabled: false,
  modelReady: false,
  phase: "idle",
  message: "",
  processed: 0,
  total: 0,
};

/** One plain sentence for the Settings readout. */
export function describeSemanticStatus(status: SemanticStatus | null, progress = ""): string {
  if (!status) return progress || "Checking the local meaning model…";
  if (status.active && status.total > 0) {
    const label = status.message || "Reading notes";
    return `${label} · ${Math.min(status.processed, status.total)} of ${status.total}`;
  }
  if (status.active) return status.message || progress || "Working…";
  if (status.phase === "error") return status.message || "Meaning search stopped after an error.";
  if (status.paused) return status.message || "Background indexing is paused. Existing links are kept.";
  if (!status.modelReady) return "The model is not downloaded.";
  return status.message || (status.linkingEnabled ? "Ready. New notes are indexed as you save them." : "Model downloaded. Turn on to index notes.");
}

export async function getSemanticStatus(): Promise<SemanticStatus> {
  if (!isTauriEnvironment()) return IDLE_STATUS;
  return invoke<SemanticStatus>("get_semantic_status");
}

export async function downloadSemanticModel(): Promise<void> {
  if (!isTauriEnvironment()) throw new Error("Meaning search is available in the desktop app.");
  await invoke("download_semantic_model");
}

export async function stopSemanticBackground(): Promise<SemanticStatus> {
  if (!isTauriEnvironment()) return IDLE_STATUS;
  return invoke<SemanticStatus>("stop_semantic_background");
}

export async function resumeSemanticIndexing(): Promise<SemanticStatus> {
  if (!isTauriEnvironment()) return IDLE_STATUS;
  return invoke<SemanticStatus>("resume_semantic_indexing");
}

export async function removeSemanticModel(): Promise<void> {
  if (!isTauriEnvironment()) return;
  await invoke("remove_semantic_model");
}
