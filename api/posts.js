/* Public, read-only feed of published blog posts — what blog.html and
 * post.html show.
 *
 * GET /api/posts  ->  { ok, source, updatedAt, posts: [...] }
 *
 * It reads data/posts.json from the same place the admin page writes it, so
 * the blog and the admin can never disagree:
 *
 *   github store (Vercel)  — the committed file, through the GitHub API with
 *                            GITHUB_TOKEN. Authenticated, so the 60-second
 *                            public cache GitHub puts on anonymous reads does
 *                            not apply, and unchanged checks (304) are free.
 *   local store            — the working copy, when run by dev-server.js.
 *
 * Without GITHUB_TOKEN on the deployment it answers 503 and the page falls
 * back to reading GitHub itself (see blog-render.js).
 *
 * Nothing here is cached by the browser or the CDN: every request sees the
 * latest save. Drafts are never returned.
 */

const lib = require('./_lib');

const UPLOAD_DIR = 'assets/img/blog/';

/* Kept between requests on a warm instance: lets an unchanged file come back
   from GitHub as a 304, which does not count against the token's rate limit. */
let cached = { etag: null, body: null };

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('CDN-Cache-Control', 'no-store');

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return res.status(405).json({ ok: false, error: 'method_not_allowed' });
  }

  try {
    const result = lib.isLocalStore() ? await readLocal() : await readGitHub();
    if (!result) {
      return res.status(503).json({ ok: false, error: 'not_configured', message: 'GITHUB_TOKEN is not set.' });
    }

    const payload = {
      ok: true,
      source: result.source,
      updatedAt: result.json.updatedAt || null,
      posts: publish(result.json.posts, result.source)
    };
    return res.status(200).json(payload);
  } catch (err) {
    return res.status(502).json({ ok: false, error: 'read_failed', message: String((err && err.message) || err) });
  }
};

async function readLocal() {
  const stored = await lib.readPosts();   /* the working copy, read fresh each time */
  return { source: 'local', json: stored.json || { posts: [] } };
}

async function readGitHub() {
  const token = process.env.GITHUB_TOKEN;
  if (!token) return null;

  const url = 'https://api.github.com/repos/' + lib.repoSlug() + '/contents/' + lib.POSTS_PATH +
    '?ref=' + encodeURIComponent(lib.branch());

  const headers = {
    'Authorization': 'Bearer ' + token,
    'Accept': 'application/vnd.github.raw+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'golden-qube-blog'
  };
  if (cached.etag) headers['If-None-Match'] = cached.etag;

  const response = await fetch(url, { headers, cache: 'no-store' });

  if (response.status === 304 && cached.body) {
    return { source: 'github', json: cached.body };
  }
  if (response.status === 404) return { source: 'github', json: { posts: [] } };
  if (!response.ok) throw new Error('GitHub ' + response.status);

  const json = JSON.parse((await response.text()).replace(/^﻿/, ''));
  cached = { etag: response.headers.get('etag'), body: json };
  return { source: 'github', json };
}

/* Drafts stay out, every field is rebuilt by the same rules the admin saves
   with, and uploaded images point at GitHub — on a deployment older than the
   upload they do not exist yet, but they always exist in the repository. */
function publish(list, source) {
  const raw = 'https://raw.githubusercontent.com/' + lib.repoSlug() + '/' + lib.branch() + '/';
  return lib.normalisePosts(list)
    .filter(post => post.published && post.title)
    .map(post => {
      if (source === 'github' && post.image.startsWith(UPLOAD_DIR)) {
        return Object.assign({}, post, { image: raw + post.image });
      }
      return post;
    });
}
