<?php
/* Blog admin API for PHP hosting (Hostinger) — the twin of api/admin.js, with
 * the same requests and answers, so admin.js uses it in its normal "server"
 * mode. .htaccess routes /api/admin here.
 *
 *   GET  /api/admin?action=session               -> { signedIn, configured, store }
 *   POST /api/admin { action: "login", password } -> sets a signed session cookie
 *   POST /api/admin { action: "logout" }
 *   GET  /api/admin?action=posts                 -> every post, drafts included
 *   POST /api/admin { action: "save", posts }    -> writes the live store
 *   POST /api/admin { action: "upload", filename, data } -> saves an image
 *
 * Posts are stored on this server (api/storage/posts.json) and read back by
 * api/posts.php, which the blog pages poll — so a save is on the live site
 * within seconds, with no redeploy and no upload.
 *
 * The password lives only in the private config file (see _common.php). It
 * is compared here and never sent to the browser.
 */

require __DIR__ . '/_common.php';
gq_no_cache();

const COOKIE = 'gq_admin';
const TTL_SECONDS = 8 * 3600;
const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
/* No SVG: an uploaded SVG served from this site could run script. */
const IMAGE_TYPES = ['jpg' => 'jpg', 'jpeg' => 'jpg', 'png' => 'png', 'webp' => 'webp', 'gif' => 'gif'];

function password(): string { return (string) (gq_config()['ADMIN_PASSWORD'] ?? ''); }

function sign(string $value): string {
  return rtrim(strtr(base64_encode(hash_hmac('sha256', $value, 'gq-session|' . password(), true)), '+/', '-_'), '=');
}

function is_https(): bool {
  return (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off')
    || (($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https')
    || (($_SERVER['SERVER_PORT'] ?? '') == 443);
}

function set_session_cookie(string $value, int $maxAge): void {
  setcookie(COOKIE, $value, [
    'expires' => $maxAge > 0 ? time() + $maxAge : time() - 3600,
    'path' => '/',
    'secure' => is_https(),
    'httponly' => true,
    'samesite' => 'Strict',
  ]);
}

function signed_in(): bool {
  if (password() === '') return false;
  $token = (string) ($_COOKIE[COOKIE] ?? '');
  $dot = strpos($token, '.');
  if ($dot === false || $dot < 1) return false;
  $expires = substr($token, 0, $dot);
  if (!ctype_digit($expires) || (int) $expires < time()) return false;
  return hash_equals(sign($expires), substr($token, $dot + 1));
}

function require_session(): void {
  if (!signed_in()) gq_reply(401, ['ok' => false, 'error' => 'unauthorised']);
}

function require_post(): void {
  if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') gq_reply(405, ['ok' => false, 'error' => 'method_not_allowed']);
}

/* ------------------------------------------------------------------------ */

$body = gq_json_body();
$action = strtolower((string) ($_GET['action'] ?? $body['action'] ?? ''));

try {
  switch ($action) {
    case 'session':
      $configured = password() !== '';
      gq_reply(200, [
        'ok' => true,
        'signedIn' => signed_in(),
        'configured' => $configured,
        'missing' => $configured ? [] : ['ADMIN_PASSWORD'],
        'store' => 'server',
        'autoPush' => false,
      ]);

    case 'login':
      require_post();
      if (password() === '') {
        gq_reply(503, ['ok' => false, 'error' => 'not_configured', 'message' => 'ADMIN_PASSWORD is not set in gq-config.php on this server.']);
      }
      if (gq_too_many('login', 8, 600)) {
        gq_reply(429, ['ok' => false, 'error' => 'too_many_attempts', 'message' => 'Too many failed attempts. Try again in a few minutes.']);
      }
      /* hashing both sides gives equal-length strings for a constant-time compare */
      if (!hash_equals(hash('sha256', password()), hash('sha256', (string) ($body['password'] ?? '')))) {
        gq_note('login', 600);
        gq_reply(401, ['ok' => false, 'error' => 'bad_password', 'message' => 'That password is not right.']);
      }
      gq_clear('login');
      $expires = (string) (time() + TTL_SECONDS);
      set_session_cookie($expires . '.' . sign($expires), TTL_SECONDS);
      gq_reply(200, ['ok' => true, 'signedIn' => true]);

    case 'logout':
      set_session_cookie('', 0);
      gq_reply(200, ['ok' => true, 'signedIn' => false]);

    case 'posts':
      require_session();
      $stored = gq_read_posts();
      gq_reply(200, ['ok' => true, 'posts' => gq_normalise_posts($stored['posts'])]);

    case 'save':
      require_session();
      require_post();
      if (!is_array($body['posts'] ?? null)) gq_reply(400, ['ok' => false, 'error' => 'posts_required']);
      $posts = gq_normalise_posts($body['posts']);
      gq_write_posts($posts);
      gq_reply(200, ['ok' => true, 'posts' => $posts, 'count' => count($posts), 'git' => null]);

    case 'upload':
      require_session();
      require_post();
      $filename = (string) ($body['filename'] ?? '');
      $ext = strtolower(pathinfo($filename, PATHINFO_EXTENSION));
      if (!isset(IMAGE_TYPES[$ext])) {
        gq_reply(400, ['ok' => false, 'error' => 'bad_file_type', 'message' => 'Use a .jpg, .png, .webp or .gif image.']);
      }
      $data = base64_decode(preg_replace('/^data:[^,]*,/', '', (string) ($body['data'] ?? '')), true);
      if ($data === false || $data === '') gq_reply(400, ['ok' => false, 'error' => 'bad_image_data']);
      if (strlen($data) > MAX_IMAGE_BYTES) {
        gq_reply(413, ['ok' => false, 'error' => 'image_too_large',
          'message' => 'That image is ' . round(strlen($data) / 1024) . 'KB. The limit is 3MB — resize it first.']);
      }
      /* the bytes must really be an image of that kind, whatever the name says */
      $info = @getimagesizefromstring($data);
      $mimes = ['jpg' => 'image/jpeg', 'png' => 'image/png', 'webp' => 'image/webp', 'gif' => 'image/gif'];
      if (!$info || ($info['mime'] ?? '') !== $mimes[IMAGE_TYPES[$ext]]) {
        gq_reply(400, ['ok' => false, 'error' => 'bad_image_data', 'message' => 'That file is not a valid ' . strtoupper($ext) . ' image.']);
      }
      $stem = gq_slugify(pathinfo($filename, PATHINFO_FILENAME), 'image');
      $rel = 'assets/img/blog/' . $stem . '-' . base_convert((string) (int) (microtime(true) * 1000), 10, 36) . '.' . IMAGE_TYPES[$ext];
      $dir = __DIR__ . '/../assets/img/blog';
      if (!is_dir($dir)) @mkdir($dir, 0755, true);
      if (file_put_contents(__DIR__ . '/../' . $rel, $data) === false) {
        gq_reply(500, ['ok' => false, 'error' => 'write_failed', 'message' => 'Could not save the image. Check that assets/img/blog is writable.']);
      }
      gq_reply(200, ['ok' => true, 'path' => $rel, 'bytes' => strlen($data)]);

    default:
      gq_reply(400, ['ok' => false, 'error' => 'unknown_action']);
  }
} catch (Throwable $err) {
  error_log('api/admin.php: ' . $err->getMessage());
  gq_reply(500, ['ok' => false, 'error' => 'request_failed', 'message' => $err->getMessage()]);
}
