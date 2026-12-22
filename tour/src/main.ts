import "./components/tour-map";
import "./components/tour-timeline";
import { initTourChronicle } from "./scroll-sync";

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initTourChronicle, { once: true });
} else {
  initTourChronicle();
}
