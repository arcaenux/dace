import { useCallback, useEffect, useState } from "react";
import { listLibrarySources } from "../attachments/attachmentsApi.ts";
import { listCollections } from "../attachments/collectionsApi.ts";
import type { CollectionWithSources } from "../attachments/collectionTypes.ts";
import type { LibrarySource } from "../attachments/types.ts";

export interface DocumentsLibrary {
  sources: LibrarySource[];
  collections: CollectionWithSources[];
  loading: boolean;
  reload: () => Promise<void>;
}

/** One shared dataset for the panel, Library, Quick Open and Reader. */
export function useDocumentsLibrary(onError?: (message: string) => void): DocumentsLibrary {
  const [sources, setSources] = useState<LibrarySource[]>([]);
  const [collections, setCollections] = useState<CollectionWithSources[]>([]);
  const [loading, setLoading] = useState(true);

  const reload = useCallback(async () => {
    try {
      const [nextSources, nextCollections] = await Promise.all([
        listLibrarySources(),
        listCollections(),
      ]);
      setSources(nextSources);
      setCollections(nextCollections);
    } catch (error: any) {
      const message = `Could not load documents: ${error?.message || error}`;
      (onError || console.error)(message);
    } finally {
      setLoading(false);
    }
  }, [onError]);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    const refresh = () => void reload();
    window.addEventListener("dace:documents-changed", refresh);
    window.addEventListener("dace:attachment-deleted", refresh);
    return () => {
      window.removeEventListener("dace:documents-changed", refresh);
      window.removeEventListener("dace:attachment-deleted", refresh);
    };
  }, [reload]);

  return { sources, collections, loading, reload };
}
