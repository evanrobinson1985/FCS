'use strict';
// How much one storage area (photos or maps) takes up, broken down for
// Website Management > Home Server Storage: by folder, by kind of file, the
// biggest files, and leftovers (unfinished uploads and other hidden working
// files, which normal listings skip). Used by the home file server and by
// the website when it keeps the files itself (lib/file-store.js).
const fs = require('fs');
const path = require('path');

async function areaUsage(root, { largest = 10, maxDepth = 8 } = {}) {
  const out = { files: 0, bytes: 0, folders: {}, types: {}, hidden: { files: 0, bytes: 0 }, largest: [] };
  const add = (bucket, key, bytes) => {
    const b = bucket[key] || (bucket[key] = { files: 0, bytes: 0 });
    b.files++; b.bytes += bytes;
  };
  async function walk(dir, rel, depth, hidden) {
    let entries;
    try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const d of entries) {
      const p = path.join(dir, d.name);
      const r = rel ? `${rel}/${d.name}` : d.name;
      const isHidden = hidden || d.name.startsWith('.');
      if (d.isDirectory()) {
        if (depth < maxDepth) await walk(p, r, depth + 1, isHidden);
        continue;
      }
      if (!d.isFile()) continue;
      let bytes = 0;
      try { bytes = (await fs.promises.stat(p)).size; } catch { continue; }
      if (isHidden) { out.hidden.files++; out.hidden.bytes += bytes; continue; }
      out.files++; out.bytes += bytes;
      add(out.folders, rel ? rel.split('/')[0] : '(top level)', bytes);
      const ext = path.extname(d.name).slice(1).toLowerCase();
      add(out.types, ext && ext.length <= 8 ? ext : '(none)', bytes);
      if (largest > 0) {
        out.largest.push({ name: r, bytes });
        if (out.largest.length > largest * 4) { out.largest.sort((a, b) => b.bytes - a.bytes); out.largest.length = largest; }
      }
    }
  }
  await walk(root, '', 0, false);
  out.largest.sort((a, b) => b.bytes - a.bytes);
  out.largest.length = Math.min(out.largest.length, largest);
  return out;
}

module.exports = { areaUsage };
