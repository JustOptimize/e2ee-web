/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/** Links carry the payload after the # so it never reaches the server. Older ones used the query string. */
const query = location.hash.startsWith("#?") ? location.hash.slice(1) : location.search;
const params = new URLSearchParams(query);
const scroller = document.getElementById("scroller");
const forgetButton = document.getElementById("forget");
const themeButton = document.getElementById("theme");

const message = {
    payload: (/[?&]m=([A-Za-z0-9_-]+)/.exec(query) || [])[1] || null,
    senderKey: params.get("k"),
    authorId: params.get("u"),
    name: params.get("n") || "Unknown User",
    avatar: params.get("a"),
    color: params.get("c"),
    sent: Number(params.get("t")) || null,
    mentions: parseMentions(params.get("x"))
};

function parseMentions(raw) {
    const mentions = {};
    if (!raw) return mentions;
    for (const entry of raw.split("|")) {
        const at = entry.indexOf("~");
        if (at > 0) mentions[entry.slice(0, at)] = entry.slice(at + 1);
    }
    return mentions;
}

/** Discord picks the default avatar from the id under the new username system. */
function defaultAvatarUrl() {
    let index = 0;
    try {
        if (message.authorId) index = Number(BigInt(message.authorId) >> 22n) % 6;
    } catch { /* a malformed id just gets the first default */ }
    return "https://cdn.discordapp.com/embed/avatars/" + index + ".png";
}

function avatarUrl() {
    if (message.avatar && /^a?_?[0-9a-f]{32}$/.test(message.avatar) && message.authorId) {
        const extension = message.avatar.startsWith("a_") ? "gif" : "png";
        return "https://cdn.discordapp.com/avatars/" + message.authorId + "/" + message.avatar + "." + extension + "?size=80";
    }
    return defaultAvatarUrl();
}

function headerTimestamp(date) {
    const time = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    const today = new Date();
    const yesterday = new Date(today.getTime() - 86400000);

    if (date.toDateString() === today.toDateString()) return "Today at " + time;
    if (date.toDateString() === yesterday.toDateString()) return "Yesterday at " + time;
    return date.toLocaleDateString([], { day: "2-digit", month: "2-digit", year: "numeric" });
}

let contentSlot;

function drawShell() {
    scroller.replaceChildren();
    const date = message.sent ? new Date(message.sent * 1000) : new Date();

    const divider = el("div", "divider");
    divider.append(el("span", null, date.toLocaleDateString([], { dateStyle: "long" })));
    scroller.append(divider);

    const wrapper = el("div", "message");

    const avatar = el("img", "avatar");
    avatar.src = avatarUrl();
    avatar.alt = "";
    avatar.addEventListener("error", () => { avatar.src = defaultAvatarUrl(); }, { once: true });
    wrapper.append(avatar);

    const head = el("h3", "msg-head");
    const username = el("span", "username", message.name);
    if (message.color && /^[0-9a-f]{6}$/i.test(message.color)) username.style.color = "#" + message.color;
    head.append(username);

    const stamp = el("span", "timestamp", headerTimestamp(date));
    stamp.title = date.toLocaleString([], { dateStyle: "full", timeStyle: "medium" });
    head.append(stamp);
    wrapper.append(head);

    contentSlot = el("div", "markup");
    wrapper.append(contentSlot);
    scroller.append(wrapper);
}

function showSkeleton() {
    const first = el("span", "skeleton");
    first.style.width = "38%";
    const second = el("span", "skeleton");
    second.style.width = "22%";
    contentSlot.replaceChildren(first, second);
}

function showLocked() {
    const locked = el("span", "locked");
    locked.append(svg("M7 10V7a5 5 0 0 1 10 0v3M5 10h14v10H5z", 16));
    locked.append(document.createTextNode("Encrypted message"));
    contentSlot.replaceChildren(locked);
}

/** Adds a sender's public key to what we hold, keeping any other keys saved for them. */
function withSender(stored, userId, publicKey) {
    return {
        ...stored,
        publicKeys: [...stored.publicKeys || [], publicKey],
        peers: { ...stored.peers, [userId]: [...stored.peers?.[userId] || [], publicKey] }
    };
}

/** A small shield next to the name, for when there is nothing to warn about. */
function markVerified(label) {
    const icon = svg("M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6zM9 11.5l2 2 4-4", 16);
    const badge = el("span", "verified");
    badge.title = label;
    badge.setAttribute("role", "img");
    badge.setAttribute("aria-label", label);
    badge.append(icon);
    scroller.querySelector(".username").after(badge);
}

/**
 * What we can say about who wrote it. The name comes from the message, so it only counts if the key is the one
 * saved for them. With keys remembered on this device, an unknown one can be saved from here.
 */
