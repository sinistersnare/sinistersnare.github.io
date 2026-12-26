/**
 * Progressive-enhancement native `<dialog>` photo & video lightbox + media drawer hygiene.
 * - Supports both photos (1600w WebP) and videos (MP4) in chronological day order
 * - Displays captions cleanly whenever available, plus day + timestamp + counter in the header
 * - Supports ArrowLeft / ArrowRight / Escape and backdrop click
 * - Pauses videos automatically when switching slides, closing the lightbox, or collapsing a drawer
 * - 100% optional: under `noscript`, clicking opens the image/video URL directly.
 */
export function initGartLightbox(): void {
  const dialog = document.getElementById("gart-lightbox") as HTMLDialogElement | null;
  if (!dialog) return;

  const imgEl = dialog.querySelector<HTMLImageElement>("[data-lightbox-img]");
  const videoEl = dialog.querySelector<HTMLVideoElement>("[data-lightbox-video]");
  const captionEl = dialog.querySelector<HTMLElement>("[data-lightbox-caption]");
  const metaEl = dialog.querySelector<HTMLElement>("[data-lightbox-meta]");
  const prevBtn = dialog.querySelector<HTMLButtonElement>("[data-lightbox-prev]");
  const nextBtn = dialog.querySelector<HTMLButtonElement>("[data-lightbox-next]");
  const closeBtn = dialog.querySelector<HTMLButtonElement>("[data-lightbox-close]");

  if (!imgEl || !videoEl) return;

  let currentLinks: HTMLAnchorElement[] = [];
  let currentIdx = 0;

  const stopVideo = () => {
    videoEl.pause();
    videoEl.removeAttribute("src");
    videoEl.load();
  };

  const showIndex = (idx: number) => {
    if (currentLinks.length === 0) return;
    currentIdx = (idx + currentLinks.length) % currentLinks.length;
    const link = currentLinks[currentIdx];

    const kind = link.dataset.lightboxKind === "video" ? "video" : "photo";
    const isPaper = link.dataset.lightboxPaper === "true";
    dialog.toggleAttribute("data-paper", isPaper);
    const src = link.dataset.lightboxSrc || link.href;
    const poster = link.dataset.lightboxPoster || "";
    const alt = link.dataset.lightboxAlt || "";
    const caption = (link.dataset.lightboxCaption || "").trim();
    const timeLabel = (link.dataset.lightboxTime || "").trim();
    const dayTitle = (link.dataset.lightboxDayTitle || "").trim();

    if (kind === "video") {
      imgEl.hidden = true;
      imgEl.removeAttribute("src");
      videoEl.hidden = false;
      if (poster) videoEl.poster = poster;
      else videoEl.removeAttribute("poster");
      videoEl.src = src;
      videoEl.load();
    } else {
      stopVideo();
      videoEl.hidden = true;
      imgEl.hidden = false;
      imgEl.src = src;
      imgEl.alt = alt;
    }

    if (captionEl) {
      if (caption) {
        captionEl.textContent = caption;
        captionEl.hidden = false;
      } else {
        captionEl.textContent = "";
        captionEl.hidden = true;
      }
    }

    if (metaEl) {
      const counter = `${currentIdx + 1} / ${currentLinks.length}`;
      const metaParts = [dayTitle, timeLabel, counter].filter(Boolean);
      metaEl.textContent = metaParts.join(" · ");
    }

    if (prevBtn) prevBtn.disabled = currentLinks.length <= 1;
    if (nextBtn) nextBtn.disabled = currentLinks.length <= 1;
  };

  const openScopeAt = (scope: Element | null, idx: number, fallback?: HTMLAnchorElement) => {
    // Pause any inline video currently playing inside the page before opening lightbox
    document.querySelectorAll("main video").forEach((v) => v.pause());

    currentLinks = scope
      ? Array.from(scope.querySelectorAll<HTMLAnchorElement>("a[data-lightbox-item]"))
      : fallback
        ? [fallback]
        : [];
    if (currentLinks.length === 0) return;
    showIndex(Math.max(0, Math.min(currentLinks.length - 1, idx)));
    if (!dialog.open) dialog.showModal();
  };

  document.addEventListener("gart:open-lightbox", (e) => {
    const detail = (
      e as CustomEvent<{ scope: Element; index?: number }>
    ).detail;
    if (!detail?.scope) return;
    openScopeAt(detail.scope, detail.index ?? 0);
  });

  document.addEventListener("click", (e) => {
    const target = e.target instanceof Element ? e.target : null;
    const link = target?.closest<HTMLAnchorElement>("a[data-lightbox-item]");
    if (!link) return;
    // Filmstrip thumbs swap the hero stage instead of jumping straight into the lightbox
    if (link.hasAttribute("data-filmstrip-item")) return;
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;

    e.preventDefault();

    const scope =
      link.closest("[data-media-drawer]") ?? link.closest("article.day-entry");
    const links = scope
      ? Array.from(scope.querySelectorAll<HTMLAnchorElement>("a[data-lightbox-item]"))
      : [link];
    const idx = Math.max(0, links.indexOf(link));
    openScopeAt(scope, idx, link);
  });

  prevBtn?.addEventListener("click", () => showIndex(currentIdx - 1));
  nextBtn?.addEventListener("click", () => showIndex(currentIdx + 1));
  closeBtn?.addEventListener("click", () => dialog.close());

  dialog.addEventListener("close", () => {
    stopVideo();
  });

  dialog.addEventListener("click", (e) => {
    if (e.target === dialog) dialog.close();
  });

  dialog.addEventListener("keydown", (e) => {
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      showIndex(currentIdx - 1);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      showIndex(currentIdx + 1);
    }
  });

  // Pause inline videos inside a day media drawer when the user collapses it
  document
    .querySelectorAll<HTMLDetailsElement>("details[data-media-drawer]")
    .forEach((drawer) => {
      drawer.addEventListener("toggle", () => {
        if (!drawer.open) {
          drawer.querySelectorAll("video").forEach((v) => v.pause());
        }
      });
    });
}
