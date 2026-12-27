# watch-buddy

Web app that stands in for the Da Fit phone app so a TRAUSI TG08 watch can be used from an iPad.
Plain static files, no build step, no server side, no accounts. Readings stay in the browser's localStorage.

## Hardware
- Watch: TRAUSI TG08, 1.83", pink, Amazon ASIN B0HRFR39C7 (Christmas 2026).
- iPad A16. Page must be opened in Bluefy (free, App Store id 1492822055, rated 17+): iPad Safari has no Web Bluetooth.

## Validated facts (2026-12-26)
- Da Fit (App Store id 1316004998, v2.9.30) lists iPhone and iPod touch only, no iPads.
- Bluefy 3.9.3 lists iPad A16 as supported. Web Bluetooth needs HTTPS.
- Protocol facts come from Gadgetbridge (AGPLv3) docs/source; the code here is an independent implementation, nothing copied.
- Live step record is steps, distance (m), calories, each uint24 little-endian. The comment in MoyoungConstants.java has the order wrong.

- The QR code on this watch's setup screen is a Da Fit (Moyoung) download link, so the protocol family is right. TG08 is not on Gadgetbridge's device list.
- 2026-12-26 first try in Bluefy: page loads, picker opens, watch not listed. The picker was filtered (service 0xFEEA or name TG08/TRAUSI); it now lists everything. Cause not confirmed yet.
- 2026-12-26 second try: Bluefy rejected requestDevice with a value that has no `.message`. The page now shows the raw reason and steps through five kinds of search. The watch's own screen said Not Paired at the time.

- Moyoung publishes an official iOS SDK (github.com/moyoung-dev/watch-sdk-ios, 3.20.0, 2026-12-24). Free to use inside an app, no reverse engineering, no standalone redistribution. Has screen timeout (`sendAutoLockTime`). Do not derive web page commands from it.
- Roadmap: PLAN.md (2026-12-26).

## NOT yet verified
- Which of the page's functions work on the real watch (it connected; individual functions not yet reported). All tests so far use the simulated watch in `demo.js`.

## Files
- `protocol.js` framing and encoders, `app.js` Bluetooth and page logic, `demo.js` simulated watch (`?demo`, `?demo=v1|silent|other|mislabeled|none`).
- Tests (6 independent parts, run side by side, about 20 s):
  `uv run --no-project --python 3.12 --with playwright python tests/check.py protocol|v1|v2|odd|wizard` and `... shots <out_dir>`

## Status and next steps
- 2026-12-26: built, passes against the simulated watch. Published with GitHub Pages: https://rah2003.github.io/watch-buddy/
- 2026-12-26 about 9:30 PM: the real watch connected from the iPad in Bluefy with build 2026-12-26c. Which search found it is not known.
- Next: confirm each function on the real watch, starting with the 12 hour clock and language settings.
- 2026-12-26: watch face switcher added (0x19 set, 0x29 query, faces 1 to 11). Numbers the watch does not accept are remembered and disabled. Not tried on the real watch yet.
- Unclear: raise-to-wake (0x18/0x28) polarity. Gadgetbridge encodes 1 = on but one of its log lines treats 0 as on. Check on the watch.
- 2026-12-26: Stage 1 of PLAN.md built: "Test my watch" card (29 read-only queries, 12 guided tests, settings restored after each and after a dropout). Waiting for the real watch's report.
- Left out: weather, uploading watch faces, workout history, blood pressure.
- Keep names out of the repo; the wearer's name is typed in Settings and stays on the iPad.
