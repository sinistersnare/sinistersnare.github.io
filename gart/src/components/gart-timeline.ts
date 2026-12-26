import type { DayMeta, RouteGeoJSON } from "../types";

/**
 * Progressive-enhancement Web Component wrapping the `<nav class="timeline-rail">`.
 * Enhances the static HTML day links with active-day sync, horizontal auto-centering,
 * mileage readout, and an interactive SVG elevation profile sparkline built from route.geojson.
 */
export class GartTimelineElement extends HTMLElement {
  private readout: HTMLElement | null = null;
  private sparklineSlot: HTMLElement | null = null;
  private rail: HTMLElement | null = null;
  private activeDayId: string | null = null;
  private totalDistanceMi = 0;

  connectedCallback(): void {
    this.readout = this.querySelector<HTMLElement>("[data-timeline-readout]");
    this.sparklineSlot = this.querySelector<HTMLElement>(
      "[data-elevation-sparkline]"
    );
    this.rail = this.querySelector<HTMLElement>(".timeline-rail");

    this.addEventListener("click", (e) => {
      const originEl =
        e.target instanceof Element
          ? e.target
          : (e.target as Node | null)?.parentElement;
      const link =
        originEl?.closest<HTMLElement>("a[data-day]") ??
        originEl
          ?.closest("li.timeline-item")
          ?.querySelector<HTMLElement>("a[data-day]");
      const dayId = link?.getAttribute("data-day");
      if (!dayId) return;
      e.preventDefault();
      this.dispatchEvent(
        new CustomEvent("gart:select-day", {
          bubbles: true,
          detail: { dayId, origin: "timeline" },
        })
      );
    });
  }

  public renderElevationSparkline(route: RouteGeoJSON): void {
    if (!this.sparklineSlot || route.features.length === 0) return;

    this.totalDistanceMi = route.metadata.total_distance_mi || 1;
    let maxEle = 1000;
    for (const f of route.features) {
      for (const [, ele] of f.properties.elevation_profile) {
        if (ele > maxEle) maxEle = ele;
      }
    }
    const maxY = Math.ceil(maxEle / 1000) * 1000;

    const W = 480;
    const H = 54;
    const padTop = 7;
    const padBot = 5;
    const plotH = H - padTop - padBot;

    const toX = (mi: number) => ((mi / this.totalDistanceMi) * W).toFixed(1);
    const toY = (ele: number) =>
      (padTop + plotH - (ele / maxY) * plotH).toFixed(1);

    const bands: string[] = [];
    const lines: string[] = [];

    for (const f of route.features) {
      const p = f.properties;
      if (p.source === "rest") {
        const x = Number(toX(p.stats.cumulative_mi_start));
        const dateLabel = p.date_short || p.date;
        bands.push(
          `<a href="#${p.day_id}" data-day="${p.day_id}" class="spark-band spark-band--rest" aria-label="${dateLabel} · ${p.location} (Rest day)">` +
            `<rect class="spark-hit" x="${Math.max(0, x - 2)}" y="0" width="4" height="${H}" />` +
            `<line class="spark-rest-tick" x1="${x}" y1="${padTop}" x2="${x}" y2="${H - padBot}" />` +
            `<title>${dateLabel} · ${p.location} (Rest day)</title>` +
            `</a>`
        );
        continue;
      }
      const prof = p.elevation_profile;
      if (prof.length < 2) continue;

      const xStart = Number(toX(prof[0][0]));
      const xEnd = Number(toX(prof[prof.length - 1][0]));
      const bandW = Math.max(2, Number((xEnd - xStart).toFixed(1)));

      const linePts = prof.map(([mi, ele]) => `${toX(mi)},${toY(ele)}`);
      const areaD = `M${toX(prof[0][0])},${H - padBot} L${linePts.join(" L")} L${toX(prof[prof.length - 1][0])},${H - padBot} Z`;
      const strokeD = `M${linePts.join(" L")}`;
      const dateLabel = p.date_short || p.date;

      bands.push(
        `<a href="#${p.day_id}" data-day="${p.day_id}" class="spark-band spark-band--${p.source}" aria-label="${dateLabel} · ${p.location}">` +
          `<rect class="spark-hit" x="${xStart}" y="0" width="${bandW}" height="${H}" />` +
          `<path class="spark-area" d="${areaD}" />` +
          `<path class="spark-line" d="${strokeD}" />` +
          `<title>${dateLabel} · ${p.location}</title>` +
          `</a>`
      );
    }

    this.sparklineSlot.innerHTML = `<svg class="elevation-sparkline-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Terrain elevation profile from Maryland to California">
      <line x1="0" y1="${H - padBot}" x2="${W}" y2="${H - padBot}" stroke="var(--paper-border)" stroke-width="1" />
      ${bands.join("")}
      ${lines.join("")}
    </svg>`;
    this.sparklineSlot.hidden = false;

    if (this.activeDayId) {
      this.highlightSparkline(this.activeDayId);
    }
  }

  public setActiveDay(day: DayMeta): void {
    this.activeDayId = day.id;

    this.querySelectorAll<HTMLElement>(".timeline-link.is-active").forEach(
      (el) => el.classList.remove("is-active")
    );

    const activeLink = this.querySelector<HTMLElement>(
      `.timeline-link[data-day="${CSS.escape(day.id)}"]`
    );
    if (activeLink) {
      activeLink.classList.add("is-active");
      if (this.rail) {
        const railRect = this.rail.getBoundingClientRect();
        const linkRect = activeLink.getBoundingClientRect();
        const targetScroll =
          this.rail.scrollLeft +
          (linkRect.left - railRect.left) -
          railRect.width / 2 +
          linkRect.width / 2;
        this.rail.scrollTo({ left: Math.max(0, targetScroll), behavior: "smooth" });
      }
    }

    if (this.readout) {
      if (day.source === "rest") {
        this.readout.textContent = `${day.dateShort} · Rest day`;
      } else {
        const gain = day.elevationFt.toLocaleString();
        this.readout.textContent = `${day.dateShort} · ${day.distanceMi} mi · +${gain} ft`;
      }
    }

    this.highlightSparkline(day.id);
  }

  private highlightSparkline(dayId: string): void {
    if (!this.sparklineSlot) return;
    this.sparklineSlot
      .querySelectorAll<SVGElement>(".spark-band.is-active")
      .forEach((el) => el.classList.remove("is-active"));
    this.sparklineSlot
      .querySelectorAll<SVGElement>(`.spark-band[data-day="${CSS.escape(dayId)}"]`)
      .forEach((band) => band.classList.add("is-active"));
  }
}

if (!customElements.get("gart-timeline")) {
  customElements.define("gart-timeline", GartTimelineElement);
}
