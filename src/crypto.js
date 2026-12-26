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
const EMPTY_SALT = new Uint8Array(0);

const VERSION = 3;
const MIN_VERSION = 2;
const IV_LENGTH = 12;
const KEY_ID_LENGTH = 4;
const WRAPPED_LENGTH = 48;
const ENVELOPE_LENGTH = KEY_ID_LENGTH + IV_LENGTH + WRAPPED_LENGTH;
const HEADER_LENGTH = 2;

const BACKUP_PREFIX = "EQE2EKEY1:";
const BACKUP_SALT_LENGTH = 16;
const PBKDF2_ITERATIONS = 250000;

const derivedPairs = new Map();

/** The key id and wrapping key shared by one of our private keys and a public key. */
async function pairKeys(entry, publicKeyBase64) {
    const cacheKey = entry.id + "|" + publicKeyBase64;
    if (derivedPairs.has(cacheKey)) return derivedPairs.get(cacheKey);

    const derived = (async () => {
        const theirKey = await crypto.subtle.importKey("raw", fromBase64(publicKeyBase64), CURVE, false, []);
        const bits = await crypto.subtle.deriveBits({ name: "ECDH", public: theirKey }, entry.privateKey, 256);
        const base = await crypto.subtle.importKey("raw", bits, "HKDF", false, ["deriveKey", "deriveBits"]);

        const keyId = await crypto.subtle.deriveBits(
            { name: "HKDF", hash: "SHA-256", salt: EMPTY_SALT, info: KEY_ID_INFO }, base, KEY_ID_LENGTH * 8);

        const wrappingKey = await crypto.subtle.deriveKey(
            { name: "HKDF", hash: "SHA-256", salt: EMPTY_SALT, info: WRAP_INFO },
            base, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);

        const tagKey = await crypto.subtle.deriveKey(
            { name: "HKDF", hash: "SHA-256", salt: EMPTY_SALT, info: TAG_INFO },
            base, { name: "HMAC", hash: "SHA-256", length: 256 }, false, ["sign"]);

        return { keyId: new Uint8Array(keyId), wrappingKey, tagKey };
    })();

    derivedPairs.set(cacheKey, derived);
    return derived;
}

/**
 * Walks every private key we hold against every public key the sender might have used,
 * looking for the envelope that was wrapped for us.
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
                if (version < 3) return { text, header: null };

                // Version 3 puts a line of JSON with the sender's details in front of the text.
                const split = text.indexOf("\n");
                try {
                    return { text: text.slice(split + 1), header: JSON.parse(text.slice(0, split)) };
                } catch {
                    throw new Problem("This message was made by a different version of E2EEChat.");
                }
            }
        }
    }

    if (damaged) throw new Problem("Your key fits this message but it would not open. The link is probably damaged.");
    throw new Problem("This message was not encrypted for the key you gave, so it cannot be read here.");
}

export { };
