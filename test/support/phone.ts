// Measures a page at phone size, in the page itself: whether the page scrolls
// sideways, which controls are smaller than a 44 px tap target, which of the
// screen's fixed controls overlap, and which text is cut off. For the phone
// browser test (test/phone.browser.test.ts); assertions, not pixel snapshots.

import { type Page } from "./chrome.ts";

export interface Box {
  what: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PhoneReport {
  viewport: { width: number; height: number };
  /** How far the page is wider than the viewport, in pixels (0: no sideways scroll). */
  overflowX: number;
  /** Controls whose hit area is under 44 px in either direction, links inside a sentence left out. */
  smallTargets: Box[];
  /** Pairs of the screen's fixed controls whose boxes intersect. */
  overlaps: [string, string][];
  /** The fixed controls' boxes, to read what overlaps where. */
  fixedBoxes: Box[];
  /** Elements whose text is clipped without a `title` to read it in full. */
  cutText: string[];
  /** Boxes inside the page that scroll sideways (a table wider than its column), hiding part of their content. */
  scrollsSideways: string[];
}

/** A short name for an element, for reports. */
const NAME = `(e) => {
  const text = (e.getAttribute("aria-label") || e.textContent || e.getAttribute("title") || "").trim().replace(/\\s+/g, " ").slice(0, 40);
  const cls = typeof e.className === "string" ? e.className.split(" ").find((c) => c.startsWith("maplibregl-ctrl")) : "";
  return e.tagName.toLowerCase() + (cls ? "." + cls : "") + (text ? ' "' + text + '"' : "");
}`;

export async function measure(page: Page, fixedSelectors: string[] = []): Promise<PhoneReport> {
  return page.evaluate<PhoneReport>(`(() => {
    const name = ${NAME};
    const visible = (e) => {
      const r = e.getBoundingClientRect();
      const s = getComputedStyle(e);
      return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none" &&
        r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
    };
    const box = (e) => { const r = e.getBoundingClientRect(); return { what: name(e), x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) }; };
    const overflowX = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - innerWidth;

    // A link in running text is exempt (WCAG 2.5.8's inline exception).
    const inSentence = (e) => e.tagName === "A" && e.parentElement && ["P", "LI", "SPAN", "TD"].includes(e.parentElement.tagName) &&
      e.parentElement.textContent.trim().length > e.textContent.trim().length + 2 && getComputedStyle(e).display === "inline";
    const targets = [...document.querySelectorAll("a[href], button, select, textarea, input:not([type=hidden]), summary, [role=button]")]
      .filter((e) => visible(e) && !e.closest("[aria-hidden=true]") && !inSentence(e) && !e.closest(".maplibregl-canvas-container")
        // The map's credits, as MapLibre draws them: not met, and said so (specs/screens/phone.md).
        && !e.closest(".maplibregl-ctrl-attrib"))
      .map((e) => {
        // A checkbox or radio is tapped through its label.
        const label = (e.type === "checkbox" || e.type === "radio") ? (e.closest("label") || document.querySelector('label[for="' + e.id + '"]')) : null;
        return label || e;
      });
    const smallTargets = [...new Set(targets)].map(box).filter((b) => b.width < 44 || b.height < 44);

    const fixed = ${JSON.stringify(fixedSelectors)}.flatMap((sel) => [...document.querySelectorAll(sel)]).filter(visible);
    const overlaps = [];
    for (let i = 0; i < fixed.length; i++) for (let j = i + 1; j < fixed.length; j++) {
      const a = fixed[i].getBoundingClientRect(), b = fixed[j].getBoundingClientRect();
      if (fixed[i].contains(fixed[j]) || fixed[j].contains(fixed[i])) continue;
      if (a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5) overlaps.push([name(fixed[i]), name(fixed[j])]);
    }

    const cutText = [...document.querySelectorAll("body *")].filter((e) => {
      if (!visible(e) || e.closest(".maplibregl-map canvas") || e.children.length > 0 && e.textContent.trim() === "") return false;
      const s = getComputedStyle(e);
      const clips = ["hidden", "clip"].includes(s.overflowX) || s.textOverflow === "ellipsis";
      return clips && e.scrollWidth > e.clientWidth + 1 && !e.title && e.textContent.trim() !== "" && !e.classList.contains("sr-only") && !e.closest(".maplibregl-ctrl-attrib");
    }).map(name);
    const scrollsSideways = [...document.querySelectorAll("body *")].filter((e) => {
      if (!visible(e) || e.closest(".maplibregl-map")) return false;
      const s = getComputedStyle(e);
      return ["auto", "scroll"].includes(s.overflowX) && e.scrollWidth > e.clientWidth + 1;
    }).map(name);
    return { viewport: { width: innerWidth, height: innerHeight }, overflowX, smallTargets, overlaps, fixedBoxes: fixed.map(box), cutText, scrollsSideways };
  })()`);
}
