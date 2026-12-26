/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
}

function svg(path, size) {
    const wrap = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    wrap.setAttribute("viewBox", "0 0 24 24");
    wrap.setAttribute("fill", "none");
    wrap.setAttribute("width", size || 16);
    wrap.setAttribute("height", size || 16);
    const node = document.createElementNS("http://www.w3.org/2000/svg", "path");
    node.setAttribute("d", path);
    node.setAttribute("stroke", "currentColor");
    node.setAttribute("stroke-width", "2");
    node.setAttribute("stroke-linecap", "round");
    wrap.append(node);
    return wrap;
}

function fromBase64(text) {
    const normalised = text.replace(/-/g, "+").replace(/_/g, "/");
    const binary = atob(normalised + "=".repeat((4 - normalised.length % 4) % 4));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
}

function toBase64(bytes) {
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
}

/** Public keys get pasted with stray spaces or without their padding, so bring them to one form before comparing. */
function normaliseKey(text) {
    return toBase64(fromBase64(text.trim().replace(/=+$/, "")));
}

function concat(...parts) {
    const joined = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
    let offset = 0;
    for (const part of parts) {
        joined.set(part, offset);
        offset += part.length;
    }
    return joined;
}

/** Thrown for anything we want to show the reader verbatim. */
class Problem extends Error { }

/** None of the public keys we hold belong to the sender, or the message was never for us. The two look the same from here. */
class UnknownSender extends Problem { }

export { };
