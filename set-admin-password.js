/* Builds data/admin-key.json — what lets the hosted admin have a password box.
 *
 *   node set-admin-password.js                  uses .env.local
 *   node set-admin-password.js "new password"   sets a different password
 *
 * WHY THIS EXISTS
 *
 * The hosted admin publishes by committing through the GitHub API, so it needs
 * a GitHub token. Normally that token sits in a Vercel environment variable
 * and a password is checked on the server. Vercel will not store environment
 * variables on this account, so neither of those is available.
 *
 * Instead the token is encrypted with the password and the *ciphertext* is
 * committed. The admin page asks for the password, derives a key from it in
 * the browser and decrypts the token there. Nothing on the server holds a
 * secret, and the repository holds only ciphertext.
 *
 * WHAT THAT COSTS
 *
 * This repository is public, so the ciphertext is public. Anybody may take it
 * away and guess passwords against it offline, as fast as their hardware
 * allows. Nothing can stop that — it is the price of having no server to do
 * the checking. Two things hold the line:
 *
 *   - 600,000 rounds of PBKDF2-SHA256, which is the OWASP figure for this
 *     algorithm. It makes each guess cost real time.
 *   - the password itself, which is the whole of the remaining security.
 *
 * So use a long one, and do not use a password you use anywhere else. A short
 * or brand-derived password ("goldenqube2026") is the one case where this
 * arrangement is genuinely weaker than a server-side check, because an
 * attacker can grind it without ever touching the site.
 *
 * If the password ever leaks, revoking the GitHub token at
 * github.com -> Settings -> Developer settings -> Fine-grained tokens
 * makes this file useless to whoever has it.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const OUT = path.join(ROOT, 'data', 'admin-key.json');
const ITERATIONS = 600000;

const line = (s) => process.stdout.write(s + '\n');

function fail(message, hint) {
  line('\n  x ' + message);
  if (hint) line('    ' + hint);
  process.exit(1);
}

function readEnvLocal() {
  const file = path.join(ROOT, '.env.local');
  if (!fs.existsSync(file)) fail('.env.local is missing.');

  const values = {};
  fs.readFileSync(file, 'utf8').split(/\r?\n/).forEach(raw => {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('#')) return;
    const eq = trimmed.indexOf('=');
    if (eq < 1) return;
    let value = trimmed.slice(eq + 1).trim();
    if (/^(".*"|'.*')$/.test(value)) value = value.slice(1, -1);
    values[trimmed.slice(0, eq).trim()] = value;
  });
  return values;
}

/* Rough, deliberately pessimistic: counts only the character classes actually
   used, and docks anything that looks like the brand. It is there to stop a
   weak password passing without comment, not to score it precisely. */
function judge(password) {
  const classes =
    (/[a-z]/.test(password) ? 26 : 0) +
    (/[A-Z]/.test(password) ? 26 : 0) +
    (/[0-9]/.test(password) ? 10 : 0) +
    (/[^A-Za-z0-9]/.test(password) ? 33 : 0);
  const bits = password.length * Math.log2(classes || 1);
  const brandish = /golden|qube|gqtraining|admin|blog/i.test(password);
  return { bits: Math.round(bits), brandish };
}

/* --------------------------------------------------------------------- */

const env = readEnvLocal();
const password = process.argv[2] || env.ADMIN_PASSWORD;
const token = env.GITHUB_TOKEN;

if (!password) fail('No password given and ADMIN_PASSWORD is not in .env.local.');
if (!token) fail('GITHUB_TOKEN is not in .env.local.');
if (password.length < 10) fail('That password is ' + password.length + ' characters. Use at least 10.');

const salt = crypto.randomBytes(16);
const iv = crypto.randomBytes(12);
const key = crypto.pbkdf2Sync(password, salt, ITERATIONS, 32, 'sha256');

const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
const encrypted = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);

/* WebCrypto expects the GCM tag appended to the ciphertext; Node keeps it
   separate. Joining them here is what makes the browser able to read it. */
const payload = Buffer.concat([encrypted, cipher.getAuthTag()]);

const file = {
  v: 1,
  note: 'Encrypted GitHub token for the hosted blog admin. Ciphertext only — see set-admin-password.js.',
  kdf: 'PBKDF2-SHA256',
  iterations: ITERATIONS,
  salt: salt.toString('base64'),
  iv: iv.toString('base64'),
  token: payload.toString('base64'),
  repo: env.GITHUB_REPO || 'Athul9544/Gqtraining-',
  branch: env.GITHUB_BRANCH || 'main'
};

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(file, null, 2) + '\n', 'utf8');

/* Prove it round-trips before anyone relies on it. */
const check = crypto.createDecipheriv('aes-256-gcm', key, iv);
check.setAuthTag(payload.subarray(payload.length - 16));
const back = Buffer.concat([check.update(payload.subarray(0, payload.length - 16)), check.final()]).toString('utf8');
if (back !== token) fail('The encrypted token did not decrypt back to the original. Nothing was published.');

line('Wrote data/admin-key.json  (' + ITERATIONS.toLocaleString('en-GB') + ' PBKDF2 rounds, verified)');

const { bits, brandish } = judge(password);
line('Password strength: roughly ' + bits + ' bits.');
if (bits < 60 || brandish) {
  line('');
  line('  ! This is weaker than it should be for a file anyone can download.');
  if (brandish) line('    It contains the brand name, which is the first thing anyone would try.');
  line('    Consider four or five unrelated words — long, memorable, and far');
  line('    harder to grind than a short password with symbols in it:');
  line('        node set-admin-password.js "ladder cobalt mango thirty"');
}

line('');
line('Commit and push data/admin-key.json, then the live admin shows a password box.');
