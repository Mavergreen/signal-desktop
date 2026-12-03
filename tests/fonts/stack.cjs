'use strict';

const assert = require('node:assert/strict');
const {patchStylesheet} = require('../../signal-desktop.assets/patch-signal-font.cjs');
const source = `@font-face{font-family:Inter;src:url("Inter.woff2")}
:root{--font-sans:Inter,"Signal Emoji Large",sans-serif}
body{font-family:var(--font-sans)}
:lang(ja){--font-sans:Inter,"Hiragino Kaku Gothic Pro",sans-serif}
:lang(fa){--font-sans:"Vazirmatn",Inter,sans-serif}
.ListTile{font-family:Inter,"Signal Emoji Small",sans-serif}
.Sticker{font-family:Hatsuishi,Inter,sans-serif}
.Code{font-family:monospace}`;
const result = patchStylesheet(source);
assert.equal((result.match(/".Helvetica Neue Desk UI"/g) ?? []).length, 3);
assert.match(result, /--font-sans:".Helvetica Neue Desk UI",Inter,"Signal Emoji Large",sans-serif/);
assert.match(result, /:lang\(ja\)\{--font-sans:".Helvetica Neue Desk UI",Inter,"Hiragino Kaku Gothic Pro",sans-serif/);
assert.match(result, /:lang\(fa\)\{--font-sans:"Vazirmatn",Inter,sans-serif/);
assert.match(result, /@font-face\{font-family:Inter;src:url\("Inter.woff2"\)\}/);
assert.match(result, /\.Sticker\{font-family:Hatsuishi,Inter,sans-serif\}/);
assert.equal(patchStylesheet(result), result);
assert.equal(patchStylesheet('body{font-family:monospace}'), 'body{font-family:monospace}');
console.log('PASS the host face comes before Inter and preserves vendor script, emoji and specialty stacks');
