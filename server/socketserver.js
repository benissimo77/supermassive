import { Server } from 'socket.io';
import { instrument } from '@socket.io/admin-ui';
import { sessionMiddleware, cookieParserMiddleware } from './app.js';
import { Room } from './room.js';
import { getEventLoopLag } from './utils/eventLoopLag.js';

export default function createSocketServer(server) {
	// Initialize Socket.IO
	const io = new Server(server, {
		transports: ['websocket', 'polling'],
		allowEIO3: true, // If you are using Engine.IO v3 clients
		// Heartbeat: detect a dead connection in at most ~18s (pingInterval + pingTimeout) instead of the
		// default ~45s (25s + 20s). Until a dead socket is detected, everything sent to it is silently lost
		// and the host shows a stale "connected" player; once detected, reconnect + resync repair it.
		pingInterval: 10000,
		pingTimeout: 8000,
		cors: {
			origin: process.env.NODE_ENV === 'production'
				? ['https://admin.socket.io']
				: ['https://admin.socket.io', 'http://localhost:3000'],
			methods: ['GET', 'POST'],
			credentials: true
		},
		// Lets a briefly-dropped client (wifi blip, backgrounded tab) resume its session with
		// buffered missed events instead of a full reconnect + app-level resync. Default
		// in-memory recovery storage is fine here - single-server deployment, no Redis/adapter.
		connectionStateRecovery: {
			maxDisconnectionDuration: 2 * 60 * 1000, // 2 minutes
			skipMiddlewares: true
		}
	});

	// Use session middleware with Socket.IO
	io.use((socket, next) => {
		sessionMiddleware(socket.request, {}, next);
	});

	// Parse cookies so the durable guestID cookie (set over HTTP before the socket connects) is readable in identifyUser()
	io.use((socket, next) => {
		cookieParserMiddleware(socket.request, {}, next);
	});

	// Initialization for the Admin UI (note password must be encrypted)
	instrument(io, {
		mode: 'development',
		auth: process.env.NODE_ENV === 'production' ? {
			type: "basic",
			username: process.env.ADMIN_USERNAME,
			password: process.env.ADMIN_PASSWORD
		} : false
	});

	// Store all room objects, keyed on the 4-CHAR ID of the room
	const rooms = {};

	// Helper to get stats for all active rooms
	io.getRoomStats = () => {
		const stats = {};
		Object.keys(rooms).forEach(roomID => {
			const room = rooms[roomID];
			if (room) {
				const playercount = (room.players ? room.players.length : 0);
				const hostcount = (room.hosts ? room.hosts.length : 0);
				// We include rooms with players/hosts, or non-default rooms
				if (playercount > 0 || hostcount > 0 || (roomID !== '__default__' && roomID !== undefined)) {
					stats[roomID] = {
						players: playercount,
						hosts: hostcount,
						game: room.game ? (room.game.name || 'Active') : 'Lobby'
					};
				}
			}
		});
		return stats;
	};


	io.on('connection', (socket) => {

		// ADDED PURELY FOR MONEYTREE - not needed after this
		socket.on('client:saveresults', (results) => {
			console.log('Client save results:', results);
			io.emit('connection', 'Caught results:', results);
		});

		// Experiment with tapping directly into socketIO pingpong system
		// Doesn't work well - no way to get enough data to measure latency...
		socket.conn.on("packet", (packet) => {
			// console.log('Received packet:', packet);
		});

		// Identify the user and their room
		const userObj = identifyUser(socket);

		// Synchronize the identified data back to the session for persistence on refresh
		if (socket.request.session) {
			const s = socket.request.session;
			s.name = userObj.name;
			s.avatar = userObj.avatar;
			s.room = userObj.room;
			s.role = userObj.role;
			s.host = userObj.host;
			s.lastActive = Date.now();
			s.save();
		}

		console.log(`>>> Socket connected [${socket.id}] as ${userObj.name} in room ${userObj.room} (${userObj.role}) Transport: ${socket.conn.transport.name}`);

		// Create or get the room
		if (!rooms[userObj.room]) {
			rooms[userObj.room] = new Room(io, userObj.room, () => {
				delete rooms[userObj.room];
				console.log('Deleted room:', userObj.room);
			});
			console.log('Created new room:', userObj.room);
		}
		const thisRoom = rooms[userObj.room];

		// Add the user to the room
		thisRoom.addUserToRoom(socket, userObj);
	});

	io.on('disconnect', (socket) => {
		console.log('io.disconnect:', socket.id);
	});

	// Keeping the below code as a sample of how to integrate into admin UI
	// UPDATE: Claude tells me this is not possible for the regular admin.socket.io admin dashboard
	// Would need to be part of a self-built admin interface.
	// try {
	// 	const adminNs = io.of('/admin'); // admin namespace created by instrument()
	// 	adminNs.emit('server:ping-result', {
	// 		socketId: result.socketId,
	// 		device: result.device,
	// 		roundTripTime: result.roundTripTime,
	// 		timestamp: result.timestamp,
	// 		room: result.room
	// 	});
	// } catch (e) {
	// 	console.warn('Could not emit to admin namespace:', e);
	// }

	// Finally, since we know we have at least one connection we can log the current event loop lag
	// Monitor the server event loop
	console.log('Current event loop lag:', getEventLoopLag());

	return io;
}


