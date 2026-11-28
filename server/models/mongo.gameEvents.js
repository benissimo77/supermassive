import mongoose from 'mongoose';

// One document per game played in a room: the server-side event journal (every game event in/out,
// with whether the target socket was actually connected at that moment) plus a live copy of the
// room telemetry (which also holds each client's own connection journal).
//
// Written incrementally every 60s by Room.flushJournal - NOT only at game end - so a game that is
// abandoned, crashes or never reaches triggerEndGame still keeps its data. Kept separate from
// GameSession so the (potentially large) event list can't push that document toward the 16MB limit,
// and linked to it via gameSessionID once the game is saved.
const gameEventsSchema = new mongoose.Schema({
    roomCode: { type: String, index: true },
    gameType: { type: String, default: null },
    startedAt: { type: Date },
    gameSessionID: { type: mongoose.Schema.Types.ObjectId, ref: 'GameSession', index: true, default: null },
    events: { type: [mongoose.Schema.Types.Mixed], default: [] },
    telemetry: { type: mongoose.Schema.Types.Mixed, default: {} }
}, { timestamps: true });

export default mongoose.model('GameEvents', gameEventsSchema, 'gameevents');
