(function () {
  // iOS Emojis: show Apple emojis in Discord (Revenge / Vendetta-style plugin).
  const { findByProps, findByName } = vendetta.metro;
  const { after } = vendetta.patcher;
  const log = (...a) => vendetta.logger?.log?.("[iOS Emojis]", ...a);

  const storage = vendetta.plugin?.storage ?? {};
  // "font": message emojis become plain text, drawn by the phone's emoji font
  //         (Apple emojis if installed with zFont). Default.
  // "image": message emojis become image-backed nodes loading Apple PNGs.
  const mode = () => (storage.mode === "image" ? "image" : "font");

  // emoji-datasource-apple ships one PNG per emoji, named by unicode codepoints.
  const CDN = "https://cdn.jsdelivr.net/npm/emoji-datasource-apple@15.1.2/img/apple/64/";
  const toCodepoints = (str) =>
    Array.from(str, (c) => c.codePointAt(0).toString(16)).join("-");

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

  // Diagnostics, shown on the plugin's settings page.
  const diag = [];
  const note = (title, text) => { diag.push(`${title}: ${text}`); log(title, text); };

  const unpatches = [];

  const isEmojiText = (s) =>
    typeof s === "string" && s.length > 0 && s.length < 40 &&
    /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(s) && !/[:\s]/.test(s);

  const seenSample = new Set();
  function sample(kind, obj) {
    if (seenSample.has(kind)) return;
    seenSample.add(kind);
    try { note(kind, (typeof obj === "string" ? obj : JSON.stringify(obj)).slice(0, 1200)); } catch {}
  }

  const isNode = (n) => n && typeof n === "object" && typeof n.type === "string";

  // Merge neighbouring text nodes so a converted emoji stays on the same line
  // as the text around it instead of wrapping onto its own line.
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
  // Returns true if any converted emoji was marked jumboable (sent alone).
  function fixContent(node, depth = 0, seen = new Set()) {
    if (!node || typeof node !== "object" || depth > 14 || seen.has(node)) return false;
    seen.add(node);
    let jumbo = false;
    if (Array.isArray(node)) {
      for (const n of node) if (fixContent(n, depth + 1, seen)) jumbo = true;
      if (node.some(isNode)) mergeText(node);
      return jumbo;
    }
    const isCustom = node.id && /^\d+$/.test(String(node.id));
    const unicode = [node.surrogate, node.surrogates, node.alt, node.name, node.content]
      .find(isEmojiText);
    if (!isCustom && unicode && node.type === "emoji") {
      sample("Saw emoji", node);
      jumbo = !!node.jumboable;
      if (mode() === "image") {
        const url = appleUrl(unicode);
        node.type = "customEmoji";
        node.id = "0";
        node.alt = typeof node.content === "string" ? node.content : unicode;
        node.src = url;
        node.frozenSrc = url;
        node.animated = false;
      } else {
        for (const k of Object.keys(node)) delete node[k];
        node.type = "text";
        node.content = unicode;
      }
      return jumbo;
    }
    if (node.type === "heading") sample("Saw heading", node);
    for (const key in node) {
      const v = node[key];
      if (v && typeof v === "object" && fixContent(v, depth + 1, seen)) jumbo = true;
    }
    return jumbo;
  }

  // Emoji-only message: show it big by wrapping it in a level-1 heading.
  function makeJumbo(content) {
    if (mode() !== "font" || !Array.isArray(content)) return;
    const allEmojiText = content.every((n) =>
      isNode(n) && n.type === "text" && typeof n.content === "string" &&
      n.content.trim() !== "" ? /^[\p{Extended_Pictographic}\p{Emoji_Component}\u200d\ufe0f\s]+$/u.test(n.content) : true);
    if (!allEmojiText || !content.length) return;
    const text = content.map((n) => n.content ?? "").join("");
    content.splice(0, content.length, {
      type: "heading", level: 1, content: [{ type: "text", content: text }],
    });
  }

  // Reactions carry an image src like "asset:/emoji-1f62d.png" (bundled
  // Twemoji). Custom-emoji reactions use https URLs in the same field, so
  // point unicode ones at the Apple image instead.
  function fixReactions(reactions) {
    if (!Array.isArray(reactions)) return;
    for (const r of reactions) {
      const e = r?.emoji;
      if (!e || e.id || typeof e.src !== "string") continue;
      const m = e.src.match(/emoji-([0-9a-f]+(?:-[0-9a-f]+)*)\.png/i);
      const name = m ? m[1].toLowerCase() : (isEmojiText(e.name) ? toCodepoints(e.name) : null);
      if (name) e.src = `${CDN}${name}.png`;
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
          sample("Message keys", Object.keys(msg).join(", "));
          for (const k of Object.keys(msg)) {
            const v = msg[k];
            if (/reaction/i.test(k) && v && (Array.isArray(v) ? v.length : typeof v === "object")) {
              sample("Saw reactions", { key: k, value: Array.isArray(v) ? v.slice(0, 2) : v });
            }
          }
          fixReactions(msg.reactions);
          const jumbo = fixContent(msg.content);
          for (const k of Object.keys(msg)) {
            if (k !== "content" && msg[k] && typeof msg[k] === "object") fixContent(msg[k]);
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

  // Emoji URL helpers used by pickers/popups (image mode only).
  function patchUrl(mod, fnName) {
    if (!mod || typeof mod[fnName] !== "function") return false;
    unpatches.push(
      after(fnName, mod, (args, ret) => {
        try {
          if (mode() !== "image") return ret;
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
    const btn = (m, label) =>
      h(
        Pressable,
        {
          key: m,
          onPress: () => { storage.mode = m; force((n) => n + 1); },
          style: { padding: 14, marginBottom: 10, borderRadius: 8,
            backgroundColor: mode() === m ? "#5865f2" : "#3a3c43" },
        },
        h(Text, { style: { color: "#fff", fontSize: 15 } }, (mode() === m ? "✓ " : "") + label)
      );
    const lines = diag.length ? diag
      : ["Nothing recorded yet. Open a chat that has an emoji in a message, then come back here."];
    return h(
      ScrollView,
      { style: { flex: 1, padding: 16 } },
      h(Text, { style: { color: "#fff", fontSize: 16, marginBottom: 10 } },
        "Mode (reopen the chat after changing):"),
      btn("font", "Font: use the phone's emoji font (zFont)"),
      btn("image", "Image: load Apple emoji images"),
      ...lines.map((l, i) =>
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
        note("Loaded", `mode ${mode()}, ${patched} emoji hook(s), messages ${rows ? "hooked" : "NOT hooked"}`);
      },
      settings: Settings,
      onUnload() {
        unpatches.splice(0).forEach((u) => u());
      },
    },
  };
})();
