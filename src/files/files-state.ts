import {
  batch,
  createMemo,
  createSignal,
  onCleanup,
  type Accessor,
} from "solid-js";
import { analytics } from "../analytics.ts";
import type { AccountClient } from "../cloud/account.ts";
import { CloudError } from "../cloud/cloud-error.ts";
import { MESSAGES } from "../cloud/messages.ts";
import { FILE_LIMITS, FILE_PREVIEW, FILE_SYNC } from "./constants.ts";
import { FileCache } from "./file-cache.ts";
import { FileTree } from "./file-tree.ts";
import type { EntryKind, Folder, SpaceFile, Upload } from "./types.ts";

/** A refusal worth showing (a limit, a gone folder), or the general one. */
const reason = (error: unknown): string => {
  const code = CloudError.codeOf(error);
  return (code === "validation" || code === "missing") && error instanceof Error
    ? error.message
    : MESSAGES.fileFailed;
};

/**
 * One space's folders and files: which folder is open, uploads on their way,
 * and the actions. Everything lives in the cloud (there is no device copy):
 * the listing loads on opening, after each change, on a Realtime ping and
 * every minute while the page is visible. The last listing of each space and
 * recently opened files stay in memory for this page's life, so coming back
 * to a space or a file shows it at once. Create it inside a Solid owner.
 */
export class FilesState {
  /** Each space's last listing, by space (Personal is ""). */
  private static readonly listings = new Map<string, FileTree>();
  /** Files' bytes, shared by every space's view. */
  private static readonly cache = new FileCache(FILE_PREVIEW.cacheBytes);

  readonly tree: Accessor<FileTree>;
  /** The open folder; null is the top. */
  readonly folder: Accessor<string | null>;
  readonly folders: Accessor<Folder[]>;
  readonly files: Accessor<SpaceFile[]>;
  /** The open folder and the ones above it, top first. */
  readonly trail: Accessor<Folder[]>;
  readonly uploads: Accessor<Upload[]>;
  /** The last thing that went wrong, until the next action. */
  readonly notice: Accessor<string>;
  /** The listing has loaded at least once (or there is nothing to load). */
  readonly ready: Accessor<boolean>;

  private readonly client: AccountClient;
  private readonly space: string | null;
  private readonly setTree: (tree: FileTree) => void;
  private readonly setFolder: (folder: string | null) => void;
  private readonly setUploads: (
    change: (uploads: Upload[]) => Upload[],
  ) => void;
  private readonly setNotice: (notice: string) => void;
  private readonly setReady: (ready: boolean) => void;
  private loading: Promise<void> | null = null;
  private again = false;
  private uploadKey = 0;
  private thumbnailsLoading = 0;
  private readonly thumbnailQueue: (() => void)[] = [];

  constructor(client: AccountClient, space: string | null) {
    this.client = client;
    this.space = space;
    const known = FilesState.listings.get(space ?? "");
    const [tree, setTree] = createSignal(known ?? FileTree.empty);
    const [folder, setFolder] = createSignal<string | null>(null);
    const [uploads, setUploads] = createSignal<Upload[]>([]);
    const [notice, setNotice] = createSignal("");
    const [ready, setReady] = createSignal(!!known);
    this.tree = tree;
    this.setTree = setTree;
    this.folder = folder;
    this.setFolder = setFolder;
    this.uploads = uploads;
    this.setUploads = setUploads;
    this.notice = notice;
    this.setNotice = setNotice;
    this.ready = ready;
    this.setReady = setReady;
    this.folders = createMemo(() => tree().foldersIn(folder()));
    this.files = createMemo(() => tree().filesIn(folder()));
    this.trail = createMemo(() => tree().trail(folder()));

    void this.refresh();
    const poll = setInterval(() => {
      if (document.visibilityState === "visible") void this.refresh();
    }, FILE_SYNC.pollMs);
    const visible = () => {
      if (document.visibilityState === "visible") void this.refresh();
    };
    document.addEventListener("visibilitychange", visible);
    onCleanup(() => {
      clearInterval(poll);
      document.removeEventListener("visibilitychange", visible);
    });
  }

  /** Loads the listing again; calls made meanwhile run once more after it. */
  refresh(): Promise<void> {
    if (this.loading) {
      this.again = true;
      return this.loading;
    }
    this.loading = (async () => {
      do {
        this.again = false;
        try {
          const listing = await this.call<unknown>("list", {}, false);
          if (listing !== null) this.receive(FileTree.parse(listing));
        } catch (error) {
          // A space that is gone shows nothing; anything else waits for the next try.
          if (CloudError.codeOf(error) === "missing")
            this.receive(FileTree.empty);
        }
      } while (this.again);
      this.setReady(true);
      this.loading = null;
    })();
    return this.loading;
  }

  /** Opens a folder (null: the top). */
  open(id: string | null): void {
    batch(() => {
      this.setFolder(this.tree().has(id) ? id : null);
      this.setNotice("");
    });
  }

  async createFolder(name: string): Promise<boolean> {
    const clean = name.trim().slice(0, FILE_LIMITS.folderNameLength);
    if (!clean) return false;
    const done = await this.act(() =>
      this.call("folder", { parent: this.folder(), name: clean }, true),
    );
    if (done) analytics.capture("folder_created");
    return done;
  }

