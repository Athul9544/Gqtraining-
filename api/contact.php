<?php
/* Contact page enquiry form -> email via Resend, for PHP hosting (Hostinger).
 * The same job as api/contact.js does on Vercel, with the same answers, so
 * script.js does not need to know which host it is on. .htaccess routes
 * /api/contact here.
 *
 * The Resend key is NOT in this file — the repository is public. It is read,
 * in this order, from:
 *   1. the RESEND_API_KEY environment variable, if the host sets one;
 *   2. resend-config.php one level ABOVE the web root (outside public_html,
 *      so it can never be downloaded) — the recommended place;
 *   3. api/contact-config.php next to this file (gitignored, and blocked by
 *      .htaccess).
 * Either config file is just:
 *   <?php return ['RESEND_API_KEY' => 're_...', 'CONTACT_TO' => 'info@goldenqube.com'];
 */

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

const DEFAULT_TO = 'info@goldenqube.com';
const DEFAULT_FROM = 'Golden Qube Website <onboarding@resend.dev>';
const WINDOW_SECONDS = 600;
const MAX_PER_WINDOW = 5;

function reply(int $status, array $body): void {
  http_response_code($status);
  echo json_encode($body, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
  exit;
}

function clean($value, int $max): string {
  $text = trim(preg_replace('/\s+/u', ' ', (string) ($value ?? '')));
  return mb_substr($text, 0, $max);
}

function config(): array {
  $config = [];
  $candidates = [
    dirname($_SERVER['DOCUMENT_ROOT'] ?? __DIR__ . '/..') . '/resend-config.php',
    __DIR__ . '/contact-config.php',
  ];
  foreach ($candidates as $file) {
    if (is_file($file)) {
      $loaded = include $file;
      if (is_array($loaded)) { $config = $loaded; break; }
    }
  }
  $env = getenv('RESEND_API_KEY');
  if ($env) $config['RESEND_API_KEY'] = $env;
  if (getenv('CONTACT_TO')) $config['CONTACT_TO'] = getenv('CONTACT_TO');
  if (getenv('CONTACT_FROM')) $config['CONTACT_FROM'] = getenv('CONTACT_FROM');
  return $config;
}

/* A file per visitor address in the temp folder: enough to stop one browser
   hammering the form, with no database needed. */
function rateFile(): string {
  $ip = explode(',', $_SERVER['HTTP_X_FORWARDED_FOR'] ?? $_SERVER['REMOTE_ADDR'] ?? 'unknown')[0];
  return sys_get_temp_dir() . '/gq-contact-' . sha1(trim($ip));
}

function tooMany(): bool {
  $file = rateFile();
  if (!is_file($file)) return false;
  $entry = json_decode((string) @file_get_contents($file), true) ?: [];
  if (time() - ($entry['first'] ?? 0) > WINDOW_SECONDS) return false;
  return ($entry['count'] ?? 0) >= MAX_PER_WINDOW;
}

function noteSent(): void {
  $file = rateFile();
  $entry = is_file($file) ? (json_decode((string) @file_get_contents($file), true) ?: []) : [];
  if (time() - ($entry['first'] ?? 0) > WINDOW_SECONDS) $entry = ['first' => time(), 'count' => 0];
  $entry['count'] = ($entry['count'] ?? 0) + 1;
  @file_put_contents($file, json_encode($entry));
}

/* ------------------------------------------------------------------------ */

if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') {
  reply(405, ['ok' => false, 'error' => 'method_not_allowed']);
}

$body = json_decode((string) file_get_contents('php://input'), true);
if (!is_array($body)) $body = $_POST;

/* Honeypot: a field people never see. Bots fill it in; pretend it worked. */
if (clean($body['website'] ?? '', 200) !== '') reply(200, ['ok' => true]);

$form = [
  'name' => clean($body['name'] ?? '', 120),
  'phone' => clean($body['phone'] ?? '', 40),
  'email' => clean($body['email'] ?? '', 200),
  'category' => clean($body['category'] ?? '', 60),
  'message' => mb_substr(trim((string) ($body['message'] ?? '')), 0, 5000),
  'interests' => clean($body['interests'] ?? '', 300),
];

