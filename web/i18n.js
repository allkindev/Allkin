/**
 * Translation layer of the web interface.
 *
 * Allkin speaks one language everywhere — interface, agent replies, prompts
 * shown to the user — and that language is a server-side setting (see
 * src/language.ts). This file is the interface half of it.
 *
 * TWO WAYS TO TRANSLATE A TEXT
 *   · in the markup   <span data-i18n="settings.lock.title"></span>
 *                     also data-i18n-title, data-i18n-placeholder,
 *                     data-i18n-aria-label, data-i18n-alt, data-i18n-data-empty,
 *                     and data-i18n-html for an entry that carries markup
 *                     (<code>, <strong>);
 *   · in the code     t("agent.reach.noTalkRight", { name: agent.name })
 *                     tn("tabs.count", tabs.length) for a text that depends
 *                     on a number: entries "tabs.count.one", "tabs.count.other"
 *
 * Dictionaries live in web/locales/<language>.js and register themselves with
 * I18n.register(). English is the default and the fallback: a key missing from
 * a dictionary falls back on English, then on the key itself — a visible key
 * is a bug to fix, never a crash.
 *
 * WHICH LANGUAGE
 * Before any session exists (login, first steps) the page only knows what this
 * browser remembers, else what the browser itself speaks. As soon as the
 * server has answered, its language wins: I18n.follow() stores it and reloads
 * the page once if it differs. One exception: a language picked on an entry
 * screen (I18n.choose) waits for the first session, then is sent to the server.
 * Texts are set in many places, at many moments; reloading is the only way to be sure none is left behind in the old language.
 *
 * NOT TRANSLATED YET
 * Everything written before this layer existed is still hard-coded in French.
 * It moves here section by section; nothing new may be hard-coded.
 */
