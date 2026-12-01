// Applies the chosen theme before the page draws (no dark flash in light mode). "system" follows Windows / macOS.
// The choice is kept here (instant at start) and in Desktop's settings (window frame and background colour).
(function () {
  const root = document.documentElement;
  const media = window.matchMedia("(prefers-color-scheme: light)");
  const choice = () => { try { return localStorage.getItem("agoragentic.theme") || "light"; } catch { return "light"; } };
  const apply = () => { const c = choice(); root.dataset.theme = c === "system" ? (media.matches ? "light" : "dark") : c; };
  apply();
  media.addEventListener("change", apply);
  window.agoragenticTheme = {
    get: choice,
    set(c) { try { localStorage.setItem("agoragentic.theme", c); } catch {} apply(); },
  };
})();
