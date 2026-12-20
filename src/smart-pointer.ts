import { APP_EVENTS } from "./shared/storage-keys";

/** The arrow (public/cursors) and how the page draws it. */
export const SMART_POINTER = {
  /** Only where there is a mouse: phones and tablets keep their own. */
  query: "(hover: hover) and (pointer: fine)",
  /** On screen, in px; the arrow is drawn in a 32-unit box. */
  sizePx: 24,
  box: 32,
  /** Where the tip is, in px from the top-left of the image. */
  hotspotPx: 3,
  path: "M5 5L28 15L19 18L15 28Z",
  /** Sample points per side of the arrow's box, looking for blocks under it. */
  samples: 6,
  /** Also looked at this often, for pages that change under a still pointer. */
  idleMs: 250,
  /** The hidden system cursor says which pointer an element wants (base.css). */
  pageMark: "blank.svg?page",
  actionMark: "blank.svg?action",
  className: "has-smart-pointer",
  ink: "#0a0a0a",
  paper: "#fff",
} as const;

const SVG = "http://www.w3.org/2000/svg";
const CLIP_ID = "smart-pointer-clip";

/** A block that reacts to a click, as a rounded rect in the arrow's own units. */
interface Shape {
  x: number;
  y: number;
  width: number;
  height: number;
  radius: number;
}

/**
 * The pointer, drawn by the page: an outlined arrow, black only where it
 * overlaps something that reacts to a click (a button, a link, a task), as
 * if those blocks were negative space. The tip alone on a button: only the
 * tip turns black. Where it cannot run (touch screens, no JavaScript), the
 * plain arrow and the filled arrow in base.css are the cursor instead.
 */
export class SmartPointer {
  readonly #root: HTMLDivElement;
  readonly #clip: SVGClipPathElement;
  #x = -1;
  #y = -1;
  #frame = 0;
  #clipKey = "";
  #visible = false;
  private constructor() {
    this.#root = document.createElement("div");
    this.#root.className = "smart-pointer";
    this.#root.setAttribute("aria-hidden", "true");
    // In the top layer, so it stays above the sheets (modal dialogs).
    this.#root.setAttribute("popover", "manual");
    const svg = document.createElementNS(SVG, "svg");
    const size = String(SMART_POINTER.sizePx);
    svg.setAttribute("width", size);
    svg.setAttribute("height", size);
    svg.setAttribute(
      "viewBox",
      `0 0 ${SMART_POINTER.box} ${SMART_POINTER.box}`,
    );
    const defs = document.createElementNS(SVG, "defs");
    this.#clip = document.createElementNS(SVG, "clipPath");
    this.#clip.id = CLIP_ID;
    defs.append(this.#clip);
    svg.append(
      defs,
      // A white edge, so it shows on black too.
      SmartPointer.layer({ stroke: SMART_POINTER.paper, width: "6.5" }),
      SmartPointer.layer({ fill: SMART_POINTER.paper }),
      SmartPointer.layer({ fill: SMART_POINTER.ink, clip: `url(#${CLIP_ID})` }),
      SmartPointer.layer({ stroke: SMART_POINTER.ink, width: "3" }),
    );
    this.#root.append(svg);
  }

  /** Swaps the system cursor for the page's own, where there is a mouse. */
  static install(): void {
    if (!window.matchMedia(SMART_POINTER.query).matches) return;
    new SmartPointer().#start();
  }

  static layer(options: {
    fill?: string;
    stroke?: string;
    width?: string;
    clip?: string;
  }): SVGPathElement {
    const path = document.createElementNS(SVG, "path");
    path.setAttribute("d", SMART_POINTER.path);
    path.setAttribute("fill", options.fill ?? "none");
    if (options.stroke) {
      path.setAttribute("stroke", options.stroke);
      path.setAttribute("stroke-width", options.width ?? "3");
      path.setAttribute("stroke-linejoin", "round");
    }
    if (options.clip) path.setAttribute("clip-path", options.clip);
    return path;
  }

  #start(): void {
    document.body.append(this.#root);
    this.#raise();
    document.documentElement.classList.add(SMART_POINTER.className);
    const later = () => this.#schedule();
    window.addEventListener(
      "pointermove",
      (event) => {
        if (event.pointerType === "touch") {
          this.#show(false);
          return;
        }
        this.#x = event.clientX;
        this.#y = event.clientY;
        // Moved at once, so it never trails the mouse; its fill comes next frame.
        this.#place();
        this.#schedule();
      },
      { passive: true, capture: true },
    );
    for (const type of ["pointerdown", "pointerup", "keyup", "resize"])
      window.addEventListener(type, later, { passive: true, capture: true });
    window.addEventListener("scroll", later, { passive: true, capture: true });
    document.documentElement.addEventListener("mouseleave", () =>
      this.#show(false),
    );
    window.addEventListener("blur", () => this.#show(false));
    // A sheet opened above it: back on top.
    window.addEventListener(APP_EVENTS.topLayerChanged, () => {
      this.#raise();
      this.#schedule();
    });
    setInterval(later, SMART_POINTER.idleMs);
  }

  #raise(): void {
    const root = this.#root as HTMLDivElement & {
      showPopover?: () => void;
      hidePopover?: () => void;
    };
    if (!root.showPopover) return;
    try {
      if (root.matches(":popover-open")) root.hidePopover!();
      root.showPopover();
    } catch {
      // Without popovers it stays where it is, under the sheets.
    }
  }

