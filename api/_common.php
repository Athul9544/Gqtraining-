<?php
/* Shared helpers for the PHP API (Hostinger). Not reachable from the web:
 * .htaccess answers 404 for any api/_* path.
 *
 * Settings come from a private config file that is never committed — this
 * repository is public. Looked for, first found wins:
 *   1. gq-config.php one level ABOVE the web root (outside the site folder)
 *   2. api/gq-config.php next to this file (blocked by .htaccess)
 *   3. resend-config.php in either place (older name, still read)
 * The file is just:
 *   <?php return [
 *     'ADMIN_PASSWORD' => '...',          // the admin page password
 *     'RESEND_API_KEY' => 're_...',       // contact form
 *     'CONTACT_TO'     => 'info@goldenqube.com',
 *   ];
 * Environment variables with the same names override it.
 */

function gq_config(): array {
  static $config = null;
  if ($config !== null) return $config;

  $config = [];
  $above = dirname($_SERVER['DOCUMENT_ROOT'] ?? (__DIR__ . '/..'));
  $candidates = [
    $above . '/gq-config.php',
    __DIR__ . '/gq-config.php',
    $above . '/resend-config.php',
    __DIR__ . '/contact-config.php',
  ];
  foreach ($candidates as $file) {
    if (is_file($file)) {
      $loaded = include $file;
      if (is_array($loaded)) { $config = $loaded; break; }
    }
  }
  foreach (['ADMIN_PASSWORD', 'RESEND_API_KEY', 'CONTACT_TO', 'CONTACT_FROM', 'GQ_DATA_DIR'] as $name) {
    $env = getenv($name);
    if ($env !== false && $env !== '') $config[$name] = $env;
  }
  /* a value pasted from Windows can start with an invisible byte-order mark */
  foreach ($config as $k => $v) {
    if (is_string($v)) $config[$k] = trim(preg_replace('/^\xEF\xBB\xBF/', '', $v));
  }
  return $config;
}