async function senderNote(result, ready, remembered) {
    const { header, signedBy } = result;
    if (!header) return [el("p", "note", "The name, avatar and time come from the link and are not verified.")];

    const key = normaliseKey(signedBy);
    if (ready.keys.some(entry => entry.publicKey === key)) {
        markVerified("Written with your own key");
        return [];
    }
    if (!ready.peers) return [el("p", "note", "Sender not verified. Paste your key backup again to check who this is from.")];

    const saved = (ready.peers[header.u] || []).map(normaliseKey);
    if (saved.includes(key)) {
        markVerified("Sender verified");
        return [];
    }

    const nodes = [
        el("p", "note", saved.length
            ? "Sender not verified. They used a different key than the one you saved, so they made a new one or someone is pretending to be them."
            : "Sender not verified. You have no key saved for this person."),
        el("p", "note", (saved.length ? "This message: " : "Fingerprint: ") + await fingerprint(key))
    ];
    if (saved.length) nodes.push(el("p", "note", "Saved: " + (await Promise.all(saved.map(fingerprint))).join(", ")));
    if (!remembered) return nodes;

    const save = el("button", "btn ghost save-key", "Save key");
    save.addEventListener("click", async () => {
        const updated = withSender(remembered, header.u, key);
        saveStored(updated);
        showContent(result, await prepare(updated), updated);
    });
    nodes.push(el("p", "note", "Only save it once you have checked the fingerprint with them in a call or another app."), save);
    return nodes;
}

async function showContent(result, ready, remembered) {
    const { text, header } = result;

    if (header) {
        Object.assign(message, {
            authorId: header.u,
            name: header.n || "Unknown User",
            avatar: header.a || null,
            color: header.c || null,
            sent: Number(header.t) || null,
            mentions: header.x || {}
        });
        drawShell();
    }

    const rendered = renderMarkup(text, message.mentions);
    rendered.classList.add("fade-in");
    contentSlot.replaceChildren(...rendered.childNodes);
    contentSlot.className = "markup fade-in";
    forgetButton.classList.toggle("hidden", !loadStored());
    contentSlot.append(...await senderNote(result, ready, remembered));
}

/** Opens the message with these keys, or asks for the sender's when an older message needs it. */
async function openMessage(stored, remember) {
    const ready = await prepare(stored);

    let result;
    try {
        result = await decryptPayload(message.payload, message.authorId, ready.keys, publicKeysFor(ready));
    } catch (err) {
        if (err instanceof UnknownSender && !message.senderKey) return showSenderCard(stored, remember);
        throw err;
    }

    if (remember) saveStored(stored);
    await showContent(result, ready, remember ? stored : null);
}

/** Older messages only open with the sender's public key, and they do not say whose that is. */
function showSenderCard(stored, remember) {
    const card = el("div", "card");
    card.append(el("h2", null, "Who sent this?"));

    const error = el("p", "error hidden");
    card.append(error);
    card.append(el("p", null, "This is an older message, and none of the keys you saved open it. Paste the public key of whoever sent it."));

    const label = el("label", null, "Their public key");
    const input = el("input", "field");
    input.type = "text";
    input.spellcheck = false;
    label.append(input);
    card.append(label);

    const row = el("div", "row");
    const open = el("button", "btn", "Open");
    const back = el("button", "btn ghost", "Use another key of mine");
    row.append(open, back);
    card.append(row);
    if (remember) card.append(el("p", "note", "It is remembered on this device, so you only do this once per person."));

    const submit = async () => {
        if (!input.value.trim()) return input.focus();

        try {
            const publicKey = normaliseKey(input.value);
            await crypto.subtle.importKey("raw", fromBase64(publicKey), CURVE, false, []);

            const { keys } = await prepare(stored);
            const result = await decryptPayload(message.payload, message.authorId, keys, [publicKey]);

            const updated = withSender(stored, result.header ? result.header.u : message.authorId, publicKey);
            if (remember) saveStored(updated);
            await showContent(result, await prepare(updated), remember ? updated : null);
        } catch (err) {
            error.textContent = err instanceof UnknownSender
                ? "That key does not open it. It is the wrong key, or the message was not encrypted for you."
                : err instanceof Problem ? err.message : "That is not a public key. Copy it again with Copy key in the plugin.";
            error.classList.remove("hidden");
        }
    };

    open.addEventListener("click", submit);
    back.addEventListener("click", () => showKeyCard(null));
    input.addEventListener("keydown", event => {
        if (event.key === "Enter") submit();
    });

    contentSlot.replaceChildren(card);
    input.focus();
}

