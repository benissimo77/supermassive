// ROUTES
import express from 'express';
const router = express.Router();

import fetch from 'node-fetch';
import { applyGuestIdentity, backfillSessionFromGuestCookies } from '../utils/guestIdentity.js';

// Route for when user submits PLAY form
router.post('/play', (req, res) => {
	console.log('A user has POSTed:', req.body, req.session);
	// Validate req.body.room and req.body.name req.body.avatar
	// Note - might not need to validate here since will validate after the redirect
	// Just basic 'do they exist' on fields

	// Assume validated - store their entered details in a cookie so no need to retrieve after
	applyGuestIdentity(req, res, {
		room: req.body.room.toUpperCase(),
		name: req.body.name,
		avatar: req.body.avatar
	});

	// If we have a room then redirect according to the URL pattern
	if (req.session.room) {
		return res.redirect('/play/' + req.session.room);
	}
	// ... and if we don't have a room then there is no point in continuing... simply go back to index.html
	res.sendFile('index.html', { root: './public' });
})


// // And a route for the expected shape of the URL when a player wants to play a game (ROOM/NAME)
// // Passed here via successful redirect from above POST request, also useful if the user refreshes the page in their browser
router.get('/play/:room', (req, res) => {
	console.log('routes.get /play/:room:', req.params, req.session, req.query, req.originalUrl);

	// Validation - we want to protect against attack by passing any room name (must have gone via the POST above)
	// In development, allow query params to skip the session check
	const isDevOverride = process.env.NODE_ENV === 'development' && req.query.name && req.query.avatar;

	backfillSessionFromGuestCookies(req);
	if (req.params.room && req.params.room.length > 3 && (isDevOverride || (req.session.name && req.session.avatar))) {
		// If we have a room then go to phaserplay.html
		res.sendFile('phaserplay.html', { root: './public' });
	} else {
		// If above validation fails there is no point in continuing... simply go back to play/index.html
		res.redirect('/play?room=' + req.params.room);
	}
});

// router.get('/play', (req, res) => {
// 	console.log('routes.get /play:', req.params, req.session, req.query, req.originalUrl);
// perform validation on room / name here...

// If no session data then first-time go direct to index.html to fill out player form
// Otherwise we already have details set up - go instead to play.html
// NOTE: this works well, but not sure I like this way of doing things
// I have play/index.html set up so just calling videoswipe.net/play will go to the exact right place
// Why complicate things further by intercepting this route and modifying it here?
// if (req.session.room) {
// 	res.sendFile('play.html', { root: './public' });
// } else {
// 	res.sendFile('play/index.html', { root: './public' });
// }
// })

// Add image proxy route
router.get('/proxy-image', async (req, res) => {
	try {
		const imageUrl = req.query.url;

		console.log('routes.public.js:: proxy-image URL:', imageUrl);

		if (!imageUrl) {
			return res.status(400).send('URL parameter is required');
		}

		// Validate URL to prevent abuse
		try {
			new URL(imageUrl);
		} catch (e) {
			return res.status(400).send('Invalid URL');
		}

		// Fetch the image
		const response = await fetch(imageUrl, {
			headers: {
				// Browser-like headers to avoid detection
				'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
				'Accept': 'image/*',
				// No Origin or Referer headers
			}
		});

		if (!response.ok) {
			return res.status(response.status).send('Error fetching image');
		}

		// Forward content type
		const contentType = response.headers.get('content-type');
		if (contentType) {
			res.setHeader('Content-Type', contentType);
		}

		// Allow CORS
		res.setHeader('Access-Control-Allow-Origin', '*');

		// Cache control
		res.setHeader('Cache-Control', 'public, max-age=86400');

		// Stream the response
		response.body.pipe(res);
	} catch (error) {
		console.error('Image proxy error:', error);
		res.status(500).send('Error fetching image');
	}
});


// Public-friendly redirect to the league API invite landing handler
// router.get('/join-league', (req, res) => {
// 	const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
// 	return res.redirect(`/api/league/join-league${qs}`);
// });

// Expose session join message for dashboard to consume (clears after read)
router.get('/api/session/joined-league', (req, res) => {
	try {
		const jl = req.session.joinedLeague;
		if (jl) delete req.session.joinedLeague;
		res.json({ joinedLeague: jl || null });
	} catch (err) {
		res.status(500).json({ error: 'Server error' });
	}
});

export default router;
