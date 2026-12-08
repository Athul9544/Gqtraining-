# Golden Qube — gqtraining.vercel.app

Marketing site for Golden Qube, an AI digital marketing training academy.
Static HTML, CSS and vanilla JavaScript — no framework and no build step.

## Pages

| File | Page |
|---|---|
| `index.html` | Home |
| `training.html` | Students, freshers and professionals |
| `business.html` | Business owners |
| `blog.html` | Blog |
| `post.html` | A single article, chosen by `?p=<slug>` |
| `contact.html` | Contact |
| `admin.html` | Password-protected blog manager (not linked from the site) |

`styles.css` and `script.js` are shared by the public pages. Styles for the
Students page are prefixed `tp-` and those for the Business Owners page `bo-`,
so neither can affect the rest of the site. The admin page
is deliberately separate — it loads only `admin.css` and `admin.js`.

## Running it

Any static file server will do:

```bash
python -m http.server 8080
```

Then open <http://localhost:8080/>.

One thing will not work locally: the Google reviews in Learner Stories. That
needs the serverless function below, which only runs on Vercel. The page falls
back to the testimonials written into the HTML, which is the intended
behaviour when the API is unavailable.

## Google reviews

`api/reviews.js` is a Vercel serverless function that fetches reviews from the
Google Places API. The key never reaches the browser. Set these on the Vercel
project before it will return anything:

- `GOOGLE_PLACES_API_KEY` — a key with **Places API (New)** enabled
- `GOOGLE_PLACE_ID` — the place ID of the Golden Qube listing

It caches for an hour at the CDN edge and keeps the last good response to serve
during an outage, so the section never empties out.

Note: the Places API returns at most 5 reviews and Google chooses which.

## Blog admin

`admin.html` manages the articles on the blog page. It is not linked from
anywhere on the site and is excluded in `robots.txt`; reach it at
`/admin.html`.

**How the pieces fit together**

- `data/posts.json` is the only source of truth for the blog.
- `blog-render.js` reads that file on `blog.html` and `post.html`. It runs in
  the browser with no server involved.
- `api/admin.js` handles login and writes. Either way the result is a commit
  that changes `data/posts.json`, which triggers a Vercel deploy — so the live
  blog updates roughly a minute after you press save.
- Uploaded images go to `assets/img/blog/` in the same commit.

There are two ways it can store a save, chosen by `BLOG_STORE`:

| Store | Used by | How it publishes |
|---|---|---|
| `local` | `dev-server.js` on your machine | Writes the files to the working copy, then `git add`, `commit`, `push`. Needs **no GitHub token** — git is already authenticated. |
| `github` | the admin hosted on Vercel | Commits through the GitHub Contents API, because there is no working copy there. |

**Running the admin on your own machine (the way it works today)**

```bash
node dev-server.js
```

Then open <http://localhost:4321/admin.html> and sign in. Saving writes
`data/posts.json`, commits and pushes it, and the public blog follows the
deploy about a minute later. Only the admin screen is local; visitors see the
normal live site.

The only value it needs is `ADMIN_PASSWORD` in `.env.local`, which is already
there. Set `GIT_AUTOPUSH=0` if you would rather it wrote the files and left
committing to you.

**Environment variables** (Vercel → Settings → Environment Variables, or
`.env.local` for the local server above)

| Name | Required | What it is |
|---|---|---|
| `ADMIN_PASSWORD` | yes | The login password |
| `BLOG_STORE` | no | `local` or `github`. `dev-server.js` sets `local`; elsewhere it defaults to `github` |
| `GIT_AUTOPUSH` | no | `local` store only. `0` writes the files without committing |
| `GITHUB_TOKEN` | github store only | Fine-grained PAT, **Contents: Read and write** on this repo |
| `GITHUB_REPO` | no | Defaults to `Athul9544/Gqtraining-` |
| `GITHUB_BRANCH` | no | Defaults to `main` |
| `ADMIN_SESSION_SECRET` | no | Signs session cookies; falls back to `ADMIN_PASSWORD` |

Redeploy after adding them — environment variables are only picked up by a new
deployment.

**The three ways the admin can sign in**

The page picks the best one the deployment can support, falling back a step at
a time. Nothing is configured anywhere — it works it out on load.

| Mode | When | How you sign in |
|---|---|---|
| `server` | `ADMIN_PASSWORD` is set on the deployment | Password, checked on the server, HttpOnly session cookie. Used by `dev-server.js`. |
| `vault` | no server password, but `data/admin-key.json` exists | Password, which decrypts the GitHub token **in the browser**. Used by the live site. |
| `direct` | neither | Paste a fine-grained GitHub token by hand. |

`vault` and `direct` both publish by committing through the GitHub Contents
API straight from the browser, so the deployment holds no secret at all. That
is what lets the hosted admin work while Vercel refuses to store environment
variables.

**How `vault` mode works, and what it costs**

`set-admin-password.js` encrypts the GitHub token with the admin password —
PBKDF2-SHA256 at 600,000 rounds, then AES-256-GCM — and writes the ciphertext
to `data/admin-key.json`, which is committed like any other file.

