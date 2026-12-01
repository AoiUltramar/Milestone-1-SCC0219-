/* ==========================================================================
   index.js — starts the server:   npm start
   --------------------------------------------------------------------------
   Connects to MongoDB, creates the initial data if the database is new
   (products, physical servers and the admin/admin account), then listens.

   The order matters: the HTTP server only starts AFTER the database is
   ready, so no request can arrive while there is nothing to answer it with.
   Settings (port, MongoDB address, database name, test mode) come from
   environment variables, read in config.js.
   ========================================================================== */

const config = require("./config");
const store = require("./store");
const { createApp } = require("./app");
const { settleExpired } = require("./services/tables");

async function main() {
    // `store` is the module; `db` is the connected repository it returns
    // (list/get/insert/update/remove plus the raw collections).
    let db;
    try {
        // Connects, creates the indexes and seeds an empty database (store.js).
        db = await store.connect();
    } catch (err) {
        // The most common first-run problem is that MongoDB isn't running. The driver
        // reports it as a MongoServerSelectionError / MongoNetworkError / ECONNREFUSED;
        // for those, print what to do instead of a long stack trace.
        if (/Server|Network|ECONNREFUSED/.test(err.name + err.message)) {
            console.error(`\nCould not connect to MongoDB at ${config.MONGO_URL}\n  (${err.message})\n` +
                          "Start MongoDB first (see the Build Procedures in README.md), or set MONGO_URL.\n");
        } else {
            console.error("\nThe server could not start:", err);
        }
        // Exit code 1 = failure, so whoever started us (a terminal, Playwright) knows
        // it didn't work instead of waiting for a server that will never answer.
        process.exit(1);
    }
    // A loud reminder: in this mode anyone can call /api/test/reset and erase the data.
    if (config.TEST_MODE) console.warn("CC_TEST=1: the /api/test/* helpers are enabled. Do not use this mode in production.");

    // Expired subscriptions and trials are settled whenever capacity is
    // calculated; this timer also does it while the store is idle.
    // The .catch keeps one failed run (e.g. MongoDB briefly unreachable) from
    // crashing the server; the next run a minute later simply tries again.
    const timer = setInterval(() => settleExpired(db).catch(err => console.error("settle:", err.message)), 60000);

    // createApp() builds the Express app (app.js); listen() opens the port.
    // The callback runs once the port is open and the store can be visited in a browser.
    const server = createApp(db).listen(config.PORT, () => {
        console.log(`Cache & Carry running at http://localhost:${config.PORT}  (database "${config.DB_NAME}")`);
    });

    // Clean shutdown on Ctrl+C (SIGINT) or when the system/Playwright asks us to stop
    // (SIGTERM): stop the timer, let requests in progress finish (server.close stops
    // accepting new ones and calls back when the last one is done), then close the
    // MongoDB connection so no write is cut in half, and only then exit.
    const stop = () => {
        clearInterval(timer);
        server.close(() => db.close().then(() => process.exit(0)));
    };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
}

main();
