import { PointerEvent as ReactPointerEvent, RefObject, useCallback, useEffect, useRef, useState } from "react";
import { getDropTarget, groupAtPoint, setDropTarget } from "./dropTarget.ts";

export type DragItem =
  | { kind: "documents"; ids: string[] }
  | { kind: "notes"; ids: string[] }
  | { kind: "group"; id: string };
export type DropPlace = "before" | "after" | "into";

export interface DragState {
  item: DragItem;
  label: string;
  x: number;
  y: number;
  place: DropPlace;
}

const THRESHOLD_PX = 5;
const EDGE_PX = 36;

/**
 * Dragging with pointer events. Tauri takes over HTML5 drag and drop so it can
 * report files dropped on the window, so `draggable` rows never fire on
 * Windows in the desktop app.
 */
export function useDocumentDrag(
  scrollRef: RefObject<HTMLElement | null>,
  onDrop: (item: DragItem, collectionId: string, place: DropPlace) => void
) {
  const [drag, setDrag] = useState<DragState | null>(null);
  const onDropRef = useRef(onDrop);
  onDropRef.current = onDrop;
  const stopRef = useRef<(() => void) | null>(null);

  useEffect(() => () => stopRef.current?.(), []);

  const startDrag = useCallback(
    (event: ReactPointerEvent, item: DragItem, label: string) => {
      if (event.button !== 0 || event.pointerType === "touch") return;
      const startX = event.clientX;
      const startY = event.clientY;
      let current: DragState | null = null;
      let pointer = { x: startX, y: startY };

      const update = () => {
        let groupId = groupAtPoint(pointer.x, pointer.y);
        let place: DropPlace = "into";
        if (item.kind === "group" && groupId) {
          // Only a group's own row is a target; its edges mean before/after.
          const row = document
            .elementFromPoint(pointer.x, pointer.y)
            ?.closest<HTMLElement>("[data-docs-group-row]");
          if (!row || groupId === item.id) {
            groupId = null;
          } else {
            const box = row.getBoundingClientRect();
            const ratio = (pointer.y - box.top) / box.height;
            place = ratio < 0.28 ? "before" : ratio > 0.72 ? "after" : "into";
          }
        }
        setDropTarget(groupId);
        current = { item, label, x: pointer.x, y: pointer.y, place };
        setDrag(current);
      };

      const scrollTimer = window.setInterval(() => {
        const box = scrollRef.current?.getBoundingClientRect();
        if (!current || !box || pointer.x < box.left || pointer.x > box.right) return;
        const step = pointer.y < box.top + EDGE_PX ? -14 : pointer.y > box.bottom - EDGE_PX ? 14 : 0;
        if (!step) return;
        scrollRef.current?.scrollBy(0, step);
        update();
      }, 30);

      const stop = () => {
        window.clearInterval(scrollTimer);
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", stop);
        window.removeEventListener("keydown", keydown, true);
        stopRef.current = null;
        setDropTarget(null);
        setDrag(null);
      };
      const move = (moveEvent: PointerEvent) => {
        pointer = { x: moveEvent.clientX, y: moveEvent.clientY };
        if (!current && Math.hypot(pointer.x - startX, pointer.y - startY) < THRESHOLD_PX) return;
        update();
      };
      const up = () => {
        const dropped = current;
        const groupId = getDropTarget();
        stop();
        if (!dropped) return;
        // The click that ends a drag must not also open the document.
        const swallow = (click: MouseEvent) => {
          click.preventDefault();
          click.stopPropagation();
        };
        window.addEventListener("click", swallow, true);
        window.setTimeout(() => window.removeEventListener("click", swallow, true), 0);
        if (groupId) onDropRef.current(item, groupId, dropped.place);
      };
      const keydown = (keyEvent: KeyboardEvent) => {
        if (keyEvent.key !== "Escape" || !current) return;
        keyEvent.preventDefault();
        keyEvent.stopPropagation();
        stop();
      };

      stopRef.current?.();
      stopRef.current = stop;
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", stop);
      window.addEventListener("keydown", keydown, true);
    },
    [scrollRef]
  );

  return { drag, startDrag };
}
