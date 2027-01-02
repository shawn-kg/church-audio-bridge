# Setting up the sound assistant at church

December 2026. This file is the master copy; the Claude Doc "Setting up the sound assistant at church" it came from is no longer updated. At church, work from a printout or your own notes, then record the results in `docs/status.md`.

## What this is and what to bring

The sound assistant (the “bridge”) is a small program on the church Mac mini. It watches both X32s and offers changes as plans that a person applies with the team PIN. This is the first time it runs against the real desks: until now it has only been tested against a simulator. Plan on **2 to 3 hours on a weekday, not a Sunday morning**, with both desks powered and nobody relying on the sound.

It runs on the Mac mini (M4) next to SuperRack and Companion. It only uses the same OSC connection Companion and Mixing Station use, so they keep working.

Bring or have ready:

- The Mac mini’s login, and admin rights on it to install Node.js.
- **Internet on the Mac mini, to download the bridge from github.com/shawn-kg/church-audio-bridge (public: no GitHub account needed)**.
- The church’s shared Google account, for the two free AI keys.
- A team PIN chosen in advance (4 to 8 digits) and who will be told it.
- The X32s’ IP addresses: on each desk, **Setup → Network**. The FOH X32 is on the Mac mini’s Ethernet; the monitor X32 is on the VoxNet 2.4 GHz Wi-Fi.
- Companion open, to read the page/row/column of four Stream Deck buttons.
- A phone or the booth iPad, to try the page from another device.
- Someone at each desk for the checks in section 7, to read values off the screen.

## Install the bridge on the Mac mini

The bridge needs Node.js 20 or newer and starts itself whenever the Mac mini user logs in. About 15 minutes.

1. **Install Node.js.** Go to nodejs.org, download the **LTS** macOS installer (.pkg), and run it. Then open Terminal and type `node -v`: it should print v20 or higher.
2. **Get the bridge.** In Terminal, type `git clone https://github.com/shawn-kg/church-audio-bridge.git ~/church-audio-bridge`. If the Mac asks to install the command line developer tools, choose **Install**, wait for it to finish (it can take several minutes), then type it again.
3. **Install it.** In Terminal:
   1. `cd ~/church-audio-bridge`
   2. `./scripts/install-macos.sh`
   3. It should say “The audio bridge is installed and running.” If it says “permission denied”, type `bash scripts/install-macos.sh` instead. If macOS asks whether node may accept incoming network connections, choose **Allow** (the iPad needs it).
4. **Make it start after a power cut.** The bridge starts when the user logs in, so the Mac mini must log in by itself: **System Settings → Users & Groups → Automatically log in as** this user. (If FileVault is on, macOS won’t offer this; then someone must log in after a restart.)
5. **Open the page.** In Safari on the Mac mini: http://localhost:8787. The Settings page opens first; section 3 continues there. (Later the page opens on Ask; the menu at the side, or the Menu button on a phone, has Status, History and Settings.)
6. **Find the Mac mini’s address** for other devices: **System Settings → Network → Ethernet** (or the Wi-Fi the iPad uses) → IP address. The iPad then opens http://that-address:8787. Bookmark it on the iPad’s home screen.

Everything the bridge keeps (settings, keys, history, undo records, and its log, `bridge.log`) is in its data folder, `~/Library/Application Support/church-audio-bridge`. It is separate from the app, so updating can’t lose it. To open it: in Finder, **Go → Go to Folder** and paste that path. Back it up somewhere private: it holds the AI keys and the Gmail app password.

**To update later:** `cd ~/church-audio-bridge && git pull && ./scripts/install-macos.sh`. Settings and history are kept; everyone enters the PIN again. Don’t update during a service. **To remove:** `./scripts/install-macos.sh uninstall` (keeps the data folder).

## Connect the two X32s and set the team PIN

Both consoles should show green at the top of the page within a minute. The Mac mini reaches the FOH X32 over Ethernet and the monitor X32 over the VoxNet 2.4 GHz Wi-Fi, at the same time.

