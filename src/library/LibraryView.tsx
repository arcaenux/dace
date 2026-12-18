import { FC } from "react";
import {
  DocumentsExplorer,
  type DocumentsExplorerProps,
} from "../documents/DocumentsExplorer.tsx";

/** The documents panel at full size, with the extra columns. */
export const LibraryView: FC<Omit<DocumentsExplorerProps, "variant">> = (explorer) => (
  <div className="library-view">
    <header className="library-header">
      <h1 className="library-title">Library</h1>
      <span className="library-count">
        {explorer.sources.length} document{explorer.sources.length === 1 ? "" : "s"}
      </span>
    </header>
    <DocumentsExplorer variant="full" {...explorer} />
  </div>
);
