// dailyTime.js
// Single source of truth for what "today" means across the Daily Quiz feature (episode
// lookup, one-play-per-day guard) - everything uses the UTC calendar day, so these can
// never drift out of sync with each other.

export function getUTCDayBounds(date = new Date()) {
    const start = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
    const end = new Date(start);
    end.setUTCDate(end.getUTCDate() + 1);
    return { start, end };
}

export function isSameUTCDay(a, b) {
    if (!a || !b) return false;
    const dateA = new Date(a);
    const dateB = new Date(b);
    return dateA.getUTCFullYear() === dateB.getUTCFullYear()
        && dateA.getUTCMonth() === dateB.getUTCMonth()
        && dateA.getUTCDate() === dateB.getUTCDate();
}