1. **Check the two networks don’t overlap.** The FOH address and the monitor address must be in different ranges (for example 192.168.1.x and 192.168.0.x). If both start with the same three numbers, the Mac mini can’t reach both: change one desk’s address in **Setup → Network** first, and update Companion and any iPad apps that use it.
2. **Join both.** Ethernet cable to the FOH network; Wi-Fi joined to VoxNet 2.4 GHz. Check Companion still sees both desks.
3. **Settings → Find consoles.** It lists the X32s that answer. Pick which is **FOH** and which is the **monitor** X32. If one doesn’t show, type its address (from the desk’s Setup → Network) in the box.
4. **Set the team PIN** (4 to 8 digits) and **Save**. The PIN is entered once per browser and unlocks it for 5 hours; **Lock now** at the top ends that early. Changing the PIN later locks every other browser.
5. **Status:** both consoles show **Connected**, the firmware (4.06 or similar) and “N of N settings mirrored” with the two numbers equal. On the Wi-Fi side the count can take a little longer to fill.
6. Unplug the monitor X32’s Wi-Fi for 15 seconds (or turn off the Mac mini’s Wi-Fi): the monitor X32 should go red, then green again when it’s back, and History should list anything changed in between.

Tell the team the PIN in person. Whoever has it can apply every kind of change the bridge offers, including main L/R, DCAs and scene recalls.

## Companion buttons

Start up (the folding panel on Ask) can press four Stream Deck buttons through Companion. It’s optional: without it, the page tells people to press them on the Stream Deck.

1. In Companion’s web page, open **Settings → Protocols** and check **HTTP API** is on (it is by default). Note Companion’s address: the plain `http://` one its launcher window shows, usually http://127.0.0.1:8000 on the Mac mini. **Don’t turn on Companion’s HTTPS web server or make a certificate**: the bridge doesn’t use it.
2. In Companion’s **Buttons** view, click each of these and note its location as page/row/column (for example `1/0/2`; rows and columns count from 0):

| Button on the bridge | Stream Deck button | Location |
| --- | --- | --- |
| Load Sunday Scene |  |  |
| English Ears |  |  |
| Malayalam Ears |  |  |
| Waves |  |  |

3. On the bridge’s **Settings → Companion**, enter the address and the four locations, **Save**, then press **Test Companion** (it presses nothing). It should say Companion answered and its HTTP API is on.
4. Outside a service, under Start up on Ask, press each one once and watch the Stream Deck light up as if it were pressed by hand. Load Sunday Scene really loads the scene, so do it when that’s fine.

If a press fails, the bridge says why: Companion couldn’t be reached (check the address and that Companion is running), its HTTP API is off (Settings → Protocols), or there is **no button at that location** (check page/row/column in Companion’s Buttons view; rows and columns count from 0). Nothing on the consoles changes when a press fails.

## AI accounts and keys

Ask uses Google Gemini first and Groq as the backup, both free, with no card. About 10 minutes. The same steps are on the bridge’s Settings page under **How to set this up**. Use the church’s shared Google account, so the keys don’t belong to one volunteer.

**Google Gemini (main)**

1. Open aistudio.google.com/apikey and sign in with the church Google account.
2. The first time, accept the Google AI Studio terms.
3. Press **Create API key**. If it asks for a Google Cloud project, take the one it suggests or let it make one.
4. Copy the key (it starts with `AIza`).
5. Don’t set up billing: without it the key stays free and can never be charged.

**Groq (backup)**

1. Open console.groq.com and sign up (Google sign-in with the church account is easiest).
2. **API Keys → Create API Key**, named “church bridge”.
3. Copy it straight away: Groq shows it only once (it starts with `gsk_`).
4. Don’t add a payment method.

**On the bridge**

1. **Settings → AI for Ask.** Unlock with the team PIN if asked.
2. Paste each key in its box. **Main** = Google Gemini, **Backup** = Groq. Leave the model boxes blank. **Save**.
3. Press **Test** on each: both should say they answered, with a time.
4. In Ask, try “What’s in Red’s mix?”: the answer should say it came from Gemini and name real channels.
5. Turn off the Mac mini’s internet for a minute and ask again: the simple reader should answer, with a note that the AI couldn’t be reached.

The keys are saved on the Mac mini only (in `config.json` in the data folder, readable only by its user) and never shown on the page again. Note in the church’s records which account the keys belong to, not the keys. If a key leaks, delete it on the provider’s site and paste a new one. Only the question and console facts (names, levels, mutes, routing) are sent to the AI, never PINs; on Gemini’s free tier Google may use them to improve its products.

## Safety settings

The built-in limits are safe to start with; Settings → Safety can only make them stricter, per console. Decide these with the sound team.

| Setting | Built in | Suggested to start |
| --- | --- | --- |
| Fader and send limit | +5 dB | +5 dB |
| Main L/R and matrix limit | 0 dB | 0 dB |
| Largest raise in one change | 10 dB | 6 dB on the monitor X32 (in-ears) |
| Never change 48V for channels | none | every channel with a condenser mic, DI or wireless receiver that must keep its current 48V setting |
| Always ask for the tick box for | scene recalls and saves over a scene | Main L/R, Matrices, Mute groups |

