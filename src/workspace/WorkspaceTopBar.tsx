import { FC, RefObject } from "react";
import { Command, FolderTree, Moon, Search, Sparkles, Sun } from "lucide-react";
import logoDarkUrl from "../assets/brand/logo.png";
import logoLightUrl from "../assets/brand/logo-light.png";
import { WorkspaceActivityId } from "../core/types.ts";
import type { ColorMode } from "../settings/types.ts";
import { ACTIVITY_NAMES } from "./workspaceNavigation";

interface WorkspaceTopBarProps {
  activeActivity: WorkspaceActivityId;
  isFocusSpace: boolean;
  hidden?: boolean;
  colorMode: ColorMode;
  onToggleColorMode: () => void;
  onOpenCommands: () => void;
  onSearch: () => void;
  commandsTriggerRef?: RefObject<HTMLButtonElement | null>;
  onOpenExtras?: () => void;
  isDocumentsPanelOpen: boolean;
  onToggleDocuments: () => void;
}

const activityNames = ACTIVITY_NAMES;

export const WorkspaceTopBar: FC<WorkspaceTopBarProps> = ({
  activeActivity,
  isFocusSpace,
  hidden = false,
  colorMode,
  onToggleColorMode,
  onOpenCommands,
  onSearch,
  commandsTriggerRef,
  onOpenExtras,
  isDocumentsPanelOpen,
  onToggleDocuments,
}) => {
  const logoSrc = colorMode === "light" ? logoLightUrl : logoDarkUrl;

  if (isFocusSpace || hidden) return null;

  return (
    <div className="workspace-topbar" role="banner" data-tauri-drag-region="true">
      <div className="topbar-left" data-tauri-drag-region="deep">
        <div className="topbar-brand">
          <div className="topbar-brand-line">
            <img src={logoSrc} alt="" className="topbar-brand-logo" width={24} height={24} aria-hidden="true" />
            <span className="topbar-brand-name">DACE</span>
            {activeActivity !== "workspace" && (
              <>
                <span className="topbar-breadcrumb-sep" aria-hidden="true">/</span>
                <span className="topbar-workspace-name">{activityNames[activeActivity] || "Home"}</span>
              </>
            )}
          </div>
          {activeActivity === "workspace" && (
            <span className="topbar-brand-descriptor">A space for learning</span>
          )}
        </div>
      </div>

      <div className="topbar-meta" data-tauri-drag-region="false">
        <button
          type="button"
          className={`topbar-icon-btn topbar-icon-btn-quiet ${isDocumentsPanelOpen ? "is-active" : ""}`}
          onClick={onToggleDocuments}
          aria-label="Documents panel"
          aria-pressed={isDocumentsPanelOpen}
          title="Documents panel (Ctrl+Shift+E)"
          data-dismiss-ignore
          data-tauri-drag-region="false"
        >
          <FolderTree size={14} strokeWidth={1.6} aria-hidden="true" />
        </button>

        <button
          type="button"
          className="topbar-icon-btn topbar-icon-btn-quiet"
          onClick={onSearch}
          aria-label="Search everything"
          title="Search everything (Ctrl+Shift+F)"
          data-dismiss-ignore
          data-tauri-drag-region="false"
        >
          <Search size={14} strokeWidth={1.6} aria-hidden="true" />
        </button>

        <button
          ref={commandsTriggerRef}
          type="button"
          className="topbar-icon-btn topbar-command-pill"
          onClick={onOpenCommands}
          aria-label="Open command palette"
          title="Search and command (Ctrl+K)"
          data-dismiss-ignore
          data-tauri-drag-region="false"
        >
          <Command size={13} strokeWidth={1.6} aria-hidden="true" />
          <span>Commands</span>
          <kbd>Ctrl K</kbd>
        </button>
        {onOpenExtras && (
          <button
            type="button"
            className="topbar-icon-btn topbar-icon-btn-quiet"
            onClick={onOpenExtras}
            aria-label="Open Extras settings"
            title="Extras"
            data-dismiss-ignore
            data-tauri-drag-region="false"
          >
            <Sparkles size={14} strokeWidth={1.6} aria-hidden="true" />
          </button>
        )}

        <button
          type="button"
          className="topbar-icon-btn topbar-icon-btn-quiet"
          onClick={onToggleColorMode}
          aria-label={colorMode === "dark" ? "Switch to light mode" : "Switch to dark mode"}
          title={`Switch to ${colorMode === "dark" ? "Light" : "Dark"} Mode (Ctrl+Shift+L)`}
          data-dismiss-ignore
          data-tauri-drag-region="false"
        >
          {colorMode === "dark" ? (
            <Sun size={14} strokeWidth={1.6} aria-hidden="true" />
          ) : (
            <Moon size={14} strokeWidth={1.6} aria-hidden="true" />
          )}
        </button>
      </div>
    </div>
  );
};
