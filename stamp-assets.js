/* Cache-busting for the site's own CSS and JS.
 *
 *   node stamp-assets.js
 *
 * Rewrites every <script src="x.js"> and <link href="x.css"> in the pages to
 * x.js?v=<hash of the file>. When a file changes, its address changes, so no
 * browser or CDN (Hostinger's caches script.js aggressively) can keep serving
 * the old copy. Unchanged files keep their address and stay cached.
 *
 * Run it after editing any .js or .css file, before uploading or deploying.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = __dirname;
const ASSETS = ['script.js', 'blog-render.js', 'admin.js', 'styles.css', 'admin.css'];

const hashes = {};
for (const asset of ASSETS) {
  const file = path.join(ROOT, asset);
  if (fs.existsSync(file)) {
    hashes[asset] = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 10);
  }
}

const pages = fs.readdirSync(ROOT).filter(name => name.endsWith('.html'));
for (const page of pages) {
  const file = path.join(ROOT, page);
  const before = fs.readFileSync(file, 'utf8');
  let after = before;
  for (const [asset, hash] of Object.entries(hashes)) {
    const name = asset.replace(/\./g, '\\.');
    after = after.replace(
      new RegExp('((?:src|href)=")(/?)' + name + '(?:\\?v=[\\w-]+)?(")', 'g'),
      (m, open, slash, close) => open + slash + asset + '?v=' + hash + close
    );
  }
  if (after !== before) {
    fs.writeFileSync(file, after, 'utf8');
    console.log('stamped ' + page);
  }
}
console.log(Object.entries(hashes).map(([a, h]) => a + '?v=' + h).join('\n'));
