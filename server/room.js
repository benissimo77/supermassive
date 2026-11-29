// Models - note this should be placed into the werewolves file since it is game-specific
import { Player, Phases, Roles } from './models/allModels.js';
import { mongoose } from './db.js';
import GameSession from './models/mongo.gameSession.js';
import GameEvents from './models/mongo.gameEvents.js';
import PlayerResult from './models/mongo.playerResult.js';
import { GhostManager } from './services/GhostManager.js';
import { createRateLimiter } from './utils/rateLimiter.js';
import { getEventLoopLag } from './utils/eventLoopLag.js';

// A room with no one connected for this long is considered abandoned and torn down (see Room.checkIdle)
const ROOM_IDLE_TIMEOUT_MS = 5 * 60 * 1000;

// Pragmatic spam guard for the 'consolelog' debug event - shared across all rooms, keyed by socket ID
const consoleLogLimiter = createRateLimiter(20, 10_000); // 20 messages / 10s per socket

// Event journal (see logEvent/flushJournal) - caps keep a runaway client from growing it without bound
const JOURNAL_MAX_EVENTS = 50_000;
const CLIENT_JOURNAL_MAX_ENTRIES = 3_000;
const CLIENT_JOURNAL_MAX_BATCH = 200;
const CLIENT_JOURNAL_MAX_ENTRY_CHARS = 500;
// High-frequency/diagnostic events that would only drown out the game events we care about
const JOURNAL_SKIP_EVENTS = new Set(['server:ping', 'client:pong', 'consolelog', 'client:journal']);

class Room {

	// We keep a copy of the IO socker server and use this to emit all our events
	#io;

	constructor(io, id, onDestroyCallback) {
		this.#io = io;
		this.id = id;
		this.onDestroy = onDestroyCallback;
		this.host = undefined;
		this.hosts = [];
		this.admins = [];
		this.game = undefined;
		this.players = [];

		// Set the moment the room becomes empty (no hosts/admins/connected players); cleared the moment anyone joins.
		// Checked on every ping tick (see below) so an idle room can tear itself down without a separate timer.
		this.emptyAt = null;

		this.ghostManager = new GhostManager(this);

		// Generate QR code for room
		// Note: this is async but we don't need to await it here since we're leaving...
		// IMPORTANT: This is commented out when travelling as not always available...
		// TODO: UNCOMMENT THIS LINE WHEN GOING TO PRODUCTION!!!
		if (process.env.NODE_ENV === 'production') {
			this.generateQRCode(this.id);
		}

		// Initialize telemetry for the room
		this.telemetry = {
			clients: {},
			// Server-wide event loop lag sampled once per ping tick (see pingAllClients) - not
			// per-client, since there's only one event loop for the whole process. Lets us
			// correlate "was the server busy" against client-reported latency for the same moment,
			// instead of only ever being able to guess whether a spike was client- or server-side.
			eventLoopLag: []
		}

		// Server-side event journal for the current game (see logEvent) - flushed to the gameevents
		// collection every 60s and at game end, so even an abandoned game keeps its record.
		this.resetJournal();
		this.pingTicks = 0;

		/* Sample telemetry structure for a client
		"sessionID": {
			latency: [
				{ timestamp: new Date(), latency: 34 },
				{ timestamp: new Date(), latency: 45 },
			],
			disconnects: [
				{ timestamp: new Date(), reason: 'unknown' },
				{ timestamp: new Date(), reason: 'network_error' }
			],
			transport: 'websocket',
			sockets: [socket.id],
		}
		*/


		// Initialize interval timer for ping/pong latency measurement.
		// Also doubles as the room's own idle check (see checkIdle) so an abandoned room can
		// tear itself down without a separate server-wide scanner.
		this.pingInterval = setInterval(() => {
			this.pingAllClients();
			this.checkIdle();
			// Every second tick (60s) persist the journal + telemetry so far
			this.pingTicks++;
			if (this.pingTicks % 2 === 0) {
				this.flushJournal();
			}
		}, 30000);

	}

	// resetJournal
	// Start a fresh journal (new gameevents document) - on room creation and after each saved game
	resetJournal() {
		this.journal = {
			id: new mongoose.Types.ObjectId(),
			startedAt: new Date(),
			events: [],
			flushed: 0
		};
	}

	// logEvent
	// Record one game event in the room journal. dir: 'in' (client->server), 'out' (server->client),
	// 'drop' (we tried to send but had no socket for that client - the message was lost), or
	// 'connect'/'disconnect'. 'conn' records whether the socket believed itself connected at that
	// moment - an 'out' with conn=true that the client journal never received points to a zombie socket.
	// Only small summaries are kept (event name, size), never full payloads.
	logEvent(dir, event, sessionID, data, socket, extra = null) {
		if (JOURNAL_SKIP_EVENTS.has(event)) return;
		if (this.journal.events.length >= JOURNAL_MAX_EVENTS) return;
		let size = 0;
		if (data !== undefined && typeof data !== 'function') {
			try { size = JSON.stringify(data)?.length || 0; } catch (e) { size = -1; }
		}
		const entry = {
			t: Date.now(),
			dir: dir,
			ev: event,
			sid: sessionID || null,
			conn: socket ? socket.connected === true : false,
			st: this.game?.stateMachine?.state ?? null,
			q: this.game?.question?.questionNumber ?? null,
			sz: size
		};
		if (extra) entry.x = extra;
		this.journal.events.push(entry);
	}

