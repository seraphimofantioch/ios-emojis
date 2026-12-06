(function () {
  // iOS Emojis: show Apple emojis in Discord (Revenge / Vendetta-style plugin).
  const { findByProps, findByName } = vendetta.metro;
  const { after } = vendetta.patcher;
  const log = (...a) => vendetta.logger?.log?.("[iOS Emojis]", ...a);

  const storage = vendetta.plugin?.storage ?? {};
  // mode: "image" (default) turns emojis into image nodes; "font" uses the
  // phone's emoji font (e.g. zFont) for message text.
  const mode = () => (storage.mode === "font" ? "font" : "image");
  // source: where images come from. "test" uses Discord's own bundled emoji
  // images, only to check whether Discord honours our image links at all.
  const SOURCES = {
    jsdelivr: "https://cdn.jsdelivr.net/npm/emoji-datasource-apple@15.1.2/img/apple/64/",
    github: "https://raw.githubusercontent.com/iamcal/emoji-data/master/img-apple-64/",
  };
  const source = () => (["github", "test"].includes(storage.source) ? storage.source : "jsdelivr");

  const toCodepoints = (str) =>
    Array.from(str, (c) => c.codePointAt(0).toString(16)).join("-");
  const urlFor = (code) => `${SOURCES[source() === "github" ? "github" : "jsdelivr"]}${code}.png`;

  function appleUrl(arg, original) {
    let name;
    if (typeof arg === "string" && arg.length && !/^https?:/.test(arg)) {
      name = toCodepoints(arg);
    } else if (typeof original === "string") {
      const m = original.match(/\/([0-9a-f]+(?:-[0-9a-f]+)*)\.(?:svg|png|webp)/i);
      if (m) name = m[1].toLowerCase();
    }
    return name ? urlFor(name) : null;
  }

  // Diagnostics, shown on the plugin's settings page.
  const diag = [];
  const note = (title, text) => { diag.push(`${title}: ${text}`); log(title, text); };
  const seenSample = new Set();
  function sample(kind, obj) {
    if (seenSample.has(kind)) return;
    seenSample.add(kind);
    try { note(kind, (typeof obj === "string" ? obj : JSON.stringify(obj)).slice(0, 1200)); } catch {}
  }

  const unpatches = [];

  // Real-looking 19-digit snowflake derived from the codepoints, marked with a
  // fixed prefix so we can recognise our own nodes.
  const FAKE_PREFIX = "99";
  function fakeId(code) {
    let n = 0;
    for (const ch of code) n = (n * 31 + ch.charCodeAt(0)) % 1e15;
    return FAKE_PREFIX + String(n).padStart(17, "0");
  }
  const isFake = (id) => String(id).startsWith(FAKE_PREFIX) && String(id).length === 19;
  let realEmoji = null, realReaction = null;

  const isEmojiText = (s) =>
    typeof s === "string" && s.length > 0 && s.length < 40 &&
    /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(s) && !/[:\s]/.test(s);
  const isNode = (n) => n && typeof n === "object" && typeof n.type === "string";

  function mergeText(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const a = arr[i - 1], b = arr[i];
      if (isNode(a) && isNode(b) && a.type === "text" && b.type === "text" &&
          Object.keys(a).length === 2 && Object.keys(b).length === 2 &&
          typeof a.content === "string" && typeof b.content === "string") {
        a.content += b.content;
        arr.splice(i, 1);
      }
    }
  }

  // Convert unicode emoji nodes anywhere in a message (body, reply preview...).
  function fixContent(node, depth = 0, seen = new Set()) {
    if (!node || typeof node !== "object" || depth > 14 || seen.has(node)) return false;
    seen.add(node);
    let jumbo = false;
    if (Array.isArray(node)) {
      for (const n of node) if (fixContent(n, depth + 1, seen)) jumbo = true;
      if (node.some(isNode)) mergeText(node);
      return jumbo;
    }
    const isCustom = node.id && /^\d+$/.test(String(node.id)) && !isFake(node.id);
    const unicode = [node.surrogate, node.surrogates, node.alt, node.name, node.content]
      .find(isEmojiText);
    if (isCustom && /emoji/i.test(String(node.type ?? ""))) {
      sample("Real custom emoji", node);
      if (!realEmoji && node.src) realEmoji = { id: String(node.id), src: node.src, frozenSrc: node.frozenSrc ?? node.src };
    }
    if (!isCustom && unicode && node.type === "emoji") {
      sample("Saw emoji", node);
      jumbo = !!node.jumboable;
      if (mode() === "image") {
        const code = toCodepoints(unicode);
        const alt = (typeof node.content === "string" ? node.content : unicode).replace(/:/g, "");
        const jumboable = !!node.jumboable;
        for (const k of Object.keys(node)) delete node[k];
        // Same shape as a real custom emoji node.
        node.type = "customEmoji";
        if (source() === "test") {
          if (!realEmoji) { node.type = "text"; node.content = unicode; return jumbo; }
          node.id = realEmoji.id;
          node.alt = alt;
          node.src = realEmoji.src;
          node.frozenSrc = realEmoji.frozenSrc;
        } else {
          node.id = fakeId(code);
          node.alt = alt;
          node.src = urlFor(code);
          node.frozenSrc = node.src;
        }
        if (jumboable) node.jumboable = true;
        sample("Image node", node);
      } else {
        for (const k of Object.keys(node)) delete node[k];
        node.type = "text";
        node.content = unicode;
      }
      return jumbo;
    }
    for (const key in node) {
      const v = node[key];
      if (v && typeof v === "object" && fixContent(v, depth + 1, seen)) jumbo = true;
    }
    return jumbo;
  }

  // Font mode only: emoji-only message shown as a large heading.
  function makeJumbo(content) {
    if (mode() !== "font" || !Array.isArray(content) || !content.length) return;
    const ok = content.every((n) =>
      isNode(n) && n.type === "text" && typeof n.content === "string" &&
      /^[\p{Extended_Pictographic}\p{Emoji_Component}‍️\s]+$/u.test(n.content));
    if (!ok) return;
    const text = content.map((n) => n.content).join("");
    content.splice(0, content.length, {
      type: "heading", level: 1, content: [{ type: "text", content: text }],
    });
  }

  // Reactions: unicode ones (id null) are drawn from Discord's bundled images
  // whatever src says, so present them like custom emojis with our image.
  function fixReactions(reactions) {
    if (!Array.isArray(reactions)) return;
    for (const r of reactions) {
      const e = r?.emoji;
      if (e?.id && !isFake(e.id)) {
        sample("Real custom reaction", e);
        if (!realReaction && e.src) realReaction = { id: String(e.id), src: e.src };
      }
      if (mode() !== "image") continue;
      if (!e || e.id || typeof e.src !== "string") continue;
      const m = e.src.match(/emoji-([0-9a-f]+(?:-[0-9a-f]+)*)\.png/i);
      const code = m ? m[1].toLowerCase() : (isEmojiText(e.name) ? toCodepoints(e.name) : null);
      if (!code) continue;
      if (source() === "test") {
        if (!realReaction) continue;
        e.id = realReaction.id;
        e.src = realReaction.src;
      } else {
        e.id = fakeId(code);
        e.src = urlFor(code);
      }
      sample("Reaction after", e);
    }
  }

  function patchMessages() {
    const RowManager = findByName("RowManager");
    if (!RowManager?.prototype?.generate) return false;
    unpatches.push(
      after("generate", RowManager.prototype, (_args, row) => {
        try {
          const msg = row?.message;
          if (!msg) return row;
          fixReactions(msg.reactions);
          const jumbo = fixContent(msg.content);
          for (const k of Object.keys(msg)) {
            if (k !== "content" && k !== "reactions" && msg[k] && typeof msg[k] === "object") fixContent(msg[k]);
          }
          if (jumbo) makeJumbo(msg.content);
        } catch (e) {
          note("Row patch error", String(e));
        }
        return row;
      })
    );
    return true;
  }

  // Emoji URL helpers used by pickers/popups.
  function patchUrl(mod, fnName) {
    if (!mod || typeof mod[fnName] !== "function") return false;
    unpatches.push(
      after(fnName, mod, (args, ret) => {
        try {
          if (mode() !== "image" || source() === "test") return ret;
          if (args[0] && typeof args[0] === "object") return ret;
          return appleUrl(args[0], ret) ?? ret;
        } catch {
          return ret;
        }
      })
    );
    return true;
  }

  function Settings() {
    const { React, ReactNative } = vendetta.metro.common;
    const { ScrollView, Text, Pressable } = ReactNative;
    const [, force] = React.useState(0);
    React.useEffect(() => {
      const t = setInterval(() => force((n) => n + 1), 1000);
      return () => clearInterval(t);
    }, []);
    const h = React.createElement;
    const btn = (key, val, current, label) =>
      h(
        Pressable,
        {
          key: key + val,
          onPress: () => { storage[key] = val; force((n) => n + 1); },
          style: { padding: 14, marginBottom: 10, borderRadius: 8,
            backgroundColor: current === val ? "#5865f2" : "#3a3c43" },
        },
        h(Text, { style: { color: "#fff", fontSize: 15 } }, (current === val ? "✓ " : "") + label)
      );
    const title = (t) => h(Text, { style: { color: "#fff", fontSize: 16, marginTop: 8, marginBottom: 10 } }, t);
    return h(
      ScrollView,
      { style: { flex: 1, padding: 16 } },
      title("Mode (restart Discord after changing):"),
      btn("mode", "image", mode(), "Image: Apple emoji images"),
      btn("mode", "font", mode(), "Font: phone's emoji font (fallback)"),
      title("Image source:"),
      btn("source", "jsdelivr", source(), "jsDelivr"),
      btn("source", "github", source(), "GitHub"),
      btn("source", "test", source(), "Test: show a real server emoji instead (not Apple)"),
      ...diag.map((l, i) =>
        h(Text, { key: i, selectable: true, style: { color: "#fff", fontSize: 14, marginTop: 12 } }, l))
    );
  }

  return {
    default: {
      onLoad() {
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
          if (patchUrl(mod, fn)) patched++;
        }
        let rows = false;
        try { rows = patchMessages(); } catch (e) { note("Row patch failed", String(e)); }
        note("Loaded", `mode ${mode()}, source ${source()}, ${patched} emoji hook(s), messages ${rows ? "hooked" : "NOT hooked"}`);
      },
      settings: Settings,
      onUnload() {
        unpatches.splice(0).forEach((u) => u());
      },
    },
  };
})();
