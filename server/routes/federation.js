// Federation (Phase F) — read-only HTTP surface.
//
// GET /federation/self returns the same snapshot the UDP beacon multicasts, so
// the fleet monitor (or a future web panel) can pull a machine's status on
// demand / verify a beacon. Mounted in both admin and student mode. With Network
// presence off (config.federation.enabled = false) it answers 404: Discovery's search
// asks every address, and showed a machine whose admin had turned its presence off.
//
// GET /federation/cards: the cards served now, with what each one needs and gives and its
// showcase example (server/federation/cardList.js). Same rules; never in the beacon.

const express = require('express');
const { buildSnapshot } = require('../federation/statusSnapshot');
const { cardList } = require('../federation/cardList');

function makeRouter({ configManager, registry, runtime, getSysInfo }) {
    const router = express.Router();

    const answer = (build) => (req, res) => {
        try {
            const { config } = configManager.load();
            if ((config.federation || {}).enabled === false) {
                return res.status(404).json({ error: 'Network presence is off on this machine.' });
            }
            res.json(build(config));
        } catch (e) {
            res.status(500).json({ error: e.message });
        }
    };

    router.get('/self', answer(() => buildSnapshot({
        configManager, registry, runtime, sysInfo: getSysInfo ? getSysInfo() : null
    })));
    router.get('/cards', answer((config) => cardList({ config: configManager.resolvePaths(config), registry, runtime })));

    return router;
}

module.exports = { makeRouter };
