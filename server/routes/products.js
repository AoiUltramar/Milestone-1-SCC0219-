/* ==========================================================================
   routes/products.js — /api/products
   --------------------------------------------------------------------------
       GET    /api/products?category=vms&q=gpu   the catalog (anyone)
       GET    /api/products/:id                  one product (anyone)
       POST   /api/products                      create (administrators)
       PATCH  /api/products/:id                  change some fields (administrators)
       DELETE /api/products/:id                  delete (administrators)

   Reading the catalog needs no sign-in; every change needs an administrator,
   checked by requireRole("admin") BEFORE the handler runs (so a customer or
   visitor gets 401/403 and nothing is touched). The validation rules (price,
   stock, VM specs, what blocks a deletion) are in services/products.js.
   For how a route file works, see the note in routes/auth.js.
   ========================================================================== */

const express = require("express");
const { wrap } = require("../errors");
const { requireRole } = require("../sessions");
const products = require("../services/products");

module.exports = store => {
    const router = express.Router();

    // The catalog, optionally filtered: ?category=vms and/or ?q=words (search by name and
    // description). For VM plans, `stock` is not a stored number: it is computed from the
    // free room on the physical servers (capacity.js), so it is always up to date.
    router.get("/", wrap(async (req, res) => {
        res.json(await products.listProducts(store, { category: req.query.category, q: req.query.q }));
    }));

    // One product, or 404 if the id doesn't exist (getProduct throws notFound()).
    router.get("/:id", wrap(async (req, res) => {
        res.json(await products.getProduct(store, req.params.id));
    }));

    // Create. The id is the `id` sent, or else made from the name ("Dedicated IP" ->
    // "dedicated-ip"); an id that already exists answers 409. 201 Created, with the
    // product as the catalog shows it.
    router.post("/", requireRole("admin"), wrap(async (req, res) => {
        res.status(201).json(await products.createProduct(store, req.body ?? {}));
    }));

    // Edit. Only the fields sent change (PUT is accepted as a synonym of PATCH). The id
    // itself can't be changed, and a VM plan's stock can't be typed: it comes from the servers.
    const update = wrap(async (req, res) => {
        res.json(await products.updateProduct(store, req.params.id, req.body ?? {}));
    });
    router.patch("/:id", requireRole("admin"), update);
    router.put("/:id", requireRole("admin"), update);

    // Delete. Refused (409) while a subscription or free trial still uses the product,
    // because those records point to it. 204 = deleted, nothing to send back.
    router.delete("/:id", requireRole("admin"), wrap(async (req, res) => {
        await products.deleteProduct(store, req.params.id);
        res.status(204).end();
    }));

    return router;
};
