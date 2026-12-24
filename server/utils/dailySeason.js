// dailySeason.js
// Looks up the official platform-wide Daily Quiz season and today's episode within it, and
// checks whether a given guest has already completed today's episode. Used by
// routes.daily.js - specifically only from the "actually start playing" step (GET /daily/play),
// never from GET /daily or GET /daily/stats, which do no season/episode/room work at all.

import Season from '../models/mongo.season.js';
import GameSession from '../models/mongo.gameSession.js';
import PlayerResult from '../models/mongo.playerResult.js';
import { getUTCDayBounds, isSameUTCDay } from './dailyTime.js';

// The one place in the whole codebase that names this feature's Season slug - Season itself
// (mongo.season.js) has no concept of "daily quiz" baked in, just a generic slug field. A
// second, distinct daily-quiz-like feature would just pick its own slug and its own small
// lookup module like this one - no schema change needed.
const DAILY_QUIZ_SLUG = 'daily-quiz';

// Newest match wins defensively, in case an admin forgets to close out the previous daily
// season's endDate before creating a new one with the same slug.
export async function getCurrentDailySeason() {
	const now = new Date();
	return Season.findOne({
		slug: DAILY_QUIZ_SLUG,
		startDate: { $lte: now },
		$or: [{ endDate: null }, { endDate: { $gte: now } }]
	}).sort({ startDate: -1 });
}

export function getTodaysEpisode(season) {
	if (!season) return null;
	const now = new Date();
	return season.episodes.find(ep => isSameUTCDay(ep.airDate, now)) || null;
}

export async function hasGuestCompletedEpisode(guestID, seasonID, quizID) {
	if (!guestID) return false;
	const { start, end } = getUTCDayBounds();
	const sessions = await GameSession.find({
		seasonID,
		gameID: quizID,
		startTime: { $gte: start, $lt: end }
	}).select('_id');

	if (sessions.length === 0) return false;

	const sessionIds = sessions.map(s => s._id);
	return PlayerResult.exists({ guestID, gameSessionID: { $in: sessionIds } });
}