  #schedule(): void {
    if (this.#frame || this.#x < 0) return;
    this.#frame = requestAnimationFrame(() => {
      this.#frame = 0;
      this.#update();
    });
  }

  #place(): void {
    const left = this.#x - SMART_POINTER.hotspotPx;
    const top = this.#y - SMART_POINTER.hotspotPx;
    this.#root.style.transform = `translate3d(${left}px, ${top}px, 0)`;
  }

  #show(visible: boolean): void {
    if (visible === this.#visible) return;
    this.#visible = visible;
    this.#root.classList.toggle("is-shown", visible);
  }

  #update(): void {
    const under = document.elementFromPoint(this.#x, this.#y);
    // A text field (or the resize edge) keeps the system's own cursor.
    if (!under || !SmartPointer.ours(under)) {
      this.#show(false);
      return;
    }
    this.#show(true);
    this.#fill(this.#blocks());
  }

  /** The blocks that react to a click under any part of the arrow. */
  #blocks(): Element[] {
    const found = new Set<Element>();
    const seen = new Map<Element, Element | null>();
    const left = this.#x - SMART_POINTER.hotspotPx;
    const top = this.#y - SMART_POINTER.hotspotPx;
    const step = SMART_POINTER.sizePx / SMART_POINTER.samples;
    for (let i = 0; i < SMART_POINTER.samples; i += 1)
      for (let j = 0; j < SMART_POINTER.samples; j += 1) {
        const el = document.elementFromPoint(
          left + (i + 0.5) * step,
          top + (j + 0.5) * step,
        );
        if (!el) continue;
        if (!seen.has(el)) seen.set(el, SmartPointer.block(el));
        const block = seen.get(el);
        if (block) found.add(block);
      }
    return [...found];
  }

  /** Blacks out the arrow where it overlaps `blocks`, and nowhere else. */
  #fill(blocks: Element[]): void {
    const scale = SMART_POINTER.box / SMART_POINTER.sizePx;
    const left = this.#x - SMART_POINTER.hotspotPx;
    const top = this.#y - SMART_POINTER.hotspotPx;
    const shapes: Shape[] = [];
    for (const block of blocks) {
      const box = SmartPointer.visible(block);
      if (!box) continue;
      const radius =
        parseFloat(getComputedStyle(block).borderTopLeftRadius) || 0;
      shapes.push({
        x: (box.left - left) * scale,
        y: (box.top - top) * scale,
        width: box.width * scale,
        height: box.height * scale,
        radius: Math.min(radius, box.width / 2, box.height / 2) * scale,
      });
    }
    const key = shapes
      .map((s) =>
        [s.x, s.y, s.width, s.height, s.radius].map(Math.round).join(","),
      )
      .join(";");
    if (key === this.#clipKey) return;
    this.#clipKey = key;
    this.#clip.replaceChildren(
      ...shapes.map((shape) => {
        const rect = document.createElementNS(SVG, "rect");
        rect.setAttribute("x", String(shape.x));
        rect.setAttribute("y", String(shape.y));
        rect.setAttribute("width", String(shape.width));
        rect.setAttribute("height", String(shape.height));
        rect.setAttribute("rx", String(shape.radius));
        return rect;
      }),
    );
  }

  /** True when `el` wants the page's pointer, not a system one (base.css). */
  static ours(el: Element): boolean {
    const cursor = getComputedStyle(el).cursor;
    return (
      cursor.includes(SMART_POINTER.pageMark) ||
      cursor.includes(SMART_POINTER.actionMark)
    );
  }

  static acts(el: Element): boolean {
    return getComputedStyle(el).cursor.includes(SMART_POINTER.actionMark);
  }

  /** The whole block that reacts to a click, `el` or one around it; null if none. */
  static block(el: Element): Element | null {
    if (!SmartPointer.acts(el)) return null;
    let block = el;
    while (block.parentElement && SmartPointer.acts(block.parentElement))
      block = block.parentElement;
    return block;
  }

  /** The part of `el` on screen: cut by any scrolling box around it. */
  static visible(el: Element): DOMRect | null {
    let box = el.getBoundingClientRect();
    for (let up = el.parentElement; up; up = up.parentElement) {
      const style = getComputedStyle(up);
      if (style.overflowX === "visible" && style.overflowY === "visible")
        continue;
      const frame = up.getBoundingClientRect();
      const left = Math.max(box.left, frame.left);
      const top = Math.max(box.top, frame.top);
      const right = Math.min(box.right, frame.right);
      const bottom = Math.min(box.bottom, frame.bottom);
      if (right <= left || bottom <= top) return null;
      box = new DOMRect(left, top, right - left, bottom - top);
    }
    return box;
  }
}
