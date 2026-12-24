// guestIdentity.js
// Durable guest name/avatar cookies - separate from both the auth session cookie and the
// existing global guestID cookie (server/app.js). These answer exactly one question: "has
// this browser already told us a name/avatar before" - so routes.daily.js can skip the entry
// form for a returning guest without touching app.js's platform-wide guestID middleware at all.
//
// Deliberately NOT a profile store: a name/avatar change here only ever affects plays from
// that point forward. Past PlayerResult documents are never retroactively rewritten - guestID
// itself never changes regardless of how many times name/avatar are updated.

const isProduction = process.env.NODE_ENV === 'production';

// Mirrors server/app.js's existing guestID cookie options exactly.
const GUEST_COOKIE_OPTS = {
    httpOnly: true,
    secure: isProduction,
    sameSite: 'lax',
    maxAge: 365 * 24 * 60 * 60 * 1000
};

export function setDurableGuestCookies(res, name, avatar) {
    res.cookie('guestName', name, GUEST_COOKIE_OPTS);
    res.cookie('guestAvatar', avatar, GUEST_COOKIE_OPTS);
}

// If the session doesn't already know who this is but the durable cookies do, backfill the
// session from them. Doesn't call session.save() - that's the caller's responsibility, same
// as every other place in this codebase that mutates req.session.
export function backfillSessionFromGuestCookies(req) {
    if (!req.session.name && req.cookies.guestName) {
        req.session.name = req.cookies.guestName;
    }
    if (!req.session.avatar && req.cookies.guestAvatar) {
        req.session.avatar = req.cookies.guestAvatar;
    }
}

// The one function every guest-entry POST handler calls. `room` is optional - routes.daily.js's
// entry step has no room at all (see routes.daily.js), while routes.solo.js/routes.public.js
// always pass a real one.
export function applyGuestIdentity(req, res, { room, name, avatar }) {
    console.log('Applying guest identity:', { room, name, avatar });
    if (room !== undefined) {
        req.session.room = room;
    }
    req.session.name = name;
    req.session.avatar = avatar;
    req.session.host = false;
    setDurableGuestCookies(res, name, avatar);
}