	// flushJournal
	// Append any journal events not yet saved, and refresh the telemetry snapshot, in this game's
	// gameevents document (upsert). Flushes are chained so they never overlap/double-push.
	// Never throws - telemetry must not be able to break the game.
	flushJournal(gameSessionID = null) {
		this.flushChain = (this.flushChain || Promise.resolve()).then(() => this.writeJournal(gameSessionID));
		return this.flushChain;
	}

	async writeJournal(gameSessionID) {
		const j = this.journal;
		const newEvents = j.events.slice(j.flushed);
		// Don't create documents for rooms that never ran a game (e.g. dashboard visits)
		if (j.flushed === 0 && (!this.game || newEvents.length === 0)) return;

		const update = {
			$setOnInsert: { roomCode: this.id, startedAt: j.startedAt },
			$set: { telemetry: this.telemetry, gameType: this.game?.name ?? null }
		};
		if (newEvents.length > 0) {
			update.$push = { events: { $each: newEvents } };
		}
		if (gameSessionID) {
			update.$set.gameSessionID = gameSessionID;
		}
		try {
			await GameEvents.updateOne({ _id: j.id }, update, { upsert: true });
			j.flushed += newEvents.length;
		} catch (error) {
			console.error(`Room::writeJournal: failed for room ${this.id}:`, error.message);
		}
	}

	clearPingInterval() {
		clearInterval(this.pingInterval);
	}

