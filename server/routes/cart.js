/* ==========================================================================
   routes/cart.js — /api/cart (the cart of whoever makes the request)
   --------------------------------------------------------------------------
       GET    /api/cart                  lines with their product, totals
       POST   /api/cart/items            add   { productId, qty, options, months }
       PATCH  /api/cart/items/:key       change { qty } or { months }
       DELETE /api/cart/items/:key       remove a line
       DELETE /api/cart                  empty the cart
       GET    /api/availability?dataCenter=São Paulo   how many more of each product fit
   The owner is the signed-in user or, for a visitor, an anonymous session.

   There is no requireUser here on purpose: visitors can build a cart without
   an account (requirement 19), and it moves into their account when they
   sign in (routes/auth.js). Paying is in routes/orders.js and does need a
   customer. The stock and capacity rules are in services/cart.js. For how a
   route file works, see the note in routes/auth.js.
   ========================================================================== */

const express = require("express");
const { wrap, bad } = require("../errors");
const { ensureSession, cartOwner } = require("../sessions");
const cart = require("../services/cart");

// What a visitor who never touched the cart sees: same shape as a real cart.
const EMPTY = { lines: [], total: 0, monthlyTotal: 0, count: 0 };

module.exports = store => {
    const router = express.Router();

    // Visitors get an anonymous session the first time they change the cart.
    // Returns the cart's owner: the user's id, or "guest:<session id>" for a visitor.
    const owner = async (req, res) => {
        await ensureSession(store, req, res);
        return cartOwner(req);
    };

    // Reading doesn't create a session (cartOwner, not owner): someone who only looks
    // at the cart page doesn't need one, and gets the EMPTY cart.
    router.get("/", wrap(async (req, res) => {
        const who = cartOwner(req);
        res.json(who ? await cart.getCart(store, who) : EMPTY);
    }));

    // Add { productId, qty, options, months }. Never more than the stock or capacity:
    // if less fits, the service adds what fits and answers { added, capped: true }.
    // The price is NOT taken from the request: it always comes from the product in the database.
    router.post("/items", wrap(async (req, res) => {
        const result = await cart.addItem(store, await owner(req, res), req.body ?? {});
        res.status(201).json(result);
    }));

    // Change one line. `:key` identifies the line (product + options + term, see
    // lineKey in services/cart.js), because the same product with different options
    // is a different line. Send { qty } (0 removes the line; the answer `kept` is what
    // was kept after the stock limit) or { months } (1, 3 or 12).
    // Send ONE of them per request, as the store's pages do (Cart.setQty /
    // Cart.setDuration): changing `months` gives the line a new key, so a `qty` sent
    // in the same request would look for the old key and change nothing.
    router.patch("/items/:key", wrap(async (req, res) => {
        const who = await owner(req, res);
        const { qty, months } = req.body ?? {};
        if (qty === undefined && months === undefined) throw bad("Send the new qty or months.");
        if (months !== undefined) await cart.setDuration(store, who, req.params.key, months);
        if (qty !== undefined) return res.json({ kept: await cart.setQty(store, who, req.params.key, qty) });
        res.json({});
    }));

    // Remove one line, or (below) empty the whole cart: only the customer does this,
    // as the assignment requires ("the cart is only emptied by paying or by the customer").
    router.delete("/items/:key", wrap(async (req, res) => {
        await cart.removeItem(store, await owner(req, res), req.params.key);
        res.status(204).end();
    }));

    router.delete("/", wrap(async (req, res) => {
        await cart.clearCart(store, await owner(req, res));
        res.status(204).end();
    }));

    return router;
};

// Mounted separately at /api/availability.
// GET /api/availability?dataCenter=São Paulo  ->  { "standard-vm": 4, "dedicated-ip": 10, ... }
// How many MORE units of each product this cart can still take; the catalog uses it to
// show "Only N left" and to disable Add buttons. A visitor without a session counts as
// an empty cart ("guest:none" owns no cart). ?ignoreCart=1 ignores the cart (used by the
// free-trial page, where the cart doesn't matter).
module.exports.availability = store => wrap(async (req, res) => {
    res.json(await cart.availability(store, cartOwner(req) ?? "guest:none", req.query.dataCenter, { ignoreCart: req.query.ignoreCart === "1" }));
});
