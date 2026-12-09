<?php
/* Public, read-only feed of published blog posts for PHP hosting (Hostinger)
 * — the twin of api/posts.js. blog-render.js reads it every few seconds, so
 * what the admin saves is on the live blog straight away.
 *
 * GET /api/posts -> { ok, source: "server", updatedAt, posts: [...] }
 *
 * It answers 503 until the admin is set up (ADMIN_PASSWORD in gq-config.php).
 * Until then the admin page saves through GitHub instead, and the blog,
 * getting the 503, reads GitHub too — the two always use the same store.
 */

require __DIR__ . '/_common.php';
gq_no_cache();

if (!in_array($_SERVER['REQUEST_METHOD'] ?? 'GET', ['GET', 'HEAD'], true)) {
  gq_reply(405, ['ok' => false, 'error' => 'method_not_allowed']);
}
if ((string) (gq_config()['ADMIN_PASSWORD'] ?? '') === '') {
  gq_reply(503, ['ok' => false, 'error' => 'not_configured', 'message' => 'The admin is not set up on this server.']);
}

try {
  $stored = gq_read_posts();
  $posts = array_values(array_filter(
    gq_normalise_posts($stored['posts']),
    fn($post) => $post['published'] && $post['title'] !== ''
  ));
  gq_reply(200, ['ok' => true, 'source' => 'server', 'updatedAt' => $stored['updatedAt'], 'posts' => $posts]);
} catch (Throwable $err) {
  error_log('api/posts.php: ' . $err->getMessage());
  gq_reply(502, ['ok' => false, 'error' => 'read_failed']);
}
