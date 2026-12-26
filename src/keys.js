/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

const STORAGE_KEY = "equicord-e2ee-viewer.v1";

function importPrivateKey(jwk) {
    return crypto.subtle.importKey("jwk", jwk, CURVE, true, ["deriveBits"]);
}

/** The raw public key that goes with a private JWK, so we can read our own messages back. */
async function publicKeyOfJwk(jwk) {
    const stripped = { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, ext: true };
    const key = await crypto.subtle.importKey("jwk", stripped, CURVE, true, []);
    return toBase64(new Uint8Array(await crypto.subtle.exportKey("raw", key)));
}

async function passphraseKey(passphrase, salt) {
    const base = await crypto.subtle.importKey("raw", encoder.encode(passphrase), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey(
        { name: "PBKDF2", salt, iterations: PBKDF2_ITERATIONS, hash: "SHA-256" },
        base, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
}

function isEncryptedBackup(text) {
    const trimmed = text.trim();
    if (!trimmed.startsWith(BACKUP_PREFIX)) return false;
    try {
        return fromBase64(trimmed.slice(BACKUP_PREFIX.length))[0] === 1;
    } catch {
        return false;
    }
}

/** Turns whatever was pasted into the private JWKs and known public keys it contains. */
async function readSecret(text, passphrase) {
    const trimmed = text.trim();

    if (trimmed.startsWith(BACKUP_PREFIX)) return readBackup(trimmed, passphrase);

    let parsed;
    try {
        parsed = JSON.parse(trimmed);
    } catch {
        throw new Problem("That is neither a key backup nor a private key. Export your keys from the plugin and paste the whole EQE2EKEY1 line.");
    }

    const list = Array.isArray(parsed) ? parsed : [parsed];
    const jwks = list.map(item => item && item.privateKey ? item.privateKey : item);

    if (!jwks.every(jwk => jwk && jwk.kty === "EC" && jwk.d)) {
        throw new Problem("That JSON does not hold a private key. It needs the full key, including its \"d\" value.");
    }

    return { jwks, publicKeys: [] };
}

async function readBackup(trimmed, passphrase) {
    let bytes;
    try {
        bytes = fromBase64(trimmed.slice(BACKUP_PREFIX.length));
    } catch {
        throw new Problem("That backup is damaged. Copy it again from the plugin.");
    }

    let json;
    if (bytes[0] === 1) {
        if (!passphrase) throw new Problem("This backup is encrypted. Enter the passphrase you gave it.");

        const salt = bytes.subarray(1, 1 + BACKUP_SALT_LENGTH);
        const iv = bytes.subarray(1 + BACKUP_SALT_LENGTH, 1 + BACKUP_SALT_LENGTH + IV_LENGTH);
        const key = await passphraseKey(passphrase, salt);

        json = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, bytes.subarray(1 + BACKUP_SALT_LENGTH + IV_LENGTH))
            .catch(() => { throw new Problem("Wrong passphrase, or the backup is damaged."); });
    } else {
        json = bytes.subarray(1);
    }

    let backup;
    try {
        backup = JSON.parse(new TextDecoder().decode(json));
    } catch {
        throw new Problem("That backup could not be read.");
    }

    const jwks = [];
    if (backup.identity && backup.identity.privateKey) jwks.push(backup.identity.privateKey);
    for (const stored of Object.values(backup.chatIdentities || {})) {
        if (stored && stored.privateKey) jwks.push(stored.privateKey);
    }

    if (!jwks.length) throw new Problem("That backup has no private key in it.");

    // Peer keys let us find the sender even when the link carries no public key.
    // Keeping whose key is whose lets us check the name on a message, too.
    const publicKeys = [];
    const peers = {};
    for (const saved of [backup.peers || {}, ...Object.values(backup.chatPeers || {})]) {
        for (const [userId, key] of Object.entries(saved)) {
            publicKeys.push(key);
            (peers[userId] ||= []).push(key);
        }
    }

    return { jwks, publicKeys, peers };
}

/** Usable CryptoKeys plus every public key worth trying, from the JWKs we hold. */
async function prepare(stored) {
    derivedPairs.clear();

    const keys = [];
    const publicKeys = [...(stored.publicKeys || [])];

    for (let i = 0; i < stored.jwks.length; i++) {
        const jwk = stored.jwks[i];
        try {
            const publicKey = await publicKeyOfJwk(jwk);
            keys.push({ id: "k" + i, privateKey: await importPrivateKey(jwk), publicKey });
            publicKeys.push(publicKey);
        } catch {
            // Skip anything that is not a usable key rather than failing the whole set.
        }
    }

    if (!keys.length) throw new Problem("None of those keys could be loaded.");
    return { keys, publicKeys, peers: stored.peers };
}

function loadStored() {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        return parsed && Array.isArray(parsed.jwks) && parsed.jwks.length ? parsed : null;
    } catch {
        return null;
    }
}

function saveStored(stored) {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(stored));
    } catch {
        // Private windows and blocked storage just mean the key is asked for again next time.
    }
}

function clearStored() {
    try {
        localStorage.removeItem(STORAGE_KEY);
    } catch { /* nothing to undo */ }
}

export { };
