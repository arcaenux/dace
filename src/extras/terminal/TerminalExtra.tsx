import { TerminalView } from "./TerminalView.tsx";

export function TerminalExtra({ onNotice }: { onNotice: (message: string) => void }) {
  return <TerminalView onNotice={onNotice} />;
}
