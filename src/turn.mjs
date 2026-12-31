// One turn of the AI: a reply with all its rounds of tool calls. SillyTavern announces every round
// as a new generation; a round that follows saved tool calls goes on with the turn. The turn keeps
// its changes until the next one starts, as SillyTavern can announce an empty message first and
// delete it, and can keep a reply that was stopped.
export function createTurn() {
    let changes = [];
    let ids = new Set();
    let afterRound = false;
    let stopped = false;
    let reply = null;
    const clear = () => { changes = []; ids = new Set(); reply = null; };
    return {
        // Whether this generation starts a new turn.
        started(type, dryRun) {
            if (dryRun || type === 'quiet') return false;
            const goesOn = afterRound;
            afterRound = false;
            stopped = false;
            if (!goesOn) clear();
            return !goesOn;
        },
        toolsPerformed(invocations) {
            for (const call of invocations ?? []) ids.add(call.id);
            afterRound = !stopped;
        },
        stopped() { stopped = true; afterRound = false; },
        chatChanged() { clear(); afterRound = false; },
        add(list) { changes.push(...list); },
        // The turn's latest message; what is called after its text was written belongs to it too.
        received(message) { reply = message; storeOn(message, changes); },
        get reply() { return reply; },
        get changes() { return changes; },
        isOwn: id => ids.has(id),
    };
}

export const STORE = 'fairMap';
const merge = (a, b) => [...new Map([...(Array.isArray(a) ? a : []), ...b].map(c => [c.n, c])).values()].sort((x, y) => x.n - y.n);

// Writes the turn's changes to a reply and to the copy of its shown version, which a streamed
// reply has already made by then.
export function storeOn(message, changes) {
    if (!changes.length || !message || message.is_user) return;
    message.extra ??= {};
    message.extra[STORE] = merge(message.extra[STORE], changes);
    const version = message.swipe_info?.[message.swipe_id];
    if (version && typeof message.swipes?.[message.swipe_id] === 'string') {
        version.extra ??= {};
        version.extra[STORE] = structuredClone(message.extra[STORE]);
    }
}
// A new version of a reply starts with a copy of the last one's extra.
export function clearOn(message) {
    if (message?.extra) delete message.extra[STORE];
}
// The highest number used in a chat, on any version of a reply.
export const highestIn = chat => Math.max(0, ...chat.flatMap(m => [m?.extra, ...(m?.swipe_info ?? []).map(v => v?.extra)]).flatMap(extra => (Array.isArray(extra?.[STORE]) ? extra[STORE] : [])).map(c => Number(c?.n) || 0));
export const storedIn = chat => chat.flatMap(m => (Array.isArray(m?.extra?.[STORE]) ? m.extra[STORE] : [])).sort((a, b) => a.n - b.n);
