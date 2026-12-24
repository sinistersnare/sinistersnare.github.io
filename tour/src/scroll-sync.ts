import type { DayMeta, RouteGeoJSON } from "./types";
import type { TourMapElement } from "./components/tour-map";
import type { TourTimelineElement } from "./components/tour-timeline";

/**
 * Coordinates two-way navigation between `<article id="day-XX">` entries,
 * `<tour-map>`, and `<tour-timeline>`.
 */
export function initTourChronicle(): void {
  const mapEl = document.querySelector<TourMapElement>("tour-map");
  const timelineEl = document.querySelector<TourTimelineElement>("tour-timeline");
  const activeBadge = document.querySelector<HTMLElement>(
    "[data-active-day-badge]"
  );
  const mobileDrawer = document.querySelector<HTMLDetailsElement>(
    ".atlas-drawer"
  );

  const articles = Array.from(
    document.querySelectorAll<HTMLElement>("article.day-entry[data-day]")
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
      dateShort: (el.dataset.dateDisplay || "").replace(/,\s*\d{4}$/, ""),
      location: el.dataset.location || "",
      state: el.dataset.state || "",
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
      cumMi: Number(el.dataset.cumMi || 0),
    });
  }

  let currentDayId: string | null = null;
  let suppressObserverUntil = 0;

  const activateDay = (
    dayId: string,
    opts:
      | boolean
      | { panToDay?: boolean; forcePan?: boolean; animate?: boolean } = true
  ) => {
    const meta = dayMetaById.get(dayId);
    const resolved =
      typeof opts === "boolean" ? { panToDay: opts } : opts;
    if (!meta || (currentDayId === dayId && !resolved.forcePan)) return;
    currentDayId = dayId;

    articles.forEach((a) =>
      a.classList.toggle("is-active-day", a.dataset.day === dayId)
    );
    mapEl?.setActiveDay(dayId, {
      stateCode: meta.state,
      panToDay: resolved.panToDay,
      forcePan: resolved.forcePan,
      animate: resolved.animate,
    });
    timelineEl?.setActiveDay(meta);

    if (activeBadge) {
      activeBadge.textContent = `Day ${meta.dayNumber} · ${meta.location}`;
    }
  };

  // Load simplified GeoJSON asynchronously for elevation sparkline & rich tooltips
  const routeUrl =
    mapEl?.getAttribute("data-route-url") || "./data/route.geojson";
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
    });

  const scrollToArticle = (dayId: string, smooth: boolean) => {
    const target = articleById.get(dayId);
    if (!target) return;
    target.scrollIntoView({
      behavior: smooth ? "smooth" : "auto",
      block: "start",
    });
    // Re-align once after content-visibility: auto finishes laying out intervening days
    if (!smooth) {
      requestAnimationFrame(() => {
        target.scrollIntoView({ behavior: "auto", block: "start" });
      });
    }
  };

  // Two-way Map/Timeline -> Scroll navigation
  document.addEventListener("tour:select-day", (e) => {
    const detail = (e as CustomEvent<{ dayId: string; origin?: string }>).detail;
    const target = articleById.get(detail.dayId);
    if (!target) return;

    const prevNum = currentDayId
      ? dayMetaById.get(currentDayId)?.dayNumber ?? 0
      : 0;
    const nextNum = dayMetaById.get(detail.dayId)?.dayNumber ?? 0;
    const isShortJump = prevNum > 0 && Math.abs(nextNum - prevNum) <= 4;

    suppressObserverUntil = performance.now() + 1100;
    activateDay(detail.dayId, {
      panToDay: true,
      forcePan: true,
      animate: true,
    });

    // Collapse mobile drawer after selecting a day so the article is immediately visible
    if (
      mobileDrawer &&
      window.matchMedia("(max-width: 1023px)").matches &&
      mobileDrawer.open
    ) {
      mobileDrawer.open = false;
    }

    if (window.location.hash !== `#${detail.dayId}`) {
      history.pushState({ dayId: detail.dayId }, "", `#${detail.dayId}`);
    }
    scrollToArticle(detail.dayId, isShortJump);
  });

  // Scroll -> Map/Timeline sync via IntersectionObserver
  const visibleRatios = new Map<string, number>();

  const pickMostVisible = () => {
    if (performance.now() < suppressObserverUntil) return;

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
      activateDay(bestId, true);
    }
  };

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
        hashTarget.scrollIntoView({ behavior: "auto", block: "start" });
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
    if (!nextId || !dayMetaById.has(nextId)) return;
    suppressObserverUntil = performance.now() + 1000;
    activateDay(nextId, { panToDay: true, forcePan: true, animate: true });
    scrollToArticle(nextId, false);
  };
  window.addEventListener("hashchange", syncFromLocationHash);
  window.addEventListener("popstate", syncFromLocationHash);

  // Collapse mobile drawer by default on narrow viewports so stream is immediately readable
  if (mobileDrawer && window.matchMedia("(max-width: 1023px)").matches) {
    mobileDrawer.open = false;
  }

  // Reveal masthead "Expand all transcripts" control
  const controls = document.querySelector<HTMLElement>("[data-dossier-controls]");
  const toggleBtn = document.querySelector<HTMLButtonElement>(
    '[data-action="toggle-transcripts"]'
  );
  if (controls && toggleBtn) {
    controls.hidden = false;
    toggleBtn.addEventListener("click", () => {
      const nextOpen = toggleBtn.getAttribute("aria-pressed") !== "true";
      toggleBtn.setAttribute("aria-pressed", String(nextOpen));
      toggleBtn.textContent = nextOpen
        ? "Collapse all transcripts"
        : "Expand all transcripts";
      document
        .querySelectorAll<HTMLDetailsElement>("details.media-transcript")
        .forEach((d) => {
          d.open = nextOpen;
        });
    });
  }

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
              if (k.startsWith("tour-")) caches.delete(k);
            }
          })
          .catch(() => {});
      }
    } else if (window.location.protocol === "https:") {
      window.addEventListener("load", () => {
        navigator.serviceWorker.register("./sw.js", { scope: "./" }).catch(() => {
          // Non-fatal; page remains fully functional without SW
        });
      });
    }
  }
}