function gq_reply(int $status, array $body): void {
  http_response_code($status);
  echo json_encode($body, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
  exit;
}

/* Never cached by the browser, a CDN, or Hostinger's LiteSpeed cache. */
function gq_no_cache(): void {
  header('Content-Type: application/json; charset=utf-8');
  header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
  header('Pragma: no-cache');
  header('X-LiteSpeed-Cache-Control: no-cache');
}

function gq_json_body(): array {
  $body = json_decode((string) file_get_contents('php://input'), true);
  return is_array($body) ? $body : $_POST;
}

/* -------------------------------------------------------------- the store */

const GQ_SEED = __DIR__ . '/../data/posts.json';

/* api/storage — kept out of the web by .htaccess, and not part of the files
   you upload, so re-uploading the site never overwrites the live posts. */
function gq_data_dir(): string {
  $dir = gq_config()['GQ_DATA_DIR'] ?? (__DIR__ . '/storage');
  if (!is_dir($dir)) @mkdir($dir, 0755, true);
  $guard = $dir . '/.htaccess';
  if (!is_file($guard)) @file_put_contents($guard, "Require all denied\nDeny from all\n");
  return $dir;
}

function gq_posts_file(): string {
  return gq_data_dir() . '/posts.json';
}

/* Returns ['updatedAt' => ..., 'posts' => [...]]. The first read copies the
   posts that shipped with the site, so nothing is lost when switching over. */
function gq_read_posts(): array {
  $file = gq_posts_file();
  if (!is_file($file) && is_file(GQ_SEED)) {
    @copy(GQ_SEED, $file);
  }
  if (!is_file($file)) return ['updatedAt' => null, 'posts' => []];

  $handle = fopen($file, 'r');
  if (!$handle) return ['updatedAt' => null, 'posts' => []];
  flock($handle, LOCK_SH);
  $text = stream_get_contents($handle);
  flock($handle, LOCK_UN);
  fclose($handle);

  $json = json_decode(preg_replace('/^\xEF\xBB\xBF/', '', (string) $text), true);
  if (!is_array($json)) return ['updatedAt' => null, 'posts' => []];
  return ['updatedAt' => $json['updatedAt'] ?? null, 'posts' => is_array($json['posts'] ?? null) ? $json['posts'] : []];
}

/* Written to a temp file and renamed into place, under a lock, so a reader
   never sees half a file and two saves never interleave. */
function gq_write_posts(array $posts): array {
  $payload = ['updatedAt' => gmdate('Y-m-d\TH:i:s.v\Z'), 'posts' => $posts];
  $file = gq_posts_file();
  $lock = fopen($file . '.lock', 'c');
  if (!$lock) throw new RuntimeException('Cannot open the posts store for writing.');
  flock($lock, LOCK_EX);
  $tmp = $file . '.' . bin2hex(random_bytes(4)) . '.tmp';
  $ok = file_put_contents($tmp, json_encode($payload, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) . "\n") !== false
    && rename($tmp, $file);
  flock($lock, LOCK_UN);
  fclose($lock);
  if (!$ok) { @unlink($tmp); throw new RuntimeException('Could not save the posts. Check that api/storage is writable.'); }
  return $payload;
}

/* ---------------------------------------------------------- post shape  */

function gq_clean($value, int $max): string {
  return mb_substr(trim(preg_replace('/\s+/u', ' ', (string) ($value ?? ''))), 0, $max);
}

/* Same rules as api/_lib.js and admin.js: only site paths and http(s)
   links, so a stored post can never become a javascript: link. */
function gq_safe_url($value): string {
  $raw = trim((string) ($value ?? ''));
  if ($raw === '') return '';
  if (preg_match('#^(assets|data)/#', $raw) || preg_match('#^/(?!/)#', $raw)
    || preg_match('#^[\w.-]+\.html(\?|\#|$)#', $raw) || preg_match('#^https?://#i', $raw)) {
    return mb_substr($raw, 0, 400);
  }
  return '';
}

function gq_slugify($value, string $fallback): string {
  $slug = strtolower((string) $value);
  $slug = preg_replace('/[^a-z0-9]+/', '-', $slug);
  $slug = substr(trim($slug, '-'), 0, 70);
  return $slug !== '' ? $slug : $fallback;
}

function gq_normalise_posts($input): array {
  $list = is_array($input) ? array_slice(array_values($input), 0, 200) : [];
  $seen = [];
  $out = [];
  foreach ($list as $index => $raw) {
    $item = is_array($raw) ? $raw : [];
    $title = gq_clean($item['title'] ?? '', 160);
    if ($title === '') $title = 'Untitled post';
    $slug = gq_slugify(($item['slug'] ?? '') !== '' ? $item['slug'] : $title, 'post-' . ($index + 1));
    while (isset($seen[$slug])) $slug .= '-' . ($index + 1);
    $seen[$slug] = true;
    $date = (string) ($item['date'] ?? '');
    $id = gq_clean($item['id'] ?? '', 80);
    $out[] = [
      'id' => $id !== '' ? $id : $slug,
      'slug' => $slug,
      'title' => $title,
      'tag' => gq_clean($item['tag'] ?? '', 40),
      'excerpt' => gq_clean($item['excerpt'] ?? '', 400),
      'image' => gq_safe_url($item['image'] ?? ''),
      'imageAlt' => gq_clean($item['imageAlt'] ?? '', 160),
      'link' => gq_safe_url($item['link'] ?? ''),
      'body' => mb_substr((string) ($item['body'] ?? ''), 0, 40000),
      'date' => preg_match('/^\d{4}-\d{2}-\d{2}$/', $date) ? $date : '',
      'published' => ($item['published'] ?? true) !== false,
    ];
  }
  return $out;
}

/* ------------------------------------------------- per-address throttle */

function gq_client_ip(): string {
  return trim(explode(',', $_SERVER['HTTP_X_FORWARDED_FOR'] ?? $_SERVER['REMOTE_ADDR'] ?? 'unknown')[0]);
}

function gq_throttle_file(string $bucket): string {
  return sys_get_temp_dir() . '/gq-' . $bucket . '-' . sha1(gq_client_ip() . '|' . __DIR__);
}

function gq_too_many(string $bucket, int $max, int $window): bool {
  $file = gq_throttle_file($bucket);
  if (!is_file($file)) return false;
  $entry = json_decode((string) @file_get_contents($file), true) ?: [];
  if (time() - ($entry['first'] ?? 0) > $window) return false;
  return ($entry['count'] ?? 0) >= $max;
}

function gq_note(string $bucket, int $window): void {
  $file = gq_throttle_file($bucket);
  $entry = is_file($file) ? (json_decode((string) @file_get_contents($file), true) ?: []) : [];
  if (time() - ($entry['first'] ?? 0) > $window) $entry = ['first' => time(), 'count' => 0];
  $entry['count'] = ($entry['count'] ?? 0) + 1;
  @file_put_contents($file, json_encode($entry));
}

function gq_clear(string $bucket): void {
  @unlink(gq_throttle_file($bucket));
}
