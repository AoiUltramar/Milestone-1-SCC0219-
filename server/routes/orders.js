/* ==========================================================================
   routes/orders.js — /api/orders, /api/trials, /api/subscriptions, /api/servers
   --------------------------------------------------------------------------
       GET   /api/orders                 own orders (administrators: all)
       POST  /api/orders                 PAY for the cart   { card: { name, number, expiry, cvv } }
       GET   /api/trials                 own free trial (administrators: all)
       POST  /api/trials                 start the free trial
       GET   /api/subscriptions          own subscriptions (administrators: all)
       PATCH /api/subscriptions/:id      cancel it          { status: "cancelled" }
       GET   /api/servers                physical servers and free capacity (administrators)
       POST  /api/servers                add a physical server (administrators)

   Four small resources that all come from buying something, so they share a
   file. Unlike the other route files, this one returns FOUR routers, and
   app.js mounts each at its own address. The rules (checking the card,
   taking stock, refunds, server capacity) are in services/orders.js,
   trials.js, subscriptions.js and servers.js. For how a route file works,
   see the note in routes/auth.js.
   ========================================================================== */

const express = require("express");
const { wrap, bad, unauthorized, forbidden } = require("../errors");
const { requireUser, requireRole } = require("../sessions");
const { checkout } = require("../services/orders");
const { listTrials, createTrial } = require("../services/trials");
const { listSubscriptions, cancelSubscription } = require("../services/subscriptions");
const { listServers, addServer } = require("../services/servers");

// Only customers buy things; explain it to administrators and visitors.
// Like requireRole("customer"), but with a message that says which action was refused
// ("Please sign in to pay."), which the cart and trial pages show as is.
const customerOnly = action => (req, res, next) => {
    if (!req.user) return next(unauthorized(`Please sign in to ${action}.`));
    if (req.user.role !== "customer") return next(forbidden(`Administrator accounts can't ${action}. Sign in as a customer.`));
    next();
};

module.exports = store => {
    /* ---------- /api/orders ---------- */
    const orders = express.Router();
    // A customer sees only their own orders (filtered by userId in the query); an admin
    // sees all of them, for the dashboard. Newest first: ISO dates sort like text.
    orders.get("/", requireUser, wrap(async (req, res) => {
        const list = await store.list("orders", req.user.role === "admin" ? {} : { userId: req.user.id });
        res.json(list.sort((a, b) => b.date.localeCompare(a.date)));
    }));
    // PAY. Only the card comes from the request: WHAT is bought is the customer's cart,
    // as saved on the server, and the prices come from the products. checkout() checks
    // the card, takes the stock (never below zero, even with simultaneous payments),
    // creates the order and its subscriptions, and empties the cart, all or nothing.
    // `?.`: if there is no body at all, card is undefined and checkout() answers 400.
    orders.post("/", customerOnly("pay"), wrap(async (req, res) => {
        res.status(201).json(await checkout(store, req.user, req.body?.card));
    }));

    /* ---------- /api/trials (our own feature: the free VM trial) ---------- */
    const trials = express.Router();
    // The customer's own trial (an array with zero or one item); admins get all of them.
    trials.get("/", requireUser, wrap(async (req, res) => res.json(await listTrials(store, req.user))));
    // Start it: one per account, no card. Answers 409 if the account already used its
    // trial or the chosen data center has no room left.
    trials.post("/", customerOnly("start trials"), wrap(async (req, res) => {
        res.status(201).json(await createTrial(store, req.user, req.body ?? {}));
    }));

    /* ---------- /api/subscriptions ---------- */
    const subscriptions = express.Router();
    // Own subscriptions (admins: all). Ones that reached their end date are marked
    // "expired" before the list is returned, so it is never out of date.
    subscriptions.get("/", requireUser, wrap(async (req, res) => res.json(await listSubscriptions(store, req.user))));
    // The only change a customer can make is cancelling. Accepting any other field
    // (status: "active", paid, endsAt...) would let someone extend or reprice what they
    // bought, so everything else is refused. The service also checks that the
    // subscription belongs to this customer (404 otherwise) and computes the refund.
    subscriptions.patch("/:id", customerOnly("cancel subscriptions"), wrap(async (req, res) => {
        if (req.body?.status !== "cancelled") throw bad('The only change allowed is { "status": "cancelled" }.');
        res.json(await cancelSubscription(store, req.user, req.params.id));
    }));

    /* ---------- /api/servers (the physical machines the VMs run on) ---------- */
    const servers = express.Router();
    // Each server with its total and FREE CPU, RAM, disk and GPU (admin dashboard).
    servers.get("/", requireRole("admin"), wrap(async (req, res) => res.json(await listServers(store))));
    // Adding a server immediately raises the VM capacity of its data center.
    servers.post("/", requireRole("admin"), wrap(async (req, res) => {
        res.status(201).json(await addServer(store, req.body ?? {}));
    }));

    return { orders, trials, subscriptions, servers };
};
