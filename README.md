# Inkhouse

A touch control panel for Home Assistant on a jailbroken Kindle. Big e-ink buttons for the things you actually use at home: air conditioning, the front door, the robot vacuum, the dishwasher, the washing machine, cameras, and a quiet status page.

**[Try the live demo](https://kingstonbenjamin.github.io/inkhouse/demo/)**, which is the real panel running on sample data in your browser.

## Where should I go?

| I want to... | Go to |
|---|---|
| See it first | [the live demo](https://kingstonbenjamin.github.io/inkhouse/demo/) (runs in your browser, sample data) |
| Set it up | [Setup](#setup) below, about 15 minutes |
| Change what it shows | [Configuration](#configuration) |
| Report a problem or a security issue | [Issues](../../issues) / [SECURITY.md](SECURITY.md) |
| See what changed, upgrade | [CHANGELOG.md](CHANGELOG.md) |

## What you need

- A **jailbroken Kindle** with a web browser (see [kindlemodding.org](https://kindlemodding.org/)). Any model that has the browser; developed on a Paperwhite 4.
- **Home Assistant**, any kind (Docker, OS, Supervised). Inkhouse only needs its web address and a token, so it does not have to run inside Home Assistant.
- A machine on your network that is always on to run Inkhouse: a NAS, mini PC or Raspberry Pi, with Docker (or Node 22+).

| Control | House | Energy |
|---|---|---|
| ![Control page](docs/screenshots/control.png) | ![House page](docs/screenshots/house.png) | ![Energy page](docs/screenshots/energy.png) |

| Room sheet | Vacuum | Dishwasher | Alerts |
|---|---|---|---|
| ![Room sheet](docs/screenshots/room.png) | ![Vacuum sheet](docs/screenshots/vacuum.png) | ![Dishwasher sheet](docs/screenshots/dishwasher.png) | ![Alerts sheet with a Dismiss button](docs/screenshots/alerts.png) |

| Dishwasher: program | Options | Start time |
|---|---|---|
| ![Dishwasher wizard, step 1: program](docs/screenshots/dishwasher-1-program.png) | ![Dishwasher wizard, step 2: options](docs/screenshots/dishwasher-2-options.png) | ![Dishwasher wizard, step 3: tap a start time](docs/screenshots/dishwasher-3-start.png) |

| Washer: program | Temperature and spin | Start | Running |
|---|---|---|---|
| ![Washer wizard, step 1: program](docs/screenshots/washer-1-program.png) | ![Washer wizard, step 2: temperature and spin](docs/screenshots/washer-2-temperature-spin.png) | ![Washer wizard, step 3: start](docs/screenshots/washer-3-start.png) | ![Washer sheet while a wash runs, with Pause and Stop](docs/screenshots/washer-running.png) |

| Vacuum: mode | Suction and mop | Route |
|---|---|---|
| ![Vacuum wizard, step 1: mode](docs/screenshots/vacuum-1-mode.png) | ![Vacuum wizard, step 2: suction and mop wetness](docs/screenshots/vacuum-2-power.png) | ![Vacuum wizard, step 3: tap a route to start](docs/screenshots/vacuum-3-route.png) |

| Tap feedback | Half-degree steps | Confirm unlock | Confirm all off |
|---|---|---|---|
| ![A tapped tile shows a dashed border while sending](docs/screenshots/sending.png) | ![Setpoint in 0.5 degree steps](docs/screenshots/room-half-degree.png) | ![Unlock confirmation](docs/screenshots/unlock-confirm.png) | ![All AC off confirmation](docs/screenshots/all-off-confirm.png) |

| Night mode | House at night | Idle clock | Idle clock at night |
|---|---|---|---|
| ![Night mode](docs/screenshots/night-mode.png) | ![House page in night mode](docs/screenshots/house-night.png) | ![Idle clock](docs/screenshots/idle-clock.png) | ![Idle clock in night mode](docs/screenshots/idle-clock-night.png) |

| Camera still |
|---|
| ![Camera still sheet](docs/screenshots/camera.png) |

## Why

An old Kindle makes a great wall or bedside panel: it costs almost nothing, lasts weeks on a charge, and doesn't light up the room. Ready-made Kindle dashboards for Home Assistant are mostly pictures of a dashboard you can't touch. Inkhouse is built for touch from the start, and it is designed around e-ink instead of shrinking a phone UI onto it.

## Features

- **Three pages:** Control (AC tiles, all AC off, door, vacuum, dishwasher, routines), House (door, vacuum, garden, Wi-Fi, cameras, dishwasher, alerts) and Energy (AC energy today, room temperatures and humidity).
- **Room sheet:** big setpoint with − / + buttons in the AC's own step (for example 0.5°), mode and fan speed.
- **Usual settings:** the vacuum and dishwasher sheets have a Start usual button, and underline the settings you normally use. A vacuum app shortcut can be its own button.
- **Wizards:** Choose walks through one question per screen, with step dots. Dishwasher: program, options (the ones the program doesn't offer are greyed out), then tap a start time. Vacuum: mode, suction and mop wetness (skipped when the mode doesn't mop), then tap a route to start. Washer: program, temperature and spin ("Default" keeps the washer's own), then Start, with Pause and Stop while it runs. The choices are whatever Home Assistant offers right now.
- **Alerts:** AC left on too long, NAS too hot, low lock battery, internet down, vacuum maintenance due. Dismiss one and its badge goes away until it fires again.
- **Camera stills on tap,** resized by Home Assistant to about 15–20 KB.
- **Made for e-ink:** black, paper and one gray. No animation (no ghosting). Every tap target is at least about 10 mm. Idle clock after 2 minutes. Night mode.
- **Fast:** the page is one file, about 16 KB compressed. State updates are about 1.5 KB and arrive within a second of a change (long polling). Taps show "sending" at once, then Home Assistant confirms.
- **Kindle-proof:** plain ES5 JavaScript for the Kindle's old browser. Times are shown in Home Assistant's time zone even though the Kindle browser runs on UTC.

## How it works

```
Kindle browser  ──HTTP──▶  Inkhouse proxy (Node, no dependencies)  ──WebSocket──▶  Home Assistant
   page + taps              holds the token, allow-list, cache                     states, services
```

The Kindle never sees your Home Assistant token. The proxy:

- reads only the entities listed in `config.json` and sends the panel a few attributes of each;
- performs only the actions `config.json` allows for each entity (`power`, `temperature`, `hvac_mode`, `fan_mode`, `lock`, `unlock`, `start`, `dock`, `select`, `switch`, `number`, `press`, `run`);
- checks select options against Home Assistant, clamps temperatures and limits tap rate;
- blocks cross-site requests (custom header on actions) and DNS rebinding (IP-address hosts only by default);
- can require a panel key, and has a dry-run mode that logs actions instead of sending them.

## Setup

### 1. Home Assistant
Create a non-admin user for the panel (Settings → People → Add person, allow login), log in as it once and create a long-lived token (Profile → Security).

### 2. The proxy (the small server the Kindle talks to)
With Docker, on the machine that will run it:

```sh
git clone https://github.com/kingstonbenjamin/inkhouse.git && cd inkhouse
cp .env.example .env     # set HA_URL (your Home Assistant address) and HA_TOKEN; keep DRY_RUN=1 for now
docker compose up -d
```

Then open `http://<server-ip>:8190/setup` in any browser. It lists what Home Assistant has: tick your air conditioners, lock, vacuum, cameras and routines, name the rooms and press **Save and start**. The panel restarts with your choices and opens by itself. Check `http://<server-ip>:8190/health` says `"ha":true`, try the panel, then set `DRY_RUN=0` in `.env` and run `docker compose up -d` again so taps are really sent.

The setup page only exists while there is no `data/config.json` (to run it again, set `SETUP=1` in `.env`; your old config is kept as `config.json.bak`). It covers the basics. For the dishwasher, washer, vacuum wizard, garden, energy and the rest, edit `data/config.json` (see Configuration; `config.example.json` has everything).

No Docker: `cp .env.example .env`, `cp config.example.json config.json`, edit it, then `set -a; . ./.env; set +a; node server.js`. With no `config.json` the setup page opens here too.

### 3. The Kindle
Any jailbroken Kindle with a browser (see [kindlemodding.org](https://kindlemodding.org/)). Developed on a Kindle Paperwhite 4 (10th gen), firmware 5.18.1.

- **Quick:** open the Kindle's web browser at `http://<server-ip>:8190/`.
- **Full screen:** copy `kindle/inkhouse.sh` and `kindle/inkhouse_stop.sh` to the Kindle's `documents/` folder, set `PANEL_URL` in `inkhouse.sh`, and open **Inkhouse** from the library. It hides the Kindle UI and opens the panel in the built-in browser with no toolbar. Starting takes about 20 seconds, so the idea is to leave it running and use the cover:
  - **Close the cover:** front light off, the Kindle sleeps, and the screen keeps the last image at no power cost. **Open it:** the panel wakes in a moment.
  - **No touch for 10 minutes** (`IDLE_MIN`): it sleeps too. Open the cover or press power to wake it.
  - **Press power while the panel is awake:** leave Inkhouse; the Kindle home screen takes up to a minute to come back.
  - Everything is logged to `documents/inkhouse.log`. **Inkhouse - stop** is a rescue if leaving ever fails (or hold power about 15 seconds to restart the Kindle).

## Configuration

`config.json` has three parts. `config.example.json` is a complete example.

- `read`: extra entities to show (sensors and so on).
- `control`: entity → list of allowed actions. Anything not listed here can't be changed from the panel.
- `ui`: what goes where: `rooms` (name, climate, hours and humidity sensors, alert hours), `lock`, `vacuum` (settings with their usual value, sensor reset, shortcut; give settings `"step": 1`, `2` or `3` to build the wizard, `"offFor": ["sweeping"]` to skip one for a mode, and allow `start_with` on the vacuum in `control`), `dishwasher` (program selects, options, start times, usual program), `washer` (state, door, finish and progress sensors, program, temperature and spin selects, pause/resume/stop buttons, the lists of programs, temperatures and spins your washer offers, and two optional helpers, see below), `routines`, `garden`, `wifi`, `nas`, `cameras`, `energy`, alert thresholds, and `labels` to rename raw option values (for example `"Map 1": "Downstairs"`).

Sections you leave out disappear from the panel.

### Washer notes

- The example uses the Home Connect integration's entity names and option names (`laundry_care_washer_program_cotton`). Other washers: change the entities and the three `...Prefix` values, and list only the programs, temperatures and spins your washer offers.
- Start usual / Same as last need two **text helpers** in Home Assistant (Settings > Devices & services > Helpers > Text), named in `usualEntity` and `lastEntity`. Leave either out of the config and its button disappears; you set the usual wash by editing the first helper yourself, and the panel fills the second after every wash. Format: `program|temperature|spin`, for example `cotton|g_c_40|r_p_m_1200`.
- A wash only starts when the washer reports *ready* and *remote start* is on (press Remote start on the machine first). Allow `wash_start` on the washer's active-program select in `control`, as the example does.
- Try it without a washer: the [live demo](https://kingstonbenjamin.github.io/inkhouse/demo/) has a pretend one.

## Design

The panel was designed with clickable mockups before any code, drawn to the Kindle's real size:

- [First options](https://kingstonbenjamin.github.io/inkhouse/mockups/first-options.html): browser tiles versus a KOReader plugin.
- [Design mockup](https://kingstonbenjamin.github.io/inkhouse/mockups/design.html): the interactive mockup the real page was built from.

Ideas borrowed from popular Home Assistant dashboards: Mushroom (the icon toggles, the card opens details), Bubble Card (bottom navigation and pop-up sheets) and Minimalist UI (rounded cards with one short state line).

## Project layout

```
server.js            proxy (HTTP + Home Assistant WebSocket)
public/index.html    the panel (HTML, CSS, ES5, SVG icons in one file)
public/setup.html    first-run setup page (lists your Home Assistant devices)
config.example.json  full example config
Dockerfile, compose.yaml  Docker image and one-command start (settings in data/)
CHANGELOG.md         what changed, upgrade notes
kindle/              full-screen launcher scriptlets
demo/                sample data and a fake proxy for the demo
tools/build-demo.mjs builds docs/demo from public/index.html
docs/                GitHub Pages: demo, mockups, screenshots
```

## Credits

The full-screen launcher's approach (stop the Kindle UI, run the built-in `kindle_browser` without its toolbar) comes from [kindle-shortcut-browser](https://github.com/mitchellurgero/kindle-shortcut-browser) by mitchellurgero. `kindle/inkhouse.sh` is a smaller rewrite that restores the Kindle UI on exit and keeps the screen awake.

## License

[MIT](LICENSE). Kindle is a trademark of Amazon; this project is not affiliated with Amazon or Home Assistant.
