// daily-stats.js
// Fills in the one dynamic piece of the stats placeholder (public/daily/stats.html) - the
// play-CTA - from GET /api/daily/today. Real content (comparison vs. everyone, personal
// trend, sign-up CTA) is a follow-up pass; this just proves out the static-HTML + fetch(JSON)
// pattern already used elsewhere (entry.html/play-entry.js, the dashboard leaderboard)
// instead of the server string-building HTML it was doing before.

document.addEventListener('DOMContentLoaded', async () => {
    const ctaEl = document.getElementById('play-cta');
    if (!ctaEl) return;

    try {
        const res = await fetch('/api/daily/today');
        const data = await res.json();

        if (!data.identified) {
            // Session expired between page load and this fetch - send them back through
            // the entry gate rather than show a broken CTA.
            window.location.href = '/daily';
            return;
        }

        if (!data.hasEpisodeToday) {
            ctaEl.innerHTML = '<p>No quiz scheduled today - check back soon.</p>';
        } else if (data.alreadyPlayed) {
            ctaEl.innerHTML = "<p>You've already played today's quiz.</p>";
        } else {
            ctaEl.innerHTML = '<p><a href="/daily/play">Play today\'s quiz &raquo;</a></p>';
        }
    } catch (e) {
        console.error('daily-stats: failed to load status', e);
        ctaEl.innerHTML = '<p>Could not load today\'s status - please refresh.</p>';
    }
});
