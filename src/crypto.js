/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

const CURVE = { name: "ECDH", namedCurve: "P-256" };
const encoder = new TextEncoder();
const WRAP_INFO = encoder.encode("EquicordE2EEChat-wrap-v2");
const KEY_ID_INFO = encoder.encode("EquicordE2EEChat-keyid-v2");
const TAG_INFO = encoder.encode("EquicordE2EEChat-tag-v3");
const PROOF_INFO = encoder.encode("EquicordE2EEChat-proof-v4");
const SINGLE_USE_INFO = encoder.encode("EquicordE2EEChat-wrap-v4");
const EMPTY_SALT = new Uint8Array(0);

const VERSION = 4;
const MIN_VERSION = 2;
const IV_LENGTH = 12;
const KEY_ID_LENGTH = 4;
const WRAPPED_LENGTH = 48;
const ENVELOPE_LENGTH = KEY_ID_LENGTH + IV_LENGTH + WRAPPED_LENGTH;
const HEADER_LENGTH = 2;
const PUBLIC_KEY_LENGTH = 65;
const PROOF_LENGTH = 16;
const SINGLE_USE_IV = new Uint8Array(IV_LENGTH);

const BACKUP_PREFIX = "EQE2EKEY1:";
const BACKUP_SALT_LENGTH = 16;
const PBKDF2_ITERATIONS = 250000;

const derivedPairs = new Map();

/** The same short form the plugin shows, for comparing keys out loud. */
async function fingerprint(publicKey) {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", fromBase64(publicKey)));
    return [...digest.subarray(0, 8)]
        .map(byte => byte.toString(16).padStart(2, "0").toUpperCase())
        .join("")
        .replace(/(.{4})(?!$)/g, "$1 ");
}

async function deriveBase(privateKey, publicKeyBytes) {
    const publicKey = await crypto.subtle.importKey("raw", publicKeyBytes, CURVE, false, []);
    const bits = await crypto.subtle.deriveBits({ name: "ECDH", public: publicKey }, privateKey, 256);
    return crypto.subtle.importKey("raw", bits, "HKDF", false, ["deriveKey", "deriveBits"]);
}

/** The key id and wrapping key shared by one of our private keys and a public key. */
async function pairKeys(entry, publicKeyBase64) {
    const cacheKey = entry.id + "|" + publicKeyBase64;
    if (derivedPairs.has(cacheKey)) return derivedPairs.get(cacheKey);

    const derived = (async () => {
        const base = await deriveBase(entry.privateKey, fromBase64(publicKeyBase64));

        const keyId = await crypto.subtle.deriveBits(
            { name: "HKDF", hash: "SHA-256", salt: EMPTY_SALT, info: KEY_ID_INFO }, base, KEY_ID_LENGTH * 8);

        const wrappingKey = await crypto.subtle.deriveKey(
            { name: "HKDF", hash: "SHA-256", salt: EMPTY_SALT, info: WRAP_INFO },
            base, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);

        const tagKey = await crypto.subtle.deriveKey(
            { name: "HKDF", hash: "SHA-256", salt: EMPTY_SALT, info: TAG_INFO },
            base, { name: "HMAC", hash: "SHA-256", length: 256 }, false, ["sign"]);

        const proofKey = await crypto.subtle.deriveKey(
            { name: "HKDF", hash: "SHA-256", salt: EMPTY_SALT, info: PROOF_INFO },
            base, { name: "HMAC", hash: "SHA-256", length: 256 }, false, ["sign"]);

        return { keyId: new Uint8Array(keyId), wrappingKey, tagKey, proofKey };
    })();

    derivedPairs.set(cacheKey, derived);
    return derived;
}

/** The body is a line of JSON with the sender's details, then the text. */
function splitBody(text) {
    const split = text.indexOf("\n");
    try {
        return { text: text.slice(split + 1), header: JSON.parse(text.slice(0, split)) };
    } catch {
        throw new Problem("This message was made by a different version of E2EEChat.");
    }
}

