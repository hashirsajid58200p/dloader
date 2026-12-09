# Power-Loss & Sudden Shutdown Recovery Protocol

Automated browser chaos tests (`npm run chaos`) can simulate `SIGKILL`, graceful browser close, network drops, and proxy blackouts, **but they cannot reliably cut OS/disk power mid-`fsync`**. This manual protocol verifies Dloader's crash-only durability promise against real hard power-off events and real machine shutdowns.

---

## 1. What We Are Proving

1. **Zero silent corruption:** Every completed download matches the server's deterministic `SHA-256` byte-for-byte.
2. **Bounded re-download overhead:** After an abrupt power cut, completed chunks persisted via OPFS `flush()` + IndexedDB strict-durability journal survive reboot. At most the in-flight chunk(s) at the instant of power loss are re-fetched.
3. **Never silently restart from zero:** If the server file did not change, resume continues from the last durably committed chunk. If the server file changed, Dloader reports `validator_changed` explicitly.

---

## 2. Part A — Virtual Machine Hard Power-Off Test (20+ Runs)

### Prerequisites
- Host machine running `tools/testserver` reachable from the guest VM (bind to host LAN/bridge IP, e.g., `0.0.0.0:48900` or QEMU user-mode networking `10.0.2.2:48900`).
- VM hypervisor: **QEMU/KVM (`virt-manager` / `virsh`)** or **VirtualBox**.
- Guest OS:
  - **Linux guest** (Ubuntu/Fedora with ext4 or btrfs, Chrome/Chromium + Firefox 128+)
  - **Windows guest** (Windows 10/11 with NTFS, Chrome/Edge + Firefox 128+), if available.
- Disable VM disk write-back caching if you want worst-case crash semantics, OR keep default hypervisor cache (`cache=none` / `cache=writethrough` in QEMU/virt-manager) to accurately simulate a real physical power cut.

### Step 1: Start the Deterministic Test Server on the Host

On the host machine, start the test server with a large file (e.g., `512 MB` or `2 GB`) and a moderate bandwidth cap so you have a comfortable window to cut power mid-download:

```bash
node -e '
import { createTestServer } from "./tools/testserver/index.mjs";
const ts = createTestServer({ host: "0.0.0.0", port: 48900 });
// 512 MB file capped at ~8 MB/s (~64s download window)
ts.setPathConfig("/files/powerloss.mp4", {
  mode: "slow",
  bps: 8 * 1024 * 1024,
  size: 512 * 1024 * 1024,
  seed: "powerloss-fixture-512m"
});
ts.start().then(({ baseUrl }) => {
  console.log("Test server listening at", baseUrl);
  console.log("SHA-256 endpoint:", baseUrl + "/__meta/sha256?path=/files/powerloss.mp4");
});
'
```

Record the expected SHA-256 once from the host:

```bash
curl -s "http://127.0.0.1:48900/__meta/sha256?path=/files/powerloss.mp4"
```

Record the returned `sha256` and `size` (`536870912`).

### Step 2: Run One Power-Loss Iteration (Repeat >= 20 Times)

For each run `i = 1..20`:

1. **Reset server byte counter** on the host:
   ```bash
   curl -s -X POST http://127.0.0.1:48900/__stats/reset
   ```
2. **Start the download inside the guest browser:**
   - Open `http://<HOST_IP>:48900/player?src=/files/powerloss.mp4&type=direct&title=powerloss-run-i` (for QEMU NAT, `<HOST_IP>` is `10.0.2.2`).
   - Open Dloader popup/manager and start downloading `powerloss.mp4`.
3. **Wait until the download is genuinely mid-flight** (choose varied cut points across runs: ~10%, ~25%, ~50%, ~75%, ~95%, and during `verifying`/`assembling`/`handoff` phases).
4. **Force power off the VM immediately** (do **NOT** run `shutdown` or ACPI power-down):
   - **QEMU / `virsh`:**
     ```bash
     virsh destroy <vm-name>
     ```
   - **VirtualBox:**
     ```bash
     VBoxManage controlvm "<vm-name>" poweroff
     ```
   - **`virt-manager` GUI:** Virtual Machine → **Force Off**.
