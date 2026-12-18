// Run the bridge against two simulated consoles, for trying it out without the real X32s.
//   npm run dev
// Opens the status page at http://localhost:8787. Data goes to ./data-dev, not ./data.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { X32Sim } from '../sim/x32-sim.js';
import { CHURCH_PATCH } from '../sim/church.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const foh = await new X32Sim({ port: 10023, name: 'FOH-X32 (simulated)' }).start();
const mon = await new X32Sim({ port: 10024, name: 'MON-X32 (simulated)' }).start();
// Wireless 4 is out of action at church; make it silent here too so the troubleshooter has something to find.
foh.setChannelLevel(11, 0);
mon.setChannelLevel(11, 0);
mon.set('/config/buslink/13-14', 1); // one stereo-linked pair, to show how the Levels tab handles it
mon.set('/ch/15/mix/07/level', 0); // Blue's own mic pulled out of their in-ear: a console fix for the troubleshooter to offer
for (const ch of [17, 18]) foh.set(`/ch/${ch}/grp/dca`, 0b100); // keys on DCA 3, left muted: the hidden-mutes scan finds it
foh.set('/dca/3/config/name', 'Keys');
foh.set('/dca/3/on', 0);
// The church's real patch: FOH's inputs reach the monitor X32 over AES50 A, the wedge mixes come back.
for (const [p, v] of Object.entries(CHURCH_PATCH.foh)) foh.set(p, v);
for (const [p, v] of Object.entries(CHURCH_PATCH.mon)) mon.set(p, v);
// Scenes, as the desks might have them (names are made up; the real list is read at church).
foh.saveScene(0, "Sunday English", "Main service");
foh.saveScene(1, "Sunday Malayalam");
mon.saveScene(0, "Sunday ears", "English set");
foh.set("/-show/prepos/current", 0);
foh.startWiggle(5000);
mon.startWiggle(7000);
console.log(`Simulated consoles on 127.0.0.1:${foh.port} (FOH) and 127.0.0.1:${mon.port} (monitor)`);

const bridge = spawn(process.execPath, [path.join(ROOT, 'src', 'main.js')], {
  stdio: 'inherit',
  env: {
    ...process.env,
    BRIDGE_DATA: process.env.BRIDGE_DATA || path.join(ROOT, 'data-dev'),
    BRIDGE_FOH_HOST: `127.0.0.1:${foh.port}`,
    BRIDGE_MON_HOST: `127.0.0.1:${mon.port}`
  }
});
const stop = () => { bridge.kill('SIGTERM'); foh.stop(); mon.stop(); setTimeout(() => process.exit(0), 500); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
bridge.on('exit', () => { foh.stop(); mon.stop(); process.exit(0); });
