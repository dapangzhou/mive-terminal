try {
  var saved = localStorage.getItem("vr-theme") || localStorage.getItem("news-theme");
  var pref = saved === "dark" || saved === "light" ? saved : "system";
  var sysDark = typeof window.matchMedia === "function" && window.matchMedia("(prefers-color-scheme: dark)").matches;
  var dark = pref === "dark" || (pref === "system" && sysDark);
  var root = document.documentElement;
  root.classList.toggle("dark", dark);
  root.classList.toggle("light", !dark);
  root.dataset.theme = dark ? "dark" : "light";
  root.dataset.themePref = pref;
  var cs = document.querySelector('meta[name="color-scheme"]');
  if (cs) cs.setAttribute("content", pref === "system" ? "light dark" : pref);
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", dark ? "#0e0f11" : "#f7f6f3");
} catch (e) {
  document.documentElement.classList.add("light");
  document.documentElement.classList.remove("dark");
  document.documentElement.dataset.theme = "light";
  document.documentElement.dataset.themePref = "system";
}
