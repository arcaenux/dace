import { invoke } from "@tauri-apps/api/core";
import { isTauriEnvironment } from "../focus/tauriWindow";
import { normalizeSettings, SETTINGS_FALLBACK_KEY } from "./settingsSchema";
import type { AppInfo, AppSettings, StorageInfo } from "./types";

const LEGACY_EXTRAS_MIGRATED_KEY = "dace.extras.legacy-migrated.v1";

function markLegacyExtrasMigrated(): void {
  try { window.localStorage.setItem(LEGACY_EXTRAS_MIGRATED_KEY, "1"); } catch { /* Optional browser storage. */ }
}

function storeFallbackSettings(settings: AppSettings): AppSettings {
  const normalized = normalizeSettings(settings);
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(SETTINGS_FALLBACK_KEY, JSON.stringify(normalized));
    } catch {
      // Preview-mode persistence is best-effort; the desktop store is authoritative.
    }
  }
  return normalized;
}

export async function getAppSettings(): Promise<AppSettings> {
  let legacySideBrowserOpen = false;
  let legacySpeedReadUsed = false;
  let legacyMigrationComplete = false;
  if (typeof window !== "undefined") {
    try {
      legacySideBrowserOpen = window.localStorage.getItem("dace.assistant.open") === "1";
      legacySpeedReadUsed = Boolean(
        window.localStorage.getItem("dace.speed-read.wpm") ||
        window.localStorage.getItem("dace.speed-read.chunk")
      );
      legacyMigrationComplete = window.localStorage.getItem(LEGACY_EXTRAS_MIGRATED_KEY) === "1";
    } catch {
      // Unavailable browser storage means there is no migratable open state.
    }
  }
  if (!isTauriEnvironment()) {
    const raw = (() => {
      try { return JSON.parse(window.localStorage.getItem(SETTINGS_FALLBACK_KEY) || "null") as unknown; }
      catch { return null; }
    })();
    let normalized = normalizeSettings(
      raw,
      legacySideBrowserOpen,
      legacySpeedReadUsed && !legacyMigrationComplete
    );
    if (!legacyMigrationComplete && legacySpeedReadUsed && !normalized.extras.speedRead) {
      normalized = { ...normalized, extras: { ...normalized.extras, speedRead: true } };
      storeFallbackSettings(normalized);
    }
    markLegacyExtrasMigrated();
    return normalized;
  }
  const settings = await invoke<unknown>("get_app_settings");
  let normalized = normalizeSettings(
    settings,
    legacySideBrowserOpen,
    legacySpeedReadUsed && !legacyMigrationComplete
  );
  // Rust fills missing struct fields with defaults; recover the old browser
  // preference from its existing localStorage key when that default is false.
  const migratedExtras = {
    ...normalized.extras,
    ...(legacySideBrowserOpen ? { sideBrowser: true } : {}),
    ...(!legacyMigrationComplete && legacySpeedReadUsed ? { speedRead: true } : {}),
  };
  if (migratedExtras.sideBrowser !== normalized.extras.sideBrowser || migratedExtras.speedRead !== normalized.extras.speedRead) {
    normalized = normalizeSettings(await invoke<unknown>("update_app_settings", {
      settings: { ...normalized, extras: migratedExtras },
    }));
  }
  markLegacyExtrasMigrated();
  return normalized;
}

export async function updateAppSettings(settings: AppSettings): Promise<AppSettings> {
  const normalized = normalizeSettings(settings);
  if (!isTauriEnvironment()) return storeFallbackSettings(normalized);
  const saved = await invoke<unknown>("update_app_settings", { settings: normalized });
  return normalizeSettings(saved);
}

export async function resetAppSettings(): Promise<AppSettings> {
  if (!isTauriEnvironment()) return storeFallbackSettings(normalizeSettings(null));
  const reset = await invoke<unknown>("reset_app_settings");
  return normalizeSettings(reset);
}

export async function pickBackupDirectory(current: string | null): Promise<string | null> {
  if (!isTauriEnvironment()) {
    throw new Error("Folder selection is only available in the desktop application.");
  }
  return invoke<string | null>("pick_backup_directory", { current });
}

export async function getStorageInfo(): Promise<StorageInfo> {
  if (!isTauriEnvironment()) {
    return {
      appDataDir: "Browser preview (no native app data directory)",
      databasePath: null,
      databaseBytes: 0,
      attachmentsDir: "Browser preview",
      attachmentBytes: 0,
      attachmentCount: 0,
      schemaVersion: 0,
      fts5Available: false,
      pendingRestore: false,
      lastRestoreMessage: null,
    };
  }
  return invoke<StorageInfo>("get_storage_info");
}

export async function getAppInfo(): Promise<AppInfo> {
  if (!isTauriEnvironment()) {
    return {
      name: "Dace",
      version: "0.1.0",
      tauriVersion: "browser preview",
      platform: typeof navigator === "undefined" ? "unknown" : navigator.platform || "browser",
      architecture: "browser",
      buildMode: "preview",
    };
  }
  return invoke<AppInfo>("get_app_info");
}
