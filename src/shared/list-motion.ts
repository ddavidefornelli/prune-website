import { onCleanup } from "solid-js";

/** How rows move when a list changes. */
export const LIST_MOTION = {
  /** Sliding to a new place. */
  moveMs: 260,
  /** A new row fading in. */
  enterMs: 200,
  /** A new row starts this far above its place, in px. */
  enterOffsetPx: -6,
  /** iOS-like: quick start, soft landing. */
  easing: "cubic-bezier(0.2, 0.8, 0.2, 1)",
  /** Further than this (px), a jump reads better than a long slide. */
  maxSlidePx: 1200,
} as const;

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

/**
 * Smooth lists: when rows are added, removed or reordered (by the person, a
 * sync, or someone else in the space), the rows that stay slide from where
 * they were to where they are now, and new rows fade in. Only transform and
 * opacity animate, so it runs on the compositor and never blocks a tap.
 *
 * It remembers each row's place after every change (and when the list's size
 * changes, as when a title wraps), then plays the difference after the next
 * one: the FLIP technique.
 */
export class ListMotion {
  readonly #list: HTMLElement;
  #places = new WeakMap<Element, number>();
  readonly #observer: MutationObserver;
  readonly #resize: ResizeObserver;
  readonly #reduced = window.matchMedia(REDUCED_MOTION);

  /**
   * `deep`: changes anywhere inside count, not only rows added or removed, so
   * what follows a list that grew or shrank glides along with its rows.
   */
  private constructor(list: HTMLElement, deep: boolean) {
    this.#list = list;
    this.#observer = new MutationObserver((records) => this.#changed(records));
    this.#observer.observe(list, { childList: true, subtree: deep });
    this.#resize = new ResizeObserver(() => this.#remember());
    this.#resize.observe(list);
  }

  /** A list's rows: use as a ref, `ref={ListMotion.attach}`. Stops with the owner. */
  static attach(list: HTMLElement): void {
    ListMotion.start(list, false);
  }

  /**
   * A page's sections (positioned, like .list): when something inside one
   * grows or shrinks, the sections after it glide to their new place.
   */
  static follow(page: HTMLElement): void {
    ListMotion.start(page, true);
  }

  private static start(list: HTMLElement, deep: boolean): void {
    if (typeof MutationObserver === "undefined" || !("animate" in list)) return;
    const motion = new ListMotion(list, deep);
    queueMicrotask(() => motion.#remember());
    onCleanup(() => motion.#stop());
  }

  #stop(): void {
    this.#observer.disconnect();
    this.#resize.disconnect();
  }

  /**
   * Each row's place in the layout, relative to the list (which is
   * positioned, see .tasks): scrolling and slides under way never change it.
   */
  #remember(): void {
    const places = new WeakMap<Element, number>();
    for (const row of this.#list.children)
      // Fixed and hidden rows have no place here (no offset parent, or another).
      if (row instanceof HTMLElement && row.offsetParent === this.#list)
        places.set(row, row.offsetTop);
    this.#places = places;
  }

  #changed(records: MutationRecord[]): void {
    const before = this.#places;
    this.#remember();
    if (this.#reduced.matches) return;
    const added = new Set<Node>(records.flatMap((r) => [...r.addedNodes]));
    for (const row of this.#list.children) {
      if (!(row instanceof HTMLElement)) continue;
      if (added.has(row) && !before.has(row)) {
        row.animate(
          [
            {
              opacity: 0,
              transform: `translateY(${LIST_MOTION.enterOffsetPx}px)`,
            },
            { opacity: 1, transform: "none" },
          ],
          { duration: LIST_MOTION.enterMs, easing: LIST_MOTION.easing },
        );
        continue;
      }
      const was = before.get(row);
      const now = this.#places.get(row);
      if (was === undefined || now === undefined) continue;
      const shift = was - now;
      if (Math.abs(shift) < 1 || Math.abs(shift) > LIST_MOTION.maxSlidePx)
        continue;
      row.animate(
        [{ transform: `translateY(${shift}px)` }, { transform: "none" }],
        {
          duration: LIST_MOTION.moveMs,
          easing: LIST_MOTION.easing,
          // A slide already under way is replaced, not stacked.
          composite: "replace",
        },
      );
    }
  }
}
