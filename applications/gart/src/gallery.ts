/**
 * Progressive-enhancement Hero Media Stage + Horizontal Filmstrip switcher.
 * - Clicking a filmstrip thumbnail swaps the fixed-height hero stage (photo or video)
 *   with zero layout shift across portrait, landscape, and panoramic aspect ratios
 * - Clicking the hero photo (or video expand button) opens the day's lightbox at that index
 * - 100% noscript-safe: under noscript, hero + every filmstrip thumb are native links to full media
 */
export function initGartGalleries(): void {
  const galleries = Array.from(
    document.querySelectorAll<HTMLElement>("[data-day-gallery]")
  );

  for (const gallery of galleries) {
    const thumbs = Array.from(
      gallery.querySelectorAll<HTMLAnchorElement>("[data-filmstrip-item]")
    );
    if (thumbs.length === 0) continue;
    if (thumbs.length > 1) {
      gallery.dataset.multiItem = "true";
    }

    const dayId =
      gallery.closest<HTMLElement>(".day-entry[data-day]")?.dataset.day || "";
    const filmstrip = gallery.querySelector<HTMLElement>("[data-filmstrip]");
    const photoLink = gallery.querySelector<HTMLAnchorElement>("[data-hero-photo-link]");
    const heroSource = gallery.querySelector<HTMLSourceElement>("[data-hero-source]");
    const heroImg = gallery.querySelector<HTMLImageElement>("[data-hero-img]");
    const videoWrap = gallery.querySelector<HTMLElement>("[data-hero-video-wrap]");
    const heroVideo = gallery.querySelector<HTMLVideoElement>("[data-hero-video]");
    const videoExpandBtn = gallery.querySelector<HTMLButtonElement>("[data-hero-video-expand]");
    if (videoExpandBtn) videoExpandBtn.hidden = false;
    const captionEl = gallery.querySelector<HTMLElement>("[data-hero-caption]");
    const metaEl = gallery.querySelector<HTMLElement>("[data-hero-meta]");

    let activeIndex = Number(gallery.dataset.activeIndex ?? 0);
    if (!Number.isFinite(activeIndex) || activeIndex < 0 || activeIndex >= thumbs.length) {
      activeIndex = 0;
    }

    const stopHeroVideo = () => {
      if (!heroVideo) return;
      heroVideo.pause();
    };

    const selectItem = (index: number) => {
      const thumb = thumbs[index];
      if (!thumb) return;
      activeIndex = index;
      gallery.dataset.activeIndex = String(index);

      const kind = thumb.dataset.lightboxKind === "video" ? "video" : "photo";
      const caption = (thumb.dataset.lightboxCaption || "").trim();
      const timeLabel = (thumb.dataset.lightboxTime || "").trim();
      const duration = (thumb.dataset.duration || "").trim();

      if (kind === "video") {
        if (photoLink) photoLink.hidden = true;
        if (videoWrap && heroVideo) {
          videoWrap.hidden = false;
          stopHeroVideo();
          const poster = thumb.dataset.lightboxPoster || "";
          const src = thumb.dataset.lightboxSrc || thumb.href;
          if (poster) heroVideo.poster = poster;
          else heroVideo.removeAttribute("poster");
          if (heroVideo.getAttribute("src") !== src) {
            heroVideo.src = src;
            heroVideo.load();
          }
        }
      } else {
        stopHeroVideo();
        if (videoWrap) videoWrap.hidden = true;
        if (photoLink && heroImg) {
          photoLink.hidden = false;
          photoLink.href = thumb.dataset.lightboxSrc || thumb.href;
          const webp = thumb.dataset.heroWebp || "";
          const jpg = thumb.dataset.heroJpg || thumb.href;
          if (heroSource) heroSource.srcset = webp;
          heroImg.src = jpg;
          heroImg.alt = thumb.dataset.lightboxAlt || "";
          if (thumb.dataset.width) heroImg.width = Number(thumb.dataset.width);
          if (thumb.dataset.height) heroImg.height = Number(thumb.dataset.height);
        }
      }

      if (captionEl) {
        captionEl.textContent = caption;
      }

      if (metaEl) {
        const parts: string[] = [];
        if (timeLabel) parts.push(timeLabel);
        else if (kind === "video" && duration) parts.push(duration);
        if (thumbs.length > 1) parts.push(`${index + 1} / ${thumbs.length}`);
        metaEl.textContent = parts.join(" · ");
      }

      thumbs.forEach((t, i) => {
        const isActive = i === index;
        t.classList.toggle("is-active", isActive);
        t.setAttribute("aria-current", isActive ? "true" : "false");
      });

      thumb.scrollIntoView({
        behavior: "smooth",
        inline: "nearest",
        block: "nearest",
      });

      if (dayId) {
        document.dispatchEvent(
          new CustomEvent("gart:photo-active", {
            detail: { dayId, index },
          })
        );
      }
    };

    thumbs.forEach((thumb, idx) => {
      thumb.addEventListener("click", (e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        selectItem(idx);
      });

      const emitPreview = () => {
        if (!dayId) return;
        document.dispatchEvent(
          new CustomEvent("gart:photo-preview", {
            detail: { dayId, index: idx },
          })
        );
      };
      thumb.addEventListener("mouseenter", emitPreview);
      thumb.addEventListener("focusin", emitPreview);
    });

    const clearPreview = () => {
      if (!dayId) return;
      document.dispatchEvent(
        new CustomEvent("gart:photo-preview", {
          detail: { dayId, index: null },
        })
      );
    };
    filmstrip?.addEventListener("mouseleave", clearPreview);
    filmstrip?.addEventListener("focusout", (e) => {
      const next = e.relatedTarget as Node | null;
      if (next && filmstrip.contains(next)) return;
      clearPreview();
    });

    document.addEventListener("gart:select-photo", (e) => {
      const detail = (e as CustomEvent<{ dayId?: string; index?: number }>).detail;
      if (!dayId || detail?.dayId !== dayId) return;
      const idx = Number(detail.index);
      if (Number.isFinite(idx) && idx >= 0 && idx < thumbs.length) {
        selectItem(idx);
      }
    });

    gallery.addEventListener("gart:step", (e) => {
      const delta = Number(
        (e as CustomEvent<{ delta?: number }>).detail?.delta ?? 0
      );
      if (!delta || thumbs.length <= 1) return;
      const next = Math.max(0, Math.min(thumbs.length - 1, activeIndex + delta));
      if (next !== activeIndex) {
        selectItem(next);
      }
    });

    const openCurrentInLightbox = () => {
      stopHeroVideo();
      document.dispatchEvent(
        new CustomEvent("gart:open-lightbox", {
          detail: { scope: gallery, index: activeIndex },
        })
      );
    };

    photoLink?.addEventListener("click", (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      openCurrentInLightbox();
    });

    videoExpandBtn?.addEventListener("click", (e) => {
      e.preventDefault();
      openCurrentInLightbox();
    });
  }
}
