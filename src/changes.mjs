// The changes the AI makes during play. Each is one plain object, stored on the reply it belongs to;
// the current map is always the saved map with the changes of the chat's active replies applied.
import {
    DIRECTIONS, USER, ancestorsOf, cleanName, completeReturns, findEntity, findLocation, findPlace, key, locationText,
    newPlace, parse, pathOf, same, scenePlace, typesOf, whereIs,
} from './format.mjs';

const APPLY = {
    move(map, { who, to, detail }) {
        const found = findLocation(map, to);
        if (found.error) throw new Error(found.error);
        let entity = findEntity(map, who);
        const before = entity?.at;
        if (!entity) map.entities.push(entity = { name: who, at: null, detail: '' });
        entity.at = found.at;
        if (!whereIs(map, entity)) {
            entity.at = before ?? null;
            throw new Error(`${who} cannot be carried by something ${who} carries`);
        }
        entity.detail = detail ?? '';
        if (same(who, USER)) map.here = null;
    },
    scene(map, { to }) {
        const found = findLocation(map, to);
        if (found.error || found.at.holder) throw new Error(found.error ?? 'the scene must be a place');
        const user = whereIs(map, findEntity(map, USER));
        map.here = user && locationText(user) === locationText(found.at) ? null : found.at;
    },
    add(map, { type, name, inside, description, from, direction }) {
        const kind = typesOf(map)[type];
        if (!kind || kind === 'route') throw new Error(`"${type}" is not a type of place`);
        const parent = inside ? need(map, inside) : null;
        const siblings = parent ? parent.children : map.places;
        if (siblings.some(p => same(p.name, name))) throw new Error(`${name} is already in ${parent ? parent.name : 'the map'}`);
        const place = newPlace({ type, kind, name, description: description ?? '', parent });
        siblings.push(place);
        if (from) {
            const start = need(map, from);
            if (ancestorsOf(place).includes(start)) place.exits.push({ direction: 'out', place: parent, oneway: false });
            else start.exits.push({ direction, place, oneway: false });
        }
        completeReturns(map);
    },
    // Out of the story: what it carried stays where it was.
    gone(map, { who }) {
        const entity = findEntity(map, who);
        if (!entity) throw new Error(`${who} is not on the map`);
        for (const e of map.entities) if (e.at.holder && same(e.at.holder, entity.name)) e.at = entity.at;
        map.entities = map.entities.filter(e => e !== entity);
    },
    route(map, { type, from, to, direction, data, description }) {
        const a = need(map, from);
        const b = need(map, to);
        if (a.routes.some(r => r.place === b && !r.auto)) throw new Error(`there is already a route from ${a.name} to ${b.name}`);
        a.routes.push({ type, direction: direction ?? '', place: b, data: data ?? '', description: description ?? '' });
        completeReturns(map);
    },
};
function need(map, path) {
    const found = findPlace(map, path);
    if (found.error) throw new Error(found.error);
    return found.place;
}

export const applyChange = (map, change) => APPLY[change.op](map, change);
export const copyMap = map => structuredClone(map);

// The map as it stands: `text` with the numbered changes above `after`, each once, in order. A
// change that no longer fits, after the user edited the map, is left out.
export function replay(text, changes, after = 0) {
    const { map } = parse(text);
    if (!map) return null;
    const seen = new Set();
    for (const { n, ...change } of changes) {
        if (n <= after || seen.has(n)) continue;
        seen.add(n);
        try { applyChange(map, change); } catch { /* no longer fits */ }
    }
    return map;
}

