/**
 * A space's folders and files, as planner_files('list') answers. Plain JSON,
 * held in Solid signals; FileTree reads them.
 */

export interface Folder {
  id: string;
  /** The folder it is in; null at the top. */
  parent: string | null;
  name: string;
  createdAt: number;
}

export interface SpaceFile {
  id: string;
  /** The folder it is in; null at the top. */
  folder: string | null;
  name: string;
  /** Bytes. */
  size: number;
  /** The MIME type the browser gave it; may be empty. */
  type: string;
  createdAt: number;
  /** The person looking added it. */
  mine: boolean;
}

/** What planner_files('list') answers. */
export interface FileListing {
  /** The space's id (Personal's is the account's user id): file paths start with it. */
  space: string;
  folders: Folder[];
  files: SpaceFile[];
  /** Bytes the space holds, and may hold. */
  used: number;
  limit: number;
}

/** A row's kind, as planner_files names it. */
export type EntryKind = "folder" | "file";

/** A file on its way up. */
export interface Upload {
  key: string;
  name: string;
  folder: string | null;
}