	// we say user because at this point we don't know if they are a player or a host/moderator/viewer etc...
	addUserToRoom(socket, userObj) {

		console.log('Room::addUserToRoom:', this.id, userObj.name, userObj.host, userObj.sessionID, this.game ? this.game.name : 'no game');

		// Someone is here - cancel any idle countdown (see checkIdle)
		this.emptyAt = null;

		// Instantly add this user's socket to this room
		socket.join(this.id);

		// Journal every event in/out of this socket (ghost sockets don't support onAny - skip them)
		const journalSessionID = userObj.sessionID;
		if (typeof socket.onAny === 'function') {
			socket.onAny((event, data) => this.logEvent('in', event, journalSessionID, data, socket));
			socket.onAnyOutgoing((event, data) => this.logEvent('out', event, journalSessionID, data, socket));
			this.logEvent('connect', 'socket:connect', journalSessionID, undefined, socket, {
				socketID: socket.id,
				recovered: socket.recovered === true,
				transport: socket.conn?.transport?.name,
				role: userObj.host ? 'host' : (userObj.role === 'admin' ? 'admin' : 'player'),
				name: userObj.name
			});
		}

		// And instantiate a client object for storing telemetry data
		if (this.telemetry.clients[userObj.sessionID]) {
			// already added - add socket.id to the sockets set, and refresh host/name in case
			// this connection legitimately reflects a role change since the entry was first
			// created (e.g. this session first connected as a player, then later as host) -
			// otherwise host gets locked in at whatever it was on the very first connection
			// (see this.hosts.push below, which stays correct on every connection independently
			// of this telemetry entry, which is how this bug was found - totalHosts came from
			// this.hosts.length and was right, while telemetry.clients[...].host was stuck false)
			this.telemetry.clients[userObj.sessionID].sockets.push(socket.id);
			this.telemetry.clients[userObj.sessionID].host = userObj.host;
			this.telemetry.clients[userObj.sessionID].name = userObj.name;
		} else {
			this.telemetry.clients[userObj.sessionID] = {
				host: userObj.host,
				name: userObj.name,
				transport: socket.conn.transport.name,
				sockets: [socket.id],
				latency: [],
				disconnects: [],
				staleResponses: [],
				eventLoopLag: []
			};
		}

		// host value in player object must evaluate to truth (eg = 1)
		if (userObj.host) {
			// perform host initialisation...
			console.log('User is host:', socket.id, userObj);
			this.host = userObj;

			// Capture the real chosen identity before the HOST-display-name workaround below
			// overwrites it - solo mode needs the ORIGINAL name/avatar for the player record.
			const soloName = userObj.name;
			const soloAvatar = userObj.avatar;

			// Workaround - in case we will end up in SOLO player mode intialise the host fields for a player
			this.host.name = 'HOST';
			this.host.avatar = '13100182';

			// Replace any existing connection for this session (eg a reconnect or second tab/device) instead of
			// duplicating it - unlike players, nothing accumulates on this object across a host's connections,
			// so it's safe (and keeps this.hosts in sync with this.host above) to just swap it in outright.
			const existingHostIndex = this.hosts.findIndex(h => h.sessionID === userObj.sessionID);
			if (existingHostIndex !== -1) {
				this.hosts[existingHostIndex] = userObj;
			} else {
				this.hosts.push(userObj);
			}

			// I've removed this line from here and instead made the host responsible for contacting the server when its ready
			// this.#io.to(socket.id).emit('hostconnect', { room: this.id, players: this.getConnectedPlayers() });
			this.attachHostEvents(socket);

			// Solo mode: this same socket also plays, so dual-register it as a player too -
			// using a SEPARATE object (not the mutated host userObj above) so the player
			// record keeps the person's own chosen name/avatar rather than "HOST". This is
			// what emitToAllPlayers()'s existing host-exclusion (see below) was anticipating.
			if (userObj.isSolo) {
				const player = this.addUserAsPlayer(socket, { ...userObj, name: soloName, avatar: soloAvatar });
				this.emitToHosts('playerconnect', player);
			}
		} else if (userObj.role === 'admin') {
			// Admin role - can see host view and control game
			console.log('User is admin:', socket.id, userObj);

			// Same reasoning as hosts above - replace rather than duplicate a reconnecting session
			const existingAdminIndex = this.admins.findIndex(a => a.sessionID === userObj.sessionID);
			if (existingAdminIndex !== -1) {
				this.admins[existingAdminIndex] = userObj;
			} else {
				this.admins.push(userObj);
			}

			this.attachHostEvents(socket);
		} else {

			var player = this.addUserAsPlayer(socket, userObj);

			// Send message to host and admins
			this.emitToHosts('playerconnect', player);

			// TODO: some games might not allow players to join after the game has started - need to handle logic in this case...
			// In this case we allow player to join...
			if (this.game) {

				// This call works if player is connecting for the first time OR if re-connecting
				// Play client checks if the game is already running and does NOT restart it
				// Note: we now awit for an explicit 'player:ready' event from the player before sending the loadgame event
				// socket.emit('server:loadgame', this.game.name);

			} else {
				// this.#io.to(socket.id).emit('server:loadgame', 'lobby');
			}
		}

		// Attach common socket events for both players and hosts
		//
		//
		socket.conn.on('upgrade', () => {
			const sessionID = this.getSessionIDBySocketID(socket.id);
			console.log('>> socket connection upgraded to', socket.conn.transport.name);
			this.telemetry.clients[sessionID].transport = socket.conn.transport.name;
		});

		socket.on('client:response', (response, callback) => {
			console.log('client:response :', socket.id, response);
			// The ack tells the client whether its answer actually COUNTS, not just that it arrived:
			// { accepted: true } or { accepted: false, reason }. No handler registered means no question is
			// collecting answers (eg it closed while this answer sat in an offline phone's send buffer).
			// Handlers that return nothing (older games) are treated as accepted, as before.
			let result = { accepted: false, reason: 'closed' };
			if (this.clientResponseHandler) {
				result = this.clientResponseHandler(socket, response) || { accepted: true };
			}
			if (result.accepted === false) {
				this.logEvent('drop', 'client:response', this.getSessionIDBySocketID(socket.id), response, socket, { rejected: result.reason });
			}
			if (callback && typeof callback === 'function') {
				callback({ received: true, ...result });
			}
		})

		// player:ready
		socket.on('player:ready', (data, callback) => {
			console.log('player:ready from socket:', socket.id, data, callback);
			const player = this.getPlayerBySocketID(socket.id);
			const sessionID = this.getSessionIDBySocketID(socket.id);
			if (callback && typeof callback === 'function') {
				callback(player);
			}
			// and send the player their player object for display on the play page
			// this.#io.to(socket.id).emit('playerconnect', player);

			// data should inclue the players device type so store in telemetry
			if (data && data.device) {
				if (this.telemetry.clients[sessionID]) {
					this.telemetry.clients[sessionID].device = data.device;
				}
			}

			// Notify game of player (re)connection - function should work for both new and reconnected players
			if (this.game) {
				console.log('Sending server:loadgame to player:', this.game.name);
				socket.emit('server:loadgame', this.game.name);
				// Games that can describe their state (getPlayerSync) get a full resync; others keep their own handler
				if (typeof this.game.getPlayerSync === 'function') {
					socket.emit('server:sync', this.getPlayerSyncData(player));
				} else {
					this.game.onPlayerReconnect(player, socket);
				}
			}
			// if we have no game then the player will remain in the lobby

		})

		// player:rating - sent by player at the end of a game/quiz
		// Find a way to store this without needing to call game - should be agnostic of game type
		socket.on('player:rating', (data) => {
			console.log('Room:: player:rating:', socket.id, data);
			const player = this.getPlayerBySocketID(socket.id);
			if (this.game && this.game.onPlayerRating) {
				this.game.onPlayerRating(player, data);
			}
		});

		// Just see if I can catch a socket connect/disconnect events
		socket.on('connect', (data) => {
			console.log('socket.connect:', data);
		})
		socket.on('disconnecting', (reason) => {
			console.log('socket.disconnecting:', socket.id, reason);
		})
		socket.on('disconnect', (reason) => {
			console.log('socket.disconnect:', socket.id, reason);

			// Add this disconnect event to the telemetry
			const sessionID = this.getSessionIDBySocketID(socket.id);
			if (this.telemetry.clients[sessionID]) {
				this.telemetry.clients[sessionID].disconnects.push( { timestamp: new Date(), reason: reason } );
			}
			this.logEvent('disconnect', 'socket:disconnect', journalSessionID, undefined, null, { socketID: socket.id, reason: reason });
			consoleLogLimiter.reset(socket.id);
			this.removePlayer(socket.id);
		})
		// client:sync
		// A client asking "what should my screen show right now?" - sent after a reconnect (and when the
		// page becomes visible again). Answered through the ack so the client knows if it got through.
		// Hosts/admins get the host view, everyone else the player view (see getHostSyncData/getPlayerSyncData).
		socket.on('client:sync', (data, callback) => {
			if (typeof callback !== 'function') return;
			const isHostSocket = this.hosts.some(h => h.socketID === socket.id) || this.admins.some(a => a.socketID === socket.id);
			const reply = isHostSocket ? this.getHostSyncData() : this.getPlayerSyncData(this.getPlayerBySocketID(socket.id));
			// Acks don't pass through onAnyOutgoing - journal the reply explicitly so the timeline shows the repair
			this.logEvent('out', 'client:sync:reply', journalSessionID, reply, socket, {
				screen: reply.screen?.key ?? null,
				answered: Array.isArray(reply.answered) ? reply.answered.length : reply.answered
			});
			callback(reply);
		});

		// client:probe
		// "Are you still there?" from a client whose page just came back (see socketManager.installWakeProbe) -
		// just ack; a client that gets no ack in time knows its connection is dead and reconnects at once.
		socket.on('client:probe', (callback) => {
			if (typeof callback === 'function') callback();
		});

		// client:journal
		// The client's own record of page/network/socket lifecycle (visibility, freeze/resume, online/offline,
		// disconnect reasons as the client saw them, main-thread stalls, wake lock) - see src/utils/connectionJournal.ts.
		// Sent in batches after each (re)connect and periodically; stored per client in telemetry.
		socket.on('client:journal', (data, callback) => {
			const client = this.telemetry.clients[journalSessionID];
			if (client && data && Array.isArray(data.entries)) {
				client.journal = client.journal || [];
				const space = CLIENT_JOURNAL_MAX_ENTRIES - client.journal.length;
				if (space > 0) {
					const accepted = data.entries
						.slice(0, Math.min(space, CLIENT_JOURNAL_MAX_BATCH))
						.filter(e => {
							try { return e && typeof e === 'object' && JSON.stringify(e).length <= CLIENT_JOURNAL_MAX_ENTRY_CHARS; }
							catch (err) { return false; }
						});
					client.journal.push(...accepted);
				}
				if (data.context && typeof data.context === 'object') {
					client.context = data.context;
				}
			}
			if (typeof callback === 'function') {
				callback({ ok: true });
			}
		});

		socket.on('consolelog', (data) => {
			if (!consoleLogLimiter.allow(socket.id)) return;
			console.log('Message from:', socket.id);
			console.dir(data);
		})
		socket.on('client:pong', (timestamp) => {
			const latency = Date.now() - timestamp;
			console.log('Received client:pong from socket:', socket.id, 'Timestamp:', timestamp, 'Latency:', latency);

			const sessionID = this.getSessionIDBySocketID(socket.id);
			if (this.telemetry.clients[sessionID]) {
				// timestamp here is the raw ms-epoch number echoed back from the client (used above
				// for the latency subtraction) - convert to a real Date only at the point of
				// storing it, so it persists as a proper BSON date rather than a raw number.
				this.telemetry.clients[sessionID].latency.push({ timestamp: new Date(timestamp), latency: latency });
			}
		});
		// console.log('userJoinRoom ending: ', this.players);
	}

