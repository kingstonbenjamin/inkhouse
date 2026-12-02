# Security

Inkhouse can unlock a door and switch things in your home, so please report problems privately.

- **Report a vulnerability:** use GitHub's "Report a vulnerability" button on the Security tab of this repository. Please do not open a public issue for it.
- **What is protected:** the Kindle never sees your Home Assistant token; the proxy only reads and acts on the entities listed in `config.json`. See "How it stays safe" in the README.
- **Setup page:** `/setup` is only open while there is no `config.json` (or when you set `SETUP=1`). Keep Inkhouse on your home network and do not expose port 8190 to the internet.