(function () {
  "use strict";

  var STORAGE_KEY = "allkin.language";
  /** A language picked on an entry screen, before any session exists: it
   *  waits here until the server can be told (see I18n.pendingChoice). */
  var CHOICE_KEY = "allkin.languageChoice";
  var LANGUAGES = ["en", "fr", "es", "de"];
  var DEFAULT_LANGUAGE = "en";
  /** Native names: a language is always listed in its own words. */
  var NATIVE_NAMES = { en: "English", fr: "Français", es: "Español", de: "Deutsch" };
  /** Locale for dates, numbers and speech when the browser's own does not
   *  match the language in force. */
  var LOCALES = { en: "en-US", fr: "fr-FR", es: "es-ES", de: "de-DE" };
  var ATTRIBUTES = [
    ["data-i18n-title", "title"],
    ["data-i18n-placeholder", "placeholder"],
    ["data-i18n-aria-label", "aria-label"],
    ["data-i18n-alt", "alt"],
    // A text the stylesheet shows through content: attr(data-empty).
    ["data-i18n-data-empty", "data-empty"],
  ];

  var dictionaries = {};

  function isLanguage(value) {
    return LANGUAGES.indexOf(value) !== -1;
  }

  function readStored() {
    try {
      var stored = localStorage.getItem(STORAGE_KEY);
      if (isLanguage(stored)) return stored;
      // Before the translation layer, French was the default and was stored as
      // an empty string: a browser that carries it chose French, or kept it.
      if (stored === "") return "fr";
    } catch (e) {}
    return null;
  }

  function browserLanguage() {
    var wanted = navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language];
    for (var i = 0; i < wanted.length; i++) {
      var code = String(wanted[i] || "").slice(0, 2).toLowerCase();
      if (isLanguage(code)) return code;
    }
    return null;
  }

  function readChoice() {
    try {
      var choice = localStorage.getItem(CHOICE_KEY);
      return isLanguage(choice) ? choice : null;
    } catch (e) {
      return null;
    }
  }

  var language = readChoice() || readStored() || browserLanguage() || DEFAULT_LANGUAGE;
  document.documentElement.lang = language;

  function lookup(key) {
    var own = dictionaries[language];
    if (own && Object.prototype.hasOwnProperty.call(own, key)) return own[key];
    var fallback = dictionaries[DEFAULT_LANGUAGE];
    if (fallback && Object.prototype.hasOwnProperty.call(fallback, key)) return fallback[key];
    return null;
  }

  /** The text of `key`, with its {variables} filled in. */
  function t(key, vars) {
    var text = lookup(key);
    if (text === null) {
      console.warn("[i18n] missing key: " + key);
      return key;
    }
    if (!vars) return text;
    return text.replace(/\{(\w+)\}/g, function (whole, name) {
      return vars[name] === undefined || vars[name] === null ? "" : String(vars[name]);
    });
  }

  /**
   * The text of `key` in the plural form `count` calls for: reads
   * "<key>.one" or "<key>.other" (the forms English, French, Spanish and
   * German need), and hands {count} to the text.
   */
  function tn(key, count, vars) {
    var form = "other";
    try {
      form = new Intl.PluralRules(language).select(count);
    } catch (e) {}
    var full = key + "." + form;
    if (lookup(full) === null) full = key + ".other";
    return t(full, Object.assign({ count: count }, vars || {}));
  }

  /** Translates every marked element under `root` (the root included). */
  function apply(root) {
    var scope = root || document;
    var each = function (selector, fn) {
      if (scope.matches && scope.matches(selector)) fn(scope);
      var found = scope.querySelectorAll(selector);
      for (var i = 0; i < found.length; i++) fn(found[i]);
    };
    each("[data-i18n]", function (node) {
      node.textContent = t(node.getAttribute("data-i18n"));
    });
    // Markup comes from the dictionaries shipped with Allkin, never from a
    // user or an agent: this is the only reason innerHTML is acceptable here.
    each("[data-i18n-html]", function (node) {
      node.innerHTML = t(node.getAttribute("data-i18n-html"));
    });
    ATTRIBUTES.forEach(function (pair) {
      each("[" + pair[0] + "]", function (node) {
        node.setAttribute(pair[1], t(node.getAttribute(pair[0])));
      });
    });
    // A <template> keeps its content apart from the document: translated in
    // place, once, so that every later clone is born in the right language.
    each("template", function (node) {
      if (node.content) apply(node.content);
    });
  }

  /**
   * Remembers `next` for this browser. Returns true when it was stored and
   * differs from the language the page was drawn in — the caller then reloads.
   */
  function store(next) {
    if (!isLanguage(next) || next === language) return false;
    try {
      localStorage.setItem(STORAGE_KEY, next);
      // A browser that refuses storage would reload forever: only a value we
      // can read back justifies a reload.
      return localStorage.getItem(STORAGE_KEY) === next;
    } catch (e) {
      return false;
    }
  }

  window.I18n = {
    languages: LANGUAGES.slice(),
    nativeNames: NATIVE_NAMES,
    get language() {
      return language;
    },
    /** The locale to format dates and numbers with: the browser's, when it
     *  speaks the language in force (en-GB stays en-GB), else a default. */
    get locale() {
      var own = String(navigator.language || "");
      return own.slice(0, 2).toLowerCase() === language ? own : LOCALES[language];
    },
    register: function (code, entries) {
      dictionaries[code] = Object.assign(dictionaries[code] || {}, entries);
    },
    t: t,
    tn: tn,
    /** Whether a key has a text (in the language in force or in English):
     *  for what may come from a newer server than the page — a type of the
     *  journal, say — and must not be shown as its key. */
    has: function (key) {
      return lookup(key) !== null;
    },
    apply: apply,
    /**
     * Aligns the page on the server's language; reloads once if it differs.
     * A language the user has just picked on an entry screen wins over a
     * server that merely follows its system: `chosenOnServer` tells the two
     * apart.
     */
    follow: function (next, chosenOnServer) {
      if (readChoice() && !chosenOnServer) return;
      if (store(next)) location.reload();
    },
    /** The user picks a language on an entry screen: remembered, then shown. */
    choose: function (next) {
      if (!isLanguage(next) || next === language) return;
      try {
        localStorage.setItem(CHOICE_KEY, next);
      } catch (e) {
        return;
      }
      if (store(next)) location.reload();
    },
    /** The choice still to be sent to the server, or null. */
    pendingChoice: readChoice,
    /** The server has the choice: nothing is pending any more. */
    settle: function () {
      try {
        localStorage.removeItem(CHOICE_KEY);
      } catch (e) {}
    },
  };
  window.t = t;

  // The server answers in the language the page is drawn in: every call to
  // Allkin's own API says which one (see src/i18n.ts). Done here, once, so
  // that no caller — app.js, a plugin view — has to think about it.
  var nativeFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    if (typeof input !== "string" || input.indexOf("/api/") !== 0) return nativeFetch(input, init);
    var headers = new Headers((init && init.headers) || {});
    if (!headers.has("X-Allkin-Language")) headers.set("X-Allkin-Language", language);
    return nativeFetch(input, Object.assign({}, init, { headers: headers }));
  };
  window.tn = tn;
})();