/** Version 4 opens with our private key alone. The sender's public key and a proof made for us are inside. */
async function openSealed(bytes, keys) {
    const count = bytes[1];
    const wrappedStart = HEADER_LENGTH + PUBLIC_KEY_LENGTH;
    const bodyStart = wrappedStart + count * WRAPPED_LENGTH;
    if (bytes.length <= bodyStart) throw new Problem("This link is cut off, so the message cannot be read.");

    const throwawayKey = bytes.subarray(HEADER_LENGTH, wrappedStart);

    for (const entry of keys) {
        const base = await deriveBase(entry.privateKey, throwawayKey)
            .catch(() => { throw new Problem("This link is damaged, so there is nothing to decrypt."); });
        const key = await crypto.subtle.deriveKey(
            { name: "HKDF", hash: "SHA-256", salt: concat(throwawayKey, fromBase64(entry.publicKey)), info: SINGLE_USE_INFO },
            base, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);

        for (let i = 0; i < count; i++) {
            const start = wrappedStart + i * WRAPPED_LENGTH;
            const rawContentKey = await crypto.subtle.decrypt(
                { name: "AES-GCM", iv: SINGLE_USE_IV }, key, bytes.subarray(start, start + WRAPPED_LENGTH)).catch(() => null);
            if (!rawContentKey) continue;

            const contentKey = await crypto.subtle.importKey("raw", rawContentKey, "AES-GCM", false, ["decrypt"]);
            const body = new Uint8Array(await crypto.subtle.decrypt(
                { name: "AES-GCM", iv: SINGLE_USE_IV, additionalData: bytes.subarray(0, bodyStart) }, contentKey, bytes.subarray(bodyStart)
            ).catch(() => { throw new Problem("The message body would not open. The link is probably damaged."); }));

            const signedBy = toBase64(body.subarray(0, PUBLIC_KEY_LENGTH));
            const text = body.subarray(PUBLIC_KEY_LENGTH + count * PROOF_LENGTH);
            const proof = body.subarray(PUBLIC_KEY_LENGTH + i * PROOF_LENGTH);
            const { proofKey } = await pairKeys(entry, signedBy);
            const expected = new Uint8Array(await crypto.subtle.sign("HMAC", proofKey, concat(throwawayKey, text))).subarray(0, PROOF_LENGTH);
            if (!expected.every((byte, index) => proof[index] === byte)) {
                throw new Problem("Whoever made this message is not who it says, so it is not shown.");
            }

            return { ...splitBody(new TextDecoder().decode(text)), signedBy };
        }
    }

    throw new Problem("This message was not encrypted for the key you gave, so it cannot be read here.");
}

/**
 * Versions 2 and 3 need the sender's public key, so this walks every private key we hold against
 * every public key the sender might have used, looking for the envelope that was wrapped for us.
 */
async function decryptPayload(payload, authorId, keys, publicKeys) {
    let bytes;
    try {
        bytes = fromBase64(payload);
    } catch {
        throw new Problem("This link is damaged, so there is nothing to decrypt.");
    }

    if (bytes.length <= HEADER_LENGTH) throw new Problem("This link is cut off, so the message cannot be read.");

    const version = bytes[0];
    if (version < MIN_VERSION || version > VERSION) throw new Problem("This message was made by a different version of E2EEChat.");

    if (version === 4) return openSealed(bytes, keys);

    // Version 2 bound the body to an id that rode along in the link. Later versions keep it inside the body.
    if (version === 2 && !authorId) {
        throw new Problem("This link is missing the sender it needs. Ask them to resend it from a current version of the plugin.");
    }

    const count = bytes[1];
    const bodyStart = HEADER_LENGTH + count * ENVELOPE_LENGTH + IV_LENGTH;
    if (bytes.length <= bodyStart) throw new Problem("This link is cut off, so the message cannot be read.");

    let damaged = false;

    for (const entry of keys) {
        for (const publicKey of publicKeys) {
            let pair;
            try {
                pair = await pairKeys(entry, publicKey);
            } catch {
                continue; // A malformed public key should not stop the search.
            }

            for (let i = 0; i < count; i++) {
                const start = HEADER_LENGTH + i * ENVELOPE_LENGTH;
                const iv = bytes.subarray(start + KEY_ID_LENGTH, start + KEY_ID_LENGTH + IV_LENGTH);

                const expected = version === 2
                    ? pair.keyId
                    : new Uint8Array(await crypto.subtle.sign("HMAC", pair.tagKey, iv)).subarray(0, KEY_ID_LENGTH);
                if (!expected.every((byte, index) => bytes[start + index] === byte)) continue;

                const wrapped = bytes.subarray(start + KEY_ID_LENGTH + IV_LENGTH, start + ENVELOPE_LENGTH);
                const rawContentKey = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, pair.wrappingKey, wrapped).catch(() => null);
                if (!rawContentKey) {
                    damaged = true;
                    continue;
                }

                const contentKey = await crypto.subtle.importKey("raw", rawContentKey, "AES-GCM", false, ["decrypt"]);

                const plaintext = await crypto.subtle.decrypt(
                    {
                        name: "AES-GCM",
                        iv: bytes.subarray(bodyStart - IV_LENGTH, bodyStart),
                        additionalData: encoder.encode(version === 2 ? authorId : "")
                    },
                    contentKey,
                    bytes.subarray(bodyStart)
                ).catch(() => { throw new Problem("The message body would not open. The link is probably damaged."); });

                const text = new TextDecoder().decode(plaintext);
                return { ...version < 3 ? { text, header: null } : splitBody(text), signedBy: publicKey };
            }
        }
    }

    if (damaged) throw new Problem("Your key fits this message but it would not open. The link is probably damaged.");
    throw new UnknownSender("This message was not encrypted for the key you gave, so it cannot be read here.");
}

export { };
