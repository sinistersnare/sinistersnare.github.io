import type { DayMeta, RouteGeoJSON } from "./types";
import type { GartMapElement, MapPhotoPin } from "./components/gart-map";
import type { GartTimelineElement } from "./components/gart-timeline";

/**
 * Coordinates two-way navigation between `<article id="day-XX">` entries,
 * `<gart-map>`, and `<gart-timeline>`.
 */
export function initGartChronicle(): void {
  const mapEl = document.querySelector<GartMapElement>("gart-map");
  const timelineEl = document.querySelector<GartTimelineElement>("gart-timeline");
  const activeBadge = document.querySelector<HTMLElement>(
    "[data-active-day-badge]"
  );
  const gartShell = document.querySelector<HTMLElement>(".gart-shell");
  const atlasPane = document.getElementById("atlas-pane");
  const mobileMapBtn = document.querySelector<HTMLButtonElement>(
    "[data-mobile-map-toggle]"
  );
  const mobileMapLabel = document.querySelector<HTMLElement>(
    "[data-mobile-map-label]"
  );
  const topBarTopBtn = document.querySelector<HTMLAnchorElement>(
    "[data-back-to-top]"
  );
  const mobileMq = window.matchMedia("(max-width: 1023px)");
  let inlineAtlasHeight = 0;

  const updateTopBarControlsVisibility = () => {
    const isMobile = mobileMq.matches;
    const isOverlayOpen = Boolean(
      atlasPane?.classList.contains("is-mobile-map-open")
    );
    if (isMobile && atlasPane && !isOverlayOpen && atlasPane.offsetHeight > 0) {
      inlineAtlasHeight = atlasPane.offsetHeight;
    }
    const mobileThreshold = Math.max(120, inlineAtlasHeight - 24);

    if (mobileMapBtn && atlasPane) {
      mobileMapBtn.hidden = !isMobile || (!isOverlayOpen && window.scrollY < mobileThreshold);
    }
    if (topBarTopBtn) {
      const topThreshold = isMobile ? mobileThreshold : 240;
      topBarTopBtn.hidden = window.scrollY < topThreshold;
    }
  };

  const setMobileMapOpen = (open: boolean) => {
    if (!atlasPane || !mobileMapBtn) return;
    const isOpen = open && mobileMq.matches;
    if (isOpen && !atlasPane.classList.contains("is-mobile-map-open")) {
      inlineAtlasHeight = atlasPane.offsetHeight || inlineAtlasHeight;
      gartShell?.style.setProperty(
        "--mobile-atlas-spacer",
        `${inlineAtlasHeight}px`
      );
    }
    atlasPane.classList.toggle("is-mobile-map-open", isOpen);
    gartShell?.classList.toggle("has-mobile-map-open", isOpen);
    mobileMapBtn.setAttribute("aria-expanded", String(isOpen));
    if (mobileMapLabel) {
      mobileMapLabel.textContent = isOpen ? "Close map ✕" : "Map ▾";
    }
    updateTopBarControlsVisibility();
  };

  if (mobileMapBtn) {
    mobileMapBtn.addEventListener("click", () => {
      const nextOpen = !atlasPane?.classList.contains("is-mobile-map-open");
      setMobileMapOpen(nextOpen);
    });
  }

  if (mobileMapBtn || topBarTopBtn) {
    window.addEventListener("scroll", updateTopBarControlsVisibility, {
      passive: true,
    });
    window.addEventListener("resize", updateTopBarControlsVisibility, {
      passive: true,
    });
    updateTopBarControlsVisibility();
  }

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && atlasPane?.classList.contains("is-mobile-map-open")) {
      setMobileMapOpen(false);
    }
  });

  mobileMq.addEventListener("change", () => {
    if (!mobileMq.matches) setMobileMapOpen(false);
    updateTopBarControlsVisibility();
  });

  const articles = Array.from(
    document.querySelectorAll<HTMLElement>(".day-entry[data-day]")
  );
  if (articles.length === 0) return;

  const dayMetaById = new Map<string, DayMeta>();
  const articleById = new Map<string, HTMLElement>();

  for (const el of articles) {
    const id = el.dataset.day!;
    articleById.set(id, el);
    dayMetaById.set(id, {
      id,
      dayNumber: Number(el.dataset.dayNumber || 0),
      dateShort: el.dataset.dateShort || (el.dataset.dateDisplay || "").replace(/,\s*\d{4}$/, ""),
      dateDisplay: el.dataset.dateDisplay || id,
      location: el.dataset.location || "",
      state: el.dataset.state || "",
      states: (el.dataset.states || el.dataset.state || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
      source:
        el.dataset.source === "rest"
          ? "rest"
          : el.dataset.source === "mixed"
            ? "mixed"
            : el.dataset.source === "reconstructed"
              ? "reconstructed"
              : el.dataset.source === "transit"
                ? "transit"
                : "recorded",
      distanceMi: Number(el.dataset.distanceMi || 0),
      elevationFt: Number(el.dataset.elevationFt || 0),
    });
  }

  let currentDayId: string | null = null;
  let hasFocusedMap = false;
  let suppressObserverUntil = 0;
  let clearScrollLock: (() => void) | null = null;
  const prefersReducedMotion = window.matchMedia(
    "(prefers-reduced-motion: reduce)"
  ).matches;

  const syncDayPhotosToMap = (dayId: string, overrideIndex?: number | null) => {
    if (!mapEl) return;
    if (!hasFocusedMap) {
      mapEl.clearDayPhotos();
      return;
    }
    const article = articleById.get(dayId);
    const gallery = article?.querySelector<HTMLElement>("[data-day-gallery]");
    if (!gallery) {
      mapEl.clearDayPhotos();
      return;
    }
    const thumbs = Array.from(
      gallery.querySelectorAll<HTMLAnchorElement>("[data-filmstrip-item]")
    );
    const pins: MapPhotoPin[] = [];
    for (let i = 0; i < thumbs.length; i++) {
      const thumb = thumbs[i];
      const rawX = thumb.dataset.mapX;
      const rawY = thumb.dataset.mapY;
      if (rawX == null || rawY == null) continue;
      const x = Number(rawX);
      const y = Number(rawY);
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      const kind = thumb.dataset.lightboxKind === "video" ? "video" : "photo";
      const caption = (thumb.dataset.lightboxCaption || "").trim();
      const timeLabel = (thumb.dataset.lightboxTime || "").trim();
      const label = caption
        ? timeLabel
          ? `${timeLabel} · ${caption}`
          : caption
        : timeLabel
          ? `${kind === "video" ? "Video" : "Photo"} ${i + 1} / ${thumbs.length} · ${timeLabel}`
          : `${kind === "video" ? "Video" : "Photo"} ${i + 1} / ${thumbs.length}`;
      pins.push({ index: i, x, y, label, kind });
    }
    const activeIdx =
      overrideIndex !== undefined
        ? overrideIndex
        : Number(gallery.dataset.activeIndex ?? 0);
    mapEl.setDayPhotos(dayId, pins, Number.isFinite(activeIdx) ? activeIdx : 0);
  };

  const clearStaleHash = () => {
    if (!window.location.hash) return;
    const targetUrl = window.location.pathname + window.location.search;
    history.replaceState(null, "", targetUrl);
  };

  const activateDay = (
    dayId: string,
    opts:
      | boolean
      | {
          panToDay?: boolean;
          forcePan?: boolean;
          animate?: boolean;
          fromHashOrClick?: boolean;
        } = true
  ) => {
    const meta = dayMetaById.get(dayId);
    const resolved =
      typeof opts === "boolean" ? { panToDay: opts } : opts;
    if (!meta || (currentDayId === dayId && !resolved.forcePan)) return;
    currentDayId = dayId;
    if (resolved.panToDay !== false) {
      hasFocusedMap = true;
    }

    articles.forEach((a) =>
      a.classList.toggle("is-active-day", a.dataset.day === dayId)
    );
    mapEl?.setActiveDay(dayId, {
      stateCodes: meta.states,
      panToDay: resolved.panToDay,
      forcePan: resolved.forcePan,
      animate: resolved.animate,
    });
    syncDayPhotosToMap(dayId);
    timelineEl?.setActiveDay(meta);

    if (
      hasFocusedMap &&
      !resolved.fromHashOrClick &&
      window.location.hash &&
      window.location.hash !== `#${dayId}`
    ) {
      clearStaleHash();
    }

    if (activeBadge) {
      activeBadge.textContent = meta.location
        ? `${meta.dateShort} · ${meta.location}`
        : meta.dateShort;
    }
  };

  // Load simplified GeoJSON asynchronously for elevation sparkline & rich tooltips
  const routeUrl =
    mapEl?.getAttribute("data-route-url") || "/gart-assets/data/route.geojson";
  fetch(routeUrl)
    .then((res) => (res.ok ? (res.json() as Promise<RouteGeoJSON>) : null))
    .then((route) => {
      if (!route || !Array.isArray(route.features)) return;
      mapEl?.setRouteFeatures(route.features.map((f) => f.properties));
      timelineEl?.renderElevationSparkline(route);
      if (currentDayId) {
        const meta = dayMetaById.get(currentDayId);
        if (meta) timelineEl?.setActiveDay(meta);
      }
    })
    .catch(() => {
      // Gracefully degrade (e.g., opened via file:// after Ctrl+S)
      const sparkSlot = document.querySelector<HTMLElement>(
        "[data-elevation-sparkline]"
      );
      if (sparkSlot && !sparkSlot.hasChildNodes()) {
        sparkSlot.hidden = true;
      }
    });

  const lockObserverDuringScroll = (maxMs: number) => {
    clearScrollLock?.();
    suppressObserverUntil = performance.now() + maxMs;

    const release = () => {
      suppressObserverUntil = performance.now() + 80;
      cleanup();
    };
    const releaseImmediate = () => {
      suppressObserverUntil = 0;
      cleanup();
    };
    const timer = window.setTimeout(cleanup, maxMs);
    function cleanup() {
      window.clearTimeout(timer);
      window.removeEventListener("scrollend", release);
      window.removeEventListener("wheel", releaseImmediate);
      window.removeEventListener("touchstart", releaseImmediate);
      clearScrollLock = null;
    }

    window.addEventListener("scrollend", release, { once: true });
    window.addEventListener("wheel", releaseImmediate, { once: true, passive: true });
    window.addEventListener("touchstart", releaseImmediate, { once: true, passive: true });
    clearScrollLock = cleanup;
  };

  const scrollToArticle = (dayId: string, smooth: boolean) => {
    const target = articleById.get(dayId);
    if (!target) return;
    const useSmooth = smooth && !prefersReducedMotion;
    target.scrollIntoView({
      behavior: (useSmooth ? "smooth" : "instant") as ScrollBehavior,
      block: "start",
    });
  };

  // Two-way Map/Timeline -> Scroll navigation
  document.addEventListener("gart:select-day", (e) => {
    const detail = (e as CustomEvent<{ dayId: string; origin?: string }>).detail;
    const target = articleById.get(detail.dayId);
    if (!target) return;

    lockObserverDuringScroll(2500);
    activateDay(detail.dayId, {
      panToDay: true,
      forcePan: true,
      animate: true,
      fromHashOrClick: true,
    });

    // Close mobile map overlay after selecting a day so the entry is immediately visible
    if (atlasPane?.classList.contains("is-mobile-map-open")) {
      setMobileMapOpen(false);
    }

    if (window.location.hash !== `#${detail.dayId}`) {
      history.pushState({ dayId: detail.dayId }, "", `#${detail.dayId}`);
    }
    scrollToArticle(detail.dayId, true);
  });

  // Scroll -> Map/Timeline sync via IntersectionObserver
  const visibleRatios = new Map<string, number>();

  const pickMostVisible = () => {
    if (performance.now() < suppressObserverUntil) return;

    // At the top of the page (masthead), return cleanly to the Full US overview
    if (window.scrollY <= 32) {
      clearStaleHash();
      if (hasFocusedMap && mapEl?.isFollowEnabled()) {
        hasFocusedMap = false;
        mapEl.clearDayPhotos();
        mapEl.resetView();
      }
      return;
    }

    // If scrolled right near the bottom, activate the last day cleanly
    if (
      window.innerHeight + window.scrollY >=
      document.documentElement.scrollHeight - 40
    ) {
      const last = articles[articles.length - 1];
      if (last?.dataset.day) activateDay(last.dataset.day, true);
      return;
    }

    let bestId: string | null = null;
    let bestScore = -Infinity;
    const viewportFocusY = window.innerHeight * 0.32;

    for (const [id, ratio] of visibleRatios.entries()) {
      if (ratio <= 0) continue;
      const el = articleById.get(id);
      if (!el) continue;
      const rect = el.getBoundingClientRect();
      const dist = Math.abs(rect.top - viewportFocusY);
      const score = ratio * 200 - dist * 0.35;
      if (score > bestScore) {
        bestScore = score;
        bestId = id;
      }
    }

    if (bestId) {
      const el = articleById.get(bestId);
      const enteredMainView = el
        ? el.getBoundingClientRect().top < window.innerHeight * 0.62
        : false;
      if (!hasFocusedMap) {
        if (window.scrollY > 40 && enteredMainView) {
          activateDay(bestId, { panToDay: true, forcePan: true, animate: true });
        }
      } else {
        activateDay(bestId, true);
      }
    }
  };

  const resetToTopOfChronicle = () => {
    hasFocusedMap = false;
    const firstId = articles[0]?.dataset.day;
    if (firstId) {
      activateDay(firstId, { panToDay: false, forcePan: false });
    }
    mapEl?.clearDayPhotos();
    mapEl?.resetView();
  };

  // Sync top-of-page Full US reset and initial scroll-into-Day-1 focus
  window.addEventListener(
    "scroll",
    () => {
      if (performance.now() < suppressObserverUntil) return;
      if (window.scrollY <= 32) {
        clearStaleHash();
        if (hasFocusedMap && mapEl?.isFollowEnabled()) {
          resetToTopOfChronicle();
        }
      } else if (!hasFocusedMap && window.scrollY > 40) {
        pickMostVisible();
      }
    },
    { passive: true }
  );

  // Wire masthead state corridor links and Back-to-top links cleanly
  document.addEventListener("click", (e) => {
    const topLink = (e.target as Element | null)?.closest<HTMLAnchorElement>(
      'a[href="#top"]'
    );
    if (topLink) {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      if (atlasPane?.classList.contains("is-mobile-map-open")) {
        setMobileMapOpen(false);
      }
      lockObserverDuringScroll(1200);
      clearStaleHash();
      resetToTopOfChronicle();
      window.scrollTo({
        top: 0,
        behavior: (prefersReducedMotion ? "instant" : "smooth") as ScrollBehavior,
      });
      return;
    }

    const link = (e.target as Element | null)?.closest<HTMLAnchorElement>(
      "a.corridor-link[data-day]"
    );
    if (!link?.dataset.day) return;
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    document.dispatchEvent(
      new CustomEvent("gart:select-day", {
        detail: { dayId: link.dataset.day, origin: "corridor" },
      })
    );
  });

  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const id = (entry.target as HTMLElement).dataset.day;
        if (!id) continue;
        if (entry.isIntersecting) {
          visibleRatios.set(id, entry.intersectionRatio);
        } else {
          visibleRatios.delete(id);
        }
      }
      pickMostVisible();
    },
    {
      rootMargin: "-14% 0px -42% 0px",
      threshold: [0, 0.1, 0.25, 0.5, 0.75, 1],
    }
  );

  // Activate initial day from URL fragment (snap immediately on load!) or Day 1 (full US view)
  const initialHashId = window.location.hash.replace(/^#/, "");
  if (initialHashId && dayMetaById.has(initialHashId)) {
    suppressObserverUntil = performance.now() + 1000;
    activateDay(initialHashId, {
      panToDay: true,
      forcePan: true,
      animate: false,
    });
    const hashTarget = articleById.get(initialHashId);
    if (hashTarget) {
      requestAnimationFrame(() => {
        hashTarget.scrollIntoView({
          behavior: "instant" as ScrollBehavior,
          block: "start",
        });
      });
    }
  } else if (articles[0]?.dataset.day) {
    activateDay(articles[0].dataset.day, false);
  }

  for (const article of articles) {
    observer.observe(article);
  }

  // Keep map & scroll synced on direct URL hash edits or browser Back/Forward
  const syncFromLocationHash = () => {
    const nextId = window.location.hash.replace(/^#/, "");
    if (!nextId) {
      lockObserverDuringScroll(1200);
      resetToTopOfChronicle();
      window.scrollTo({
        top: 0,
        behavior: (prefersReducedMotion ? "instant" : "smooth") as ScrollBehavior,
      });
      return;
    }
    if (!dayMetaById.has(nextId)) return;
    lockObserverDuringScroll(2500);
    activateDay(nextId, {
      panToDay: true,
      forcePan: true,
      animate: true,
      fromHashOrClick: true,
    });
    scrollToArticle(nextId, true);
  };
  window.addEventListener("hashchange", syncFromLocationHash);
  window.addEventListener("popstate", syncFromLocationHash);

  // Bidirectional Gallery <-> Map photo GPS pin sync
  document.addEventListener("gart:photo-active", (e) => {
    const detail = (e as CustomEvent<{ dayId?: string; index?: number }>).detail;
    if (!detail?.dayId || typeof detail.index !== "number") return;
    if (!hasFocusedMap || currentDayId !== detail.dayId) {
      activateDay(detail.dayId, { panToDay: true, forcePan: !hasFocusedMap });
    }
    syncDayPhotosToMap(detail.dayId, detail.index);
  });

  document.addEventListener("gart:photo-preview", (e) => {
    const detail = (e as CustomEvent<{ dayId?: string; index?: number | null }>).detail;
    if (!detail?.dayId || !hasFocusedMap || currentDayId !== detail.dayId) return;
    mapEl?.setActivePhoto(detail.dayId, detail.index ?? null, { preview: true });
  });

  // Suppress scroll-sync briefly when layout heights shift
  document.addEventListener("gart:suppress-scroll-sync", (e) => {
    const ms = Number((e as CustomEvent<{ ms?: number }>).detail?.ms ?? 350);
    suppressObserverUntil = Math.max(suppressObserverUntil, performance.now() + ms);
  });

  // (Initial activation already ran before observer.observe above)

  // Opportunistic offline Service Worker (production HTTPS only; unregister on localhost to prevent stale dev caches)
  if ("serviceWorker" in navigator) {
    const isLocalDev =
      window.location.hostname === "localhost" ||
      window.location.hostname === "127.0.0.1";
    if (isLocalDev) {
      navigator.serviceWorker
        .getRegistrations()
        .then((regs) => {
          for (const reg of regs) reg.unregister();
        })
        .catch(() => {});
      if ("caches" in window) {
        caches
          .keys()
          .then((keys) => {
            for (const k of keys) {
              if (k.startsWith("gart-") || k.startsWith("tour-")) caches.delete(k);
            }
          })
          .catch(() => {});
      }
    } else if (window.location.protocol === "https:") {
      window.addEventListener("load", () => {
        navigator.serviceWorker.register("/gart-sw.js", { scope: "/gart" }).catch(() => {
          // Non-fatal; page remains fully functional without SW
        });
      });
    }
  }
}
