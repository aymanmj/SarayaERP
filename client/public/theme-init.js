(function () {
  try {
    var raw = window.localStorage.getItem("saraya_clinical_theme");
    var theme =
      raw === "clinical-dark" ||
      raw === "clinical-light" ||
      raw === "clinical-emerald"
        ? raw
        : "clinical-light";
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme =
      theme === "clinical-dark" ? "dark" : "light";
  } catch (e) {
    document.documentElement.dataset.theme = "clinical-light";
    document.documentElement.style.colorScheme = "light";
  }
})();
