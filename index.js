// iOS Emojis — Revenge / Vendetta-style plugin (no build step needed).
// Swaps the URL Discord uses for unicode emoji images with Apple emoji PNGs.
(function () {
  const { findByProps } = vendetta.metro;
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
        log(`patched ${patched} emoji URL function(s)`);
      },
      onUnload() {
        unpatches.splice(0).forEach((u) => u());
      },
    },
  };
})();
