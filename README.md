# xz 27

Static game site for GitHub Pages (ported from the Google Apps Script version).

## Deploy
1. Create a GitHub repo and upload everything in this folder (keep `.nojekyll`).
2. **Settings → Pages → Build and deployment**: Source = *Deploy from a branch*, branch = `main`, folder = `/ (root)`.
3. Open `https://<your-username>.github.io/<repo>/` after a minute or two.

## Changing the default game sources
Edit `sources.json`. Each entry: `label`, `owner`, `repo`, `branch`, `folder` (folder can be `""`).
Visitors can also add their own repos from **My games & sources** (saved in their browser only).

## How it differs from the Apps Script version
- No server. Game lists come straight from the GitHub API (cached 6 h in the browser; falls back to jsDelivr if GitHub rate-limits).
- **No admin password.** A password in front-end code can't protect anything, so it was removed.
  Games you upload (HTML, folder, Python, Flash) are stored in *your own browser* (IndexedDB), not shared with other visitors.
  To share a game with everyone, add it to a GitHub repo and list that repo in `sources.json`.
- Repos can contain `.html` games, `.swf` Flash games and `.py` Python games; they show up automatically.
- Python games run with Pyodide, Flash games with Ruffle (both loaded from jsDelivr).

## Files
`index.html` · `style.css` · `app.js` (all site logic) · `runners.js` (Python/Flash runner pages) · `sources.json` · `.nojekyll`
