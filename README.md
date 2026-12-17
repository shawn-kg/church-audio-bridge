# Church audio bridge

A small program for the church audio computer (the FOH Mac mini) that keeps a live copy of both Behringer X32 consoles and shows it on a web page. It logs every change, saves snapshots and writes a weekly summary of what changed.

This is **phase 1: read-only.** The bridge can ask the consoles what their settings are, but it has no way to change them. The full plan, including later phases with guided troubleshooting and setups, is in [docs/design.md](docs/design.md).

## What it does

- **Live status of both consoles.** The FOH X32 over the Mac mini's Ethernet and the monitor X32 over VoxNet2.4GHz Wi-Fi: connected or not, firmware, and every channel's name, mute, fader, preamp gain and 48V.
- **Change history.** Every change made on the desk, the iPad or the Stream Deck is logged with the time, what changed, and from and to. A fader being dragged is logged once, after it settles.
- **Catches up.** Changes made while the bridge was off, or while a console wasn't answering, are found by comparing settings when it reconnects.
- **Snapshots.** A full copy of both consoles at every start, every Sunday between 1:05 and 1:15 pm, or by hand from the History tab.
- **Weekly summary.** Compares this Sunday's snapshot with last Sunday's and lists what changed, grouped into preamp gain, sends (in-ears, wedges, P16s), mutes, faders and names.
- **Setup page.** Finds the consoles on the network or takes their addresses, and sets the team PIN and the audio-team override PIN.

Everything is kept on the Mac mini in the `data/` folder: `config.json`, `history/`, `snapshots/` and `summaries/`. Nothing goes to the internet.

## Install on the Mac mini

1. Install Node.js 20 or newer (the LTS version from [nodejs.org](https://nodejs.org)).
2. Download this repository (Code → Download ZIP, then unzip it somewhere permanent such as `~/church-audio-bridge`), or clone it.
3. In Terminal, from that folder:

   ```bash
   ./scripts/install-macos.sh
   ```

   It starts the bridge now and every time the Mac mini logs in.
4. Open <http://localhost:8787>. The Setup tab opens first:
   - Click **Find consoles**, then pick which one is FOH and which is the monitor, or type their addresses.
   - Set a team PIN and an override PIN (4 to 8 digits).
   - Save. Both consoles should turn green within a few seconds.

Other devices on the church network (such as the booth iPad) can open `http://<Mac mini's address>:8787`.

To remove it: `./scripts/install-macos.sh uninstall` (the `data/` folder is kept).

The two console networks must use different address ranges (for example 192.168.1.x for FOH and 192.168.0.x for monitors) so the Mac mini can reach both at once.

## Try it without the consoles

```bash
npm run dev
```

This starts two simulated X32s (one moves a random fader every few seconds) and the bridge, using a separate `data-dev/` folder. Open <http://localhost:8787>.

## Tests

```bash
npm test
```

The tests run the bridge's console connection against the simulator. They check that it mirrors every setting, reports changes, notices a console going away and catching up, and never sends a value to a console.

## How it talks to the X32s

The X32 is controlled with OSC messages over UDP port 10023, the same way Companion and Mixing Station do it, so all three can be connected at once. In phase 1 the bridge only sends:

- `/xinfo`: asks the console who it is (also used as a heartbeat)
- `/xremote`: asks the console to report changes for the next 10 seconds (renewed every 8)
- a setting's address with no value, which asks for its current value

The addresses and value conversions (fader law, preamp gain) follow the X32 OSC reference. They should be checked against the real consoles the first time the bridge runs at church.

## Project layout

| Path | What |
| --- | --- |
| `src/main.js` | Starts everything |
| `src/x32/client.js` | One read-only connection per console |
| `src/x32/params.js` | Which settings are mirrored, and how they're described |
| `src/x32/law.js` | Fader and gain conversions |
| `src/x32/discover.js` | Finds consoles on the network |
| `src/history.js` | Change log, snapshots, weekly summary |
| `src/schedule.js` | The Sunday after-service snapshot |
| `src/server.js` | Web server and JSON API |
| `src/config.js` | Settings and PINs (stored as salted hashes) |
| `web/` | The status page |
| `sim/x32-sim.js` | X32 simulator |
| `docs/design.md` | The design document |

No packages to install: it uses only what comes with Node.js.
