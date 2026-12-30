/**
 * This machine's config.json as the server reads it, for the tools that run without
 * the server: the defaults filled in, and every relative path resolved the way the
 * server resolves it.
 *
 * ★ They read the raw file before 2026-12-30. A relative output folder then meant
 * "under wherever this was typed", and a job history kept elsewhere
 * (queue.dbPath) was not found: the clone wipe emptied the default one, or none.
 *
 * Reads only. (configManager.load() may rewrite the file: it archives an old
 * format and sets a broken one aside.)
 */
const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '..', '..');

function localConfig() {
    const { AppConfig } = require(path.join(REPO, 'server', 'config', 'schemas'));
    const { resolvePaths } = require(path.join(REPO, 'server', 'config', 'configManager'));
    const { outputDirOf } = require(path.join(REPO, 'server', 'benchmark', 'reportPaths'));
    let raw;
    try { raw = JSON.parse(fs.readFileSync(path.join(REPO, 'config.json'), 'utf8')); }
    catch (e) { throw new Error(`config.json cannot be read (${e.message})`); }
    const parsed = AppConfig.safeParse(raw);
    // The key, never the value: the file holds a token and two password hashes.
    if (!parsed.success) throw new Error(`config.json is not valid (${parsed.error.issues.map(i => i.path.join('.')).join(', ')})`);
    const cfg = resolvePaths(parsed.data);
    const comfy = cfg.comfy_ui.root_path;
    if (!comfy || !fs.existsSync(path.join(comfy, 'main.py'))) {
        throw new Error(`there is no ComfyUI at the path config.json names (${comfy || 'none'}). Start ComfyQ once: it finds the install and writes the path`);
    }
    return { cfg, comfy, out: outputDirOf(cfg.comfy_ui), input: path.join(comfy, 'input'), db: cfg.queue.dbPath };
}

module.exports = { localConfig, REPO };