```bash
node set-admin-password.js                  # uses ADMIN_PASSWORD from .env.local
node set-admin-password.js "a new password" # changes it
```

Then commit and push `data/admin-key.json`.

**This repository is public, so that ciphertext is public.** Anyone may
download it and guess passwords against it offline, as fast as their hardware
allows, and no rate limit can stop them — there is no server in the path to do
the limiting. The 600,000 rounds make each guess cost real time, but *the
password is the whole of the remaining security*. Use a long one that is not
used anywhere else and does not contain the brand name. The script scores what
you give it and says so when it is weak.

If the password ever leaks, revoke the GitHub token — that makes
`admin-key.json` useless to whoever holds it — then issue a new token, put it
in `.env.local`, and run the script again.

Other notes on both browser modes:

- The decrypted token is held in `localStorage` under `gq_admin_token` for
  eight hours, the same life as the server-side session cookie, then expires.
  **Sign out** clears it immediately.
- Sign-in proves the token can write before letting anyone in, using a PUT
  with a deliberately stale sha: a token that may write gets as far as the sha
  comparison and comes back 409, while a read-only one is refused 403 first.
  Neither writes anything.
- The token is sent to github.com only — never to the site itself.
- The page is `noindex, nofollow`.

Setting `ADMIN_PASSWORD` and `GITHUB_TOKEN` on the deployment switches it back
to `server` mode automatically, with no code change. That is the better
arrangement wherever it is available, because the password is then checked on
a server that can rate-limit it, and the ciphertext stops mattering.

**How the password is handled.** It exists only as a Vercel environment
variable. The browser posts an attempt to `/api/admin`, the server compares it
with a constant-time hash check and replies with an HttpOnly, Secure,
SameSite=Strict cookie signed with HMAC-SHA256. No page, script or committed
file contains the password, and the session cookie cannot be read by
JavaScript. Repeated failures from one address are throttled.

Changing the password is a one-field edit in Vercel followed by a redeploy.
That also invalidates every existing session, because the cookie signature is
derived from it.

**What a post can contain.** Title, tag, date, a short description for the
card, an image, alt text, article text, and an optional external link. Leave
the article text empty and set an external link to make "Read More" point
somewhere else; leave both empty and the card simply has no link. Untick
*Published* to keep a post off the blog as a draft.

Article text takes a small, deliberately limited subset of Markdown — `##`
headings, `-` bullets, `**bold**`, `*italic*` and `[text](url)`. Everything
else is rendered as plain text, so a post can never inject HTML into the page.

## Deploying

```bash
vercel deploy --prod
vercel alias set <deployment-url> gqtraining.vercel.app
```

## Still to do

- **The hosted admin needs two environment variables.** The local admin works
  today — `start-admin.cmd`, sign in, edit, Save & publish. The hosted one at
  `gqtraining-ruby.vercel.app/admin.html` loads and its API answers, but
  `/api/admin?action=session` reports `missing: ["ADMIN_PASSWORD",
  "GITHUB_TOKEN"]`, so it shows the setup screen instead of a login box.

  Both values are already in `.env.local`. Run `setup-hosted-admin.cmd` to
  send them to Vercel and redeploy — it refuses to start unless the GitHub
  token can actually write, so it cannot leave you with an admin that signs in
  and then fails on save. To do it by hand instead: Vercel → the `training`
  project → Settings → Environment Variables (Production), then redeploy.

  **This is currently blocked by Vercel, not by the project.** Adding either
  variable is refused with *"Your Team exceeded our fair use limits and has
  been blocked."* Reading from the Vercel API works, and deploys from GitHub
  work — only writes are refused, which is why the site serves normally and
  the block is easy to miss. `athul9544s-projects` is the only team on the
  account, so there is no other scope to deploy under. Settle it at
  vercel.com/dashboard, then run `setup-hosted-admin.cmd` again.

  **The hosted admin works anyway, through direct mode** (below), so this is
  no longer blocking. Setting the variables would switch it back to the
  server-side password, which is the nicer arrangement, but nothing waits on
  it.
- ~~The GitHub token can read but not write.~~ **Fixed** — the token now has
  **Contents: Read and write**, confirmed by a probe that sends a deliberately
  stale sha (a write-capable token answers 409; a read-only one answers 403).
- The floating WhatsApp button on `index.html`, `training.html` and `blog.html`
  still points at the placeholder `wa.me/910000000000`. It was removed from
  `contact.html`.
- `aiqube.team@gmail.com` is still the Enrol Now address on `index.html` and
  `blog.html`; the contact page now uses `info@goldenqube.com`.
- A form endpoint. The contact form and the footer subscribe both validate
  input and show a confirmation, but nothing is actually sent anywhere.
- Learner Stories testimonials are placeholder copy with stock photography.
  See `assets/img/CREDITS.txt`.
- `assets/logos/CREDITS.txt` lists logo sources and the one tool still using a
  lettered tile instead of a real logo.
