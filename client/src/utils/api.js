// SERVER_URL — origin the client targets for REST + Socket.IO.
//
// In dev, Vite proxies all backend routes (see vite.config.js), so the page,
// the API, and the websocket all share a single HTTP origin (plain HTTP on
// purpose — HTTPS was tried and reverted, see vite.config.js). Same-origin
// means we don't need to know the hostname or protocol — relative paths
// just work, and the browser routes them through the proxy.
//
// VITE_SERVER_URL can still be set to override (e.g. for production deploys
// where the API is on a separate host). Leave it unset in dev.
import { withAccessToken } from './access';
import { isAddress } from './fileKinds.js';

const getServerUrl = () => {
    const envUrl = import.meta.env.VITE_SERVER_URL;
    if (envUrl && envUrl.trim() !== '') return envUrl;
    return ''; // same origin — Vite proxy handles the rest
};

export const SERVER_URL = getServerUrl();

// Helper functions for constructing URLs
export const getImageUrl = (filename) => (isAddress(filename) ? filename : `${SERVER_URL}/images/${filename}`);
export const getDownloadUrl = (filename) => (isAddress(filename) ? filename : `${SERVER_URL}/download/${filename}`);
// Serve a user-uploaded INPUT file (ComfyUI/input/comfyq_*) — used to preview
// an asset reused from a prior job in "Use these settings".
// The token rides in the query, not a header: this URL is used directly as an
// <img>/<video> src, and the browser issues that request for us.
// `part` asks for one side of a painted mask: 'picture' or 'mask'.
export const getInputUrl = (filename, part = null) => withAccessToken(
    `${SERVER_URL}/input-media/${encodeURIComponent(filename)}${part ? `?part=${part}` : ''}`);
// Download a job's "ingredients" — imported media + a settings.json snapshot
// (workflow id, every parameter, the seed, the prompt) — as one .zip, to
// relaunch the job later even after the machine switched to another workflow.
export const getIngredientsUrl = (jobId) => withAccessToken(`${SERVER_URL}/jobs/${encodeURIComponent(jobId)}/ingredients.zip`);

// Media type helpers
export * from './fileKinds.js';
