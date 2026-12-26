import "./components/gart-map";
import "./components/gart-timeline";
import { initGartChronicle } from "./scroll-sync";
import { initGartLightbox } from "./lightbox";
import { initGartNotebooks } from "./notebook";
import { initGartGalleries } from "./gallery";
import { initGartKeyboard } from "./keyboard";

function boot() {
  const palette = new URLSearchParams(window.location.search).get("palette");
  if (palette) {
    document.documentElement.dataset.palette = palette;
  }
  initGartNotebooks();
  initGartGalleries();
  initGartKeyboard();
  initGartChronicle();
  initGartLightbox();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", boot, { once: true });
} else {
  boot();
}