if ($form['name'] === '' || $form['email'] === '') {
  reply(400, ['ok' => false, 'error' => 'missing', 'message' => 'Please add your name and e-mail so we can reply.']);
}
if (!filter_var($form['email'], FILTER_VALIDATE_EMAIL)) {
  reply(400, ['ok' => false, 'error' => 'bad_email', 'message' => 'That e-mail address does not look right.']);
}
if ($form['category'] === '') {
  reply(400, ['ok' => false, 'error' => 'missing_category', 'message' => 'Please choose a category.']);
}
if (tooMany()) {
  reply(429, ['ok' => false, 'error' => 'too_many', 'message' => 'Too many messages from here. Please try again in a few minutes.']);
}

$config = config();
/* a key pasted from Windows can carry an invisible byte-order mark */
$key = trim(preg_replace('/^\xEF\xBB\xBF/', '', (string) ($config['RESEND_API_KEY'] ?? '')));
if ($key === '') {
  reply(503, ['ok' => false, 'error' => 'not_configured', 'message' => 'The form is not connected yet. Please call or e-mail us directly.']);
}

$rows = [['Name', $form['name']], ['Email', $form['email']], ['Phone', $form['phone'] !== '' ? $form['phone'] : '—'], ['Category', $form['category']]];
if ($form['interests'] !== '') $rows[] = ['Interested in', $form['interests']];
$rows[] = ['Message', $form['message'] !== '' ? $form['message'] : '—'];

$e = fn($s) => htmlspecialchars((string) $s, ENT_QUOTES, 'UTF-8');
$text = "New enquiry from the Golden Qube website contact page.\n\n";
$cells = '';
foreach ($rows as [$label, $value]) {
  $text .= $label . ': ' . $value . "\n";
  $cells .= '<tr><td style="padding:8px 14px 8px 0;color:#7a6a3a;font-weight:600;vertical-align:top;white-space:nowrap">'
    . $e($label) . '</td><td style="padding:8px 0;color:#1a1a1a;white-space:pre-wrap">' . $e($value) . '</td></tr>';
}
$text .= "\nReply to this e-mail to answer " . $form['name'] . ' directly.';
$html = '<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5">'
  . '<p style="margin:0 0 14px">New enquiry from the Golden Qube website contact page.</p>'
  . '<table style="border-collapse:collapse">' . $cells . '</table>'
  . '<p style="margin:18px 0 0;color:#666;font-size:13px">Reply to this e-mail to answer ' . $e($form['name']) . ' directly.</p></div>';

$subject = str_replace(["\r", "\n"], ' ', 'Website enquiry — ' . $form['name'] . ' (' . $form['category'] . ')');

$payload = json_encode([
  'from' => $config['CONTACT_FROM'] ?? DEFAULT_FROM,
  'to' => [$config['CONTACT_TO'] ?? DEFAULT_TO],
  'reply_to' => $form['email'],
  'subject' => $subject,
  'text' => $text,
  'html' => $html,
], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);

$ch = curl_init('https://api.resend.com/emails');
curl_setopt_array($ch, [
  CURLOPT_POST => true,
  CURLOPT_POSTFIELDS => $payload,
  CURLOPT_HTTPHEADER => ['Authorization: Bearer ' . $key, 'Content-Type: application/json'],
  CURLOPT_RETURNTRANSFER => true,
  CURLOPT_TIMEOUT => 20,
]);
$result = curl_exec($ch);
$status = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
$error = curl_error($ch);
curl_close($ch);

if ($result === false) {
  error_log('Could not reach Resend: ' . $error);
  reply(502, ['ok' => false, 'error' => 'unreachable', 'message' => 'Your message could not be sent. Please try again.']);
}
if ($status < 200 || $status >= 300) {
  error_log('Resend refused the enquiry: ' . $status . ' ' . substr((string) $result, 0, 300));
  reply(502, ['ok' => false, 'error' => 'send_failed', 'message' => 'Your message could not be sent. Please try again, or call us.']);
}

noteSent();
reply(200, ['ok' => true]);
