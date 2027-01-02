// Bridge between the (sandboxed) renderer and the main process.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('fleet', {
    // Subscribe to peer-list updates pushed from the UDP listener / poller.
    onPeers: (cb) => ipcRenderer.on('peers', (_e, data) => cb(data)),
    // What each machine's cards need and give, with their example: { <_key>: [card] }.
    onCards: (cb) => ipcRenderer.on('cards', (_e, data) => cb(data)),
    // The Gallery: the results made on one machine (`recent`: of the last day only),
    // and a file of one of them, saved where the person says.
    readResults: (key, recent) => ipcRenderer.invoke('read-results', key, recent),
    saveResult: (url) => ipcRenderer.invoke('save-result', url),
    // The name of the person: { name, asked, from }, told at the start and when it changes.
    // setName(null): not now.
    onName: (cb) => ipcRenderer.on('name', (_e, data) => cb(data)),
    setName: (name) => ipcRenderer.invoke('set-name', name),
    // A sentence to show for a moment: a download that failed.
    onSaid: (cb) => ipcRenderer.on('said', (_e, text) => cb(text)),
    // A web page (a prompt guide), in the system browser.
    openLink: (url) => ipcRenderer.invoke('open-link', url),
    // Copy text (a card's student link) to the clipboard.
    copyText: (text) => ipcRenderer.invoke('copy-text', text),
    // Static peers (unicast poll) — for networks that block broadcast/multicast.
    getStaticPeers: () => ipcRenderer.invoke('get-static-peers'),
    addStaticPeer: (host) => ipcRenderer.invoke('add-static-peer', host),
    removeStaticPeer: (host) => ipcRenderer.invoke('remove-static-peer', host),
    // Auto-discovery (IP-range scan) controls.
    rescan: () => ipcRenderer.invoke('rescan'),
    setAutoScan: (on) => ipcRenderer.invoke('set-auto-scan', on),
    setScanRange: (range) => ipcRenderer.invoke('set-scan-range', range),
    // App version + auto-update (electron-updater driven from main.js).
    getVersion: () => ipcRenderer.invoke('app:get-version'),
    checkForUpdates: () => ipcRenderer.invoke('app:check-for-updates'),
    openReleases: () => ipcRenderer.invoke('app:open-releases'),
    quitAndInstall: () => ipcRenderer.invoke('app:quit-and-install'),
    onUpdateStatus: (cb) => ipcRenderer.on('update-status', (_e, data) => cb(data))
});
