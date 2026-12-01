/* ==========================================================================
   routes/test.js — helpers for the automatic tests (only with CC_TEST=1)
   --------------------------------------------------------------------------
       POST /api/test/reset     empty the database and seed it again
       POST /api/test/expire    make trials/subscriptions end in the past, to
                                test what happens when time runs out
   These routes are NOT registered in normal operation.

   They have no sign-in check on purpose: the tests call them directly. That
   is safe only because app.js mounts this file when CC_TEST=1, which only
   Playwright's test server sets (with its own database, cacheandcarry_test).
   Without it, /api/test/... is a 404 like any unknown address.
   ========================================================================== */

const express = require("express");
const { wrap, bad } = require("../errors");
const { reset } = require("../store");

module.exports = store => {
    const router = express.Router();

    // Called before EVERY test (tests/fixtures.js), so each one starts from the same
    // known data: 10 products, 3 servers and admin/admin.
    router.post("/reset", wrap(async (req, res) => {
        await reset(store);
        res.status(204).end();
    }));

    // body: { collection: "trials" | "subscriptions", userId?: "..." }
    // Tests can't wait 14 days for a trial or a month for a subscription to end, so
    // this moves the end date one minute into the past. The next read settles them
    // (expired / released) exactly as the real timer would. Only these two collections
    // can be named, so the request can't touch anything else.
    router.post("/expire", wrap(async (req, res) => {
        const { collection, userId } = req.body ?? {};
        if (!["trials", "subscriptions"].includes(collection)) throw bad("collection must be trials or subscriptions.");
        const past = new Date(Date.now() - 60000).toISOString();
        const result = await store.cols[collection].updateMany(userId ? { userId } : {}, { $set: { endsAt: past } });
        res.json({ changed: result.modifiedCount });
    }));

    return router;
};
