/* ==========================================================================
   routes/auth.js — /api/auth: register, sign in, sign out, who am I
   --------------------------------------------------------------------------
       POST /api/auth/register    create a customer account and sign in
       POST /api/auth/login       sign in with email (or admin username) + password
       POST /api/auth/logout      sign out
       GET  /api/auth/me          who is signed in ({ user: null } for a visitor)

   How every file in routes/ is built (the same pattern in all of them):
     - The file exports a function that receives the database (`store`) and
       returns an express.Router(). app.js mounts it at an address, so
       router.post("/login") here answers POST /api/auth/login.
     - A route lists its steps in order: router.post(path, check, handler).
       Checks such as requireUser / requireRole (sessions.js) run first and
       stop the request with 401/403 before the handler is reached.
     - Handlers are async (they wait for MongoDB). Express 4 doesn't catch
       errors from async functions, so each handler is wrapped in wrap()
       (errors.js), which hands any thrown error to the error handler in
       app.js. That's why handlers just `throw bad("...")` on invalid input.
     - Routes stay thin: they read the request, call a function in
       services/ (where the business rules are) and send its result as JSON.
   ========================================================================== */

const express = require("express");
const { wrap, unauthorized, HttpError } = require("../errors");
const { createUser, publicUser } = require("../services/users");
const { mergeGuestCart } = require("../services/cart");
const { verifyPassword } = require("../passwords");
const { startSession, endSession, ensureSession } = require("../sessions");

// " Ana@Example.com" and "ana@example.com" are the same login: ignore case and spaces.
const sameText = (a, b) => (a || "").trim().toLowerCase() === (b || "").trim().toLowerCase();

// Slows down password guessing: after 8 failures for the same login within
// a minute, further attempts are refused for the rest of that minute.
// The counters live in memory (they reset when the server restarts) and are
// kept per LOGIN, not per person, so they also protect accounts against
// guesses coming from many computers. The cost: anyone can lock an account
// for a minute by failing 8 times (see "Problemas" in the README).
const failures = new Map();        // login -> { count, until }
function checkThrottle(login) {
    const entry = failures.get(login);
    if (entry && entry.until > Date.now() && entry.count >= 8) throw new HttpError(429, "Too many attempts. Wait a minute and try again.");
}
function recordFailure(login) {
    const entry = failures.get(login);
    // No entry yet, or the previous minute is over: start a new one-minute window.
    if (!entry || entry.until <= Date.now()) failures.set(login, { count: 1, until: Date.now() + 60000 });
    else entry.count++;
}

module.exports = store => {
    const router = express.Router();

    // The visitor's cart (kept under their anonymous session) moves into the
    // account they just signed in to, so nothing they added is lost.
    async function signedIn(req, res, user) {
        // Remember the visitor's cart BEFORE startSession replaces the session (and its id).
        const guestCart = req.session && !req.session.userId ? "guest:" + req.session.id : null;
        // A brand-new session id at every sign-in (see sessions.js: "session fixation").
        await startSession(store, req, res, user.id);
        // Administrators can't buy, so a visitor's cart is never merged into an admin account.
        if (guestCart && user.role === "customer") await mergeGuestCart(store, guestCart, user.id);
    }

    // POST /api/auth/register   { name, email, phone, address: {street, city, cep}, password }
    // The role is always "customer", whatever the body says: sending { role: "admin" }
    // here does nothing. Only an administrator can create admins (POST /api/users).
    // req.body ?? {} : a body of `null` becomes an empty form, which createUser rejects with 400.
    router.post("/register", wrap(async (req, res) => {
        const user = await createUser(store, req.body ?? {}, "customer");
        await signedIn(req, res, user);
        res.status(201).json({ user });
    }));

    // POST /api/auth/login   { login: "email or username", password }
    router.post("/login", wrap(async (req, res) => {
        const { login, password } = req.body ?? {};
        // Only text is a login; an object or array (e.g. {"$ne": null}) is a bad request, not a crash.
        if (typeof login !== "string") throw new HttpError(400, "Enter your email or username.");
        const key = login.trim().toLowerCase();
        // Checked before looking at the password, so a blocked login costs no scrypt work.
        checkThrottle(key);
        // Customers sign in with their email; administrators can also use their username.
        // The comparison happens here in JavaScript, never inside a MongoDB query, so
        // nothing a person types can change what the query does.
        const users = await store.list("users");
        const user = users.find(u => sameText(u.email, login) || (u.username && sameText(u.username, login)));
        // The same message for an unknown account and a wrong password, so the
        // form doesn't reveal which emails are registered.
        if (!user || !await verifyPassword(password, user)) {
            recordFailure(key);
            throw unauthorized("The email or password is incorrect. Check both fields and try again.");
        }
        failures.delete(key);                   // a correct password clears the counter
        await signedIn(req, res, user);
        // publicUser() removes salt and passwordHash: they never leave the server.
        res.json({ user: publicUser(user) });
    }));

    // POST /api/auth/logout
    // Deletes the session from the database (so an old copy of the cookie stops working)
    // and tells the browser to drop the cookie. 204 = done, nothing to send back.
    router.post("/logout", wrap(async (req, res) => {
        await endSession(store, req, res);
        res.status(204).end();
    }));

    // GET /api/auth/me   ->  { user: {...} }  or  { user: null } for a visitor
    // A visitor also gets a session cookie here: the page asks "who am I?" as soon as
    // it loads, so the cookie exists before the first cart request. Without this,
    // several first requests sent at the same time would each create their own session.
    router.get("/me", wrap(async (req, res) => {
        await ensureSession(store, req, res);
        // req.user was filled in by attachSession (sessions.js) from the cookie,
        // already without password fields.
        res.json({ user: req.user });
    }));

    return router;
};
