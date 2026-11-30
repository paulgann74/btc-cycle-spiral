# Bitcoin Cycle Lab

A static cycle clock for Bitcoin: live price, the 1,434-day low-to-low lap, and the Nov 21, 2026 candidate low (day 1,461).

Live site: https://paulgann74.github.io/btc-cycle-spiral/

The page is static (`index.html`, `app.js`, `styles.css`, `data.json`). The browser fetches live Coinbase prices, so `data.json` is the embedded history, not a live feed.

## Update later

From a machine that has this repo and a fresh copy of the site files:

```bash
cp path/to/site/index.html path/to/site/app.js path/to/site/styles.css path/to/site/data.json .
git add -A
git commit -m "Update cycle site"
git push origin main
```

GitHub Pages rebuilds from the `main` branch root in about a minute.
