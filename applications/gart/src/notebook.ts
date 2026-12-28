/**
 * Progressive-enhancement Supernote notebook pager + synced `Transcript / Handwritten` tabs.
 * - Defaults to `transcript` (smooth, borderless book-like reading flow)
 * - Slim `Transcript / Handwritten` underline radio tabs sit directly above each day's notes
 * - Changing any day's tab updates the whole page globally (saved in localStorage) while
 *   anchoring the viewport on the clicked tab so height changes above never jump your scroll
 * - In Handwritten mode: discrete single-page display with e-reader left/right edge click zones,
 *   compact footer dots, and arrow-key paging routed by keyboard.ts
 * - 100% noscript-safe: without JS, all pages stack cleanly and native `<details>` transcripts work
 */

type LogMode = "transcript" | "handwritten";

const STORAGE_KEY = "gart-log-mode";

function readInitialMode(): LogMode {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved === "handwritten" || saved === "transcript") return saved;
  } catch {
    // Ignore storage errors (private mode / file://)
  }
  return "transcript";
}

function saveMode(mode: LogMode): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, mode);
  } catch {
    // Ignore storage errors
  }
}

export function initGartNotebooks(): void {
  const notebooks = Array.from(
    document.querySelectorAll<HTMLElement>("[data-notebook]")
  );
  if (notebooks.length === 0) return;

  const allRadios: HTMLInputElement[] = [];
  const allDetails: HTMLDetailsElement[] = [];
  const allSheets: HTMLElement[] = [];

  const applyGlobalMode = (
    mode: LogMode,
    anchorEl?: HTMLElement | null,
    persist = true
  ): void => {
    const beforeTop = anchorEl ? anchorEl.getBoundingClientRect().top : null;

    if (anchorEl) {
      document.dispatchEvent(
        new CustomEvent("gart:suppress-scroll-sync", { detail: { ms: 400 } })
      );
    }

    document.documentElement.dataset.logMode = mode;

    for (const notebook of notebooks) {
      notebook.dataset.notebookMode = mode;
    }
    for (const radio of allRadios) {
      radio.checked = radio.value === mode;
    }
    const openTranscripts = mode === "transcript";
    for (const details of allDetails) {
      details.open = openTranscripts;
    }
    for (const sheet of allSheets) {
      sheet.hidden = openTranscripts;
    }

    if (persist) {
      saveMode(mode);
    }

    if (anchorEl && beforeTop !== null) {
      const afterTop = anchorEl.getBoundingClientRect().top;
      const delta = afterTop - beforeTop;
      if (Math.abs(delta) > 1) {
        window.scrollBy({ top: delta, behavior: "instant" as ScrollBehavior });
      }
    }
  };

  for (const notebook of notebooks) {
    notebook.dataset.notebookEnhanced = "true";

    const tabs = notebook.querySelector<HTMLElement>("[data-notebook-tabs]");
    const radios = tabs
      ? Array.from(tabs.querySelectorAll<HTMLInputElement>('input[type="radio"]'))
      : [];
    const transcriptDetails = notebook.querySelector<HTMLDetailsElement>(
      "details[data-notebook-transcript]"
    );
    const sheet = notebook.querySelector<HTMLElement>(".supernote-sheet");
    const transcriptSummary = transcriptDetails?.querySelector<HTMLElement>(
      ":scope > summary"
    );

    allRadios.push(...radios);
    if (transcriptDetails) allDetails.push(transcriptDetails);
    if (sheet) allSheets.push(sheet);
    if (transcriptSummary) transcriptSummary.hidden = true;

    const footer = notebook.querySelector<HTMLElement>("[data-notebook-footer]");
    const edgeBtns = Array.from(
      notebook.querySelectorAll<HTMLButtonElement>(".notebook-edge")
    );
    const pages = Array.from(
      notebook.querySelectorAll<HTMLElement>("[data-notebook-page]")
    );
    const statusEl = notebook.querySelector<HTMLElement>("[data-page-status]");
    const prevBtns = Array.from(
      notebook.querySelectorAll<HTMLButtonElement>("[data-page-prev]")
    );
    const nextBtns = Array.from(
      notebook.querySelectorAll<HTMLButtonElement>("[data-page-next]")
    );
    const jumpBtns = Array.from(
      notebook.querySelectorAll<HTMLButtonElement>("[data-page-jump]")
    );

    if (tabs) {
      tabs.hidden = false;
    }

    if (pages.length > 1) {
      notebook.dataset.multiPage = "true";
      if (footer) footer.hidden = false;
      for (const edge of edgeBtns) edge.hidden = false;
    }

    for (const radio of radios) {
      radio.addEventListener("change", () => {
        if (!radio.checked) return;
        const mode: LogMode =
          radio.value === "handwritten" ? "handwritten" : "transcript";
        applyGlobalMode(mode, tabs ?? notebook, true);
      });
    }

    let currentIdx = 0;

    const renderPage = (nextIdx: number, scrollTopIntoView = false) => {
      if (pages.length === 0) return;
      currentIdx = Math.max(0, Math.min(pages.length - 1, nextIdx));

      pages.forEach((pageEl, i) => {
        pageEl.hidden = i !== currentIdx;
      });

      if (statusEl && pages.length > 1) {
        statusEl.textContent = `Page ${currentIdx + 1} / ${pages.length}`;
      }

      const atFirst = currentIdx === 0;
      const atLast = currentIdx === pages.length - 1;
      for (const b of prevBtns) b.disabled = atFirst;
      for (const b of nextBtns) b.disabled = atLast;

      jumpBtns.forEach((dot, i) => {
        dot.classList.toggle("is-active", i === currentIdx);
        dot.setAttribute("aria-current", i === currentIdx ? "page" : "false");
      });

      if (scrollTopIntoView) {
        const rect = notebook.getBoundingClientRect();
        if (rect.top < 56) {
          document.dispatchEvent(
            new CustomEvent("gart:suppress-scroll-sync", { detail: { ms: 400 } })
          );
          window.scrollBy({
            top: rect.top - 64,
            behavior: "smooth",
          });
        }
      }
    };

    renderPage(0, false);

    const step = (delta: number, scrollTopIntoView = false) => {
      renderPage(currentIdx + delta, scrollTopIntoView);
    };

    if (pages.length > 1) {
      for (const btn of prevBtns) {
        btn.addEventListener("click", () => {
          const fromFooter = Boolean(btn.closest("[data-notebook-footer]"));
          step(-1, fromFooter);
        });
      }
      for (const btn of nextBtns) {
        btn.addEventListener("click", () => {
          const fromFooter = Boolean(btn.closest("[data-notebook-footer]"));
          step(1, fromFooter);
        });
      }
      jumpBtns.forEach((dot) => {
        dot.addEventListener("click", () => {
          const target = Number(dot.dataset.pageJump ?? 0);
          const fromFooter = Boolean(dot.closest("[data-notebook-footer]"));
          renderPage(target, fromFooter);
        });
      });
      notebook.addEventListener("gart:step", (e) => {
        const delta = Number(
          (e as CustomEvent<{ delta?: number }>).detail?.delta ?? 0
        );
        if (!delta) return;
        step(delta, true);
      });
    }
  }

  // Apply saved/default initial mode ("transcript") without touching scroll
  applyGlobalMode(readInitialMode(), null, false);
}
