# Contributing

Small fixes and new device support are welcome.

- **Try your change without a real house:** `node tools/build-demo.mjs`, then open `docs/demo/index.html` through any static server. The demo runs the real panel on sample data.
- **Keep it light:** no dependencies, plain ES5 JavaScript in `public/index.html` (the Kindle browser is old), no animation.
- **Never commit** `.env`, `config.json` or screenshots of your own home. Use made-up names like "Living room".
- Open an issue first for anything big.
