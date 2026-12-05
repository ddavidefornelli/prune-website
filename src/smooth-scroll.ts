/** How the wheel glides: quick enough to feel direct, eased enough to feel smooth. */
export const SMOOTH_SCROLL = {
  /** Time constant of the ease, in ms: the gap to the target shrinks by ~63% each. */
  easeMs: 50,
  /** Close enough to land on the target, in px. */
  settlePx: 0.5,
  /** Further than this from where we last set it: something else scrolled. */
  takeoverPx: 2,
  /** Pixels per line, for wheels that count lines (Firefox). */
  linePx: 16,
  /** The longest frame the ease steps over, in ms, so a stalled tab does not jump. */
  maxFrameMs: 64,
} as const;

const SCROLLABLE = /(auto|scroll|overlay)/;

/** One element's glide toward where the wheel wants it. */
class ScrollGlide {
  #el: Element;
  #target = 0;
  #last = 0;
  #frame = 0;
  #time = 0;

  constructor(el: Element) {
    this.#el = el;
  }

  get target(): number {
    return this.#frame ? this.#target : this.#el.scrollTop;
  }

  by(delta: number): void {
    const max = this.#el.scrollHeight - this.#el.clientHeight;
    this.#target = Math.min(max, Math.max(0, this.target + delta));
    if (this.#frame) return;
    this.#last = this.#el.scrollTop;
    this.#time = performance.now();
    this.#frame = requestAnimationFrame(this.#step);
  }

  #step = (now: number): void => {
    // Keys, the scrollbar or the app moved it: theirs now.
    if (Math.abs(this.#el.scrollTop - this.#last) > SMOOTH_SCROLL.takeoverPx) {
      this.#frame = 0;
      return;
    }
    const dt = Math.min(now - this.#time, SMOOTH_SCROLL.maxFrameMs);
    this.#time = now;
    const gap = this.#target - this.#last;
    const next =
      Math.abs(gap) < SMOOTH_SCROLL.settlePx
        ? this.#target
        : this.#last + gap * (1 - Math.exp(-dt / SMOOTH_SCROLL.easeMs));
    this.#el.scrollTop = next;
    this.#last = next;
    this.#frame = next === this.#target ? 0 : requestAnimationFrame(this.#step);
  };
}

/**
 * Smooth, fast wheel scrolling for the page and every panel in it. Touch,
 * pinch-zoom, sideways scrolling and reduced motion keep the browser's own.
 */
export class SmoothScroll {
  #glides = new WeakMap<Element, ScrollGlide>();
  #reduced = matchMedia("(prefers-reduced-motion: reduce)");

  static install(): SmoothScroll {
    const smooth = new SmoothScroll();
    addEventListener("wheel", smooth.#onWheel, { passive: false });
    return smooth;
  }

  #onWheel = (event: WheelEvent): void => {
    if (event.defaultPrevented || event.ctrlKey || this.#reduced.matches)
      return;
    if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
    const delta = SmoothScroll.#pixels(event);
    if (!delta) return;
    const start = event.target instanceof Element ? event.target : null;
    for (let el = start; el; el = el.parentElement) {
      if (!this.#scrolls(el)) continue;
      if (this.#canMove(el, delta)) return this.#glide(event, el, delta);
      // A panel that keeps its scrolling to itself stops here at its end.
      if (getComputedStyle(el).overscrollBehaviorY !== "auto") {
        event.preventDefault();
        return;
      }
    }
    const page = document.scrollingElement;
    if (page && this.#canMove(page, delta)) this.#glide(event, page, delta);
  };

  #glide(event: WheelEvent, el: Element, delta: number): void {
    event.preventDefault();
    let glide = this.#glides.get(el);
    if (!glide) this.#glides.set(el, (glide = new ScrollGlide(el)));
    glide.by(delta);
  }

  #scrolls(el: Element): boolean {
    if (el === document.scrollingElement || el === document.body) return false;
    return (
      el.scrollHeight > el.clientHeight &&
      SCROLLABLE.test(getComputedStyle(el).overflowY)
    );
  }

  #canMove(el: Element, delta: number): boolean {
    const at = this.#glides.get(el)?.target ?? el.scrollTop;
    const max = el.scrollHeight - el.clientHeight;
    return delta < 0 ? at > 0 : at < max - 1;
  }

  static #pixels(event: WheelEvent): number {
    if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) {
      return event.deltaY * SMOOTH_SCROLL.linePx;
    }
    if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) {
      return event.deltaY * innerHeight;
    }
    return event.deltaY;
  }
}
