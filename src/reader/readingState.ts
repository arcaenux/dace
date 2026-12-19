import type { SaveParticipant } from "../core/saveRegistry.ts";
import { isReaderMode } from "./readerLayout.ts";
import type { SaveReadingStateInput, ReadingState } from "./readerApi.ts";
import * as readerApi from "./readerApi.ts";
import { normalizeReaderSession, type ReaderSessionState } from "./readerSession.ts";

export const READING_STATE_SAVE_DELAY_MS = 650;

export interface ReadingStateDraft {
  attachment_id: string;
  page: number;
  zoom: number;
  fit_width: boolean;
  scroll_top: number;
  continuous_scroll: boolean;
  layout: SaveReadingStateInput["layout"];
}

export interface ReadingStatePersisterOptions {
  save?: (input: SaveReadingStateInput) => Promise<unknown>;
  delayMs?: number;
  onError?: (error: unknown, input: ReadingStateDraft) => void;
}

export interface ReadingStatePersister {
  schedule(input: ReadingStateDraft): void;
  flush(attachmentId?: string): Promise<boolean>;
  discard(attachmentId: string): void;
  isDirty(): boolean;
  isSaving(): boolean;
  participant: SaveParticipant;
}

interface PendingState {
  draft: ReadingStateDraft;
  timer: ReturnType<typeof setTimeout> | null;
}

function normalizeDraft(input: ReadingStateDraft): ReadingStateDraft | null {
  if (!input || typeof input.attachment_id !== "string") return null;
  const attachmentId = input.attachment_id.trim();
  if (!attachmentId) return null;
  return {
    attachment_id: attachmentId,
    page: Number.isFinite(input.page)
      ? Math.max(1, Math.floor(input.page))
      : 1,
    zoom: Number.isFinite(input.zoom)
      ? Math.min(10, Math.max(0.1, input.zoom))
      : 1,
    fit_width: Boolean(input.fit_width),
    scroll_top: Number.isFinite(input.scroll_top)
      ? Math.max(0, input.scroll_top)
      : 0,
    continuous_scroll: Boolean(input.continuous_scroll),
    layout: isReaderMode(input.layout) ? input.layout : "research",
  };
}

/** Convert a disk-persisted row into the in-memory reader session shape. */
export function readingStateToSessionPatch(
  state: ReadingState | null | undefined
): Partial<ReaderSessionState> | null {
  if (!state) return null;
  const normalized = normalizeReaderSession({
    currentPage: state.page,
    zoom: state.zoom,
    fitWidth: state.fit_width,
    scrollTop: state.scroll_top,
    continuousScroll: state.continuous_scroll,
    layout: isReaderMode(state.layout) ? state.layout : null,
  });
  return {
    currentPage: normalized.currentPage,
    zoom: normalized.zoom,
    fitWidth: normalized.fitWidth,
    scrollTop: normalized.scrollTop,
    continuousScroll: normalized.continuousScroll,
    layout: normalized.layout,
  };
}

/**
 * Debounces per-document reading positions and serializes saves per attachment.
 * Failed saves keep the latest pending snapshot so closing cannot silently drop
 * it; newer edits made during a save are sent before flush resolves.
 */
export function createReadingStatePersister(
  options: ReadingStatePersisterOptions = {}
): ReadingStatePersister {
  const save =
    options.save ?? ((input: SaveReadingStateInput) => readerApi.saveReadingState(input));
  const delayMs = Math.max(0, options.delayMs ?? READING_STATE_SAVE_DELAY_MS);
  const onError =
    options.onError ??
    ((error: unknown) => {
      console.error("[readingState] Failed to save reading position:", error);
    });

  const pending = new Map<string, PendingState>();
  const runs = new Map<string, Promise<boolean>>();
  const discarded = new Set<string>();

  const clearTimer = (entry: PendingState) => {
    if (entry.timer !== null) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
  };

  async function drain(attachmentId: string): Promise<boolean> {
    while (true) {
      const entry = pending.get(attachmentId);
      if (!entry) return true;
      clearTimer(entry);
      pending.delete(attachmentId);
      const draft = { ...entry.draft } as SaveReadingStateInput;
      try {
        await save(draft);
      } catch (error) {
        onError(error, draft);
        // Restore only when no newer edit is already queued and the document
        // was not deleted while the request was in flight.
        if (!pending.has(attachmentId) && !discarded.has(attachmentId)) {
          pending.set(attachmentId, { draft, timer: null });
        }
        return false;
      }
    }
  }

  function flushOne(rawAttachmentId: string): Promise<boolean> {
    const attachmentId = rawAttachmentId.trim();
    if (!attachmentId) return Promise.resolve(true);
    const existing = runs.get(attachmentId);
    if (existing) return existing;
    const run = drain(attachmentId).finally(() => {
      if (runs.get(attachmentId) === run) runs.delete(attachmentId);
    });
    runs.set(attachmentId, run);
    return run;
  }

  const flush = async (attachmentId?: string): Promise<boolean> => {
    if (attachmentId !== undefined) return flushOne(attachmentId);
    while (true) {
      const ids = new Set<string>([...pending.keys(), ...runs.keys()]);
      if (ids.size === 0) return true;
      const results = await Promise.all([...ids].map((id) => flushOne(id)));
      if (!results.every(Boolean)) return false;
    }
  };

  const schedule = (input: ReadingStateDraft) => {
    const draft = normalizeDraft(input);
    if (!draft) return;
    discarded.delete(draft.attachment_id);
    const previous = pending.get(draft.attachment_id);
    if (previous) clearTimer(previous);
    const entry: PendingState = { draft, timer: null };
    entry.timer = setTimeout(() => {
      if (pending.get(draft.attachment_id) !== entry) return;
      entry.timer = null;
      void flushOne(draft.attachment_id);
    }, delayMs);
    pending.set(draft.attachment_id, entry);
  };

  const discard = (attachmentId: string) => {
    const id = attachmentId.trim();
    if (!id) return;
    discarded.add(id);
    const entry = pending.get(id);
    if (entry) {
      clearTimer(entry);
      pending.delete(id);
    }
  };

  const isDirty = () => pending.size > 0;
  const isSaving = () => runs.size > 0;

  const participant: SaveParticipant = {
    isDirty,
    isSaving,
    flush: () => flush(),
  };

  return { schedule, flush, discard, isDirty, isSaving, participant };
}

export const readingStatePersister = createReadingStatePersister({
  save: (input) => readerApi.saveReadingState(input),
});

export const readingStateSaveParticipant = readingStatePersister.participant;

export function scheduleReadingStateSave(input: ReadingStateDraft): void {
  readingStatePersister.schedule(input);
}

export function flushReadingState(attachmentId?: string): Promise<boolean> {
  return readingStatePersister.flush(attachmentId);
}

export function discardReadingState(attachmentId: string): void {
  readingStatePersister.discard(attachmentId);
}
