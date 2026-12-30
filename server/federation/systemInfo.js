// Federation (Phase F) — machine identity + hardware detection.
//
// Detected once at boot and persisted to config.instance so the LAN status
// beacon (and GET /federation/self) can report the machine even when ComfyUI
// isn't running (an idle admin rig has no /system_stats to ask). GPU/RAM rarely
// change, so we detect once and cache; the persisted values survive a later
// detection failure.

const os = require('os');
const { execFile } = require('child_process');
const { v4: uuidv4 } = require('uuid');

// Adapters made by software (WSL, Hyper-V, Docker, a VPN): nobody else on the network
// can open their addresses. Discovery has the same list (desktop/main.js).
const VIRTUAL_IFACE_RX = /(vethernet|default switch|wsl|hyper-v|vmware|virtualbox|vbox|loopback|pseudo|tailscale|zerotier|docker|tap-|tun-)/i;

// Every non-internal IPv4 this machine is reachable on, the one to hand out first:
// the first of the list is the link on this machine's card in an older Discovery, and
// Windows may name a virtual adapter before the network card. The virtual ones, and
// the 169.254 address of a cable that is not plugged in, come last; none is dropped.
function lanAddresses() {
    const real = [], last = [];
    for (const [name, list] of Object.entries(os.networkInterfaces())) {
        for (const i of list || []) {
            if (i.family !== 'IPv4' || i.internal) continue;
            (VIRTUAL_IFACE_RX.test(name) || i.address.startsWith('169.254.') ? last : real).push(i.address);
        }
    }
    return [...real, ...last];
}

function execFileP(cmd, args, timeoutMs = 4000) {
    return new Promise((resolve) => {
        try {
            execFile(cmd, args, { timeout: timeoutMs, windowsHide: true }, (err, stdout) => {
                if (err) return resolve(null);
                resolve(String(stdout || '').trim());
            });
        } catch {
            resolve(null);
        }
    });
}

// Returns { gpu, vramGb } using systeminformation, falling back to nvidia-smi.
async function detectGpu() {
    // Primary: systeminformation (cross-platform, no native build).
    try {
        const si = require('systeminformation');
        const g = await si.graphics();
        const controllers = (g && g.controllers) || [];
        // Skip obvious virtual/basic adapters; prefer the one with the most VRAM.
        const real = controllers.filter(c => {
            const m = (c.model || c.name || '').toLowerCase();
            return m && !m.includes('microsoft basic') && !m.includes('virtual') && !m.includes('parsec');
        });
        const pool = real.length ? real : controllers;
        let best = null;
        for (const c of pool) {
            const vram = Number(c.vram) || 0; // MB
            if (!best || vram > (Number(best.vram) || 0)) best = c;
        }
        if (best && (best.model || best.name)) {
            const vramMb = Number(best.vram) || 0;
            return { gpu: best.model || best.name, vramGb: vramMb > 0 ? Math.round(vramMb / 1024) : 0 };
        }
    } catch {
        /* systeminformation unavailable — fall through to nvidia-smi */
    }

    // Fallback: nvidia-smi (the workshop NVIDIA rigs always have it on PATH).
    const out = await execFileP('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits']);
    if (out) {
        const line = out.split(/\r?\n/)[0] || '';
        const [name, memMb] = line.split(',').map(s => (s || '').trim());
        if (name) {
            const mb = Number(memMb) || 0;
            return { gpu: name, vramGb: mb > 0 ? Math.round(mb / 1024) : 0 };
        }
    }
    return { gpu: '', vramGb: 0 };
}

// Detect identity + hardware, persist new/missing values to config.instance,
// and return the resolved snapshot. Safe to call once at boot.
//
// Identity rules (why this isn't just "read it once and keep it forever"):
//   - The NAME follows os.hostname() on every boot, so renaming a machine — or
//     booting a cloned drive image on a different rig — no longer reports the
//     old machine's name in the fleet monitor. An admin-typed name wins
//     (instance.nameCustom, set by PUT /admin/instance) and stops the tracking.
//   - The UUID is re-minted when the recorded hostname no longer matches this
//     machine. Workshop rigs are cloned from one drive image, so without this
//     several machines broadcast the SAME id and the monitor — which keys its
//     peer map by id — folds them into one card that flips between machines.
async function detectSystemInfo(configManager) {
    let cfgInstance = {};
    try { cfgInstance = configManager.load().config.instance || {}; } catch { /* default */ }

    const ramGb = Math.round(os.totalmem() / (1024 ** 3));
    let { gpu, vramGb } = await detectGpu();

    // Keep a previously-detected GPU if this probe came up empty.
    if (!gpu && cfgInstance.gpu) { gpu = cfgInstance.gpu; vramGb = cfgInstance.vramGb || 0; }
    if (!gpu) gpu = 'Unknown GPU';

    const hostname = os.hostname();
    const knownHost = cfgInstance.hostname || '';
    // A recorded hostname that doesn't match this machine ⇒ cloned config or a
    // rename: start a fresh identity. (An older config has no hostname recorded
    // at all — trust its id, and stamp the hostname now so the next move is
    // caught.)
    const movedMachine = !!(knownHost && knownHost !== hostname);
    const id = (!movedMachine && cfgInstance.id) ? cfgInstance.id : uuidv4();

    const nameCustom = !!cfgInstance.nameCustom && !!cfgInstance.name;
    const name = nameCustom ? cfgInstance.name : hostname;

    if (movedMachine) {
        console.log(`[Federation] this config was last used on "${knownHost}" — re-identifying as "${name}" (${id.slice(0, 8)}…)`);
    }

    const resolved = { id, name, hostname, nameCustom, gpu, vramGb, ramGb };

    // Persist only if something changed (avoids a config rewrite every boot).
    const changed = ['id', 'name', 'hostname', 'nameCustom', 'gpu', 'vramGb', 'ramGb'].some(k => cfgInstance[k] !== resolved[k]);
    if (changed) {
        try {
            configManager.update(c => {
                c.instance = { ...(c.instance || {}), ...resolved };
                return c;
            });
        } catch (e) {
            console.warn('[Federation] could not persist instance info:', e.message);
        }
    }

    return resolved;
}

module.exports = { detectSystemInfo, detectGpu, lanAddresses };