/** The paste-your-key card, which doubles as the error surface. */
function showKeyCard(errorText) {
    const card = el("div", "card");
    card.append(el("h2", null, "Unlock this message"));

    const error = el("p", "error" + (errorText ? "" : " hidden"), errorText || "");
    card.append(error);
    card.append(el("p", null, "Paste the key backup from E2EEChat: open the plugin's settings in Discord and press Export my keys."));

    const label = el("label", null, "Key backup or private key");
    const secret = el("textarea", "field");
    secret.placeholder = "EQE2EKEY1:…";
    secret.spellcheck = false;
    secret.autocapitalize = "off";
    label.append(secret);
    card.append(label);

    const passLabel = el("label", "hidden", "Backup passphrase");
    const passphrase = el("input", "field");
    passphrase.type = "password";
    passphrase.placeholder = "The passphrase you gave the backup";
    passLabel.append(passphrase);
    card.append(passLabel);

    secret.addEventListener("input", () => {
        passLabel.classList.toggle("hidden", !isEncryptedBackup(secret.value));
    });

    const row = el("div", "row");
    const remember = el("label", "check");
    const checkbox = el("input");
    checkbox.type = "checkbox";
    checkbox.checked = false;
    remember.append(checkbox, document.createTextNode("Remember on this device"));

    const unlock = el("button", "btn", "Unlock");
    row.append(unlock, remember);
    card.append(row);

    card.append(el("p", "note", "Your key is read in your browser and this page does not send it anywhere. Avatars and emoji load from Discord and jsDelivr. Only ever paste your key into a copy of this page you trust."));

    const submit = async () => {
        if (!secret.value.trim()) return secret.focus();

        unlock.disabled = true;
        unlock.textContent = "Unlocking…";

        try {
            await openMessage(await readSecret(secret.value, passphrase.value), checkbox.checked);
        } catch (err) {
            unlock.disabled = false;
            unlock.textContent = "Unlock";
            error.textContent = err instanceof Problem ? err.message : "Something went wrong reading that key.";
            error.classList.remove("hidden");
            passLabel.classList.toggle("hidden", !isEncryptedBackup(secret.value));
        }
    };

    unlock.addEventListener("click", submit);
    secret.addEventListener("keydown", event => {
        if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) submit();
    });
    passphrase.addEventListener("keydown", event => {
        if (event.key === "Enter") submit();
    });

    contentSlot.replaceChildren(card);
    secret.focus();
}

/** Every public key the sender could have used, with the one in the link first. */
function publicKeysFor(ready) {
    const keys = [];
    if (message.senderKey) keys.push(message.senderKey);
    for (const key of ready.publicKeys) if (!keys.includes(key)) keys.push(key);
    return keys;
}

function showNotice(title, body) {
    const card = el("div", "card");
    card.append(el("h2", null, title));
    card.append(el("p", null, body));
    contentSlot.replaceChildren(card);
}

/** Nothing to decrypt, so offer to take a link instead. */
function showEmptyState() {
    const card = el("div", "card");
    card.append(el("h2", null, "Nothing to open"));
    card.append(el("p", null, "This page reads the encrypted messages E2EEChat sends. Paste one of those links below, or open a link someone sent you."));

    const input = el("input", "field");
    input.type = "text";
    input.placeholder = "https://…#?m=…";

    const row = el("div", "row");
    const grow = el("div", "grow");
    grow.append(input);
    const open = el("button", "btn", "Open");
    row.append(grow, open);
    card.append(row);

    const go = () => {
        const match = /[?&]m=/.exec(input.value);
        if (!match) return;
        location.hash = input.value.slice(input.value.indexOf("?")).replace(/[\s<>()].*$/s, "");
    };

    open.addEventListener("click", go);
    input.addEventListener("keydown", event => {
        if (event.key === "Enter") go();
    });

    contentSlot.replaceChildren(card);
}

forgetButton.addEventListener("click", () => {
    clearStored();
    derivedPairs.clear();
    forgetButton.classList.add("hidden");
    contentSlot.className = "markup";
    showKeyCard(null);
});

const SUN = "M12 4V2m0 20v-2m8-8h2M2 12h2m13.66-5.66 1.41-1.41M4.93 19.07l1.41-1.41m0-11.32L4.93 4.93m14.14 14.14-1.41-1.41M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0";
const MOON = "M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z";

function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    themeButton.replaceChildren(svg(theme === "light" ? MOON : SUN, 20));
    try {
        localStorage.setItem("equicord-e2ee-viewer.theme", theme);
    } catch { /* the default is fine */ }
}

themeButton.addEventListener("click", () => {
    applyTheme(document.documentElement.dataset.theme === "light" ? "dark" : "light");
});

let savedTheme = null;
try {
    savedTheme = localStorage.getItem("equicord-e2ee-viewer.theme");
} catch { /* the default is fine */ }

applyTheme(savedTheme || (matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark"));

window.addEventListener("hashchange", () => location.reload());

async function main() {
    drawShell();

    if (!message.payload) return showEmptyState();

    if (!window.isSecureContext || !crypto.subtle) {
        return showNotice(
            "This page needs a secure origin",
            "Browsers only hand out the decryption primitives over https, or from localhost. Open this page from the site you host it on rather than from a file on disk."
        );
    }

    const stored = loadStored();
    if (!stored) {
        showLocked();
        return showKeyCard(null);
    }

    forgetButton.classList.remove("hidden");
    showSkeleton();

    try {
        await openMessage(stored, true);
    } catch (err) {
        showKeyCard(err instanceof Problem ? err.message : "The key saved on this device could not open this message.");
    }
}

main();

export { };
