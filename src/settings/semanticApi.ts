import { invoke } from "@tauri-apps/api/core";
import { isTauriEnvironment } from "../focus/tauriWindow.ts";

export async function downloadSemanticModel(): Promise<void> {
  if (!isTauriEnvironment()) throw new Error("Meaning search is available in the desktop app.");
  await invoke("download_semantic_model");
}

export async function removeSemanticModel(): Promise<void> {
  if (!isTauriEnvironment()) return;
  await invoke("remove_semantic_model");
}
