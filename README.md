# u1artifacts

A private showcase of Claude artifacts, hosted on Vercel.

- **Gallery** (`/`) – password protected, lists every artifact with a "Copy share link" button.
- **Artifacts** (`/a/<slug>`) – each one is either
  - **public**: anyone with the link can view, or
  - **private**: needs its access code, e.g. `/a/sales-dashboard?code=KW4D57W2`.
    The code is removed from the address bar after the first visit, and a cookie remembers it for 30 days.

## Add artifacts

1. Save the artifact as a `.html` file into `inbox/`.
2. Run:
   ```powershell
   npm run sync
   ```
   Every file in `inbox/` is imported as **private** and its share link is printed.
3. Push, and Vercel deploys it:
   ```powershell
   git add -A; git commit -m "Add artifacts"; git push
   ```

Or add a single file with options:

```powershell
npm run add -- C:\path\to\file.html --title "Q4 Dashboard" --desc "New filters + dark mode" --public
```

Re-adding a file with the same name **updates** it and keeps its code, so links you already sent keep working.

## Other commands

| Command | What it does |
|---|---|
| `npm run list` | Show every artifact and its share link |
| `npm run rotate -- <slug>` | New access code; old links stop working |
| `npm run visibility -- <slug> public` | Switch to public (or `private`) |
| `npm run remove -- <slug>` | Delete an artifact |

Run `git push` after any of them.

## One-time Vercel setup

1. In Vercel, choose **Add New → Project** and import `euanthieu/u1artifacts`. Leave the defaults (`vercel.json` already configures everything).
2. Under **Settings → Environment Variables**, add:
   - `GALLERY_PASSWORD`: the gallery password
   - `SESSION_SECRET`: a long random string (generate one with `node -e "console.log(crypto.randomBytes(32).toString('hex'))"`)
3. Redeploy. If your URL isn't `u1artifacts.vercel.app`, change `siteUrl` in `artifacts.json`.
4. Share links that use the production domain (`*.vercel.app` or a custom domain). Preview deployment URLs sit behind Vercel's own login by default. If your boss sees a Vercel login page, either use the production link or check **Settings → Deployment Protection**.

## How it works

- `artifacts.json` stores titles, visibility and codes. It sits outside `public/`, so it is never served. It is only bundled into `middleware.js`.
- `middleware.js` (Vercel Routing Middleware) runs before every request to `/` and `/a/*` and checks the password or code.
- `scripts/build.mjs` generates the gallery (`public/index.html`) at deploy time.
- **Keep this GitHub repo private.** The access codes are stored in it.

## Upload from the gallery page

The gallery has an **Add an artifact** box: drop an `.html` file (or a folder for pages with images, up to about 4 MB), set title, code and visibility, and press **Publish**. The page commits it to GitHub through `api/upload.js` and Vercel redeploys within a minute.

Each gallery card has a **Public link** switch. Turning it on makes the plain link work without a code; turning it off brings the code back (same code as before). It commits `artifacts.json` through `api/visibility.js`, and the change is live after the next deploy, about a minute.

Claude artifact links can't be downloaded by the site (they need your Claude login), so pasting one gives you a `/publish-artifact` command to run in Claude Code instead.

One-time setup: create a GitHub **fine-grained personal access token** limited to this repository with **Contents: Read and write**, and add it in Vercel as the `GITHUB_TOKEN` environment variable, then redeploy.
