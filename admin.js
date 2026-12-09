/* Blog admin — front end.
 *
 * There are two ways this page can sign in, and it picks whichever the
 * deployment it is served from can actually support.
 *
 *   server mode — the usual one. /api/admin holds ADMIN_PASSWORD and a GitHub
 *                 token as environment variables. You type a password, the
 *                 server checks it and sets an HttpOnly session cookie, and
 *                 every read and write goes through the server. This page
 *                 never sees a credential of any kind.
 *
 *   direct mode — used when the deployment has no environment variables set,
 *                 which is the case on Vercel while the account cannot store
 *                 them. There is no server-side password to check, so instead
 *                 you sign in with a fine-grained GitHub token and this page
 *                 talks to api.github.com itself. The token is kept in this
 *                 browser and sent to github.com only. It is never sent to
 *                 this site, never written into a page, and never committed —
 *                 which matters, because this repository is public.
 *
 * On PHP hosting (Hostinger) the server mode is api/admin.php, which keeps the
 * posts on that server; the blog reads them back through api/posts.php, so a
 * save is live at once. On Vercel it is api/admin.js, which commits to GitHub.
 */
(function () {
  'use strict';

  const API = '/api/admin';
  const GITHUB = 'https://api.github.com';
  const POSTS_PATH = 'data/posts.json';
  const VAULT_PATH = 'data/admin-key.json';
  const TOKEN_KEY = 'gq_admin_token';
  const SESSION_HOURS = 8;
  const MAX_IMAGE_BYTES = 3 * 1024 * 1024;

  const gate = document.getElementById('gate');
  const app = document.getElementById('app');
  const loginForm = document.getElementById('login-form');
  const loginBtn = document.getElementById('login-btn');
  const tokenBtn = document.getElementById('token-btn');
  const loginMsg = document.getElementById('login-msg');
  const passwordInput = document.getElementById('password');
  const tokenInput = document.getElementById('token');
  const rememberInput = document.getElementById('remember');
  const statusEl = document.getElementById('status');
  const listEl = document.getElementById('list');
  const countEl = document.getElementById('count');
  const template = document.getElementById('row-template');

  let posts = [];
  let open = new Set();
  let dirty = false;
  let serial = 0;

  let mode = 'server';     /* 'server' or 'direct' */
  let backend = null;

  /* --------------------------------------------------------- server calls */

  async function call(action, payload, method) {
    const options = { method: method || 'POST', headers: {}, credentials: 'same-origin', cache: 'no-store' };
    if (options.method === 'POST') {
      options.headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(Object.assign({ action }, payload || {}));
    }
    const url = options.method === 'GET' ? API + '?action=' + encodeURIComponent(action) : API;

    let response;
    try {
      response = await fetch(url, options);
    } catch (err) {
      throw new Error('Could not reach the server. Check your connection.');
    }

    let data = {};
    try { data = await response.json(); } catch (err) { /* non-JSON error page */ }

    if (!response.ok || data.ok === false) {
      const error = new Error(data.message || describe(response.status));
      error.code = data.error;
      error.status = response.status;
      throw error;
    }
    return data;
  }

  function describe(status) {
    if (status === 401) return 'Your session has expired. Sign in again.';
    if (status === 404) return 'The admin API is not deployed. Push the api/ folder and redeploy.';
    if (status === 413) return 'That file is too large.';
    return 'The server returned an error (' + status + ').';
  }

  /* ------------------------------------------------------------- encoding */

  /* btoa works on bytes, not characters, so anything above U+00FF has to be
     encoded first — otherwise an em dash or a rupee sign throws, or worse,
     silently stores the wrong bytes. */
  function toBase64(text) {
    const bytes = new TextEncoder().encode(text);
    let binary = '';
    bytes.forEach(byte => { binary += String.fromCharCode(byte); });
    return btoa(binary);
  }

  function fromBase64(value) {
    const binary = atob(String(value || '').replace(/\s+/g, ''));
    const bytes = Uint8Array.from(binary, ch => ch.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  }

  /* --------------------------------------------------- the stored shape   */

  /* In server mode the server rebuilds every post field by field and hands
     back what it stored. Direct mode writes the file itself, so it has to
     produce exactly the same shape here. */
  const clean = (value, max) =>
    String(value == null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, max);

  function safeUrl(value) {
    const raw = String(value == null ? '' : value).trim();
    if (!raw) return '';
    if (/^(assets|data)\//.test(raw) || /^\/(?!\/)/.test(raw) || /^[\w.-]+\.html(\?|#|$)/.test(raw)) {
      return raw.slice(0, 400);
    }
    if (/^https?:\/\//i.test(raw)) return raw.slice(0, 400);
    return '';
  }

  function slugify(value, fallback) {
    const slug = String(value || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 70);
    return slug || fallback;
  }

  function normalise(input) {
    const list = Array.isArray(input) ? input : [];
    const seen = new Set();

    return list.slice(0, 200).map((raw, index) => {
      const item = raw && typeof raw === 'object' ? raw : {};
      const title = clean(item.title, 160) || 'Untitled post';

      let slug = slugify(item.slug || title, 'post-' + (index + 1));
      while (seen.has(slug)) slug += '-' + (index + 1);
      seen.add(slug);

      return {
        id: clean(item.id, 80) || slug,
        slug,
        title,
        tag: clean(item.tag, 40),
        excerpt: clean(item.excerpt, 400),
        image: safeUrl(item.image),
        imageAlt: clean(item.imageAlt, 160),
        link: safeUrl(item.link),
        body: String(item.body == null ? '' : item.body).slice(0, 40000),
        date: /^\d{4}-\d{2}-\d{2}$/.test(String(item.date || '')) ? String(item.date) : '',
        published: item.published !== false
      };
    });
  }

  /* ------------------------------------------------------------ backends  */

  const serverBackend = {
    label: 'server',
    loadPosts: async () => (await call('posts', null, 'GET')).posts || [],
    savePosts: async (list) => {
      const result = await call('save', { posts: list });
      return { posts: result.posts, git: result.git };
    },
    upload: async (filename, dataUrl) => (await call('upload', { filename, data: dataUrl })).path,
    signOut: async () => { try { await call('logout'); } catch (err) { /* the cookie expires regardless */ } }
  };

  function githubBackend(token, repo, branch) {
    let postsSha = null;

    const contents = (path) =>
      GITHUB + '/repos/' + repo + '/contents/' + path.split('/').map(encodeURIComponent).join('/');

    async function api(url, init) {
      let response;
      try {
        /* no-store: GitHub lets browsers keep a read for 60s. Reloading the
           admin within that minute would otherwise show the list from before
           the last save — and the next save would fail on the stale sha. */
        response = await fetch(url, Object.assign({ cache: 'no-store' }, init, {
          headers: Object.assign({
            'Authorization': 'Bearer ' + token,
            'Accept': 'application/vnd.github+json',
            'X-GitHub-Api-Version': '2022-11-28'
          }, (init && init.headers) || {})
        }));
      } catch (err) {
        throw new Error('Could not reach GitHub. Check your connection.');
      }

      if (response.status === 401) throw signInAgain('GitHub rejected the token. It may have expired.');
      if (response.status === 403 && init && init.method === 'PUT') {
        throw new Error('GitHub refused the write. This token can read the repository but not ' +
          'write to it — give it "Contents: Read and write" on ' + repo + '.');
      }
      if (response.status === 409) {
        throw new Error('Someone else changed the posts file since this page loaded. ' +
          'Reload the page and make the change again.');
      }
      if (!response.ok) {
        let detail = '';
        try { detail = (await response.json()).message || ''; } catch (err) { /* not JSON */ }
        throw new Error('GitHub ' + response.status + (detail ? ': ' + detail : ''));
      }
      return response.status === 204 ? null : response.json();
    }

    function signInAgain(message) {
      const error = new Error(message);
      error.status = 401;
      return error;
    }

    async function put(path, base64, message, sha) {
      const body = { message, content: base64, branch };
      if (sha) body.sha = sha;
      return api(contents(path), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
    }

    return {
      label: 'direct',
      repo,

      loadPosts: async () => {
        let file;
        try {
          file = await api(contents(POSTS_PATH) + '?ref=' + encodeURIComponent(branch));
        } catch (err) {
          /* A repository with no posts file yet is a fresh start, not a fault. */
          if (/GitHub 404/.test(err.message)) { postsSha = null; return []; }
          throw err;
        }
        postsSha = file.sha;

        let parsed;
        try {
          parsed = JSON.parse(fromBase64(file.content).replace(/^﻿/, ''));
        } catch (err) {
          throw new Error(POSTS_PATH + ' in the repository is not valid JSON: ' + err.message);
        }
        return normalise(parsed && parsed.posts);
      },

      /* Proves the token may write without writing anything: a deliberately
         stale sha gets as far as the comparison and comes back 409, while a
         read-only token is turned away with 403 before that. Only safe once
         the file is known to exist — otherwise this would create it. */
      checkCanWrite: async () => {
        if (!postsSha) return;
        try {
          await put(POSTS_PATH, toBase64('probe'), 'permission probe', '0'.repeat(40));
        } catch (err) {
          if (/changed the posts file/.test(err.message)) return;   /* 409 — can write */
          throw err;
        }
      },

      savePosts: async (list) => {
        const kept = normalise(list);
        const payload = { updatedAt: new Date().toISOString(), posts: kept };
        const written = await put(
          POSTS_PATH,
          toBase64(JSON.stringify(payload, null, 2) + '\n'),
          'Blog: update posts from the admin page',
          postsSha
        );
        postsSha = written && written.content ? written.content.sha : postsSha;
        return { posts: kept, git: { committed: true, pushed: true } };
      },

      upload: async (filename, dataUrl) => {
        const match = /\.([A-Za-z0-9]+)$/.exec(filename || '');
        const extension = match && { jpg: 'jpg', jpeg: 'jpg', png: 'png', webp: 'webp', gif: 'gif', svg: 'svg' }[match[1].toLowerCase()];
        if (!extension) throw new Error('Use a .jpg, .png, .webp, .gif or .svg image.');

        const stem = slugify(String(filename).replace(/\.[^.]+$/, ''), 'image');
        const path = 'assets/img/blog/' + stem + '-' + Date.now().toString(36) + '.' + extension;

        await put(path, String(dataUrl).replace(/^data:[^,]*,/, ''), 'Blog: add image ' + path, null);
        return path;
      },

      signOut: async () => { forgetToken(); }
    };
  }

  /* ----------------------------------------------------------- the vault  */

  /* data/admin-key.json holds the GitHub token encrypted with the admin
     password. The file is public — this repository is — so everything rests
     on the password and on the cost of each guess. Both are fixed when
     set-admin-password.js writes the file; this end only reads them. */

  const fromB64 = (value) => Uint8Array.from(atob(value), ch => ch.charCodeAt(0));

  async function loadVault() {
    try {
      const response = await fetch(VAULT_PATH + '?v=' + Date.now(), { cache: 'no-store' });
      if (!response.ok) return null;
      const file = await response.json();
      return file && file.token && file.salt && file.iv ? file : null;
    } catch (err) {
      return null;
    }
  }

  async function unlock(vault, password) {
    if (!window.crypto || !window.crypto.subtle) {
      throw new Error('This browser cannot decrypt the sign-in file. Use a current browser over https.');
    }

    const material = await crypto.subtle.importKey(
      'raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']
    );
    const key = await crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt: fromB64(vault.salt), iterations: vault.iterations || 600000, hash: 'SHA-256' },
      material,
      { name: 'AES-GCM', length: 256 },
      false,
      ['decrypt']
    );

    let plain;
    try {
      plain = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: fromB64(vault.iv) }, key, fromB64(vault.token)
      );
    } catch (err) {
      /* AES-GCM fails to authenticate rather than returning rubbish, so a
         failure here means the key was wrong, which means the password was. */
      throw new Error('That password is not right.');
    }
    return new TextDecoder().decode(plain);
  }

  /* ------------------------------------------------------- token storage  */

  /* Kept for the same eight hours the server-side session cookie lasts, so
     a token left on a browser does not stay usable indefinitely. */
  function rememberToken(token) {
    try {
      localStorage.setItem(TOKEN_KEY, JSON.stringify({
        token,
        expires: Date.now() + SESSION_HOURS * 60 * 60 * 1000
      }));
    } catch (err) { /* private mode */ }
  }

  function storedToken() {
    let raw;
    try { raw = localStorage.getItem(TOKEN_KEY); } catch (err) { return ''; }
    if (!raw) return '';

    try {
      const held = JSON.parse(raw);
      if (!held || !held.token || !(held.expires > Date.now())) { forgetToken(); return ''; }
      return held.token;
    } catch (err) {
      forgetToken();
      return '';
    }
  }

  function forgetToken() {
    try { localStorage.removeItem(TOKEN_KEY); } catch (err) { /* nothing to clear */ }
  }

  /* ---------------------------------------------------------------- chrome */

  function say(message, tone) {
    statusEl.textContent = message || '';
    statusEl.className = 'bar-status' + (tone ? ' ' + tone : '');
  }

  const markDirty = () => { dirty = true; };

  addEventListener('beforeunload', (event) => {
    if (!dirty) return;
    event.preventDefault();
    event.returnValue = '';
  });

  /* -------------------------------------------------------------- model */

  const blankPost = () => ({
    id: 'new-' + (++serial) + '-' + Date.now().toString(36),
    slug: '',
    title: '',
    tag: '',
    excerpt: '',
    image: '',
    imageAlt: '',
    link: '',
    body: '',
    date: '',
    published: true
  });

  /* ---------------------------------------------------------------- view */

  function summarise(post) {
    const bits = [];
    if (post.tag) bits.push(post.tag);
    if (post.date) bits.push(post.date);
    if (post.link) bits.push('links out');
    else if (String(post.body || '').trim()) bits.push('has an article page');
    else bits.push('card only');
    return bits.join(' · ');
  }

  function paintHead(row, post) {
    row.querySelector('.row-title').textContent = post.title || 'Untitled post';
    row.querySelector('.row-sub').textContent = summarise(post);

    const pill = row.querySelector('[data-role="state"]');
    pill.textContent = post.published ? 'Published' : 'Draft';
    pill.classList.toggle('draft', !post.published);
    row.classList.toggle('draft', !post.published);
  }

  function paintThumb(row, post) {
    const thumb = row.querySelector('[data-role="thumb"]');
    const img = thumb.querySelector('img');
    const value = String(post.image || '').trim();
    if (value) {
      img.src = value;
      thumb.hidden = false;
    } else {
      img.removeAttribute('src');
      thumb.hidden = true;
    }
  }

  function buildRow(post, index) {
    const row = template.content.firstElementChild.cloneNode(true);
    const body = row.querySelector('.row-body');
    const chev = row.querySelector('.chev');

    row.dataset.id = post.id;

    /* bind every field to the post object */
    row.querySelectorAll('[data-field]').forEach(input => {
      const key = input.dataset.field;
      if (input.type === 'checkbox') input.checked = post[key] !== false;
      else input.value = post[key] == null ? '' : post[key];

      input.addEventListener('input', () => {
        post[key] = input.type === 'checkbox' ? input.checked : input.value;
        markDirty();
        if (key === 'title' || key === 'tag' || key === 'date' || key === 'link' || key === 'body') paintHead(row, post);
        if (key === 'image') paintThumb(row, post);
      });
      if (input.type === 'checkbox') {
        input.addEventListener('change', () => {
          post.published = input.checked;
          markDirty();
          paintHead(row, post);
        });
      }
    });

    const setOpen = (shouldOpen) => {
      body.hidden = !shouldOpen;
      row.classList.toggle('open', shouldOpen);
      chev.setAttribute('aria-expanded', String(shouldOpen));
      if (shouldOpen) open.add(post.id); else open.delete(post.id);
    };
    setOpen(open.has(post.id));

    row.querySelectorAll('[data-act="toggle"]').forEach(el => {
      el.addEventListener('click', () => setOpen(body.hidden));
    });

    row.querySelector('[data-act="up"]').disabled = index === 0;
    row.querySelector('[data-act="down"]').disabled = index === posts.length - 1;

    row.querySelector('[data-act="up"]').addEventListener('click', () => move(index, -1));
    row.querySelector('[data-act="down"]').addEventListener('click', () => move(index, 1));
    row.querySelector('[data-act="delete"]').addEventListener('click', () => remove(index, post));
    row.querySelector('[data-act="upload"]').addEventListener('change', (event) => upload(event, row, post));

    paintHead(row, post);
    paintThumb(row, post);
    return row;
  }

  function render() {
    listEl.textContent = '';
    posts.forEach((post, index) => listEl.appendChild(buildRow(post, index)));
    const published = posts.filter(p => p.published !== false).length;
    countEl.textContent = posts.length === 0
      ? 'Nothing here yet.'
      : posts.length + (posts.length === 1 ? ' article' : ' articles') +
        ' · ' + published + ' published · ' + (posts.length - published) + ' draft';
  }

  /* ------------------------------------------------------------- actions */

  function move(index, delta) {
    const target = index + delta;
    if (target < 0 || target >= posts.length) return;
    const [item] = posts.splice(index, 1);
    posts.splice(target, 0, item);
    markDirty();
    render();
  }

  function remove(index, post) {
    const name = post.title || 'this untitled article';
    if (!confirm('Delete “' + name + '”?\n\nIt is removed from the blog when you press Save & publish.')) return;
    posts.splice(index, 1);
    open.delete(post.id);
    markDirty();
    render();
    say('Deleted “' + name + '”. Press Save & publish to make it final.');
  }

  function add() {
    const post = blankPost();
    posts.unshift(post);
    open.add(post.id);
    markDirty();
    render();
    const first = listEl.querySelector('input[data-field="title"]');
    if (first) first.focus();
  }

  function upload(event, row, post) {
    const input = event.target;
    const file = input.files && input.files[0];
    if (!file) return;

    if (file.size > MAX_IMAGE_BYTES) {
      say('That image is ' + Math.round(file.size / 1024) + 'KB. The limit is 3MB — resize it first.', 'bad');
      input.value = '';
      return;
    }

    say('Uploading ' + file.name + '…', 'busy');
    const reader = new FileReader();

    reader.onload = async () => {
      try {
        const path = await backend.upload(file.name, reader.result);
        post.image = path;
        row.querySelector('[data-field="image"]').value = path;
        paintThumb(row, post);
        markDirty();
        say('Uploaded ' + path + '. Press Save & publish when you are done.', 'ok');
      } catch (err) {
        say(err.message, 'bad');
        if (err.status === 401) showGate('Your session expired. Sign in again.');
      } finally {
        input.value = '';
      }
    };

    reader.onerror = () => { say('That file could not be read.', 'bad'); input.value = ''; };
    reader.readAsDataURL(file);
  }

  async function save() {
    const button = document.getElementById('save-btn');
    const untitled = posts.filter(p => !String(p.title || '').trim()).length;
    if (untitled && !confirm(untitled + ' article(s) have no title and will be saved as “Untitled post”. Continue?')) return;

    button.disabled = true;
    say('Saving…', 'busy');

    try {
      const result = await backend.savePosts(posts);
      posts = result.posts;
      dirty = false;
      render();

      /* Tells any blog tab open in this browser to fetch the new posts now
         (blog-render.js listens for this key). */
      try { localStorage.setItem('gq-blog-saved', String(Date.now())); } catch (err) { /* private mode */ }

      /* The local store reports back what git actually managed to do, which
         may be less than a clean commit-and-push. */
      if (result.git && !result.git.pushed) {
        say('Saved. ' + result.git.note, result.git.committed ? 'busy' : 'bad');
      } else {
        say('Saved. Open blog pages update by themselves within moments.', 'ok');
      }
    } catch (err) {
      say(err.message, 'bad');
      if (err.status === 401) showGate('Your session expired. Sign in again.');
    } finally {
      button.disabled = false;
    }
  }

  async function load() {
    say('Loading articles…', 'busy');
    try {
      posts = await backend.loadPosts();
      dirty = false;
      render();
      say('');
    } catch (err) {
      if (err.status === 401) return showGate(err.message || 'Please sign in.');
      render();
      say(err.message, 'bad');
    }
  }

  /* --------------------------------------------------------------- gates */

  function showGate(message) {
    app.hidden = true;
    gate.hidden = false;
    dirty = false;
    loginMsg.textContent = message || '';
    loginMsg.className = 'note' + (message ? ' bad' : '');

    const field = mode === 'direct' ? tokenInput : passwordInput;   /* 'vault' uses the password field */
    if (field) { field.value = ''; field.focus(); }
  }

  function showApp() {
    gate.hidden = true;
    app.hidden = false;
    load();
  }

  async function signInWithPassword() {
    await call('login', { password: passwordInput.value });
    passwordInput.value = '';
    backend = serverBackend;
    showApp();
  }

  async function signInWithToken(token, remember) {
    const candidate = githubBackend(token, config.repo, config.branch);

    /* Load before adopting it, so a bad token fails at the gate rather than
       dropping someone into an editor that cannot read or write anything. */
    const loaded = await candidate.loadPosts();
    await candidate.checkCanWrite();

    if (remember) rememberToken(token); else forgetToken();

    backend = candidate;
    posts = loaded;
    dirty = false;
    if (tokenInput) tokenInput.value = '';
    loginMsg.textContent = '';

    gate.hidden = true;
    app.hidden = false;
    render();
    say('');
  }

  loginForm.addEventListener('submit', async (event) => {
    event.preventDefault();

    /* Each mode has its own submit button; only one of them is on screen. */
    const button = mode === 'direct' ? tokenBtn : loginBtn;
    /* 'vault' uses the password field, so it uses that field's button too. */
    if (button) button.disabled = true;
    loginMsg.className = 'note';
    loginMsg.textContent = 'Checking…';

    try {
      if (mode === 'vault') {
        const password = String(passwordInput.value || '');
        if (!password) throw new Error('Enter the password to sign in.');
        loginMsg.textContent = 'Unlocking…';
        const token = await unlock(vault, password);
        passwordInput.value = '';
        await signInWithToken(token, true);
      } else if (mode === 'direct') {
        const token = String(tokenInput.value || '').trim();
        if (!token) throw new Error('Paste a GitHub token to sign in.');
        await signInWithToken(token, !rememberInput || rememberInput.checked);
      } else {
        await signInWithPassword();
      }
    } catch (err) {
      loginMsg.className = 'note bad';
      loginMsg.textContent = err.message;
    } finally {
      if (button) button.disabled = false;
    }
  });

  document.getElementById('logout-btn').addEventListener('click', async () => {
    if (dirty && !confirm('You have unsaved changes. Sign out anyway?')) return;
    if (backend) await backend.signOut();
    backend = null;
    showGate('Signed out.');
  });

  document.getElementById('save-btn').addEventListener('click', save);
  document.getElementById('add-btn').addEventListener('click', add);

  /* Ctrl/Cmd+S saves, the way every editor does. */
  addEventListener('keydown', (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's' && !app.hidden) {
      event.preventDefault();
      save();
    }
  });

  /* The footer line should say what saving will really do here, which is not
     the same in each of the three arrangements. */
  function describeStore(state) {
    const note = document.getElementById('store-note');
    if (!note) return;

    if (mode === 'direct' || mode === 'vault') {
      note.textContent = 'Saving commits data/posts.json to ' + config.repo +
        ' straight from this browser, which triggers a redeploy. The live blog ' +
        'updates within about a minute.';
    } else if (state && state.store === 'server') {
      note.textContent = 'Saving updates the live blog straight away — no upload or redeploy needed.';
    } else if (state && state.store === 'local') {
      note.textContent = state.autoPush
        ? 'Saving writes data/posts.json, commits it and pushes. The live blog updates about a minute later.'
        : 'Saving writes data/posts.json only (GIT_AUTOPUSH=0). Commit and push it yourself to publish.';
    } else {
      note.textContent = 'Saving commits data/posts.json to ' + ((state && state.repo) || 'the repository') +
        ', which triggers a redeploy. The live blog updates within about a minute.';
    }
  }

  /* ---------------------------------------------------------------- boot */

  /* Filled in from the server when it answers, so the repository is not
     hard-coded in two places. These are the fallbacks for when it does not. */
  const config = { repo: 'Athul9544/Gqtraining-', branch: 'main' };
  let vault = null;

  function showPasswordField(why) {
    document.getElementById('setup').hidden = true;
    document.getElementById('login-fields').hidden = false;
    const note = document.getElementById('setup-why');
    if (note) note.textContent = why || '';
  }

  /* No server password and no encrypted token file: the only thing left is to
     paste a GitHub token by hand. */
  function enterDirectMode(why) {
    mode = 'direct';
    document.getElementById('setup').hidden = false;
    document.getElementById('login-fields').hidden = true;
    document.getElementById('setup-why').textContent = why || '';
    describeStore(null);
  }

  /* Falls back one step at a time: a server that checks the password, then an
     encrypted token the browser unlocks with it, then a pasted token. */
  async function withoutServerPassword(why) {
    vault = await loadVault();

    if (vault) {
      mode = 'vault';
      if (vault.repo) config.repo = vault.repo;
      if (vault.branch) config.branch = vault.branch;
      describeStore(null);
      showPasswordField('');
      return tryStoredToken();
    }

    enterDirectMode(why);
    return tryStoredToken();
  }

  (async function boot() {
    let state = null;

    try {
      state = await call('session', null, 'GET');
      if (state.repo) config.repo = state.repo;
      if (state.branch) config.branch = state.branch;
    } catch (err) {
      /* No admin API at all. */
      return withoutServerPassword('This deployment has no admin API, so sign-in goes through GitHub.');
    }

    if (state.signedIn) {
      backend = serverBackend;
      describeStore(state);
      return showApp();
    }

    if (state.configured) {
      mode = 'server';
      backend = serverBackend;
      describeStore(state);
      showPasswordField('');
      return showGate('');
    }

    return withoutServerPassword('This deployment has no ' + state.missing.join(' or ') +
      ' set, so sign-in goes through GitHub instead.');
  })();

  /* Somebody who ticked "stay signed in" should not have to paste the token
     again every time. A token that no longer works just lands them back on
     the gate with the reason. */
  async function tryStoredToken() {
    const token = storedToken();
    if (!token) return showGate('');

    loginMsg.className = 'note';
    loginMsg.textContent = 'Signing in…';
    gate.hidden = false;

    try {
      await signInWithToken(token, true);
      loginMsg.textContent = '';
    } catch (err) {
      forgetToken();
      showGate(err.message);
    }
  }
})();