/**
 * Extracts identity and placement info from the session and referer URL.
 * Supports development overrides for testing multiple clients in one browser.
 */
function identifyUser(socket) {
	const session = socket.request.session || {};
	const referer = socket.handshake.headers.referer;

	// 1. Initial Identity (defaults or existing session data)
	let userObj = {
		sessionID: socket.request.sessionID,
		guestID: socket.request.cookies?.guestID || null,
		socketID: socket.id,
		userID: session.passport?.user || session.user?._id || null,
		name: session.name || 'Guest',
		avatar: session.avatar || 'default',
		room: session.room || '__default__',
		host: !!session.host,
		role: session.role || 'player'
	};

	// 2. Override based on URL Path (e.g. /host/ROOM1 vs /play/ROOM1)
	if (referer) {
		try {
			const url = new URL(referer);
			const pathSegments = url.pathname.split('/').filter(s => s.length > 0);
			const [type, roomCode] = pathSegments;

			const roomCodeUpper = roomCode ? roomCode.toUpperCase() : null;
			const sessionRoomUpper = session.room ? session.room.toUpperCase() : null;

			// /solo/ROOM1/quiz is the unauthenticated solo-mode host view (see
			// routes.solo.js) - it's the same host page served a different way, so it's
			// granted host privileges via the exact same check as a real /host connection.
			const isSoloHost = type === 'solo';

			if (type === 'host' || isSoloHost) {
				// Security check: Only allow host privileges if the user owns the room in their session,
				// or if they are an elevated user (Admin/Producer).
				
				// Producers often use different devices, so we also trust the session.room 
				// which was verified against the DB in the checkRoom HTTP middleware.
				const isStaff = session.role === 'admin' || session.role === 'producer';

				if (isStaff || (roomCodeUpper && roomCodeUpper === sessionRoomUpper)) {
					userObj.host = true;
					userObj.role = session.role || 'host';
					// Rides along on this same userObj (see Room.addUserToRoom, which stores it
					// as-is) through to the host:ready ack in room.js, so the host scene can tell
					// it's a solo session without any new socket event, cookie, or URL param.
					userObj.isSolo = isSoloHost;
				} else {
					console.warn(`SocketServer.identifyUser:: Unauthorized host attempt for room ${roomCodeUpper}`);
					userObj.host = false;
					userObj.role = 'player'; // Downgrade to player if unauthorized
				}

				// Capture gameType, quizID, and seasonID from URL parameters for clean bootstrapping
				const urlParams = url.searchParams;
				userObj.gameType = pathSegments[2] || null; // e.g. /host/ROOM1/quiz -> pathSegments is ["host", "ROOM1", "quiz"]
				userObj.quizID = urlParams.get('q') || null;
				userObj.seasonID = urlParams.get('s') || null;
				console.log(`SocketServer.identifyUser:: Host URL Parsed: gameType=${userObj.gameType}, quizID=${userObj.quizID}, seasonID=${userObj.seasonID}`);
			} else if (type === 'admin') {
				// Defense-in-depth: only grant admin socket role if the session already has admin privileges
				if (session.role === 'admin' || session.role === 'producer') {
					userObj.role = 'admin';
				}
			} else if (type === 'play') {
				userObj.host = false;
				userObj.role = 'player';
			}

			userObj.room = roomCodeUpper;

			// 3. Query Parameter Overrides (ONLY for dev testing)
			if (process.env.NODE_ENV !== 'production') {
				const urlParams = new URLSearchParams(url.search);

				// Support ?sessionID=XYZ ?name=Bob ?avatar=123 ?room=TEST
				if (urlParams.get('sessionID')) userObj.sessionID = urlParams.get('sessionID');
				if (urlParams.get('name')) userObj.name = urlParams.get('name');
				if (urlParams.get('avatar')) userObj.avatar = urlParams.get('avatar');
				if (urlParams.get('room')) userObj.room = urlParams.get('room').toUpperCase();
				if (urlParams.get('role')) userObj.role = urlParams.get('role');
				if (urlParams.has('host')) {
					userObj.host = (urlParams.get('host') === 'true' || urlParams.get('host') === '1');
					if (userObj.host) userObj.role = 'host';
					else if (userObj.role === 'host') userObj.role = 'player';
				}
				// Support dev overrides for gameType/quizID/seasonID
				if (urlParams.get('gameType')) userObj.gameType = urlParams.get('gameType');
				if (urlParams.get('q')) userObj.quizID = urlParams.get('q');
				if (urlParams.get('s')) userObj.seasonID = urlParams.get('s');
			}

		} catch (e) {
			console.error('SocketServer::identifyUser: Error parsing referer URL:', e);
		}
	}

	return userObj;
}