	addUserAsPlayer(socket, userObj) {
		var player = this.getPlayerBySessionID(userObj.sessionID);
		if (player) {
			console.log('player already exists:', player);
			player.name = userObj.name || player.name;
			player.avatar = userObj.avatar || player.avatar;
			player.connected = true;
			// each re-connection will result in a new socketID
			player.socketID = socket.id;
		} else {
			player = new Player(userObj);
			player.connected = true;
			this.players.push(player);
			console.log('room.addUserAsPlayer:', player, '\nCurrent players:', this.players.length);
		}
		return player;
	}

	attachHostEvents(socket) {

		console.log('ROOM.js:: Attaching host events for socket:', socket.id);

		// host:ready
		// Sent by host when they have loaded the host page and are ready to start receiving messages
		// Consolidates initialization directly in a single handshake using URL parameters (q/s/gameType)
		socket.on('host:ready', async (data, callback) => {

			// this.host first: once a solo socket is dual-registered as a player too (see
			// addUserToRoom), getPlayerBySocketID would otherwise find it first - but the
			// Player model strips gameType/quizID/seasonID/isSolo (see allModels.js), which
			// would silently break game auto-bootstrap and the isSolo flag sent back below.
			const userObj = this.host || this.getPlayerBySocketID(socket.id);
			const gameType = userObj?.gameType;
			const quizID = userObj?.quizID;
			const seasonID = userObj?.seasonID;

			console.log(`Received host:ready: socketID=${socket.id}, roomID=${this.id}, gameType=${gameType}, quizID=${quizID}, seasonID=${seasonID}`);

			// Telemetry reporting
			const sessionID = this.getSessionIDBySocketID(socket.id);
			if (data && data.device) {
				if (sessionID && this.telemetry.clients[sessionID]) {
					this.telemetry.clients[sessionID].device = data.device;
				}
			}

			let initData = {};

			// Host page refreshed (or a second host screen opened) while this game is running: keep the
			// running game - creating a new one here would wipe every answer and score so far and restart
			// the quiz from the lobby. The host then redraws itself from the server:sync sent below.
			const canResume = this.game && this.game.started && this.game.name === gameType &&
				(typeof this.game.isSameGame !== 'function' || this.game.isSameGame({ quizID }));

			if (canResume) {
				console.log(`ROOM.js:: host:ready - resuming running game '${gameType}' in room ${this.id}`);
				initData = {
					resumed: true,
					...(typeof this.game.getInitData === 'function' ? this.game.getInitData() : {})
				};
			} else if (gameType && gameType !== 'lobby' && gameType !== 'dashboard') {
				// Secure auto-initialization of game state on the server at start-up!
				try {
					console.log(`ROOM.js:: Auto-bootstrapping game '${gameType}' directly during ready handshake...`);
					const gameModule = await import(`./games/server.${gameType}.js`);
					const NewGame = gameModule.default;

					this.game = new NewGame(this);
					this.game.name = gameType;

					const config = { quizID };
					if (this.game.init && typeof this.game.init === 'function') {
						initData = await this.game.init(config) || {};
					}

					this.emitToAllPlayers('server:loadgame', gameType);
				} catch (error) {
					console.error(`ROOM.js:: Auto-bootstrap failed for game '${gameType}':`, error);
				}
			}

			// Send richer consolidated response back to the client
			if (callback && typeof callback === 'function') {
				callback({
					success: true,
					roomID: this.id,
					isSolo: !!userObj?.isSolo,
					...initData
				});
			}

			console.log('host:ready:: sending connected players:', this.getConnectedPlayers());
			socket.emit('server:players', this.getConnectedPlayers());

			// Full snapshot (current screen, who answered, who is disconnected) - only meaningful once a game
			// has started, but harmless before (the host ignores a sync with no screen)
			if (this.game && typeof this.game.getHostSync === 'function') {
				socket.emit('server:sync', this.getHostSyncData());
			}
		});

		// requeststart
		// Called by host once the introduction has been watched and host is ready to start the game
		// Function accepts an optional config object which can be used to pass additional data to the game
		socket.on('host:requeststart', (config) => {
			console.log('host:requeststart:', socket.id, this.getPlayerBySocketID(socket.id), config);
			if (this.game) {
				const valid = this.game.checkGameRequirements();
				console.log('Game is valid:', valid);

				if (valid) {

					// This might be the best place to check for a single-player mode
					// Maybe the game config will include a flag to indicate if this is allowed - for now assume it is
					// For now comment out since I want to get it working for Veluwe
					if (this.players.length == 0 && 0) {
						console.log('No players in game - SINGLE-PLAYER MODE:');
						var player = this.addUserAsPlayer(socket, this.host);

						// Send message to host (ie this player)
						this.emitToHosts('playerconnect', player);

					}

					this.game.startGame(config);
				}
			}
		})


		socket.on('host:response', (response) => {
			console.log('host:response :', socket.id, response);
			if (this.hostResponseHandler) {
				this.hostResponseHandler(socket, response);
			}
		})

		// host:keypress - sent by host when they press a key on their keyboard
		// key is an object holding the key plus flags to indicate shift, ctrl, alt etc
		socket.on('host:keypress', (key) => {
			console.log('host:keypress:', key);
			if (this.hostKeypressHandler) {
				this.hostKeypressHandler(socket, key);
			}
		})

		// This is a general-purpose event that can be used to trigger any custom action defined by the host
		// Server merely broadcasts to all hosts - individual games can interpret data however they list
		socket.on('host:action', (data) => {
			console.log('host:action:', data);
			this.emitToHosts('server:hostaction', data);
		});

		socket.on('admin:kickplayer', (sessionID) => {
			console.log('Room:: host:kickplayer:', sessionID);
			const player = this.players.find(p => p.sessionID === sessionID);
			if (player) {
				console.log('Room:: Found player to kick:', player);
				const playerSocket = this.getSocket(player.socketID);
				if (playerSocket) {
					console.log(`Room:: Kicking player ${player.name} (${sessionID})`);
					playerSocket.disconnect(true);
				}
				// The disconnect event will trigger removePlayer, which notifies hosts
			} else {
				console.error('Room:: Cannot find player to kick with sessionID:', sessionID);
			}
		})

		socket.on('admin:spawn_ghost', () => {
			console.log('Room:: host:spawn_ghost');
			this.ghostManager.spawnGhost();
		});

		socket.on('admin:remove_ghosts', () => {
			console.log('Room:: host:remove_ghosts');
			this.ghostManager.removeAllGhosts();
		});

		// triggersocketevent - can be used to simulate a socket event from the server
		// Simply echoes directly back to the hosts and players whatever event was passed
		// Dev/test tool only - disabled in production so it can't be used to spoof server messages
		socket.on('triggersocketevent', (data) => {
			if (process.env.NODE_ENV === 'production') return;
			console.log('triggersocketevent:', data.event, data.payload);
			this.emitToHosts(data.event, data.payload)
			this.emitToAllPlayers(data.event, data.payload);
		})
	}