5. **Boot the VM back up** (`virsh start <vm-name>` or VirtualBox Start).
6. **Reopen the browser** on the same profile.
7. **Observe recovery:**
   - Verify Dloader surfaces the recovered download in `paused` (or `waiting_network`) state without resetting progress to `0%`.
   - Record the recovered progress percentage before clicking Resume.
   - Click **Resume** (or allow auto-resume if enabled) and wait until Dloader marks the download `done`.
8. **Verify file integrity inside the guest:**
   - **Linux guest:**
     ```bash
     sha256sum ~/Downloads/"powerloss-run-${i}"*.mp4
     ls -l ~/Downloads/"powerloss-run-${i}"*.mp4
     ```
   - **Windows guest (PowerShell):**
     ```powershell
     Get-FileHash "$env:USERPROFILE\Downloads\powerloss-run-$i*.mp4" -Algorithm SHA256
     ```
9. **Record total bytes transferred from host stats:**
   ```bash
   curl -s http://127.0.0.1:48900/__stats | node -e 'const s = JSON.parse(require("fs").readFileSync(0,"utf8")); console.log({ totalBytesSent: s.totalBytesSent, overheadRatio: (s.totalBytesSent / 536870912).toFixed(3) });'
   ```
10. Delete the completed file from `~/Downloads` before the next run to keep disk space clean.

### Optional Multi-Cut Stress Run
For at least 3 of the 20 runs, force-power-off the **same download 3 separate times** (e.g., at 20%, 55%, and 85%) before letting it finish, then verify the final SHA-256 and overhead.

---

## 3. Part B — Real-Machine Clean Shutdown & Reboot Check

Run this checklist on your actual workstation (no VM required):

1. Start a local testserver (or any large Range-capable download >= 200 MB).
2. Start the download in Chrome/Chromium and/or Firefox.
3. Wait until progress passes **30%**.
4. **Shut down the OS normally** (do not pause the download first — close the system directly via OS Shutdown/Reboot).
5. Boot back into the OS and open the browser.
6. Verify:
   - [ ] Dloader shows the recovered download at ~30% (not 0%, not missing).
   - [ ] Clicking **Resume** continues from the saved chunk boundary and completes.
   - [ ] Completed file size matches `Content-Length` exactly.
   - [ ] Completed file `SHA-256` matches the expected `SHA-256` (or plays cleanly end-to-end with `ffprobe` reporting zero errors).
   - [ ] Repeat once with an **HLS** stream and once with a **DASH `SegmentTemplate`** stream.

---

## 4. Close Handling, Recovery Banner & Incognito (Phase 5)

These are complementary checks (not power-loss), but they share the same recovery path:

1. **Browser close mid-download:** Start a download, close the browser (or kill it). Reopen → recovery banner should show “Recovered N downloads”. Default is **paused**; click **Resume all** (or per-job Resume). Confirm progress does not reset to 0%.
2. **URL expiry between sessions:** Use a signed/expiring URL (testserver `mode=expire`). Let it hit `needs_refresh`, then Refresh / Resume. Confirm remaining chunks continue when validators match.
3. **Incognito:** Open an incognito window, start a download. Confirm the Incognito warning appears. Closing that window loses resumability (ephemeral storage) — that is expected and must stay honest.
4. **Manager tab:** With an active download, attempt to close the manager tab → browser may show a leave confirmation (`beforeunload`). Closing the whole browser cannot be blocked by an extension.

---

## 5. Results Table Template

Copy this table into your phase report (or `bench/results/power-loss-results.md`) as you execute the runs (section 2 / 3):

| Run # | Guest OS | Filesystem | Browser | Download Type | Cut Point (%) | Recovered (%) | Final State | SHA-256 Match | Total Sent / File Size (Overhead) | Notes |
| :---: | :--- | :--- | :--- | :--- | :---: | :---: | :--- | :---: | :---: | :--- |
| 1 | Linux | ext4 | Chromium | direct (512 MB) | | | | | | |
| 2 | Linux | ext4 | Chromium | direct (512 MB) | | | | | | |
| ... | | | | | | | | | | |
| 20 | Linux | ext4 | Firefox | hls-aes | | | | | | |

### Acceptance Criteria
- **100%** of completed files match expected `SHA-256` (zero silent corruption).
- **0** unexplained restarts from `0%`.
- Re-download overhead per power cut is bounded by approximately `1 × chunkSize × activeWorkers` (e.g. <= 1.15x for a single cut on a 512 MB file with 4–8 MB chunks).
- Any failure or anomaly is logged honestly with exact guest OS, browser version, and error reason.
