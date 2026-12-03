'use strict';

const {patchArchive} = require('./patch-signal-replies.cjs');

function patchStylesheet(source) {
  // Only change stacks led by Inter. Keep script-specific and icon faces in
  // their original positions, and let Linux use the original list without /Mac.
  return source.replace(/([;{](?:--font-sans|font-family)\s*:\s*)(?=(?:Inter|"Inter"|'Inter')\s*,)/g,
    '$1".Helvetica Neue Desk UI",');
}

module.exports = {patchStylesheet};
if (require.main === module) {
  const archive = process.argv[2] ?? '/opt/Signal/resources/app.asar';
  for (const stylesheet of ['tailwind.css', 'manifest.css']) {
    if (!patchArchive(archive, patchStylesheet, ['stylesheets', stylesheet])) {
      console.log(`Signal system font: retained vendor stylesheet ${stylesheet}`);
    }
  }
}
