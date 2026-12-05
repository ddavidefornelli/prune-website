/**
 * Files' bytes kept in memory, by file id, so a preview, a thumbnail and a
 * save fetch once. The least recently used go first past `budget` bytes; a
 * fetch already on its way is shared.
 */
export class FileCache {
  private readonly blobs = new Map<string, Blob>();
  private readonly pending = new Map<string, Promise<Blob>>();
  private readonly budget: number;
  private bytes = 0;

  constructor(budget: number) {
    this.budget = budget;
  }

  /** Bytes already here, without fetching. */
  peek(id: string): Blob | null {
    return this.blobs.get(id) ?? null;
  }

  /** The file's bytes: kept, on their way, or fetched now. */
  get(id: string, fetch: () => Promise<Blob>): Promise<Blob> {
    const kept = this.blobs.get(id);
    if (kept) {
      // Most recent last.
      this.blobs.delete(id);
      this.blobs.set(id, kept);
      return Promise.resolve(kept);
    }
    const waiting = this.pending.get(id);
    if (waiting) return waiting;
    const loading = fetch()
      .then((blob) => {
        this.put(id, blob);
        return blob;
      })
      .finally(() => this.pending.delete(id));
    this.pending.set(id, loading);
    return loading;
  }

  /** Keeps bytes this device already has (a file it just uploaded). */
  put(id: string, blob: Blob): void {
    this.drop(id);
    if (blob.size > this.budget) return;
    this.blobs.set(id, blob);
    this.bytes += blob.size;
    for (const [key, old] of this.blobs) {
      if (this.bytes <= this.budget) break;
      this.blobs.delete(key);
      this.bytes -= old.size;
    }
  }

  private drop(id: string): void {
    const old = this.blobs.get(id);
    if (!old) return;
    this.blobs.delete(id);
    this.bytes -= old.size;
  }
}
