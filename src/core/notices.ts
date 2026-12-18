export interface NoticeAction {
  label: string;
  onClick: () => void;
}

/** Shared notice callback; existing message-only callers remain compatible. */
export type ShowNotice = (
  message: string,
  durationMs?: number,
  action?: NoticeAction
) => void;
