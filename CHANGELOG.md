# Changelog

## 0.1.0 (first release)

### New
- **Setup page.** With no `config.json`, open `http://<server>:8190/setup`, tick your air conditioners, lock, vacuum, cameras and routines, and press Save. No file editing for the basics.
- **Ready-made Docker image** (`ghcr.io/kingstonbenjamin/inkhouse`) and a new `compose.yaml` that uses it. Settings now live in `./data/config.json`.
- **Washer.** Tile, sheet and 3-step wizard (program, temperature and spin, start) with Pause and Stop, Start usual and Same as last. Try it in the live demo.
- Demo, screenshots and README now include the washer.

### Fixed
- The running washer program shows a friendly name ("Towels") instead of Home Assistant's long internal name.
- Start usual / Same as last are hidden when their helpers are not configured.

### Upgrading from the earlier, unnumbered version
1. Stop the old container.
2. Create `data/` next to `compose.yaml` and move your `config.json` into it.
3. Replace `compose.yaml` with the new one (keep your `.env`), then `docker compose up -d`.
4. Running without Docker? Nothing changes: `node server.js` still reads `./config.json`.