	// getHostSyncData / getPlayerSyncData
	// The single snapshot a client rebuilds its screen from (server:sync / client:sync ack). Room adds the
	// part it owns (players and whether they're connected); the game adds its own (current screen, who has
	// answered) via getHostSync()/getPlayerSync() - games without those just get the room part.
	getHostSyncData() {
		return {
			role: 'host',
			gameName: this.game?.name ?? null,
			players: this.players,
			...(typeof this.game?.getHostSync === 'function' ? this.game.getHostSync() : {})
		};
	}
	getPlayerSyncData(player) {
		return {
			role: 'player',
			gameName: this.game?.name ?? null,
			...(typeof this.game?.getPlayerSync === 'function' ? this.game.getPlayerSync(player) : {})
		};
	}

	registerClientResponseHandler(handler) {
		console.log('registerClientResponseHandler:', handler);
		this.clientResponseHandler = handler;
	}
	deregisterClientResponseHandler() {
		console.log('deregisterClientResponseHandler:');
		this.clientResponseHandler = null;
	}
	registerHostResponseHandler(handler) {
		this.hostResponseHandler = handler;
	}
	deregisterHostResponseHandler() {
		this.hostResponseHandler = null;
	}
	registerHostKeypressHandler(handler) {
		console.log('room:: registerHostKeypressHandler:', handler);
		this.hostKeypressHandler = handler;
	}
	deregisterHostKeypressHandler() {
		console.log('room:: deregisterHostKeypressHandler:');
		this.hostKeypressHandler = null;
	}

