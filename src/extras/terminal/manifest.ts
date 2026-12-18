import type { ExtraManifest } from "../types.ts";

export const manifest: ExtraManifest = {
  id: "terminal", name: "Terminal", description: "Run local shell commands inside Dace.",
  commands: ["nav:terminal"], noteBlocks: [], views: ["workspace:terminal"], settings: ["terminal"],
};
