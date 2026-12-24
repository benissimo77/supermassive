// roomCode.js
// Shared 4-letter room code generator - extracted from routes.solo.js so routes.daily.js
// (and any future route that needs a fresh solo-style room) uses the same implementation.

export function generateNewRoomName() {
	const chars = 'BCDFGHJKLMNPQRSTVWXYZ';
	let result = '';
	for (let i = 0; i < 4; i++) {
		result += chars.charAt(Math.floor(Math.random() * chars.length));
	}
	return result;
}
