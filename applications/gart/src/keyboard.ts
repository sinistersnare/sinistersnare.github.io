/**
 * Unified ArrowLeft / ArrowRight keyboard navigation:
 * - Yields when the lightbox dialog is open or focus is inside form/media controls.
 * - Routes arrow keys to whichever visible multi-item gallery OR locally handwritten
 *   multi-page notebook dominates the center of the viewport, so photos and handwritten
 *   pages never collide or double-fire.
 */
export function initGartKeyboard(): void {
  document.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;

    const lightbox = document.getElementById(
      "gart-lightbox"
    ) as HTMLDialogElement | null;
    if (lightbox?.open) return;

    const activeEl = document.activeElement as HTMLElement | null;
    if (
      activeEl &&
      (activeEl.tagName === "INPUT" ||
        activeEl.tagName === "TEXTAREA" ||
        activeEl.tagName === "SELECT" ||
        activeEl.tagName === "VIDEO" ||
        activeEl.tagName === "AUDIO" ||
        activeEl.isContentEditable)
    ) {
      return;
    }

    const delta = e.key === "ArrowRight" ? 1 : -1;

    // 1. Respect explicit keyboard focus inside a gallery or handwritten notebook
    const focusedGallery = activeEl?.closest<HTMLElement>(
      '[data-day-gallery][data-multi-item="true"]'
    );
    if (focusedGallery) {
      e.preventDefault();
      focusedGallery.dispatchEvent(
        new CustomEvent("gart:step", { detail: { delta } })
      );
      return;
    }

    const focusedNotebook = activeEl?.closest<HTMLElement>(
      '[data-notebook][data-multi-page="true"][data-notebook-mode="handwritten"]'
    );
    if (focusedNotebook) {
      e.preventDefault();
      focusedNotebook.dispatchEvent(
        new CustomEvent("gart:step", { detail: { delta } })
      );
      return;
    }

    // 2. Otherwise pick whichever visible multi-item gallery or locally handwritten
    //    multi-page notebook the reader is actually looking at right now.
    const candidates: HTMLElement[] = [
      ...Array.from(
        document.querySelectorAll<HTMLElement>(
          '[data-day-gallery][data-multi-item="true"]'
        )
      ),
      ...Array.from(
        document.querySelectorAll<HTMLElement>(
          '[data-notebook][data-multi-page="true"][data-notebook-mode="handwritten"]'
        )
      ),
    ];

    const topBound = 52; // sticky top bar height
    const vh = window.innerHeight;
    const focusY = topBound + (vh - topBound) * 0.45;

    let bestEl: HTMLElement | null = null;
    let bestScore = -Infinity;

    for (const el of candidates) {
      const rect = el.getBoundingClientRect();
      if (rect.height <= 0) continue;
      const visibleTop = Math.max(rect.top, topBound);
      const visibleBottom = Math.min(rect.bottom, vh);
      const visibleH = visibleBottom - visibleTop;
      if (visibleH < 72) continue;

      const visibleCenter = (visibleTop + visibleBottom) / 2;
      const distFromFocus = Math.abs(visibleCenter - focusY);
      const score = visibleH - distFromFocus * 0.55;
      if (score > bestScore) {
        bestScore = score;
        bestEl = el;
      }
    }

    if (!bestEl) return;

    e.preventDefault();
    bestEl.dispatchEvent(new CustomEvent("gart:step", { detail: { delta } }));
  });
}