	pingAllClients() {

		// Check if we have any connected clients IN THIS ROOM (not server-wide - that made every room
		// ping as soon as any two sockets existed anywhere, and never ping when this room was alone)
		// We check for >1 because we assume 1 client equals just a host - nothing much to collect at this point
		const roomSize = this.#io.sockets.adapter.rooms.get(this.id)?.size || 0;
		if (roomSize > 1) {
			console.log(`Pinging ${roomSize} clients in room ${this.id}...`);

			const timestamp = Date.now();

			// Can just use this room ID to automatically call all connected clients of this room
			this.#io.to(this.id).emit('server:ping', { timestamp } );

			// Capture server responsiveness at the same moment we ping clients, so a later spike
			// in client-reported latency can be checked against whether the server itself was
			// busy at that exact tick, rather than assuming it's always a client/network issue.
			this.telemetry.eventLoopLag.push({ timestamp: new Date(timestamp), lag: getEventLoopLag() });
		}
	}

	// isEmpty
	// True once no hosts, admins, or connected players remain in the room
	isEmpty() {
		return this.hosts.length === 0 && this.admins.length === 0 && this.getConnectedPlayers().length === 0;
	}

	// checkIdle
	// Called on every ping tick. If the room has been empty for longer than the idle timeout,
	// tear it down - saving any in-progress game results first, same as a host explicitly ending the game.
	async checkIdle() {
		if (!this.emptyAt) return;
		if (Date.now() - this.emptyAt < ROOM_IDLE_TIMEOUT_MS) return;

		console.log(`Room::checkIdle: room ${this.id} has been empty for over ${ROOM_IDLE_TIMEOUT_MS}ms - tearing down`);
		try {
			if (this.game) {
				await this.triggerEndGame();
			} else {
				this.endGame();
			}
		} catch (error) {
			console.error(`Room::checkIdle: error tearing down room ${this.id}:`, error);
		}
	}

	/**
	 * Helper to get a socket by ID, checking both real and ghost sockets.
	 */
	getSocket(socketID) {
		// Try real sockets first
		let socket = this.#io.sockets.sockets.get(socketID);
		if (socket) return socket;

		// Try ghost sockets
		if (this.ghostManager) {
			const ghost = this.ghostManager.ghosts.find(g => g.socket.id === socketID);
			if (ghost) return ghost.socket;
		}

		return null;
	}

	// host:requestend
	// Called by host when they want to end the current game session
	// This feels like the best place to perform all teardown, store final results and clean up
	async triggerEndGame() {

		try {
			await this.saveGameResults();
		} catch (error) {
			console.error('Error saving game results:', error);
		}

		if (this.game) {
			this.game.endGame();
		}

		this.endGame();
	}

	// saveGameResults
	// Store all results to DB for later analysis
	async saveGameResults() {

		const hostID = this.host ? this.host.userID : null;
		const duration = this.game.startTime ? Math.floor((new Date() - this.game.startTime) / 1000) : 0;

		// Determine verification level based on host's role or specific official IDs
		// For now, 0 = Official, 1 = Trusted, 2 = Verified, 3 = Everyone (Default)
		let verificationLevel = 3;
		if (this.host && this.host.role === 'admin') {
			verificationLevel = 0;
		}

		const seasonID = this.host ? this.host.seasonID : null;

		// Update the telemetry data with total connected players, hosts and admins
		this.telemetry.totalPlayers = this.players.length;
		this.telemetry.totalHosts = this.hosts.length;
		this.telemetry.totalAdmins = this.admins.length;

		try {

			const session = await GameSession.create({
				gameType: this.game.name,
				gameID: this.game.quizData._id,
				seasonID: seasonID, // Link this session to a specific competitive Season
				hostID: hostID,
				roomCode: this.id,
				startTime: this.game.startTime || new Date(),
				duration: duration,
				isLive: true, // Need more logic here to decide if this was a live quiz or not
				verificationLevel: verificationLevel,
				metadata: {
					title: this.game.quizData.title,
					totalRounds: this.game.quizData.rounds.length,
					totalQuestions: this.game.quizData.rounds.reduce((acc, r) => acc + r.questions.length, 0)
				},
				telemetry: this.telemetry,
			});
			console.log('Game session saved:');
			console.dir(session);

			// Final journal flush, linked to the saved session, then start a fresh journal for any next game
			await this.flushJournal(session._id);
			this.resetJournal();

			// This Room object can outlive a single game (same room code re-hosted without a full
			// 5-minute idle teardown in between - see ROOM_IDLE_TIMEOUT_MS/checkIdle), but
			// this.telemetry was only ever initialized once, in the constructor. Without resetting
			// it here, it would keep accumulating every client/latency/disconnect entry from every
			// game ever played in this room, and each new GameSession would get saved with all of
			// the previous games' stale data still mixed in.
			this.telemetry = {
				clients: {},
				eventLoopLag: []
			};

			const playerResults = this.game.playerResults;

			if (playerResults) {

				// Inject the sessonID into each result so they can be associated with the correct game session
				// This will be important when generating season leaderboard as only certain gameSessions will be used
				playerResults.forEach(result => {
					result.gameSessionID = session._id;
				});

				await PlayerResult.insertMany(playerResults);
				console.log(`Successfully saved ${playerResults.length} player results for session ${session._id}`);
				console.dir(playerResults);
			}	
		} catch (error) {
			console.error('Error saving game session and/or player results:', error);
			// Still keep whatever the journal has (flushJournal never throws)
			await this.flushJournal();
		}
	}