Always on, whatever the settings: inserts and the AES50 link between the desks are never changed; other routing changes always need the tick and are refused during the service; EQ, preamp gain, gates and compressors move at most 6 dB in one plan (gain at most 3 dB during the service, always with the tick), apart from linking two channels, where the plan says what is overwritten first; the monitor X32’s channel 7 (booth talkback) is never touched; scenes are never deleted. On Sundays from 9 am to 1 pm (Mac mini time) the live-service lock is on, and every change and every undo also needs the tick confirming it was checked with whoever is at the desk.

Check the Mac mini’s clock and time zone are right (**System Settings → General → Date & Time**): the Sunday lock follows them.

## First checks against the desks

Start with **Settings → Check everything**. It tests both consoles, the link between them, Companion, Waves, the AI keys and the bridge in one go, and changes nothing. Fix whatever it marks Problem, then carry on below.

Everything the bridge knows about the X32’s messages comes from an unofficial protocol document and the church’s scene files, and has only been tried on a simulator. These checks confirm it reads and writes the real desks correctly. Do them in order, outside a service, with someone at each desk. Tick each one; write down what differs, for `docs/status.md`.

**Reading (nothing changes)**

- [ ] Faders: move three channel faders and one bus master on each desk. Levels (on Status) shows the same dB within 0.5 dB, within a couple of seconds.
- [ ] Names and colours: Levels and the channel list on Status show the desks’ channel names. Pick two channels and compare the scribble-strip colour on the desk with what the bridge describes.
- [ ] Preamps: for channels 8, 12 and 23 on FOH, the gain and 48V the bridge shows match the desk’s preamp screen (the `/-ha` preamp index and gain scale).
- [ ] Meters: talk into the pastor’s mic (ch 8). Its meter under Something wrong? on Ask moves with the desk’s; a silent channel reads silent. Check one bus and main L/R too.
- [ ] Gate: on a channel with the gate on, the threshold the bridge reports matches the desk.
- [ ] Patch: on Troubleshoot → Follow one channel, follow FOH ch 17 to main and monitor ch 17 to Red’s in-ear (bus 5). The input, the AES50 A slot and the user in it names match the desks’ Routing screens. Confirm both consoles use **AES50 A** for the link.
- [ ] Send taps: on the monitor X32, a send’s pre/post setting as the bridge reports it matches the desk (bus send screen).
- [ ] Outputs: the output patch the bridge reports for the wedges (FOH outputs 1–4 play AES50 A 9–12) matches Routing → Out 1–16.
- [ ] P16 tap point: on the monitor X32’s Routing → P16 output, note the tap point actually set. The bridge assumes **pre-fader, after the mute**; write down if it’s different.
- [ ] Scenes: the Scenes card under Start up lists the same scene numbers and names as each desk’s Scenes screen, with the selected one marked.

**Changing (outside a service, each one undone)**

- [ ] A level: Ask “in Red’s ears: keys up 2”, Apply with the PIN. Red’s send from ch 17–18 moves 2 dB on the monitor X32, the page says it landed, and **Undo** puts it back.
- [ ] A mute: Start up with one channel ticked; it unmutes on the desk; Undo.
- [ ] A name and a colour: Ask “rename channel 30 to Test” and “make channel 30 red”. The desk shows both; Undo both.
- [ ] Save a scene into an empty slot: Scenes card → Save as “Bridge test” → first empty slot. The desk’s scene list shows it. Delete it at the desk afterwards.
- [ ] Save over that test scene: the plan backs it up to the highest empty slot first. Both appear on the desk; Undo copies the backup back. Delete both at the desk.
- [ ] Recall: with the desk’s current settings saved, recall a known scene from the Scenes card (the tick box appears). The desk loads it; History lists the changes as “scene N recalled by the bridge”; Undo puts back mutes, faders, sends, names and colours. Then reload your scene at the desk.
- [ ] The tick: under Start up, press Turn on for today beside the lock line, check a change refuses to apply without the tick, then Turn off for today.

If every box is ticked, the bridge is ready for a Sunday. If any reading is off, don’t apply changes from the bridge until it’s fixed.

## If something is wrong

The desks always win: anything can be fixed at the desk as usual, and the bridge records it. Stopping the bridge never changes the sound.

