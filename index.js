(function () {
  // iOS Emojis: swaps Discord's unicode emoji image URLs for Apple emoji PNGs.
  const { findByProps, findByName } = vendetta.metro;
  const { after } = vendetta.patcher;
  const log = (...a) => vendetta.logger?.log?.("[iOS Emojis]", ...a);

  // emoji-datasource-apple ships one PNG per emoji, named by unicode codepoints.
  const CDN = "https://cdn.jsdelivr.net/npm/emoji-datasource-apple@15.1.2/img/apple/64/";

  const toCodepoints = (str) =>
    Array.from(str, (c) => c.codePointAt(0).toString(16)).join("-");

  // Build the Apple emoji URL from the emoji string when we have it,
  // otherwise from the codepoints in the original Twemoji URL.
  function appleUrl(arg, original) {
    let name;
    if (typeof arg === "string" && arg.length && !/^https?:/.test(arg)) {
      name = toCodepoints(arg);
    } else if (typeof original === "string") {
      const m = original.match(/\/([0-9a-f]+(?:-[0-9a-f]+)*)\.(?:svg|png|webp)/i);
      if (m) name = m[1].toLowerCase();
    }
    return name ? `${CDN}${name}.png` : null;
  }

  const unpatches = [];

  // Diagnostics are kept here and shown on the plugin's settings page,
  // since toasts vanish too fast to read on a phone.
  const diag = [];
  function notify(title, text) {
    diag.push(`${title}: ${text}`);
  }

  function Settings() {
    const { React, ReactNative } = vendetta.metro.common;
    const { ScrollView, Text } = ReactNative;
    const [, force] = React.useState(0);
    React.useEffect(() => {
      const t = setInterval(() => force((n) => n + 1), 1000);
      return () => clearInterval(t);
    }, []);
    const lines = diag.length ? diag : ["Nothing recorded yet. Open a chat that has an emoji in a message, then come back here."];
    return React.createElement(
      ScrollView,
      { style: { flex: 1, padding: 16 } },
      ...lines.map((l, i) =>
        React.createElement(Text, { key: i, selectable: true, style: { color: "#ffffff", fontSize: 14, marginBottom: 12 } }, l)
      )
    );
  }

  // A string made only of emoji characters (no ":name:" text).
  const isEmojiText = (s) =>
    typeof s === "string" && s.length > 0 && s.length < 40 &&
    /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(s) && !/[:\s]/.test(s);

  let loggedSample = false;

  // Chat messages on Android are drawn natively from a JSON tree built in JS.
  // Walk that tree and point every unicode emoji node at the Apple image.
  function fixContent(node, depth = 0) {
    if (!node || typeof node !== "object" || depth > 30) return;
    if (Array.isArray(node)) {
      for (const n of node) fixContent(n, depth + 1);
      return;
    }
    const isCustom = node.id && /^\d+$/.test(String(node.id));
    const unicode = [node.surrogate, node.surrogates, node.alt, node.name, node.content]
      .find(isEmojiText);
    if (!isCustom && unicode && /emoji/i.test(String(node.type ?? ""))) {
      if (!loggedSample) {
        loggedSample = true;
        try {
          const j = JSON.stringify(node);
          log("sample emoji node", j);
          notify("Saw emoji", j.slice(0, 600));
        } catch {}
      }
      const url = appleUrl(unicode);
      // The native renderer draws "emoji" nodes from Discord's built-in set and
      // ignores any URL, but it renders "customEmoji" nodes from their src.
      // So turn the unicode emoji into an image-backed custom emoji node.
      node.type = "customEmoji";
      node.id = "0";
      node.alt = typeof node.content === "string" ? node.content : unicode;
      node.src = url;
      node.frozenSrc = url;
      node.animated = false;
      return;
    }
    for (const key in node) {
      const v = node[key];
      if (v && typeof v === "object") fixContent(v, depth + 1);
    }
  }

  function patchMessages() {
    const RowManager = findByName("RowManager");
    if (!RowManager?.prototype?.generate) return false;
    unpatches.push(
      after("generate", RowManager.prototype, (_args, row) => {
        try {
          if (row?.message?.content) fixContent(row.message.content);
        } catch (e) {
          log("row patch error", String(e));
        }
        return row;
      })
    );
    return true;
  }

  function patch(mod, fnName) {
    if (!mod || typeof mod[fnName] !== "function") return false;
    unpatches.push(
      after(fnName, mod, (args, ret) => {
        try {
          // Only unicode emoji (a string argument); leave custom emoji alone.
          if (args[0] && typeof args[0] === "object") return ret;
          return appleUrl(args[0], ret) ?? ret;
        } catch {
          return ret;
        }
      })
    );
    return true;
  }

  return {
    default: {
      onLoad() {
        // Discord's module layout shifts between versions, so try several known shapes.
        const candidates = [
          [findByProps("getURL", "isEmojiDisabled"), "getURL"],
          [findByProps("getURL", "getEmojiColors"), "getURL"],
          [findByProps("getEmojiURL"), "getEmojiURL"],
          [findByProps("getURL"), "getURL"],
        ];
        const seen = new Set();
        let patched = 0;
        for (const [mod, fn] of candidates) {
          if (!mod || seen.has(mod)) continue;
          seen.add(mod);
          if (patch(mod, fn)) patched++;
        }
        let rows = false;
        try { rows = patchMessages(); } catch (e) { log("row patch failed", String(e)); }
        const msg = `iOS Emojis: ${patched} emoji hook(s), messages ${rows ? "hooked" : "NOT hooked"}`;
        log(msg);
        notify("Loaded", msg);
      },
      settings: Settings,
      onUnload() {
        unpatches.splice(0).forEach((u) => u());
      },
    },
  };
})();