	// endGame
	// Called by the loaded game when it should be terminated
	// Responsible for cleaning up game state and notifying all clients
	// NOTE: in the event that we return to a lobby then this room must be re-entrant (I think this should be possible)
	// We still want to store all results for this game even if we intend to play another immediately
	endGame() {
		console.log('room.endGame: game has ended - clear up');

		// Clear the ping interval for the room
		// NOTE: what happens if we start another game? We might need to re-initialize the ping interval for the new game.
		// Maybe the room should be responsible for managing its own ping lifecycle entirely and not the game...???
		console.log('Clearing ping interval for the room');
		this.clearPingInterval();

		this.game = null;

		// Clear all socket event listeners
		const allSessions = [...this.hosts, ...this.admins, ...this.players];
		allSessions.forEach(user => {
			const socket = this.getSocket(user.socketID);
			if (socket) {
				socket.removeAllListeners();
				// Force fully leaving this room in Socket.io
				socket.leave(this.id);
			}
		});

		// Call the onDestroy callback if it exists
		if (typeof this.onDestroy === 'function') {
			this.onDestroy();
		}

		// Don't bother doing this right now - see how it looks and find a better 'end-game' solution
		// this.emitToHosts('server:loadgame', 'lobby');
		// this.emitToAllPlayers('server:loadgame', 'lobby');
	}

	// Fixed version using socket.emit
	emitToHosts(event, data, callback = null) {
		console.log('emitToHosts:', event, data);
		
		let callbackCalled = false;
		const wrappedCallback = (response) => {
			if (typeof callback === 'function' && !callbackCalled) {
				callbackCalled = true;
				callback(response);
			}
		};
		// Only ask for an ack when the caller actually wants one. Attaching one to every emit made each
		// socket hold a pending ack per message that no client handler ever answered.
		const emitArgs = typeof callback === 'function' ? [data, wrappedCallback] : [data];

		// A disconnected host is removed from this.hosts, so with no host at all the event goes nowhere -
		// journal that too (it's exactly the "host missed it" case the host resync has to repair)
		if (this.hosts.length === 0) {
			this.logEvent('drop', event, null, data, null, { noHost: true });
		}

		// Emit to all hosts
		this.hosts.forEach(host => {
			const hostSocket = this.getSocket(host.socketID);
			if (hostSocket) {
				hostSocket.emit(event, ...emitArgs);
			} else {
				this.logEvent('drop', event, host.sessionID, data, null);
			}
		});

		// Emit to admins (without callback to avoid double-processing)
		this.admins.forEach(admin => {
			const adminSocket = this.getSocket(admin.socketID);
			if (adminSocket) {
				adminSocket.emit(event, data);
			}
		});
	}

	// emitToPlayers
	// Send an event to the specified players, with the data payload
	emitToPlayers(players, event, data, callback = null) {
		console.log('emitToPlayers:', players, event, data);
		const wrappedCallback = (response) => {
			if (typeof callback === 'function') {
				callback(response);
			}
		};
		// Only ask for an ack when the caller actually wants one (see emitToHosts)
		const emitArgs = typeof callback === 'function' ? [data, wrappedCallback] : [data];
		for (let i = 0; i < players.length; i++) {
			const playerSocket = this.getSocket(players[i]);
			if (playerSocket) {
				playerSocket.emit(event, ...emitArgs);
			} else {
				console.error(`Cannot emit to player - socket ${players[i]} not found - trying sessionID`);
				const player = this.players.find(p => p.socketID === players[i] || p.sessionID === players[i]);
				if (player) {
					const playerSocketBySession = this.getSocket(player.socketID);
					if (playerSocketBySession) {
						playerSocketBySession.emit(event, ...emitArgs);
					} else {
						console.error(`Cannot emit to player ${player.name} - socket ${player.socketID} not found`);
						this.logEvent('drop', event, player.sessionID, data, null);
					}
				} else {
					console.error(`Cannot find player with socketID or sessionID: ${players[i]}`);
					this.logEvent('drop', event, null, data, null, { target: players[i] });
				}
			}
		}
	}

