import type { RouteFeatureProps } from "../types";

interface Camera {
  tx: number;
  ty: number;
  k: number;
}

export interface MapPhotoPin {
  index: number;
  x: number;
  y: number;
  label: string;
  kind: "photo" | "video";
}

const MIN_ZOOM = 1;
const MAX_ZOOM = 40;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function easeOutCubic(t: number): number {
  return 1 - (1 - t) ** 3;
}

/**
 * Progressive-enhancement Web Component wrapping the build-time inline SVG map.
 * Adds smooth pan/zoom, hover tooltips, active-day highlighting, and scroll-synced framing
 * while leaving the base SVG 100% functional under `noscript`.
 */
export class GartMapElement extends HTMLElement {
  private svg: SVGSVGElement | null = null;
  private viewport: SVGGElement | null = null;
  private photoPinsLayer: SVGGElement | null = null;
  private frame: HTMLElement | null = null;
  private tooltip: HTMLElement | null = null;
  private followCheckbox: HTMLInputElement | null = null;
  private zoomReadout: HTMLElement | null = null;

  private vbW = 960;
  private vbH = 580;
  private camera: Camera = { tx: 0, ty: 0, k: 1 };
  private animId: number | null = null;

  private activeDayId: string | null = null;
  private hoveredDayId: string | null = null;
  private activeStateKey: string | null = null;
  private featureByDay = new Map<string, RouteFeatureProps>();

  // Active-day photo GPS pins & viewfinder reticle state
  private photoPinsDayId: string | null = null;
  private photoPinsByIndex = new Map<number, { pin: MapPhotoPin; el: SVGGElement }>();
  private photoReticleEl: SVGGElement | null = null;
  private selectedPhotoIndex: number | null = null;
  private previewPhotoIndex: number | null = null;

  // Pointer drag / pinch state
  private pointers = new Map<number, { x: number; y: number }>();
  private dragStart: { x: number; y: number; tx: number; ty: number } | null = null;
  private pinchStart: { dist: number; k: number; midX: number; midY: number; tx: number; ty: number } | null = null;
  private didDrag = false;
  private prefersReducedMotion = false;

