import "./components/tour-map";
import "./components/tour-timeline";
import { initTourChronicle } from "./scroll-sync";
import { initTourLightbox } from "./lightbox";

function boot() {
  initTourChronicle();
  initTourLightbox();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", boot, { once: true });
} else {
  boot();
}
