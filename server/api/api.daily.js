// api.daily.js
// JSON endpoints for the Daily Quiz feature, consumed by client-side JS (currently just
// websrc/daily/daily-stats.js). Page/redirect logic for the feature lives separately in
// server/routes/routes.daily.js - this file is purely the fetch()-able JSON side of it,
// matching the split every other feature in this codebase uses (api.seasons.js, api.quiz.js,
// api.leaderboard.js are all JSON-only, mounted under /api/*; routes.*.js files serve
// pages/redirects/forms, mounted at top level).
//
// Deliberately does NOT use api.seasons.js's/api.quiz.js's checkAuth/checkHost middleware -
// those gate on a logged-in host, which isn't the identity this endpoint cares about. This
// checks guest/player identity (req.session.name/avatar) the same way routes.daily.js does.
import express from 'express';
import { getCurrentDailySeason, getTodaysEpisode, hasGuestCompletedEpisode } from '../utils/dailySeason.js';

const router = express.Router();

// GET /api/daily/today
// Answers exactly what the stats page's play-CTA needs to know: is there an episode
// scheduled today, and has this guest already played it. Returns {identified: false} if
// session identity isn't known (e.g. it expired between page load and this fetch).
router.get('/today', async (req, res) => {
	if (!(req.session.name && req.session.avatar)) {
		return res.json({ identified: false });
	}

	const season = await getCurrentDailySeason();
	const episode = getTodaysEpisode(season);
	if (!episode) {
		return res.json({ identified: true, hasEpisodeToday: false });
	}

	const alreadyPlayed = await hasGuestCompletedEpisode(req.cookies.guestID, season._id, episode.quizID);
	res.json({ identified: true, hasEpisodeToday: true, alreadyPlayed });
});

export default router;
