/* ==========================================================================
   app.js — builds the Express application
   --------------------------------------------------------------------------
   Two jobs:
     1. the REST API under /api/...  (JSON in, JSON out);
     2. serving the single-page application: index.html plus /static and
        /shared. Any other address (like /cart or /admin/products) also gets
        index.html, and the router running in the browser draws the page.

   How Express works here: every request walks down the list of app.use() /
   app.get() calls IN THE ORDER THEY ARE WRITTEN below, and stops at the
   first handler that sends a response. So the order is part of the logic:
       1. JSON body parsing and security headers   (every request)
       2. session lookup                           (every /api request)
       3. the API routes, then a JSON 404 for unknown /api addresses
       4. static files, then index.html for SPA addresses, then a plain 404
       5. the error handler, which catches anything thrown above

   createApp() receives the database (`store`) instead of opening it itself,
   so index.js decides which database to use (the store's or the tests').
   ========================================================================== */

const path = require("path");
const express = require("express");
const config = require("./config");
const { attachSession } = require("./sessions");
const { HttpError } = require("./errors");

// The project folder (one level above server/), where index.html lives.
const ROOT = path.join(__dirname, "..");

function createApp(store) {
    const app = express();
    // Don't announce "X-Powered-By: Express": it only helps someone looking for known bugs.
    app.disable("x-powered-by");
    // Turns a JSON request body into req.body. Bodies over 2 MB are refused with 413
    // (see the error handler), which stops anyone from filling the server's memory.
    app.use(express.json({ limit: "2mb" }));        // product photos arrive as small data: URLs

    // A few cheap, standard protections for every response.
    app.use((req, res, next) => {
        res.set("X-Content-Type-Options", "nosniff");   // the browser must trust our Content-Type, not guess it
        res.set("Referrer-Policy", "same-origin");      // other sites don't see our addresses (e.g. /?q=search)
        res.set("X-Frame-Options", "DENY");             // no other site can show the store inside a frame (clickjacking)
        next();                                         // continue to the next handler in the list
    });

    /* ---------- REST API ---------- */
    // First, for EVERY /api request: find the session cookie and the user it belongs
    // to (req.session, req.user). The routes below rely on it to check roles.
    app.use("/api", attachSession(store));
    // Each route file exports a function that receives the database and returns
    // an Express Router; mounting it at "/api/auth" makes its "/login" become
    // "/api/auth/login".
    app.use("/api/auth", require("./routes/auth")(store));
    app.use("/api/users", require("./routes/users")(store));
    app.use("/api/products", require("./routes/products")(store));
    app.use("/api/cart", require("./routes/cart")(store));
    // Availability is about the cart (how much more fits in it), so its handler lives in
    // routes/cart.js, but it has its own address outside /api/cart.
    app.get("/api/availability", require("./routes/cart").availability(store));
    // routes/orders.js groups the four routers that come from a purchase.
    const { orders, trials, subscriptions, servers } = require("./routes/orders")(store);
    app.use("/api/orders", orders);
    app.use("/api/trials", trials);
    app.use("/api/subscriptions", subscriptions);
    app.use("/api/servers", servers);
    // The test helpers can erase the whole database, so they only EXIST when the server
    // is started with CC_TEST=1 (Playwright does that). In normal use /api/test is a 404.
    if (config.TEST_MODE) app.use("/api/test", require("./routes/test")(store));
    // Reached only if no route above answered: an unknown API address. It answers in
    // JSON like every other API error, because db.js always expects JSON from /api.
    app.use("/api", (req, res) => res.status(404).json({ error: "Not found." }));

    /* ---------- The single-page application ---------- */
    // no-cache: the browser always asks whether a file changed (cheap, gets a 304).
    // Without it, a browser could keep running an old script after an update.
    const files = { setHeaders: res => res.set("Cache-Control", "no-cache") };
    // Only these two folders are public. server/, tests/, package.json, .git and the
    // rest of the project can't be downloaded (express.static also refuses "../").
    app.use("/static", express.static(path.join(ROOT, "static"), files));
    app.use("/shared", express.static(path.join(ROOT, "shared"), files));   // shared/config.js, read by the browser too
    // Every address without a file extension is a page of the SPA.
    // The pattern reads: starts with "/", is NOT /api/, /static/ or /shared/, and has no
    // "." anywhere. So /cart and /admin/products get index.html (the browser's router then
    // draws the right screen, which is what makes reloading or opening a link work), while
    // a missing file such as /logo.png falls through to the 404 below.
    app.get(/^\/(?!api\/|static\/|shared\/)[^.]*$/, (req, res) => {
        res.set("Cache-Control", "no-cache");
        res.sendFile(path.join(ROOT, "index.html"));
    });
    // Anything else (a file that doesn't exist).
    app.use((req, res) => res.status(404).type("text").send("Not found"));

    /* ---------- Errors ---------- */
    // Express recognizes an error handler by its FOUR parameters (err first), so `next`
    // must stay even though it is unused. Any route that throws, or calls next(err),
    // lands here. Every answer is { "error": "message" } so the browser can show it.
    // eslint-disable-next-line no-unused-vars
    app.use((err, req, res, next) => {
        // Errors our services throw on purpose (bad(), notFound(), conflict()… in errors.js):
        // their message is written for the customer and is safe to show.
        if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
        // Errors from express.json(): the body is not JSON, or is bigger than 2 MB.
        if (err.type === "entity.parse.failed") return res.status(400).json({ error: "The request body is not valid JSON." });
        if (err.type === "entity.too.large") return res.status(413).json({ error: "The request is too large." });
        // Other client errors raised by Express itself, such as a badly %-encoded
        // address (/api/products/%E0), keep their 4xx status instead of a 500.
        if (Number.isInteger(err.status) && err.status >= 400 && err.status < 500) {
            return res.status(err.status).json({ error: err.status === 400 ? "The request is not valid." : "The request could not be handled." });
        }
        // Anything else is a bug. The details go to the server's log for us; the visitor
        // gets a generic message, never the stack trace (it would reveal how the code works).
        console.error(err);
        res.status(500).json({ error: "Something went wrong on the server." });
    });

    return app;
}

module.exports = { createApp };
