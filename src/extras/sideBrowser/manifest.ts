import type { ExtraManifest } from "../types.ts";

export const manifest: ExtraManifest = {
  id: "sideBrowser", name: "Side browser", description: "Keep a web page beside your workspace.",
  commands: ["assistant:toggle"], noteBlocks: [], views: ["panel:side-browser"], settings: ["sideBrowser"],
};