  connectedCallback(): void {
    this.svg = this.querySelector<SVGSVGElement>(".gart-map-svg");
    this.viewport = this.querySelector<SVGGElement>("[data-map-viewport]");
    this.photoPinsLayer = this.querySelector<SVGGElement>("[data-map-photo-pins]");
    this.frame = this.querySelector<HTMLElement>("[data-map-frame]");
    this.tooltip = this.querySelector<HTMLElement>("[data-map-tooltip]");
    this.followCheckbox = this.querySelector<HTMLInputElement>("[data-map-follow]");
    this.zoomReadout = this.querySelector<HTMLElement>("[data-map-zoom-readout]");

    if (!this.svg || !this.viewport || !this.frame) return;

    const vbParts = (this.svg.getAttribute("data-viewbox") || "0 0 960 580")
      .split(/\s+/)
      .map(Number);
    if (vbParts.length === 4 && vbParts.every(Number.isFinite)) {
      this.vbW = vbParts[2];
      this.vbH = vbParts[3];
    }

    this.prefersReducedMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)"
    ).matches;

    const toolbar = this.querySelector<HTMLElement>("[data-map-toolbar]");
    if (toolbar) toolbar.hidden = false;
    this.setAttribute("data-enhanced", "true");

    this.bindToolbar();
    this.bindSvgInteractions();
    this.bindPanZoom();
    this.applyCamera();
    this.loadAtlasDetail();
  }

  /** Lazily loads frozen US tributaries, inland lakes, and progressive town labels. */
  private loadAtlasDetail(): void {
    const detailUrl = this.getAttribute("data-detail-url");
    const hydroLayer = this.svg?.querySelector<SVGGElement>(
      "[data-map-detail-hydro]"
    );
    const placesLayer = this.svg?.querySelector<SVGGElement>(
      "[data-map-detail-places]"
    );
    if (!detailUrl || !hydroLayer || !placesLayer) return;

    interface AtlasDetail {
      lakes_mid: string;
      lakes_fine: string;
      rivers_mid: string;
      rivers_fine: string;
      places: Array<{ n: string; x: number; y: number; t: 1 | 2 | 3 }>;
    }

    fetch(detailUrl)
      .then((res) => (res.ok ? (res.json() as Promise<AtlasDetail>) : null))
      .then((detail) => {
        if (!detail) return;
        const ns = "http://www.w3.org/2000/svg";
        const addPath = (parent: Element, cls: string, d: string) => {
          if (!d) return;
          const p = document.createElementNS(ns, "path");
          p.setAttribute("class", cls);
          p.setAttribute("d", d);
          parent.appendChild(p);
        };
        addPath(hydroLayer, "map-lake map-lake--mid", detail.lakes_mid);
        addPath(hydroLayer, "map-lake map-lake--fine", detail.lakes_fine);
        addPath(hydroLayer, "map-river map-river--mid", detail.rivers_mid);
        addPath(hydroLayer, "map-river map-river--fine", detail.rivers_fine);

        const frag = document.createDocumentFragment();
        for (const pl of detail.places) {
          const g = document.createElementNS(ns, "g");
          g.setAttribute("class", `map-place map-place--t${pl.t}`);
          g.setAttribute("transform", `translate(${pl.x} ${pl.y})`);

          const inner = document.createElementNS(ns, "g");
          inner.setAttribute("class", "map-place-marker");

          const dot = document.createElementNS(ns, "circle");
          dot.setAttribute("class", "map-place-dot");
          dot.setAttribute("r", pl.t === 1 ? "2.1" : "1.6");
          inner.appendChild(dot);

          const label = document.createElementNS(ns, "text");
          label.setAttribute("class", "map-place-label");
          label.setAttribute("x", "3.8");
          label.setAttribute("y", "2.4");
          label.textContent = pl.n;
          inner.appendChild(label);

          g.appendChild(inner);
          frag.appendChild(g);
        }
        placesLayer.appendChild(frag);
      })
      .catch(() => {
        // Gracefully keep Tier-1 inline SVG hydrography if offline/file://
      });
  }

  public setRouteFeatures(features: RouteFeatureProps[]): void {
    this.featureByDay.clear();
    for (const f of features) {
      this.featureByDay.set(f.day_id, f);
    }
  }

  /** Renders quiet GPS dots for the active day's media plus a crisp viewfinder reticle. */
  public setDayPhotos(
    dayId: string,
    photos: MapPhotoPin[],
    activeIndex: number | null = 0
  ): void {
    if (!this.photoPinsLayer) return;
    if (this.photoPinsDayId === dayId && this.photoPinsByIndex.size === photos.length) {
      this.setActivePhoto(dayId, activeIndex);
      return;
    }

    this.clearDayPhotos();
    if (photos.length === 0) return;

    this.photoPinsDayId = dayId;
    const ns = "http://www.w3.org/2000/svg";
    const frag = document.createDocumentFragment();

    for (const p of photos) {
      const g = document.createElementNS(ns, "g");
      g.setAttribute(
        "class",
        p.kind === "video" ? "map-photo-pin map-photo-pin--video" : "map-photo-pin"
      );
      g.setAttribute("data-photo-index", String(p.index));
      g.setAttribute("transform", `translate(${p.x} ${p.y})`);
      g.setAttribute("role", "button");
      g.setAttribute("tabindex", "0");
      g.setAttribute("aria-label", p.label);

      const inner = document.createElementNS(ns, "g");
      inner.setAttribute("class", "map-photo-pin-inner");

      const hit = document.createElementNS(ns, "circle");
      hit.setAttribute("class", "map-photo-hit");
      hit.setAttribute("r", "6.5");

      const dot = document.createElementNS(ns, "circle");
      dot.setAttribute("class", "map-photo-dot");
      dot.setAttribute("r", "2.15");

      inner.appendChild(hit);
      inner.appendChild(dot);
      g.appendChild(inner);
      frag.appendChild(g);

      this.photoPinsByIndex.set(p.index, { pin: p, el: g });
    }

    // Viewfinder reticle highlighting the selected or previewed photo
    const reticle = document.createElementNS(ns, "g");
    reticle.setAttribute("class", "map-photo-reticle");
    reticle.setAttribute("aria-hidden", "true");
    reticle.setAttribute("hidden", "");

    const rInner = document.createElementNS(ns, "g");
    rInner.setAttribute("class", "map-photo-reticle-inner");

    const bracketsD =
      "M -5.8,-2.3 L -5.8,-5.8 L -2.3,-5.8 " +
      "M 2.3,-5.8 L 5.8,-5.8 L 5.8,-2.3 " +
      "M 5.8,2.3 L 5.8,5.8 L 2.3,5.8 " +
      "M -2.3,5.8 L -5.8,5.8 L -5.8,2.3";

    const casing = document.createElementNS(ns, "path");
    casing.setAttribute("class", "map-photo-reticle-casing");
    casing.setAttribute("d", bracketsD);

    const brackets = document.createElementNS(ns, "path");
    brackets.setAttribute("class", "map-photo-reticle-brackets");
    brackets.setAttribute("d", bracketsD);

    const center = document.createElementNS(ns, "circle");
    center.setAttribute("class", "map-photo-reticle-dot");
    center.setAttribute("r", "2.1");

    rInner.appendChild(casing);
    rInner.appendChild(brackets);
    rInner.appendChild(center);
    reticle.appendChild(rInner);
    frag.appendChild(reticle);

    this.photoReticleEl = reticle;
    this.photoPinsLayer.appendChild(frag);
    this.setActivePhoto(dayId, activeIndex);
  }

  public clearDayPhotos(): void {
    if (this.photoPinsLayer) {
      this.photoPinsLayer.textContent = "";
    }
    this.photoPinsDayId = null;
    this.photoPinsByIndex.clear();
    this.photoReticleEl = null;
    this.selectedPhotoIndex = null;
    this.previewPhotoIndex = null;
  }

  public setActivePhoto(
    dayId: string,
    index: number | null,
    opts?: { preview?: boolean }
  ): void {
    if (this.photoPinsDayId !== dayId) return;

    if (opts?.preview) {
      this.previewPhotoIndex = index;
    } else {
      this.selectedPhotoIndex = index;
      this.previewPhotoIndex = null;
    }

    const displayIndex = this.previewPhotoIndex ?? this.selectedPhotoIndex;
    const isPreviewing =
      this.previewPhotoIndex !== null &&
      this.previewPhotoIndex !== this.selectedPhotoIndex;

    for (const [idx, entry] of this.photoPinsByIndex.entries()) {
      entry.el.classList.toggle("is-active", idx === this.selectedPhotoIndex);
      entry.el.classList.toggle("is-preview", isPreviewing && idx === displayIndex);
    }

    if (!this.photoReticleEl) return;
    const activeEntry =
      displayIndex !== null ? this.photoPinsByIndex.get(displayIndex) : undefined;
    if (!activeEntry) {
      this.photoReticleEl.setAttribute("hidden", "");
      return;
    }

    this.photoReticleEl.removeAttribute("hidden");
    this.photoReticleEl.classList.toggle("is-preview", isPreviewing);
    this.photoReticleEl.setAttribute(
      "transform",
      `translate(${activeEntry.pin.x} ${activeEntry.pin.y})`
    );
  }

  public isFollowEnabled(): boolean {
    return this.followCheckbox ? this.followCheckbox.checked : true;
  }

  /** Highlights the active day's segment/pin/state and optionally fits camera to its bbox. */
  public setActiveDay(
    dayId: string,
    opts?: {
      stateCode?: string;
      stateCodes?: string[];
      panToDay?: boolean;
      forcePan?: boolean;
      animate?: boolean;
    }
  ): void {
    if (!this.svg) return;

    const changed = this.activeDayId !== dayId;
    this.activeDayId = dayId;
    this.svg.classList.add("has-active-day");

    // Highlight active route segment & pin
    this.svg
      .querySelectorAll<SVGElement>(".route-line.is-active, .map-pin.is-active")
      .forEach((el) => el.classList.remove("is-active"));

    const activeLines = this.svg.querySelectorAll<SVGElement>(
      `.route-line[data-day="${CSS.escape(dayId)}"]`
    );
    const activePin = this.svg.querySelector<SVGElement>(
      `.map-pin[data-day="${CSS.escape(dayId)}"]`
    );
    activeLines.forEach((activeLine) => {
      activeLine.classList.add("is-active");
      // Bring active link wrapper to front of its parent group
      activeLine.parentElement?.parentElement?.appendChild(activeLine.parentElement);
    });
    if (activePin) {
      activePin.classList.add("is-active");
      activePin.parentElement?.appendChild(activePin);
    }

    // Highlight active state(s)
    const codes =
      opts?.stateCodes && opts.stateCodes.length > 0
        ? opts.stateCodes
        : opts?.stateCode
          ? [opts.stateCode]
          : [];
    const nextStateKey = codes.join(",");
    if (nextStateKey && nextStateKey !== this.activeStateKey) {
      this.svg
        .querySelectorAll<SVGElement>(".map-state.is-active-state")
        .forEach((el) => el.classList.remove("is-active-state"));
      for (const code of codes) {
        const stateEl = this.svg.querySelector<SVGElement>(
          `.map-state[data-state="${CSS.escape(code)}"]`
        );
        if (stateEl) stateEl.classList.add("is-active-state");
      }
      this.activeStateKey = nextStateKey;
    }

    const shouldPan =
      opts?.forcePan === true ||
      (changed && opts?.panToDay !== false && this.isFollowEnabled());
    if (shouldPan) {
      this.fitDay(dayId, { animate: opts?.animate ?? true });
    }
  }

  public fitDay(dayId: string, opts?: { animate?: boolean }): void {
    // Always read bbox from the rendered inline SVG first so framing can never drift from the DOM
    let bbox: [number, number, number, number] | null = null;

    if (this.svg) {
      const link = this.svg.querySelector<SVGElement>(
        `[data-day="${CSS.escape(dayId)}"][data-bbox]`
      );
      const raw = link?.getAttribute("data-bbox");
      if (raw) {
        const parsed = raw.split(/\s+/).map(Number);
        if (parsed.length === 4 && parsed.every(Number.isFinite)) {
          bbox = [parsed[0], parsed[1], parsed[2], parsed[3]];
        }
      }
    }

    if (!bbox) {
      bbox = this.featureByDay.get(dayId)?.svg_bbox ?? null;
    }

    if (!bbox) return;
    const [bx, by, bw, bh] = bbox;
    // Frame closely enough to reveal real road curves while keeping regional context
    const padX = Math.max(22, bw * 0.65);
    const padY = Math.max(18, bh * 0.65);
    const targetW = bw + padX * 2;
    const targetH = bh + padY * 2;

    const k = clamp(Math.min(this.vbW / targetW, this.vbH / targetH), 1.5, 16);
    const cx = bx + bw / 2;
    const cy = by + bh / 2;
    const target = this.clampCamera({
      k,
      tx: this.vbW / 2 - cx * k,
      ty: this.vbH / 2 - cy * k,
    });
    this.animateTo(target, opts?.animate === false ? 0 : 420);
  }

  public resetView(): void {
    this.animateTo({ tx: 0, ty: 0, k: 1 }, 360);
  }

  private bindToolbar(): void {
    this.querySelectorAll<HTMLButtonElement>("[data-map-action]").forEach(
      (btn) => {
        btn.addEventListener("click", () => {
          const action = btn.dataset.mapAction;
          if (action === "zoom-in") {
            this.zoomAroundSvgPoint(this.vbW / 2, this.vbH / 2, 1.75, true);
          } else if (action === "zoom-out") {
            this.zoomAroundSvgPoint(this.vbW / 2, this.vbH / 2, 1 / 1.75, true);
          } else if (action === "fit-day" && this.activeDayId) {
            this.fitDay(this.activeDayId);
          } else if (action === "reset") {
            this.resetView();
          }
        });
      }
    );
  }

  private bindSvgInteractions(): void {
    if (!this.svg) return;

    const setHoveredDay = (dayId: string | null) => {
      if (!this.svg || this.hoveredDayId === dayId) return;
      this.hoveredDayId = dayId;
      this.svg
        .querySelectorAll<SVGElement>(".route-line.is-hovered, .map-pin.is-hovered")
        .forEach((el) => el.classList.remove("is-hovered"));
      if (!dayId) return;
      this.svg
        .querySelectorAll<SVGElement>(
          `.route-line[data-day="${CSS.escape(dayId)}"], .map-pin[data-day="${CSS.escape(dayId)}"]`
        )
        .forEach((el) => el.classList.add("is-hovered"));
    };

    const showTip = (dayId: string) => {
      setHoveredDay(dayId);
      if (!this.tooltip) return;
      const feat = this.featureByDay.get(dayId);
      if (feat) {
        const dateLabel = feat.date_short || feat.date;
        const base = feat.location ? `${dateLabel} · ${feat.location}` : dateLabel;
        if (feat.source === "rest") {
          this.tooltip.textContent = `${base} · Rest day`;
        } else if (feat.source === "transit") {
          this.tooltip.textContent = `${base} · Car / transit`;
        } else if (feat.source === "reconstructed") {
          this.tooltip.textContent = `${base} · Traced trail`;
        } else {
          this.tooltip.textContent = base;
        }
      } else {
        const link = this.svg?.querySelector<SVGElement>(
          `.map-pin[data-day="${CSS.escape(dayId)}"]`
        );
        this.tooltip.textContent = link?.getAttribute("aria-label") || dayId;
      }
      this.tooltip.hidden = false;
    };

    const showPhotoTip = (photoEl: SVGElement) => {
      setHoveredDay(null);
      this.svg
        ?.querySelectorAll<SVGElement>(".map-photo-pin.is-hovered")
        .forEach((el) => el.classList.remove("is-hovered"));
      photoEl.classList.add("is-hovered");
      if (!this.tooltip) return;
      const idx = Number(photoEl.dataset.photoIndex);
      const entry = this.photoPinsByIndex.get(idx);
      this.tooltip.textContent =
        entry?.pin.label || photoEl.getAttribute("aria-label") || "Photo";
      this.tooltip.hidden = false;
    };

    const hideTip = () => {
      setHoveredDay(null);
      this.svg
        ?.querySelectorAll<SVGElement>(".map-photo-pin.is-hovered")
        .forEach((el) => el.classList.remove("is-hovered"));
      if (this.tooltip) this.tooltip.hidden = true;
    };

    this.svg.addEventListener("mouseover", (e) => {
      const photoPin = (e.target as Element | null)?.closest<SVGElement>(
        ".map-photo-pin"
      );
      if (photoPin) {
        showPhotoTip(photoPin);
        return;
      }
      const target = (e.target as Element | null)?.closest<SVGElement>(
        ".map-pin, .route-seg-link"
      );
      if (target?.dataset.day) showTip(target.dataset.day);
    });

    this.svg.addEventListener("mouseout", (e) => {
      const photoPin = (e.target as Element | null)?.closest<SVGElement>(
        ".map-photo-pin"
      );
      if (photoPin) {
        const relPhoto = (e.relatedTarget as Element | null)?.closest<SVGElement>(
          ".map-photo-pin"
        );
        if (relPhoto === photoPin) return;
        hideTip();
        return;
      }
      const target = (e.target as Element | null)?.closest<SVGElement>(
        ".map-pin, .route-seg-link"
      );
      if (!target) return;
      const related = (e.relatedTarget as Element | null)?.closest<SVGElement>(
        ".map-pin, .route-seg-link"
      );
      if (related?.dataset.day && related.dataset.day === target.dataset.day) {
        return;
      }
      hideTip();
    });

    this.svg.addEventListener("focusin", (e) => {
      const photoPin = (e.target as Element | null)?.closest<SVGElement>(
        ".map-photo-pin"
      );
      if (photoPin) {
        showPhotoTip(photoPin);
        return;
      }
      const target = (e.target as Element | null)?.closest<SVGElement>(
        ".map-pin, .route-seg-link"
      );
      if (target?.dataset.day) showTip(target.dataset.day);
    });

    this.svg.addEventListener("focusout", () => hideTip());

    const selectPhotoPin = (photoPin: SVGElement) => {
      const idx = Number(photoPin.dataset.photoIndex);
      if (!Number.isFinite(idx) || !this.photoPinsDayId) return;
      this.setActivePhoto(this.photoPinsDayId, idx);
      this.dispatchEvent(
        new CustomEvent("gart:select-photo", {
          bubbles: true,
          detail: { dayId: this.photoPinsDayId, index: idx },
        })
      );
    };

    this.svg.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      const photoPin = (e.target as Element | null)?.closest<SVGElement>(
        ".map-photo-pin"
      );
      if (!photoPin) return;
      e.preventDefault();
      selectPhotoPin(photoPin);
    });

    this.svg.addEventListener("click", (e) => {
      if (this.didDrag) {
        e.preventDefault();
        this.didDrag = false;
        return;
      }
      const photoPin = (e.target as Element | null)?.closest<SVGElement>(
        ".map-photo-pin"
      );
      if (photoPin) {
        e.preventDefault();
        selectPhotoPin(photoPin);
        return;
      }
      const link = (e.target as Element | null)?.closest<SVGAElement>(
        ".map-pin, .route-seg-link"
      );
      if (!link?.dataset.day) return;
      e.preventDefault();
      this.dispatchEvent(
        new CustomEvent("gart:select-day", {
          bubbles: true,
          detail: { dayId: link.dataset.day, origin: "map" },
        })
      );
    });
  }

  private bindPanZoom(): void {
    const frame = this.frame!;

    frame.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        const pt = this.clientToSvg(e.clientX, e.clientY);
        const factor = e.deltaY < 0 ? 1.26 : 1 / 1.26;
        this.zoomAroundSvgPoint(pt.x, pt.y, factor, false);
      },
      { passive: false }
    );

    frame.addEventListener("dblclick", (e) => {
      const target = (e.target as Element | null)?.closest(
        ".map-photo-pin, .map-pin, .route-seg-link"
      );
      if (target) return;
      const pt = this.clientToSvg(e.clientX, e.clientY);
      this.zoomAroundSvgPoint(pt.x, pt.y, 1.6, true);
    });

    frame.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      this.cancelAnim();
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (this.pointers.size === 1) {
        this.didDrag = false;
        this.dragStart = {
          x: e.clientX,
          y: e.clientY,
          tx: this.camera.tx,
          ty: this.camera.ty,
        };
        this.pinchStart = null;
      } else if (this.pointers.size === 2) {
        const [p1, p2] = Array.from(this.pointers.values());
        this.dragStart = null;
        this.pinchStart = {
          dist: Math.hypot(p2.x - p1.x, p2.y - p1.y) || 1,
          k: this.camera.k,
          midX: (p1.x + p2.x) / 2,
          midY: (p1.y + p2.y) / 2,
          tx: this.camera.tx,
          ty: this.camera.ty,
        };
      }
    });

    frame.addEventListener("pointermove", (e) => {
      if (!this.pointers.has(e.pointerId)) return;
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (this.pointers.size === 1 && this.dragStart) {
        const dxScreen = e.clientX - this.dragStart.x;
        const dyScreen = e.clientY - this.dragStart.y;
        if (Math.hypot(dxScreen, dyScreen) > 5) {
          this.didDrag = true;
          this.setAttribute("data-dragging", "true");
        }
        if (!this.didDrag) return;
        const scale = this.svgUnitsPerPixel();
        this.camera = this.clampCamera({
          k: this.camera.k,
          tx: this.dragStart.tx + dxScreen * scale,
          ty: this.dragStart.ty + dyScreen * scale,
        });
        this.applyCamera();
      } else if (this.pointers.size === 2 && this.pinchStart) {
        this.didDrag = true;
        const [p1, p2] = Array.from(this.pointers.values());
        const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y) || 1;
        const nextK = clamp(
          this.pinchStart.k * (dist / this.pinchStart.dist),
          MIN_ZOOM,
          MAX_ZOOM
        );
        const midSvg = this.clientToSvg(this.pinchStart.midX, this.pinchStart.midY);
        const worldX = (midSvg.x - this.pinchStart.tx) / this.pinchStart.k;
        const worldY = (midSvg.y - this.pinchStart.ty) / this.pinchStart.k;
        const curMidSvg = this.clientToSvg((p1.x + p2.x) / 2, (p1.y + p2.y) / 2);
        this.camera = this.clampCamera({
          k: nextK,
          tx: curMidSvg.x - worldX * nextK,
          ty: curMidSvg.y - worldY * nextK,
        });
        this.applyCamera();
      }
    });

    const endPointer = (e: PointerEvent) => {
      this.pointers.delete(e.pointerId);
      if (this.pointers.size < 2) this.pinchStart = null;
      if (this.pointers.size === 0) {
        this.dragStart = null;
        this.removeAttribute("data-dragging");
      }
    };

    frame.addEventListener("pointerup", endPointer);
    frame.addEventListener("pointercancel", endPointer);
    frame.addEventListener("pointerleave", endPointer);
  }

  private svgUnitsPerPixel(): number {
    const rect = this.svg!.getBoundingClientRect();
    if (!rect.width || !rect.height) return 1;
    return Math.max(this.vbW / rect.width, this.vbH / rect.height);
  }

  private clientToSvg(clientX: number, clientY: number): { x: number; y: number } {
    const rect = this.svg!.getBoundingClientRect();
    const scale = Math.min(rect.width / this.vbW, rect.height / this.vbH);
    const renderedW = this.vbW * scale;
    const renderedH = this.vbH * scale;
    const offsetX = rect.left + (rect.width - renderedW) / 2;
    const offsetY = rect.top + (rect.height - renderedH) / 2;
    return {
      x: (clientX - offsetX) / scale,
      y: (clientY - offsetY) / scale,
    };
  }

  private zoomAroundSvgPoint(
    svgX: number,
    svgY: number,
    factor: number,
    animate: boolean
  ): void {
    const nextK = clamp(this.camera.k * factor, MIN_ZOOM, MAX_ZOOM);
    const worldX = (svgX - this.camera.tx) / this.camera.k;
    const worldY = (svgY - this.camera.ty) / this.camera.k;
    const target = this.clampCamera({
      k: nextK,
      tx: svgX - worldX * nextK,
      ty: svgY - worldY * nextK,
    });
    if (animate) this.animateTo(target, 220);
    else {
      this.cancelAnim();
      this.camera = target;
      this.applyCamera();
    }
  }

  private clampCamera(c: Camera): Camera {
    const k = clamp(c.k, MIN_ZOOM, MAX_ZOOM);
    const marginX = this.vbW * 0.14;
    const marginY = this.vbH * 0.14;
    const minTx = this.vbW - this.vbW * k - marginX;
    const maxTx = marginX;
    const minTy = this.vbH - this.vbH * k - marginY;
    const maxTy = marginY;
    return {
      k,
      tx: k <= 1.01 ? 0 : clamp(c.tx, minTx, maxTx),
      ty: k <= 1.01 ? 0 : clamp(c.ty, minTy, maxTy),
    };
  }

  private animateTo(target: Camera, durationMs: number): void {
    this.cancelAnim();
    if (this.prefersReducedMotion || durationMs <= 0) {
      this.camera = target;
      this.applyCamera();
      return;
    }

    const from = { ...this.camera };
    const start = performance.now();

    const step = (now: number) => {
      const t = Math.min(1, (now - start) / durationMs);
      const e = easeOutCubic(t);
      this.camera = {
        tx: from.tx + (target.tx - from.tx) * e,
        ty: from.ty + (target.ty - from.ty) * e,
        k: from.k + (target.k - from.k) * e,
      };
      this.applyCamera();
      if (t < 1) {
        this.animId = requestAnimationFrame(step);
      } else {
        this.animId = null;
      }
    };
    this.animId = requestAnimationFrame(step);
  }

  private cancelAnim(): void {
    if (this.animId !== null) {
      cancelAnimationFrame(this.animId);
      this.animId = null;
    }
  }

  private applyCamera(): void {
    if (!this.viewport) return;
    const { tx, ty, k } = this.camera;
    this.viewport.setAttribute(
      "transform",
      `translate(${tx.toFixed(2)} ${ty.toFixed(2)}) scale(${k.toFixed(4)})`
    );
    // Keep markers & labels crisp and proportionally sized even at 20x–40x zoom
    const markerScale = Math.pow(1 / k, 0.88);
    this.style.setProperty("--map-zoom", k.toFixed(3));
    this.style.setProperty("--map-marker-scale", markerScale.toFixed(4));
    this.setAttribute(
      "data-zoom-tier",
      k >= 5.5 ? "high" : k >= 2.2 ? "mid" : "base"
    );
    if (this.zoomReadout) {
      this.zoomReadout.textContent = `${k.toFixed(1)}×`;
    }
  }
}

if (!customElements.get("gart-map")) {
  customElements.define("gart-map", GartMapElement);
}
