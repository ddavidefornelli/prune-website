import { BYTES_PER_KB, FILE_LIMITS, SIZE_UNITS } from "./constants.ts";
import type { FileListing, Folder, SpaceFile } from "./types.ts";

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;
const idOrNull = (value: unknown): string | null =>
  typeof value === "string" ? value : null;

/**
 * A space's folders and files, read-only: what is in a folder, the way up to
 * it, and where a folder may move. Immutable; a new listing is a new tree.
 */
export class FileTree {
  readonly space: string;
  readonly folders: readonly Folder[];
  readonly files: readonly SpaceFile[];
  readonly used: number;
  readonly limit: number;
  private readonly byId: Map<string, Folder>;

  constructor(listing: FileListing) {
    this.space = listing.space;
    this.folders = listing.folders;
    this.files = listing.files;
    this.used = listing.used;
    this.limit = listing.limit;
    this.byId = new Map(listing.folders.map((folder) => [folder.id, folder]));
  }

  static readonly empty = new FileTree({
    space: "",
    folders: [],
    files: [],
    used: 0,
    limit: FILE_LIMITS.spaceBytes,
  });

  /** planner_files('list')'s answer, keeping only well-formed rows. */
  static parse(value: unknown): FileTree {
    if (!isObject(value)) return FileTree.empty;
    const folders = (Array.isArray(value.folders) ? value.folders : [])
      .filter(isObject)
      .filter(
        (row) => typeof row.id === "string" && typeof row.name === "string",
      )
      .map((row): Folder => ({
        id: row.id as string,
        parent: idOrNull(row.parent),
        name: row.name as string,
        createdAt: Number(row.createdAt) || 0,
      }));
    const files = (Array.isArray(value.files) ? value.files : [])
      .filter(isObject)
      .filter(
        (row) => typeof row.id === "string" && typeof row.name === "string",
      )
      .map((row): SpaceFile => ({
        id: row.id as string,
        folder: idOrNull(row.folder),
        name: row.name as string,
        size: Number(row.size) || 0,
        type: typeof row.type === "string" ? row.type : "",
        createdAt: Number(row.createdAt) || 0,
        mine: row.mine === true,
      }));
    return new FileTree({
      space: typeof value.space === "string" ? value.space : "",
      folders,
      files,
      used: Number(value.used) || 0,
      limit: Number(value.limit) || FILE_LIMITS.spaceBytes,
    });
  }

  /** A readable size: 0 B, 12 KB, 3.4 MB. */
  static size(bytes: number): string {
    let value = Math.max(0, bytes);
    let unit = 0;
    while (value >= BYTES_PER_KB && unit < SIZE_UNITS.length - 1) {
      value /= BYTES_PER_KB;
      unit += 1;
    }
    const digits = unit === 0 || value >= 10 ? 0 : 1;
    return `${value.toFixed(digits)} ${SIZE_UNITS[unit]}`;
  }

  /** A file's Storage path. */
  path(file: SpaceFile): string {
    return `${this.space}/${file.id}`;
  }

  folder(id: string | null): Folder | null {
    return id ? (this.byId.get(id) ?? null) : null;
  }

  has(id: string | null): boolean {
    return id === null || this.byId.has(id);
  }

  /** Folders directly inside `parent` (null: the top). */
  foldersIn(parent: string | null): Folder[] {
    return this.folders.filter((folder) => folder.parent === parent);
  }

  /** Files directly inside `folder` (null: the top). */
  filesIn(folder: string | null): SpaceFile[] {
    return this.files.filter((file) => file.folder === folder);
  }

  /** The folders from the top down to `id`, `id` last. */
  trail(id: string | null): Folder[] {
    const trail: Folder[] = [];
    const seen = new Set<string>();
    for (let folder = this.folder(id); folder && !seen.has(folder.id);) {
      seen.add(folder.id);
      trail.unshift(folder);
      folder = this.folder(folder.parent);
    }
    return trail;
  }

  /** Every folder, as a depth-first outline (for picking where to move). */
  outline(): { folder: Folder; depth: number }[] {
    const rows: { folder: Folder; depth: number }[] = [];
    const visit = (parent: string | null, depth: number) => {
      for (const folder of this.foldersIn(parent)) {
        rows.push({ folder, depth });
        visit(folder.id, depth + 1);
      }
    };
    visit(null, 0);
    return rows;
  }

  /** `id` and every folder inside it: where it may not move. */
  within(id: string): Set<string> {
    const inside = new Set([id]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const folder of this.folders)
        if (
          folder.parent &&
          inside.has(folder.parent) &&
          !inside.has(folder.id)
        ) {
          inside.add(folder.id);
          grew = true;
        }
    }
    return inside;
  }

  /** Files and folders inside a folder, all the way down. */
  count(id: string): number {
    const inside = this.within(id);
    return (
      inside.size -
      1 +
      this.files.filter((file) => file.folder && inside.has(file.folder)).length
    );
  }
}
