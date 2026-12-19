/** Minimal declaration surface shared by built-in and future optional extras. */
export interface ExtraManifest {
  id: string;
  name: string;
  description: string;
  commands: readonly string[];
  noteBlocks: readonly string[];
  views: readonly string[];
  settings: readonly string[];
}

export type BuiltInExtraId = "terminal" | "sideBrowser" | "speedRead" | "dailyReview";

