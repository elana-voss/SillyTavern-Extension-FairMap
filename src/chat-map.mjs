// The map a chat holds in its metadata: { text, grows, after, next }. `text` is the map as last
// saved by the user, `after` the number of the last change already in it, `next` the next number.
import { parse, write } from './format.mjs';
import { replay } from './changes.mjs';

// After the map was removed only { next } is left.
export const hasMap = held => typeof held?.text === 'string' && held.text.trim() !== '';
export const startMap = (text, grows, next = 1) => ({ text, grows: Boolean(grows), after: next - 1, next });
export const currentMap = (held, changes) => (hasMap(held) ? replay(held.text, changes, held.after ?? 0) : null);

export function numberChanges(held, changes) {
    return changes.map(change => ({ n: held.next++, ...change }));
}

// What saving the window does: { errors } or { held }. Text left as it was shown changes only the
// tickbox, so the replies keep their changes. `next` is the number that was next when the text was
// shown: changes made since then are not in it and still apply.
export function saveText(held, shown, text, grows, next = held?.next ?? 1) {
    if (hasMap(held) && shown !== null && text.trim() === shown.trim()) return { held: { ...held, grows } };
    const { map, errors } = parse(text);
    if (errors) return { errors };
    const written = write(map);
    const again = parse(written);
    if (again.errors) return { errors: again.errors };
    return { held: { ...startMap(written, grows, next), next: Math.max(next, held?.next ?? 1) } };
}
