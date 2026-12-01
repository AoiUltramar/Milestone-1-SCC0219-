/* ==========================================================================
   routes/users.js — /api/users
   --------------------------------------------------------------------------
       GET    /api/users?role=customer     list (administrators)
       POST   /api/users                   create a customer or administrator (administrators)
       GET    /api/users/:id               one user (administrators, or the user themselves)
       PATCH  /api/users/:id               edit (administrators, or the user themselves)
       DELETE /api/users/:id               remove (administrators)

   Customers use this file only for their own profile (My account). The
   rules (unique email, current password to change your own password, who
   can't be deleted) are in services/users.js. For how a route file works
   (Router, checks before the handler, wrap), see the note in routes/auth.js.
   ========================================================================== */

const express = require("express");
const { wrap, forbidden } = require("../errors");
const { requireUser, requireRole } = require("../sessions");
const users = require("../services/users");

module.exports = store => {
    const router = express.Router();

    // An administrator may touch any account; everyone else only their own.
    // It runs after requireUser, so req.user always exists here. ":id" in the
    // address arrives as req.params.id. next() continues, next(error) stops with 403.
    const ownOrAdmin = (req, res, next) =>
        next(req.user.role === "admin" || req.user.id === req.params.id ? undefined : forbidden());

    // GET /api/users?role=customer : the admin users page. Without ?role= it lists everyone.
    router.get("/", requireRole("admin"), wrap(async (req, res) => {
        res.json(await users.listUsers(store, req.query.role));
    }));

    // POST /api/users : unlike /api/auth/register, here the role comes from the body,
    // because only an administrator gets this far. createUser rejects any role other
    // than "customer" or "admin". 201 Created, with the new user (no password fields).
    router.post("/", requireRole("admin"), wrap(async (req, res) => {
        const body = req.body ?? {};
        res.status(201).json(await users.createUser(store, body, body.role ?? "customer"));
    }));

    router.get("/:id", requireUser, ownOrAdmin, wrap(async (req, res) => {
        res.json(await users.getUser(store, req.params.id));
    }));

    // Editing. PUT is accepted as a synonym of PATCH, and both change only the fields
    // that are sent. req.user (who is asking) goes to the service, which decides
    // whether the current password is needed, and ignores attempts to change the role.
    const update = wrap(async (req, res) => {
        res.json(await users.updateUser(store, req.params.id, req.body ?? {}, req.user));
    });
    router.patch("/:id", requireUser, ownOrAdmin, update);
    router.put("/:id", requireUser, ownOrAdmin, update);

    // Deleting: the service refuses the default admin, yourself, and customers with
    // active subscriptions. 204 = deleted, nothing to send back.
    router.delete("/:id", requireRole("admin"), wrap(async (req, res) => {
        await users.deleteUser(store, req.params.id, req.user);
        res.status(204).end();
    }));

    return router;
};