// Names close to a wrong one, for the answer to a refused call.
function near(name, names) {
    const words = new Set(key(name).split(/[\s/]+/).filter(w => w.length > 2));
    return names.filter(n => key(n).split(/[\s/]+/).some(w => words.has(w))).slice(0, 5);
}
// One name holds all words of the other: "Mira" and "Mira Voss", not "Mira's coat" and "Mira's dog".
export function partOf(a, b) {
    const words = n => key(n).split(/[\s・·]+/).filter(w => !['the', 'a', 'an'].includes(w));
    const [x, y] = [words(a), words(b)].sort((p, q) => p.length - q.length);
    return x.length > 0 && x.every(w => y.includes(w));
}
// "Alex" for "Alex Harrow", not the other way round.
export const shortFor = (name, full) => partOf(name, full) && key(name).length < key(full).length;
const list = value => {
    let v = value;
    if (typeof v === 'string' && /^\s*[[{]/.test(v)) try { v = JSON.parse(v); } catch { return []; }
    return (Array.isArray(v) ? v : [v]).filter(x => x && typeof x === 'object' && !Array.isArray(x));
};
const text = value => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : typeof value === 'number' ? String(value) : '');

function placeError(map, asked, error, grows) {
    const close = near(asked, [...allPaths(map)]);
    const options = close.length ? close : (scenePlace(map)?.parent ?? scenePlace(map))?.children.map(p => p.name).slice(0, 12) ?? [];
    return `${error}.${options.length ? ` On the map: ${options.join('; ')}.` : ''} ${grows ? 'If the place is new, add it first with fairmap_add.' : 'This map is fixed. For a spot it does not list, use the listed place around it and say the spot in "position".'}`;
}
function* allPaths(map, from = map.places) {
    for (const p of from) { yield pathOf(p); yield* allPaths(map, p.children); }
}

// Turns the arguments of fairmap_move into changes, applied to `map`; throws a reason for the AI.
export function readMoves(map, args, { userName = '', grows = false } = {}) {
    const changes = [];
    const scene = scenePlace(map);
    const put = change => { applyChange(map, change); changes.push(change); };
    const locate = (to, from) => {
        const found = findLocation(map, text(to).replace(/^at |^in /i, m => (findPlace(map, to, from).place ? m : '')), from);
        if (found.error) throw new Error(placeError(map, text(to), found.error, grows));
        return found.at;
    };
    for (const move of list(args?.moves)) {
        const asked = cleanName(text(move.who).replace(/^@/, ''));
        if (!asked) throw new Error('say who or what moves');
        const known = findEntity(map, asked);
        const who = isUser(asked, userName, map) || (!known && !move.new && shortFor(asked, userName)) ? USER : known?.name ?? asked;
        if (['gone', 'nowhere'].includes(key(move.to))) {
            if (who === USER) throw new Error('the user\'s character cannot leave the map');
            put({ op: 'gone', who });
            continue;
        }
        if (!findEntity(map, who)) {
            const close = [...map.entities.map(e => e.name).filter(n => n !== USER), userName].filter(n => n && partOf(n, who));
            if (close.length && !move.new) throw new Error(`"${who}" is not on the map, but ${close.map(n => `"${n}"`).join(', ')} is. Use that exact name, or set "new" to true if this is someone or something else`);
        }
        // Seen from the scene, as the AI reads the map.
        let to = text(move.to);
        if (to.startsWith('@') && isUser(to.slice(1), userName, map)) to = `@${USER}`;
        const at = locate(to, scene);
        put({ op: 'move', who, to: locationText(at), detail: cleanName(text(move.position)).replace(/,/g, ' ') });
    }
    if (isUser(args?.scene, userName, map)) put({ op: 'scene', to: locationText(whereIs(map, findEntity(map, USER)) ?? { place: scene }) });
    else if (text(args?.scene)) put({ op: 'scene', to: locationText(locate(args.scene, scene)) });
    if (!changes.length) throw new Error('nothing to move: fill "moves"');
    return changes;
}
// Whether a name means the user's character; a persona with the name of someone on the map is told
// apart by userLabel.
export function isUser(name, userName, map = null) {
    const asked = key(name);
    if (!asked) return false;
    if (['user', '{{user}}', 'you', 'the user', key(`${userName} (the user)`)].includes(asked)) return true;
    return asked === key(userName) && !(map && findEntity(map, userName));
}
export const userLabel = (map, userName) => (!userName ? USER : findEntity(map, userName) ? `${userName} (the user)` : userName);

// Turns the arguments of fairmap_add into changes, applied to `map`.
export function readAdditions(map, args) {
    const changes = [];
    const put = change => { applyChange(map, change); changes.push(change); };
    const scene = scenePlace(map);
    const find = asked => {
        const found = findPlace(map, text(asked), scene);
        if (found.error) throw new Error(placeError(map, text(asked), found.error, true).replace(' If the place is new, add it first with fairmap_add.', ' List a new place before the one that needs it.'));
        return found.place;
    };
    const routes = list(args?.routes);
    const hasRoute = (a, b) => routes.some(r => (same(r.from, a) && same(r.to, b)) || (same(r.from, b) && same(r.to, a)));
    for (const p of list(args?.places)) {
        const name = cleanName(text(p.name));
        if (!name) throw new Error('a new place needs a name');
        const type = key(p.type);
        const from = text(p.reached_from) ? find(p.reached_from) : null;
        const around = from ?? scene;
        const parent = text(p.inside) ? find(p.inside) : around?.kind === 'site' ? around.parent : around;
        const kind = typesOf(map)[type];
        const direction = key(p.direction);
        if (kind === 'site' && !from) throw new Error(`say from which place ${name} is reached ("reached_from") and in which direction`);
        const inwards = from && (from === parent || ancestorsOf(parent).includes(from));
        if (from && !inwards && !DIRECTIONS.includes(direction)) throw new Error(`the direction from ${from.name} to ${name} must be one of ${DIRECTIONS.join(', ')}`);
        // A road given with it is the way there, not a door beside it.
        const linked = from && (kind === 'site' || !inwards) && !hasRoute(name, from.name) && !hasRoute(name, text(p.reached_from));
        put({
            op: 'add', type, name, inside: parent ? pathOf(parent) : '', description: cleanName(text(p.description)),
            from: linked ? pathOf(from) : '', direction: linked && !inwards ? direction : '',
        });
    }
    for (const r of routes) {
        const type = key(r.type);
        if (typesOf(map)[type] !== 'route') throw new Error(`"${text(r.type)}" is not a type of route`);
        const direction = key(r.direction);
        if (direction && !DIRECTIONS.includes(direction)) throw new Error(`"${direction}" is not a direction`);
        const from = find(r.from);
        const to = find(r.to);
        if (from === to) throw new Error('a route needs two different ends');
        const data = [r.distance, r.travel_time].map(v => cleanName(text(v))).filter(Boolean).join(', ');
        put({ op: 'route', type, from: pathOf(from), to: pathOf(to), direction, data, description: cleanName(text(r.description)) });
    }
    if (!changes.length) throw new Error('nothing to add: fill "places" or "routes"');
    return changes;
}