  /** Uploads files into the open folder, a few at a time. */
  async upload(list: Iterable<File>): Promise<void> {
    const picked = [...list];
    if (!picked.length) return;
    this.setNotice("");
    if (!this.client.accepted && !this.client.accept()) {
      this.setNotice(MESSAGES.privacyNotSaved);
      return;
    }
    const folder = this.folder();
    const queue = picked.filter((file) => {
      if (file.size <= FILE_LIMITS.fileBytes) return true;
      this.setNotice(MESSAGES.fileTooLarge);
      return false;
    });
    const worker = async () => {
      for (let file = queue.shift(); file; file = queue.shift())
        await this.uploadOne(file, folder);
    };
    await Promise.all(
      Array.from(
        { length: Math.min(FILE_SYNC.concurrency, queue.length) },
        worker,
      ),
    );
    await this.refresh();
  }

  async rename(kind: EntryKind, id: string, name: string): Promise<boolean> {
    const clean = name
      .trim()
      .slice(
        0,
        kind === "folder"
          ? FILE_LIMITS.folderNameLength
          : FILE_LIMITS.fileNameLength,
      );
    if (!clean) return false;
    return this.act(() => this.call("rename", { kind, id, name: clean }, true));
  }

  async move(
    kind: EntryKind,
    id: string,
    folder: string | null,
  ): Promise<boolean> {
    return this.act(() => this.call("move", { kind, id, folder }, true));
  }

  async remove(kind: EntryKind, id: string): Promise<boolean> {
    // Deleting the open folder (or one above it) goes back to the top on reload.
    return this.act(() => this.call("delete", { kind, id }, true));
  }

  /** A file's bytes: from memory when it was opened or uploaded here before. */
  bytes(file: SpaceFile): Promise<Blob> {
    const path = this.tree().path(file);
    return FilesState.cache.get(file.id, () => this.client.downloadFile(path));
  }

  /** A file's bytes if they are already in memory. */
  cached(file: SpaceFile): Blob | null {
    return FilesState.cache.peek(file.id);
  }

  /** An image's bytes for its row, a few at a time; null when it is too big. */
  async thumbnail(file: SpaceFile): Promise<Blob | null> {
    if (file.size > FILE_PREVIEW.thumbnailBytes) return null;
    const kept = this.cached(file);
    if (kept) return kept;
    if (this.thumbnailsLoading >= FILE_PREVIEW.thumbnailConcurrency)
      await new Promise<void>((go) => this.thumbnailQueue.push(go));
    this.thumbnailsLoading += 1;
    try {
      return await this.bytes(file);
    } catch {
      return null;
    } finally {
      this.thumbnailsLoading -= 1;
      this.thumbnailQueue.shift()?.();
    }
  }

  /** Saves a file to this device. */
  async download(file: SpaceFile): Promise<void> {
    this.setNotice("");
    try {
      const blob = await this.bytes(file);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = file.name;
      link.rel = "noopener";
      document.body.append(link);
      link.click();
      link.remove();
      // Some browsers start the download after this task: revoke later.
      setTimeout(() => URL.revokeObjectURL(url), FILE_SYNC.pollMs);
      analytics.capture("file_downloaded");
    } catch (error) {
      this.setNotice(reason(error));
    }
  }

  private async uploadOne(file: File, folder: string | null): Promise<void> {
    const key = `upload-${++this.uploadKey}`;
    this.setUploads((uploads) => [
      ...uploads,
      { key, name: file.name, folder },
    ]);
    try {
      const attached = await this.call<{ id?: unknown; path?: unknown }>(
        "attach",
        {
          folder,
          name: file.name.slice(0, FILE_LIMITS.fileNameLength) || "Untitled",
          size: file.size,
          type: file.type,
        },
        true,
      );
      if (typeof attached?.path !== "string" || typeof attached.id !== "string")
        throw new CloudError("server", MESSAGES.incompleteResponse);
      try {
        await this.client.uploadFile(attached.path, file);
        // Opening it here next needs no download.
        FilesState.cache.put(attached.id, file);
      } catch (error) {
        // Never listed without its bytes: drop the record.
        await this.call(
          "delete",
          { kind: "file", id: attached.id },
          true,
        ).catch(() => {});
        throw error;
      }
      analytics.capture("file_uploaded");
    } catch (error) {
      this.setNotice(reason(error));
    } finally {
      this.setUploads((uploads) => uploads.filter((item) => item.key !== key));
    }
  }

  /** Runs a change, shows what went wrong, and loads the listing again. */
  private async act(change: () => Promise<unknown>): Promise<boolean> {
    this.setNotice("");
    if (!this.client.accepted && !this.client.accept()) {
      this.setNotice(MESSAGES.privacyNotSaved);
      return false;
    }
    try {
      await change();
      return true;
    } catch (error) {
      this.setNotice(reason(error));
      return false;
    } finally {
      await this.refresh();
    }
  }

  private call<T>(
    action: string,
    args: Record<string, unknown>,
    create: boolean,
  ): Promise<T | null> {
    return this.client.files<T>(action, { ...args, space: this.space }, create);
  }

  private receive(tree: FileTree): void {
    FilesState.listings.set(this.space ?? "", tree);
    batch(() => {
      this.setTree(tree);
      // The open folder was deleted elsewhere: back to the top.
      if (!tree.has(this.folder())) this.setFolder(null);
    });
  }
}
