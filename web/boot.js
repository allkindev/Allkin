/* Runs before the first paint, from <head>: theme, language of the document
   and size of the interface. A file of its own, and not a script written in
   the page: the content security policy (see securityHeaders, http.ts) only
   lets the scripts served by Allkin run, none written inline. */
(function () {
  try {
    // The right half of a split screen: this page in a frame of another
    // Allkin page, showing one window and nothing around it (app.js, "Pane mode").
    if (window.self !== window.top && /[?&]pane=/.test(location.search) && window.parent.allkinSplitHost) {
      document.documentElement.dataset.pane = "1";
    }
  } catch (e) {}
  try {
    var theme = localStorage.getItem("allkin.theme");
    if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
    // Language of the document, for screen readers, from the first second.
    // web/i18n.js applies the same rule, and the server's language wins as
    // soon as it has answered (I18n.follow).
    var language = localStorage.getItem("allkin.language");
    if (language === "") language = "fr";
    if (language) document.documentElement.lang = language;
  } catch (e) {}
  try {
    // The size of the interface (Settings › This device), as a percentage of
    // the root. Set here, before the first paint, for the same reason as the
    // theme: the page would otherwise show at 100 % then grow a notch under
    // the user's eyes at every opening.
    // The check of its form is no distrust of the user but of a damaged
    // localStorage: a dubious value written as an inline style would break
    // the whole layout, silently.
    var scale = localStorage.getItem("allkin.uiScale");
    var percent = 0;
    if (scale && /^[0-9]{2,3}$/.test(scale)) {
      percent = parseInt(scale, 10);
    } else if (!scale) {
      // Mode automatique : on annule le zoom par site du navigateur, mesuré au
      // rapport entre le viewport de mise en page et l'écran. Copie compacte de
      // detectBrowserZoom()/autoAppScale() dans app.js — la mesure doit avoir
      // lieu ici, avant le premier rendu, et app.js n'est pas encore chargé.
      // Toute correction est à reporter dans les deux, la version d'app.js
      // faisant foi (elle porte les commentaires et rejoue le calcul à la
      // rotation de l'écran).
      var longest = Math.max(screen.width, screen.height);
      if (longest && longest <= 950 && window.innerWidth) {
        var points = window.innerHeight >= window.innerWidth ? Math.min(screen.width, screen.height) : longest;
        var zoom = points / window.innerWidth;
        if (zoom > 0.6 && zoom < 1.8 && Math.abs(zoom - 1) >= 0.02) {
          percent = Math.min(160, Math.max(70, Math.round(100 / zoom)));
        }
      }
    }
    if (percent && percent !== 100) document.documentElement.style.fontSize = percent + "%";
  } catch (e) {}
})();
