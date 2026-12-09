/* Renders blog posts on blog.html and post.html, and keeps them current.
 *
 * The admin page saves data/posts.json to GitHub (or, run locally, to the
 * working copy). These pages read that same file — never a copy baked into
 * the deployment — so a save shows up without a redeploy, and the page
 * updates itself while it is open, without a refresh.
 *
 * Where the posts come from, best first:
 *   1. /api/posts — the site's own function, reading GitHub with a token.
 *      No caching anywhere, so a save is visible on the next check (5s).
 *   2. The GitHub API, read anonymously. Used when the deployment holds no
 *      token. GitHub allows 60 anonymous reads an hour per visitor, so the
 *      page spreads them out (about once a minute, never more than every
 *      20s) and also checks when the tab regains focus.
 *   3. data/posts.json as deployed — on the first load only, if GitHub
 *      cannot be reached.
 *
 * A save made in the admin page in the same browser is picked up at once
 * through a localStorage signal, whichever source is in use.
 *
 * Every value out of the JSON is written with textContent or through a URL
 * check, never as raw HTML, so a post can never inject markup into the page.
 */
(function () {
  'use strict';

  const POSTS_URL = 'data/posts.json';

  /* Where the admin page commits. Keep in step with data/admin-key.json. */
  const REPO = 'Athul9544/Gqtraining-';
  const BRANCH = 'main';
  const LIVE_POSTS_URL = 'https://api.github.com/repos/' + REPO + '/contents/' + POSTS_URL +
    '?ref=' + BRANCH;
  /* Images the admin uploads land here, and exist only on GitHub until the
     next deploy — so when the posts came from GitHub, the images do too. */
  const UPLOAD_DIR = 'assets/img/blog/';
  const RAW_BASE = 'https://raw.githubusercontent.com/' + REPO + '/' + BRANCH + '/';

  /* Blocks javascript:, data: and anything else that is not a plain link. */
  function safeUrl(value) {
    const raw = String(value == null ? '' : value).trim();
    if (!raw) return '';
    if (/^https?:\/\//i.test(raw)) return raw;
    if (/^(assets|data)\//.test(raw)) return raw;
    if (/^\/(?!\/)/.test(raw)) return raw;
    if (/^[\w.-]+\.html(\?|#|$)/.test(raw)) return raw;
    return '';
  }

  const isExternal = (url) => /^https?:\/\//i.test(url);

  const API_URL = 'api/posts';
  /* Set by admin.js after every successful save. */
  const SAVED_SIGNAL = 'gq-blog-saved';

  const POLL_API_MS = 5000;
  const POLL_GITHUB_MIN_MS = 20000;
  const POLL_GITHUB_DEFAULT_MS = 60000;
  const POLL_STATIC_MS = 300000;
  /* anonymous reads held back for tab returns and saves in this browser */
  const GITHUB_SPARE = 6;

  /* GitHub's own count of this visitor's remaining anonymous reads */
  let ghRemaining = null;
  let ghResetAt = 0;

  /* null = not tried yet; false = this deployment has no working /api/posts */
  let apiAvailable = null;
  let source = null;

  /* The query string makes every read a new URL, so neither the browser nor
     any CDN in between can hand back an older copy. */
  const fresh = (url) => url + (url.indexOf('?') < 0 ? '?' : '&') + '_=' + Date.now();

  function fetchPosts(url, options) {
    return fetch(fresh(url), Object.assign({ cache: 'no-store' }, options)).then(response => {
      const remaining = response.headers.get('x-ratelimit-remaining');
      if (remaining !== null) {
        ghRemaining = Number(remaining);
        ghResetAt = Number(response.headers.get('x-ratelimit-reset')) * 1000 || 0;
      }
      if (!response.ok) {
        const error = new Error('posts ' + response.status);
        error.status = response.status;
        throw error;
      }
      return response.json();
    }).then(data => {
      if (!data || !Array.isArray(data.posts)) throw new Error('posts: bad shape');
      return data.posts;
    });
  }

  function fromGitHub(posts) {
    return posts.map(post => {
      if (!post || typeof post.image !== 'string' || !post.image.startsWith(UPLOAD_DIR)) return post;
      return Object.assign({}, post, { image: RAW_BASE + post.image });
    });
  }

  function fromApi() {
    return fetchPosts(API_URL).then(posts => { apiAvailable = true; source = 'api'; return posts; });
  }

  function fromGitHubApi() {
    return fetchPosts(LIVE_POSTS_URL, { headers: { Accept: 'application/vnd.github.raw+json' } })
      .then(posts => { source = 'github'; return fromGitHub(posts); });
  }

  function fromDeployed() {
    return fetchPosts(POSTS_URL).then(posts => { source = 'static'; return posts; });
  }

  /* allowStatic: only on the first load. Later, a failed read (GitHub rate
     limit, a dropped connection) keeps what is showing — the deployed copy
     may be older and would bring back posts that were deleted. */
  function loadPosts(allowStatic) {
    const first = apiAvailable === false
      ? fromGitHubApi()
      : fromApi().catch(err => {
          /* 404: no function here (a static host, or file://). 503: no token on
             this deployment. Neither will change while the page is open. */
          if (!err.status || err.status === 404 || err.status === 503 || err.status === 405) {
            apiAvailable = false;
          }
          return fromGitHubApi();
        });

    return first
      .catch(err => { if (allowStatic) return fromDeployed(); throw err; })
      .then(posts => posts.filter(post => post && post.published !== false && post.title));
  }

  function readMoreTarget(post) {
    const link = safeUrl(post.link);
    if (link) return { href: link, external: isExternal(link) };
    if (String(post.body || '').trim() && post.slug) {
      return { href: 'post.html?p=' + encodeURIComponent(post.slug), external: false };
    }
    return null;
  }

  function formatDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) return '';
    const parsed = new Date(value + 'T00:00:00');
    if (isNaN(parsed)) return '';
    return parsed.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  }

  /* ------------------------------------------------------------- cards -- */

  function buildCard(post) {
    const article = document.createElement('article');
    article.className = 'card post';

    const image = safeUrl(post.image);
    if (image) {
      const photo = document.createElement('div');
      photo.className = 'photo';
      const img = document.createElement('img');
      img.src = image;
      img.alt = post.imageAlt || '';
      img.loading = 'lazy';
      img.decoding = 'async';
      photo.appendChild(img);
      article.appendChild(photo);
    }

    const bodyEl = document.createElement('div');
    bodyEl.className = 'card-body';

    if (post.tag) {
      const tag = document.createElement('span');
      tag.className = 'tag';
      tag.textContent = post.tag;
      bodyEl.appendChild(tag);
    }

    const heading = document.createElement('h3');
    heading.textContent = post.title;
    bodyEl.appendChild(heading);

    if (post.excerpt) {
      const paragraph = document.createElement('p');
      paragraph.textContent = post.excerpt;
      bodyEl.appendChild(paragraph);
    }

    const target = readMoreTarget(post);
    if (target) {
      const link = document.createElement('a');
      link.className = 'link-more';
      link.href = target.href;
      if (target.external) {
        link.target = '_blank';
        link.rel = 'noopener';
      }
      link.appendChild(document.createTextNode('Read More '));
      const arrow = document.createElement('i');
      arrow.textContent = '→';
      link.appendChild(arrow);
      bodyEl.appendChild(link);
    }

    article.appendChild(bodyEl);
    return article;
  }

  function renderList(posts) {
    const grid = document.getElementById('post-grid');
    if (!grid) return;

    grid.textContent = '';
    if (!posts.length) {
      /* Every post was deleted or drafted: say so, rather than leaving the
         sample cards in the HTML on show as if they were current. */
      const empty = document.createElement('p');
      empty.className = 'post-empty';
      empty.textContent = 'New articles are on their way. Check back soon.';
      grid.appendChild(empty);
      return;
    }
    posts.forEach(post => grid.appendChild(buildCard(post)));
  }

  /* -------------------------------------------------------- post bodies - */

  /* A deliberately small subset of Markdown. The text is escaped on the way
     in by using textContent for every leaf, so no HTML in a post body is ever
     interpreted — only these patterns become markup. */
  function renderInline(target, text) {
    const pattern = /(\*\*([^*]+)\*\*)|(\*([^*]+)\*)|(\[([^\]]+)\]\(([^)\s]+)\))/g;
    let cursor = 0;
    let match;

    while ((match = pattern.exec(text)) !== null) {
      if (match.index > cursor) {
        target.appendChild(document.createTextNode(text.slice(cursor, match.index)));
      }
      if (match[2] !== undefined) {
        const strong = document.createElement('strong');
        strong.textContent = match[2];
        target.appendChild(strong);
      } else if (match[4] !== undefined) {
        const em = document.createElement('em');
        em.textContent = match[4];
        target.appendChild(em);
      } else {
        const href = safeUrl(match[7]);
        const node = document.createElement(href ? 'a' : 'span');
        node.textContent = match[6];
        if (href) {
          node.href = href;
          if (isExternal(href)) { node.target = '_blank'; node.rel = 'noopener'; }
        }
        target.appendChild(node);
      }
      cursor = pattern.lastIndex;
    }

    if (cursor < text.length) target.appendChild(document.createTextNode(text.slice(cursor)));
  }

  function renderBody(container, body) {
    const blocks = String(body || '').replace(/\r\n/g, '\n').split(/\n{2,}/);

    blocks.forEach(block => {
      const trimmed = block.trim();
      if (!trimmed) return;

      const heading = /^(#{2,3})\s+(.*)$/.exec(trimmed);
      if (heading) {
        const element = document.createElement(heading[1].length === 2 ? 'h2' : 'h3');
        renderInline(element, heading[2]);
        container.appendChild(element);
        return;
      }

      const lines = trimmed.split('\n');
      if (lines.every(line => /^\s*[-*]\s+/.test(line))) {
        const list = document.createElement('ul');
        lines.forEach(line => {
          const item = document.createElement('li');
          renderInline(item, line.replace(/^\s*[-*]\s+/, ''));
          list.appendChild(item);
        });
        container.appendChild(list);
        return;
      }

      const paragraph = document.createElement('p');
      lines.forEach((line, index) => {
        if (index) paragraph.appendChild(document.createElement('br'));
        renderInline(paragraph, line);
      });
      container.appendChild(paragraph);
    });
  }

  function renderSingle(posts, loadFailed) {
    const root = document.getElementById('post-single');
    if (!root) return;

    const slug = new URLSearchParams(location.search).get('p') || '';

    const fail = (message) => {
      root.textContent = '';
      const heading = document.createElement('h1');
      heading.className = 'page-title';
      heading.textContent = 'Post not found';
      const paragraph = document.createElement('p');
      paragraph.textContent = message;
      const back = document.createElement('a');
      back.className = 'btn btn-gold';
      back.href = 'blog.html';
      back.textContent = 'Back to the blog';
      root.append(heading, paragraph, back);
    };

    if (loadFailed) return fail('The article list could not be loaded. Please try again.');

    {
      const post = posts.find(item => item.slug === slug);
      if (!post) return fail('That article may have been renamed or removed.');

      document.title = post.title + ' — Golden Qube';
      root.textContent = '';

      if (post.tag) {
        const eyebrow = document.createElement('p');
        eyebrow.className = 'eyebrow';
        eyebrow.textContent = post.tag;
        root.appendChild(eyebrow);
      }

      const heading = document.createElement('h1');
      heading.className = 'page-title';
      heading.textContent = post.title;
      root.appendChild(heading);

      const when = formatDate(post.date);
      if (when) {
        const time = document.createElement('p');
        time.className = 'post-date';
        time.textContent = when;
        root.appendChild(time);
      }

      const image = safeUrl(post.image);
      if (image) {
        const figure = document.createElement('div');
        figure.className = 'post-hero';
        const img = document.createElement('img');
        img.src = image;
        img.alt = post.imageAlt || '';
        img.decoding = 'async';
        figure.appendChild(img);
        root.appendChild(figure);
      }

      const article = document.createElement('div');
      article.className = 'post-body';
      if (String(post.body || '').trim()) {
        renderBody(article, post.body);
      } else if (post.excerpt) {
        const paragraph = document.createElement('p');
        paragraph.textContent = post.excerpt;
        article.appendChild(paragraph);
      }
      root.appendChild(article);

      const back = document.createElement('a');
      back.className = 'link-more';
      back.href = 'blog.html';
      back.textContent = '← Back to all articles';
      root.appendChild(back);
    }
  }

  /* ------------------------------------------------------ keeping current - */

  let shown = null;        /* what is on screen, serialised, to skip no-op redraws */
  let lastFetch = 0;
  let timer = 0;
  let inFlight = null;

  function refresh() {
    if (inFlight) return inFlight;
    lastFetch = Date.now();

    inFlight = loadPosts(shown === null).then(posts => {
      const key = JSON.stringify(posts);
      if (key === shown) return;           /* nothing changed: leave the page alone */
      shown = key;
      renderList(posts);
      renderSingle(posts, false);
    }).catch(() => {
      /* Every source failed. First load: say so on an article page, keep the
         sample cards on the list. Later: keep what is already showing. */
      if (shown === null) renderSingle([], true);
    }).then(reveal, reveal).then(() => { inFlight = null; });

    return inFlight;
  }

  /* Spreads what is left of the hour's anonymous GitHub reads evenly over
     the time until they reset, keeping a few in hand. */
  function githubInterval() {
    if (ghRemaining === null || !ghResetAt) return POLL_GITHUB_DEFAULT_MS;
    const untilReset = Math.max(0, ghResetAt - Date.now());
    const usable = ghRemaining - GITHUB_SPARE;
    if (usable <= 0) return untilReset + 5000;
    return Math.max(POLL_GITHUB_MIN_MS, Math.ceil(untilReset / usable));
  }

  function interval() {
    if (source === 'api') return POLL_API_MS;
    if (source === 'github' || apiAvailable === false) return githubInterval();
    return POLL_STATIC_MS;
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      /* a hidden tab costs nothing; it catches up when it is shown again */
      if (document.hidden) return schedule();
      refresh().then(schedule);
    }, interval());
  }

  /* Back on the tab: check now if the last check is old enough for this
     source — anonymous GitHub reads are rationed, the site's own are not. */
  function onReturn() {
    if (document.hidden) return;
    const minGap = source === 'api' ? 1000 : 30000;
    if (Date.now() - lastFetch >= minGap) refresh().then(schedule);
  }

  /* A save in the admin page, in another tab of this browser. GitHub can take
     a few seconds to serve the new commit everywhere, so look again shortly. */
  function onSaved(event) {
    if (event.key !== SAVED_SIGNAL) return;
    refresh();
    setTimeout(refresh, 4000);
    setTimeout(() => refresh().then(schedule), 15000);
  }

  /* The sample cards in blog.html may be posts that were since deleted, so
     they stay hidden until the real list arrives — or briefly, if it is slow. */
  let revealed = false;
  function hideUntilLoaded() {
    const grid = document.getElementById('post-grid');
    if (!grid) return;
    grid.style.visibility = 'hidden';
    setTimeout(reveal, 2500);
  }
  function reveal() {
    if (revealed) return;
    revealed = true;
    const grid = document.getElementById('post-grid');
    if (grid) grid.style.visibility = '';
  }

  function start() {
    if (!document.getElementById('post-grid') && !document.getElementById('post-single')) return;
    hideUntilLoaded();
    refresh().then(schedule);
    document.addEventListener('visibilitychange', onReturn);
    window.addEventListener('focus', onReturn);
    window.addEventListener('storage', onSaved);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();