| What you see | Likely cause | What to do |
| --- | --- | --- |
| http://localhost:8787 doesn’t open | The bridge isn’t running | In Terminal: `cd ~/church-audio-bridge` then `./scripts/install-macos.sh`. Read `bridge.log` in the data folder (section 2) for the reason. |
| The iPad can’t open the page | Wrong address, or macOS blocked node | Use the Mac mini’s current address; in System Settings → Network → Firewall, allow node. |
| A console stays red | Wrong address, wrong network, or overlapping address ranges | Check the address on the desk (Setup → Network), that the Mac mini is on that network, and section 3 step 1. |
| The monitor X32 drops in and out | Weak VoxNet 2.4 GHz signal | Move the access point or the Mac mini, or give the monitor X32 a cable. The page catches up when it’s back. |
| “N of M settings mirrored” stays short | Replies lost on Wi-Fi | Wait a minute; if it stays short, restart the bridge (run the install script again). |
| A value on the page differs from the desk | A protocol value that differs from the document the bridge was built from | Don’t apply changes from the bridge for that kind of setting. Note the setting, the page’s value and the desk’s, for `docs/status.md`. |
| A change says it didn’t land | The desk didn’t take it, or the reply was lost | Check the desk. Apply again or set it by hand. |
| Ask says the AI couldn’t be reached | No internet, a wrong key, or the free daily limit | Settings → Test on each. The simple reader still handles mutes, faders, sends, names, colours and scenes. |
| A key was shared by mistake |  | Delete it on aistudio.google.com or console.groq.com, create a new one, paste it in Settings. |
| Names, FX or Waves went back by themselves | A scene or snippet saved before your changes was loaded (at the desk, on the Stream Deck, or with a Start up button) | History shows when, and says if it followed a button pressed on the bridge. Put things right, then save the scene, and update any snippet that holds the old settings. |
| A scene recall went wrong | Wrong scene, or the scene had old settings | Recall the right scene at the desk. The backup of any scene the bridge overwrote is in a high slot (99 and down), named as before. |
| Forgot the team PIN |  | Stop the bridge (`./scripts/install-macos.sh uninstall`), in `config.json` in the data folder (section 2) change the whole `"pins": { … }` part to `"pins": {}`, start it again and set a new PIN in Settings. |

To stop the bridge for a while: `./scripts/install-macos.sh uninstall`. To start it again: `./scripts/install-macos.sh`. Its settings and history are kept.

## Weekly summary email

After each Sunday's after-service snapshot (1:05–1:15 pm), the bridge emails the team the list of what changed on both desks since the Sunday before. It needs two Sundays of snapshots before the first one goes out. It sends through the church's shared Gmail account, so set it up while signed in to that account.

1. Sign in to the church's Gmail at myaccount.google.com/security and turn on **2-Step Verification** if it isn't on. Google only offers app passwords once it is.
2. Open myaccount.google.com/apppasswords, name it "Sound bridge" and press **Create**. Copy the 16 letters Google shows.
3. On the bridge, unlock with the team PIN, open **Settings → Weekly summary email**, and fill in the Gmail address, the app password and the team's addresses (separated by commas). Press **Save**.
4. Press **Send a test email**. Every address should get it within a minute; check spam the first time, and mark it "not spam".

The app password is saved on the Mac mini only, like the AI keys, and never shown on the page again. If it leaks, delete it at myaccount.google.com/apppasswords and make a new one. **History → Email this summary now** sends the latest summary at any time.

## Sign-off

The bridge is ready for a Sunday when every item below is ticked.

- [ ] Node.js 20+ installed; the bridge starts by itself after a restart of the Mac mini (section 2).
- [ ] Both consoles green, all settings mirrored; the monitor X32 recovers after a Wi-Fi drop (section 3).
- [ ] Team PIN set and given to the team in person.
- [ ] The booth iPad opens the page from its home-screen bookmark.
- [ ] Companion buttons entered and each pressed once, or left out on purpose (section 4).
- [ ] Gemini and Groq keys saved; both Tests pass; Ask answers from Gemini; the simple reader answers with the internet off (section 5).
- [ ] Weekly summary email: Gmail app password and the team's addresses saved; the test email arrived (Weekly summary email section).
- [ ] Safety settings agreed with the team and saved; the Mac mini’s clock is right (section 6).
- [ ] Every reading and change check in section 7 ticked, and anything that differed noted in `docs/status.md`.
- [ ] Test scenes deleted at the desks, and the desks’ own Sunday scenes reloaded.
- [ ] A copy of the data folder (section 2) backed up somewhere other than the Mac mini.
