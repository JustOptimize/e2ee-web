/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

const TWEMOJI = "https://cdn.jsdelivr.net/gh/jdecked/twemoji@15.1.0/assets/svg/";
const EMOJI_REGEX = /(?:\p{RI}\p{RI}|\p{Extended_Pictographic}(?:\p{EMod}|️|⃣)*(?:‍(?:\p{RI}\p{RI}|\p{Extended_Pictographic})(?:\p{EMod}|️|⃣)*)*|[0-9#*]️⃣)/gu;
const IMAGE_REGEX = /\.(?:png|jpe?g|gif|webp|avif|bmp)(?:[?#]|$)/i;
const VIDEO_REGEX = /\.(?:mp4|webm|mov)(?:[?#]|$)/i;

/** Twemoji drops the variation selector unless the sequence is joined, which is how its files are named. */
function twemojiName(emoji) {
    const source = emoji.includes("‍") ? emoji : emoji.replace(/️/g, "");
    return [...source].map(char => char.codePointAt(0).toString(16)).join("-");
}

function emojiNode(emoji, jumbo) {
    const image = el("img", "emoji" + (jumbo ? " jumbo" : ""));
    image.src = TWEMOJI + twemojiName(emoji) + ".svg";
    image.alt = emoji;
    image.draggable = false;
    // Anything twemoji has no art for falls back to the reader's own emoji font.
    image.addEventListener("error", () => image.replaceWith(document.createTextNode(emoji)), { once: true });
    return image;
}

/** A run of plain text, with unicode emoji lifted out into images. */
function textNodes(text, ctx) {
    const nodes = [];
    let last = 0;
    EMOJI_REGEX.lastIndex = 0;

    for (let match; (match = EMOJI_REGEX.exec(text));) {
        if (match.index > last) nodes.push(document.createTextNode(text.slice(last, match.index)));
        nodes.push(emojiNode(match[0], ctx.jumbo));
        last = match.index + match[0].length;
    }

    if (last < text.length) nodes.push(document.createTextNode(text.slice(last)));
    return nodes;
}

function safeUrl(url) {
    return /^https?:\/\//i.test(url) ? url : null;
}

function linkNode(url, label, ctx) {
    const href = safeUrl(url);
    if (!href) return document.createTextNode(label);

    const anchor = el("a", null);
    anchor.href = href;
    anchor.target = "_blank";
    anchor.rel = "noreferrer noopener";
    anchor.append(...textNodes(label, ctx));

    if (URL.canParse(href) && (IMAGE_REGEX.test(href) || VIDEO_REGEX.test(href))) ctx.media.add(href);
    return anchor;
}

function mentionNode(label, known) {
    const node = el("span", "mention" + (known ? " interactive" : ""), label);
    return node;
}

const RELATIVE = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
const RELATIVE_UNITS = [["year", 31536000], ["month", 2592000], ["day", 86400], ["hour", 3600], ["minute", 60], ["second", 1]];

function relativeTime(date) {
    const diff = (date.getTime() - Date.now()) / 1000;
    for (const [unit, seconds] of RELATIVE_UNITS) {
        if (Math.abs(diff) >= seconds || unit === "second") return RELATIVE.format(Math.round(diff / seconds), unit);
    }
}

function discordTimestamp(seconds, style) {
    const date = new Date(seconds * 1000);
    if (Number.isNaN(date.getTime())) return "Invalid Date";

    switch (style) {
        case "t": return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
        case "T": return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" });
        case "d": return date.toLocaleDateString([], { day: "2-digit", month: "2-digit", year: "numeric" });
        case "D": return date.toLocaleDateString([], { dateStyle: "long" });
        case "F": return date.toLocaleString([], { dateStyle: "full", timeStyle: "short" });
        case "R": return relativeTime(date);
        default: return date.toLocaleString([], { dateStyle: "long", timeStyle: "short" });
    }
}

function wrap(tag, className, content, ctx) {
    const node = el(tag, className);
    node.append(parseInline(content, ctx));
    return node;
}

function codeNode(text) {
    return el("code", "inline", text);
}

function codeBlock(language, text) {
    const pre = el("pre");
    const code = el("code", language ? "lang-" + language : null, text);
    pre.append(code);
    return pre;
}

const INLINE_RULES = [
    { re: /\\([\\*_~`|>#[\]()\-+.!])/g, make: (m, ctx) => textNodes(m[1], ctx) },
    { re: /``([^`]+?)``/g, make: m => codeNode(m[1]) },
    { re: /`([^`\n]+?)`/g, make: m => codeNode(m[1]) },
    { re: /\|\|([\s\S]+?)\|\|/g, make: (m, ctx) => spoilerNode(m[1], ctx) },
    { re: /\*\*\*([\s\S]+?)\*\*\*/g, make: (m, ctx) => wrap("strong", null, "*" + m[1] + "*", ctx) },
    { re: /\*\*([\s\S]+?)\*\*/g, make: (m, ctx) => wrap("strong", null, m[1], ctx) },
    { re: /\*(?!\s)([\s\S]+?)(?<!\s)\*/g, make: (m, ctx) => wrap("em", null, m[1], ctx) },
    { re: /__([\s\S]+?)__/g, make: (m, ctx) => wrap("u", null, m[1], ctx) },
    { re: /(?<![\w\\])_(?!\s)([\s\S]+?)(?<!\s)_(?!\w)/g, make: (m, ctx) => wrap("em", null, m[1], ctx) },
    { re: /~~([\s\S]+?)~~/g, make: (m, ctx) => wrap("s", null, m[1], ctx) },
    { re: /\[([^\][\n]+?)\]\(\s*<?([^\s<>()]+)>?\s*\)/g, make: (m, ctx) => linkNode(m[2], m[1], ctx) },
    { re: /<(https?:\/\/[^\s<>]+)>/g, make: (m, ctx) => linkNode(m[1], m[1], ctx) },
    { re: /https?:\/\/[^\s<>()[\]]*[^\s<>()[\].,!?;:'"]/g, make: (m, ctx) => linkNode(m[0], m[0], ctx) },
    { re: /<@!?(\d{15,25})>/g, make: (m, ctx) => mentionNode("@" + (ctx.mentions["u" + m[1]] || "unknown-user"), !!ctx.mentions["u" + m[1]]) },
    { re: /<@&(\d{15,25})>/g, make: (m, ctx) => mentionNode("@" + (ctx.mentions["r" + m[1]] || "unknown-role"), !!ctx.mentions["r" + m[1]]) },
    { re: /<#(\d{15,25})>/g, make: (m, ctx) => mentionNode("#" + (ctx.mentions["c" + m[1]] || "unknown-channel"), !!ctx.mentions["c" + m[1]]) },
    { re: /@(everyone|here)(?![\w-])/g, make: m => mentionNode("@" + m[1], true) },
    { re: /<(a)?:(\w{2,32}):(\d{15,25})>/g, make: (m, ctx) => customEmoji(m[3], m[2], !!m[1], ctx.jumbo) },
    { re: /<t:(-?\d{1,17})(?::([tTdDfFR]))?>/g, make: m => timestampNode(m[1], m[2]) }
];

function spoilerNode(content, ctx) {
    const node = el("span", "spoiler");
    const inner = el("span");
    inner.append(parseInline(content, ctx));
    node.append(inner);
    node.addEventListener("click", () => node.classList.add("revealed"), { once: true });
    return node;
}

function customEmoji(id, name, animated, jumbo) {
    const image = el("img", "emoji" + (jumbo ? " jumbo" : ""));
    image.src = "https://cdn.discordapp.com/emojis/" + id + (animated ? ".gif" : ".webp") + "?size=96&quality=lossless";
    image.alt = ":" + name + ":";
    image.title = ":" + name + ":";
    image.draggable = false;
    // A deleted emoji should read as its name rather than leave a broken image behind.
    image.addEventListener("error", () => image.replaceWith(document.createTextNode(":" + name + ":")), { once: true });
    return image;
}

function timestampNode(seconds, style) {
    const node = el("span", "ts", discordTimestamp(Number(seconds), style));
    node.title = discordTimestamp(Number(seconds), "F");
    return node;
}

/** Scans for the rule that matches earliest, so nesting follows whichever markup opened first. */
function parseInline(text, ctx) {
    const frag = document.createDocumentFragment();
    let pos = 0;

    while (pos < text.length) {
        let best = null;

        for (const rule of INLINE_RULES) {
            rule.re.lastIndex = pos;
            const match = rule.re.exec(text);
            if (match && (!best || match.index < best.match.index)) best = { rule, match };
            if (best && best.match.index === pos) break;
        }

        if (!best) break;

        if (best.match.index > pos) frag.append(...textNodes(text.slice(pos, best.match.index), ctx));

        const made = best.rule.make(best.match, ctx);
        frag.append(...(Array.isArray(made) ? made : [made]));
        pos = best.match.index + best.match[0].length;
    }

    if (pos < text.length) frag.append(...textNodes(text.slice(pos), ctx));
    return frag;
}

function buildList(items, index, indent, ctx) {
    const ordered = items[index].number != null;
    const list = el(ordered ? "ol" : "ul");
    if (ordered && items[index].number !== "1") list.start = Number(items[index].number);

    while (index < items.length && items[index].indent >= indent) {
        const item = items[index];

        if (item.indent > indent) {
            const [child, next] = buildList(items, index, item.indent, ctx);
            (list.lastElementChild || list).append(child);
            index = next;
            continue;
        }

        if ((item.number != null) !== ordered) break;

        const entry = el("li");
        entry.append(parseInline(item.text, ctx));
        list.append(entry);
        index++;
    }

    return [list, index];
}

const LIST_LINE = /^(\s*)(?:([*\-+])|(\d{1,9})[.)]) +(.*)$/;

function parseBlocks(text, parent, ctx) {
    const lines = text.split("\n");
    let buffer = [];

    const flush = () => {
        const paragraph = buffer.join("\n").replace(/^\n+/, "").replace(/\n+$/, "");
        buffer = [];
        if (paragraph) parent.append(parseInline(paragraph, ctx));
    };

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        let match;

        if ((match = /^>>> ?([\s\S]*)$/.exec(line))) {
            flush();
            const quote = el("blockquote");
            parseBlocks([match[1], ...lines.slice(i + 1)].join("\n"), quote, ctx);
            parent.append(quote);
            return;
        }

        if ((match = /^> ?(.*)$/.exec(line))) {
            flush();
            const quoted = [match[1]];
            while (i + 1 < lines.length && /^> ?/.test(lines[i + 1])) quoted.push(lines[++i].replace(/^> ?/, ""));

            const quote = el("blockquote");
            parseBlocks(quoted.join("\n"), quote, ctx);
            parent.append(quote);
            continue;
        }

        if ((match = /^(#{1,3}) +(.+)$/.exec(line))) {
            flush();
            parent.append(wrap("h" + match[1].length, null, match[2], ctx));
            continue;
        }

        if ((match = /^-# +(.+)$/.exec(line))) {
            flush();
            parent.append(wrap("div", "subtext", match[1], ctx));
            continue;
        }

        if (LIST_LINE.test(line)) {
            flush();
            const items = [];
            while (i < lines.length && (match = LIST_LINE.exec(lines[i]))) {
                items.push({ indent: match[1].length, number: match[3] || null, text: match[4] });
                i++;
            }
            i--;

            // A run can hold several lists, since switching between bullets and numbers starts a new one.
            for (let index = 0; index < items.length;) {
                const [list, next] = buildList(items, index, items[index].indent, ctx);
                parent.append(list);
                index = next > index ? next : index + 1;
            }
            continue;
        }

        buffer.push(line);
    }

    flush();
}

function splitFences(text) {
    const segments = [];
    const fence = /```(?:([a-zA-Z0-9+#._-]*)\n)?([\s\S]*?)```/g;
    let last = 0;

    for (let match; (match = fence.exec(text));) {
        if (match.index > last) segments.push({ text: text.slice(last, match.index) });
        segments.push({ code: true, language: match[1] || "", text: match[2].replace(/\n$/, "") });
        last = fence.lastIndex;
    }

    if (last < text.length) segments.push({ text: text.slice(last) });
    return segments;
}

/** Discord blows emoji up when a message is nothing but emoji. */
function isJumbo(text) {
    const withoutEmoji = text
        .replace(/<a?:\w{2,32}:\d{15,25}>/g, "")
        .replace(EMOJI_REGEX, "")
        .trim();

    if (withoutEmoji) return false;
    const custom = (text.match(/<a?:\w{2,32}:\d{15,25}>/g) || []).length;
    EMOJI_REGEX.lastIndex = 0;
    const unicode = (text.match(EMOJI_REGEX) || []).length;
    return custom + unicode > 0 && custom + unicode <= 27;
}

function renderMarkup(text, mentions) {
    const ctx = { mentions: mentions || {}, media: new Set(), jumbo: isJumbo(text) };
    const root = el("div", "markup");

    for (const segment of splitFences(text)) {
        if (segment.code) root.append(codeBlock(segment.language, segment.text));
        else parseBlocks(segment.text, root, ctx);
    }

    for (const url of ctx.media) {
        const frame = el("div", "media");
        const isVideo = VIDEO_REGEX.test(url);
        const load = el("button", "btn ghost", "Load " + (isVideo ? "video" : "image") + " from " + new URL(url).host);
        load.title = "The site hosting it will see your IP address";
        load.addEventListener("click", () => load.replaceWith(mediaNode(url, isVideo, frame)));
        frame.append(load);
        root.append(frame);
    }

    return root;
}

function mediaNode(url, isVideo, frame) {
    if (isVideo) {
        const video = el("video");
        video.src = url;
        video.controls = true;
        return video;
    }

    const image = el("img");
    image.src = url;
    image.alt = "";
    image.addEventListener("error", () => frame.remove(), { once: true });
    return image;
}

export { };
