/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Inlines every #include in index.html and writes the single viewer.html we deploy. One file keeps
// the CSP on 'unsafe-inline' rather than 'self', so the page stays something you can drop on any
// static host and audit in one read.

import { readFile, writeFile } from "fs/promises";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, "viewer.html");

/** `/* #include style.css *\/` in a <style>, `// #include src/page.js` in a <script>. */
const INCLUDE = /^([ \t]*)(?:\/\*|\/\/) #include (\S+?)(?: \*\/)?$/gm;

/**
 * The sources say `export { }` so TypeScript treats them as modules. Without it their top level
 * lands in the global scope, where `const VERSION` collides with Equicord's own build constant and
 * breaks unrelated files. It comes back out here, since the page concatenates them into one script.
 */
const MODULE_MARKER = /^export \{ ?\};?$/gm;
const LICENCE_HEADER = /^\/\*\n(?: \*.*\n)* \*\/\n+/;

const shell = await readFile(join(here, "index.html"), "utf-8");

const files = [...shell.matchAll(INCLUDE)].map(match => match[2]);
const sources = new Map(await Promise.all(
    files.map(async file => [file, await readFile(join(here, file), "utf-8")])
));

const page = shell.replace(INCLUDE, (_, indent, file) => sources.get(file)
    .replace(LICENCE_HEADER, "")
    .replace(MODULE_MARKER, "")
    .trimEnd()
    .split("\n")
    .map(line => line ? indent + line : line)
    .join("\n"));

await writeFile(out, page);
console.log(`viewer.html: ${page.split("\n").length} lines from ${files.length} sources`);
