// Paints the saved theme, softer dark, palette and Reduce motion before the bundle loads so a dark window
// never flashes white and Warm never flashes Cool.
// Mirrors src/lib/theme.ts and src/lib/appearance.ts; an external file because the CSP forbids inline scripts.
try {
  var pref = JSON.parse(localStorage.getItem("zwiim.desktop.theme") || '"system"');
  var dark = pref === "dark" || (pref !== "light" && matchMedia("(prefers-color-scheme: dark)").matches);
  if (dark) document.documentElement.classList.add("dark");
} catch (_) {}
try {
  if (JSON.parse(localStorage.getItem("zwiim.desktop.soft_dark") || "false") === true) {
    document.documentElement.classList.add("soft-dark");
  }
} catch (_) {}
try {
  var palette = JSON.parse(localStorage.getItem("zwiim.desktop.palette") || '"warm"');
  document.documentElement.setAttribute("data-palette", palette === "cool" ? "cool" : "warm");
  if (JSON.parse(localStorage.getItem("zwiim.desktop.reduce_motion") || "false") === true) {
    document.documentElement.classList.add("reduce-motion");
  }
} catch (_) {
  document.documentElement.setAttribute("data-palette", "warm");
}
