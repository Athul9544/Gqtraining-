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

`styles.css` and `script.js` are shared by every page. Styles for the Students
page are prefixed `tp-` and those for the Business Owners page `bo-`, so
neither can affect the rest of the site.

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

## Blog posts

`data/posts.json` is the only source of truth for the blog. `blog-render.js`
reads it on `blog.html` and `post.html`, in the browser, with no server
involved. Edit the file, commit it, push — Vercel redeploys and the blog
updates about a minute later.

There used to be a password-protected admin page that wrote this file through
the GitHub API. It was removed; `git log` has it if it is ever wanted back.

**The shape of a post**

```json
{
  "id": "unique-id",
  "slug": "used-in-the-url",
  "title": "How Marketers Actually Use AI Every Day",
  "tag": "AI Marketing",
  "excerpt": "One or two lines shown on the card.",
  "image": "assets/img/example.jpg",
  "imageAlt": "",
  "link": "",
  "body": "",
  "date": "2026-11-23",
  "published": true
}
```

- `published: false` keeps a post off the blog as a draft.
- Leave `body` empty and set `link` to send "Read More" somewhere else;
  leave both empty and the card simply has no link.
- `image` paths must start with `assets/` or `data/`, or be a full
  `https://` URL. Anything else is ignored, so a post can never become a
  `javascript:` link.
- Order in the file is the order on the page.
- Save the file as **UTF-8**. Writing it from PowerShell with `Set-Content`
  has corrupted the dashes before now.

`body` takes a small, deliberately limited subset of Markdown — `##`
headings, `-` bullets, `**bold**`, `*italic*` and `[text](url)`. Everything
else renders as plain text, so a post can never inject HTML into the page.

## Deploying

```bash
vercel deploy --prod
vercel alias set <deployment-url> gqtraining.vercel.app
```

## Still to do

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
