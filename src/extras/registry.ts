import { manifest as terminal } from "./terminal/manifest.ts";
import { manifest as sideBrowser } from "./sideBrowser/manifest.ts";
import { manifest as speedRead } from "./speedRead/manifest.ts";
import type { ExtraManifest } from "./types.ts";

/** The core imports declarations only. Implementations below stay in dynamic chunks. */
export const EXTRA_MANIFESTS: readonly ExtraManifest[] = [terminal, sideBrowser, speedRead];

export const loadTerminalExtra = () => import("./terminal/TerminalExtra.tsx");
export const loadSideBrowserExtra = () => import("./sideBrowser/SideBrowserExtra.tsx");
export const loadSpeedReadExtra = () => import("./speedRead/SpeedReadExtra.tsx");
