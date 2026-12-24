// ROUTES
// /daily - the short, memorable global entry point for the Daily Quiz. It has exactly two
// possible pages, decided directly here with no intermediate redirect: the entry form
// (identity not yet known) or the stats page (identity known) - refreshing or re-visiting
// always lands back on the same one, since the choice is re-evaluated from current
// cookie/session state every time. Deliberately no room/season/GameSession work happens
// here - that's all deferred to GET /daily/play, the one moment a room/session genuinely
// needs to exist (see Phase 5 of the plan for the full rationale).
import express from 'express';
import { generateNewRoomName } from '../utils/roomCode.js';
import { applyGuestIdentity, backfillSessionFromGuestCookies } from '../utils/guestIdentity.js';
import { getCurrentDailySeason, getTodaysEpisode, hasGuestCompletedEpisode } from '../utils/dailySeason.js';

const router = express.Router({ strict: true });

// Runs for every route below, since any of them can be the first hit of a visit (bookmarked,
// typed directly, refreshed) - none can assume a prior route in this file already ran it.
router.use((req, res, next) => {
	backfillSessionFromGuestCookies(req);
	next();
});

// The router: known identity -> stats page (static file); unknown -> entry form (static
// file). Both are plain HTML served as-is - no server-side HTML building here at all. The
// stats page's one dynamic piece (today's play-CTA) is filled in client-side by
// daily-stats.js, via GET /api/daily/today (see server/api/api.daily.js) - the same
// static+fetch(JSON) pattern used elsewhere in this codebase (entry.html/play-entry.js, the
// dashboard leaderboard). This file stays pages/redirects only, matching every other
// routes.*.js file - JSON endpoints for this feature live in api.daily.js, not here.
router.get('/', (req, res) => {
	if (!(req.session.name && req.session.avatar)) {
		return res.sendFile('entry.html', { root: './public/daily' });
	}
	res.sendFile('stats.html', { root: './public/daily' });
});

// Submits the entry form above - no room involved at this stage at all (see entry.html's
// comment). Lands back on GET / above, which now renders the stats page directly.
router.post('/', (req, res) => {
	
	applyGuestIdentity(req, res, {
		name: req.body.name,
		avatar: req.body.avatar
	});

	req.session.save(() => {
		res.redirect('/daily');
	});
});

// The only place a room/GameSession gets created for the daily quiz - reachable only once
// identity is known and only when there's actually something to play. Every fallback case
// here redirects to the same place (/daily) since it now correctly renders stats for a known
// identity regardless of why play didn't proceed.
router.get('/play', async (req, res) => {
	if (!(req.session.name && req.session.avatar)) {
		return res.redirect('/daily');
	}

	const season = await getCurrentDailySeason();
	const episode = getTodaysEpisode(season);
	if (!season || !episode) {
		return res.redirect('/daily');
	}

	const alreadyPlayed = await hasGuestCompletedEpisode(req.cookies.guestID, season._id, episode.quizID);
	if (alreadyPlayed) {
		return res.redirect('/daily');
	}

	const room = generateNewRoomName();
	req.session.room = room;

	req.session.save(() => {
		const queryParams = [
			`room=${room}`,
			`q=${encodeURIComponent(episode.quizID)}`,
			`s=${encodeURIComponent(season._id)}`
		];
		res.redirect(`/solo/${room}/quiz?${queryParams.join('&')}`);
	});
});

export default router;