	// emitToAllPlayers
	// Send an event to all players in the room, with the data payload (note: NOT sent to the host)
	emitToAllPlayers(event, data, callback = null) {
		const playerSockets = this.players
			.filter(player => player.connected)
			.map((player) => { return player.socketID });

		// Players already known to be disconnected are skipped - journal it, they will need a resync
		this.players
			.filter(player => !player.connected)
			.forEach(player => this.logEvent('drop', event, player.sessionID, data, null, { skipped: 'disconnected' }));

		// In single-player mode the host WILL be in the players array but we DON'T want to send the event to them
		this.hosts.forEach(host => {
			if (playerSockets.includes(host.socketID)) {
				playerSockets.splice(playerSockets.indexOf(host.socketID), 1);
			}
		});

		console.log('emitToAllPlayers:', playerSockets, event, data);
		this.emitToPlayers(playerSockets, event, data, callback);
	}

	// getClientResponses
	// General-purpose function collect responses from a client or clients
	// socketlist an array of socketIDs
	// buttonlist an array of objects with id and label
	// strategy an object which defines the strategy for collecting responses
	// 1. Send a request to the client(s) to select a button from a list of buttons
	// 2. Collect responses from the client(s) and store them in an array
	// 3. When end condition is met, call the callback function with the responses
	// 4. strategy can also include a timer which allows a time limit to be defined, after which collection ends
	// NOTE: potential bug in this function if no timeout and client disconnects or can't respond (fn will never resolve)
	// Always need a way for host to be able to resolve any situation
	// Modified to work in a more straight-forward way - passes responses back to the game
	getClientResponses(socketlist, buttonlist, strategy) {

		console.log('Sending server:request to all clients in :', socketlist);
		this.#io.to(socketlist).emit('server:request', { type: 'buttonselect', payload: buttonlist });

	}


	// PLAYER FUNCTIONS
	// These are defined on the Room but used by all games - functions related to players
	// removePlayer
	// Remove a player from the room - only takes effect if game has not started
	// If game HAS started then we need to handle the player leaving in a different way - maybe just mark them as disconnected
	removePlayer(socketID) {
		const playerIndex = this.players.findIndex(p => p.socketID === socketID);
		const player = playerIndex !== -1 ? this.players[playerIndex] : null;
		
		console.log('removePlayer:', socketID, player ? player.name : 'unknown');

		// Clean up hosts and admins
		this.hosts = this.hosts.filter(h => h.socketID !== socketID);
		this.admins = this.admins.filter(a => a.socketID !== socketID);

		// Update primary host if it was the one that disconnected
		if (this.host && this.host.socketID === socketID) {
			this.host = this.hosts.length > 0 ? this.hosts[this.hosts.length - 1] : undefined;
		}

		if (this.game && this.game.started) {
			if (player) {
				player.connected = false;
			}
		} else {
			if (playerIndex !== -1) {
				this.players.splice(playerIndex, 1);
			}
		}

		// Clean up ghost manager if it was a ghost
		if (this.ghostManager) {
			this.ghostManager.removeGhost(socketID);
		}

		// Either way we want to inform the host - we will remove the player from the host display even though we retain the player object
		// Note that we pass the players sessionID not their socketID - sockets are used to send the messages, session used to identify users
		if (player) {
			console.log('Host:: sending playerdisconnect:', player);
			this.emitToHosts('playerdisconnect', player.sessionID);
		}

		// Start (or keep) the idle clock the moment no one is left connected; see checkIdle
		if (this.isEmpty() && !this.emptyAt) {
			this.emptyAt = Date.now();
		}
	}
	getPlayerBySocketID(socketID) {
		// console.log(this.players.find( (player) => player.socketID == socketID ));
		return this.players.find((player) => player.socketID === socketID)
	}
	getPlayerBySessionID(sessionID) {
		return this.players.find((player) => player.sessionID === sessionID)
	}
	getSessionIDBySocketID(socketID) {
		const player = this.getPlayerBySocketID(socketID);
		if (player) return player.sessionID;
		const host = this.hosts.find((host) => host.socketID === socketID);
		if (host) return host.sessionID;
		const admin = this.admins.find((admin) => admin.socketID === socketID);
		if (admin) return admin.sessionID;
		return undefined;
	}
	getConnectedPlayers() {
		console.log('Connected players:', this.players.filter((player) => player.connected).length);
		return this.players.filter((player) => player.connected);
	}

	async generateQRCode(roomID) {
		// For now we simply generate a QR code using an external service and save it as a PNG file in the host/qr folder
		// In future we might want to generate these dynamically on request
		// Using goqr.me API - limit of 1000 requests per day for free usage
		const qrURL = `https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=https://videoswipe.net/play?room=${roomID}`;
		const fs = await import('fs');
		const https = await import('https');
		const file = fs.createWriteStream(`./public/assets/qr/${roomID}.png`);
		file.on('error', (err) => {
			console.error('QR code file write error for room:', roomID, err.message);
		});
		const request = https.get(qrURL, (response) => {
			if (response.statusCode !== 200) {
				console.error('QR code request failed for room:', roomID, 'status:', response.statusCode);
				response.resume();
				file.close();
				return;
			}
			response.pipe(file);
			file.on('finish', () => {
				file.close();
				console.log('QR code generated for room:', roomID);
			});
		});
		request.on('error', (err) => {
			console.error('QR code request error for room:', roomID, err.message);
			file.close();
		});
	}
}

export { Room }