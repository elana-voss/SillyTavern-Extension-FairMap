// Making a map from the character card, the lorebook and the chat: the request, the form the model
// fills in, and the FairMap text written from it. The model never writes the format itself.
import {
    BASE_TYPES, DIRECTIONS, USER, ancestorsOf, cleanName, completeReturns, findEntity, findPlace, key, newPlace,
    parse, routeBetween, same, whereIs, write,
} from './format.mjs';
import { isUser, shortFor } from './changes.mjs';

const string = { type: 'string' };
const object = properties => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const array = properties => ({ type: 'array', items: object(properties) });
const direction = { type: 'string', enum: [...DIRECTIONS] };

// Every field is required, as some providers demand; an empty text stands for "not known".
export const FORM = {
    name: 'story_map',
    returnInvalid: true,
    value: object({
        places: array({ name: string, kind: { type: 'string', enum: ['area', 'site'] }, type: string, inside: string, description: string }),
        exits: array({ from: string, direction, to: string, one_way: { type: 'boolean' } }),
        routes: array({ from: string, direction, to: string, type: string, distance: string, travel_time: string, travel_time_back: string, description: string }),
        who_and_what: array({ name: string, where: string, spot: string }),
    }),
};

const SYSTEM = 'You draw up the map of a story\'s world from its texts. You answer with JSON only.';
const typesFor = kind => Object.keys(BASE_TYPES).filter(t => BASE_TYPES[t] === kind).join(', ');
const RULES = userName => `Make the map of the places in the texts above, as JSON:
{"places": [{"name": "Inn", "kind": "area", "type": "building", "inside": "Millford", "description": "Old timber inn"}, {"name": "hall", "kind": "site", "type": "room", "inside": "Inn", "description": ""}],
"exits": [{"from": "hall", "direction": "east", "to": "kitchen", "one_way": false}, {"from": "hall", "direction": "out", "to": "Millford", "one_way": false}],
"routes": [{"from": "Millford", "direction": "north", "to": "Kesh", "type": "road", "distance": "30km", "travel_time": "1d walk | 4h ride", "travel_time_back": "6h walk | 3h ride", "description": "Steep mountain road"}],
"who_and_what": [{"name": "${userName}", "where": "hall", "spot": "at the bar"}, {"name": "brass key", "where": "@Mira", "spot": ""}]}

Rules:
- Only places the texts name or plainly imply. Do not invent others to fill the map. If the texts name hardly any, give the place where the story starts and what it plainly belongs to.
- "area" contains places (country, town, building, floor, ship ...). "site" is where people stand (a room, an outdoor spot, a street ...). "type" is one of ${typesFor('area')} for an area, room (indoors) or spot (outdoors) for a site; another single word, like "forest" or "ship", only where none of these fits. "inside" is the place that contains it, empty for the outermost. Give each place a short name of its own; where two are called alike, write the later references as "Inn/hall".
- "exits" are the ways between neighbouring sites. Give each once; the way back is understood, unless "one_way". The entrance of a building has an exit "out" to the place the building stands in. Every site of a building must be reachable. Where the texts give no direction, choose one that fits the rest.
- "routes" are roads, paths and the like between places that are not next door, with distance and time only as the texts give them, else "". They end at a town or building as a whole, or at the site where one arrives. "travel_time_back" only where it differs.
- "description": what the place is always like, a few words from the texts; not what happens there; "" if nothing is said.
- "who_and_what": every character in the texts whose place is known, and items that matter, where they are at the end of the texts. "${userName}" is the reader's character and must be there: where the story stands now. "where" is a place, or "@Name" for something carried.`;

// The texts in order of weight; what does not fit `room` tokens is left out, lorebook entries first.
// `count` counts tokens. Gives { prompt, left } with the number of entries left out.
export async function deriveRequest({ cards, lore, chat, userName, room, count }) {
    const rules = RULES(userName);
    const parts = { cards: cards.map(c => `<card name="${c.name}">\n${c.text}\n</card>`).join('\n\n'), lore: [], chat: [] };
    let free = room - await count(SYSTEM + rules + parts.cards) - 50;
    // The last messages say where everyone is; the older ones come in while there is room.
    const chatRoom = Math.max(free * 0.4, lore.length ? 0 : free);
    let used = 0;
    for (const message of [...chat].reverse()) {
        const text = `${message.name}: ${message.text}`;
        const size = await count(text);
        if (used + size > chatRoom) break;
        used += size;
        parts.chat.unshift(text);
    }
    free -= used;
    let left = 0;
    for (const entry of lore) {
        const size = await count(entry) + 2;
        if (size > free) { left++; continue; }
        free -= size;
        parts.lore.push(entry);
    }
    const prompt = [
        parts.cards,
        parts.lore.length ? `<lorebook>\n${parts.lore.join('\n\n')}\n</lorebook>` : '',
        parts.chat.length ? `<story_so_far>\n${parts.chat.join('\n\n')}\n</story_so_far>` : '',
        rules,
    ].filter(Boolean).join('\n\n');
    return { system: SYSTEM, prompt, left };
}

export function readJson(answer) {
    const text = String(typeof answer === 'string' ? answer : JSON.stringify(answer ?? '')).replace(/<think>[\s\S]*?<\/think>/g, '');
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start < 0 || end < start) throw new Error('no JSON in the answer');
    try { return JSON.parse(text.slice(start, end + 1)); } catch { throw new Error('the JSON is incomplete or broken'); }
}

const INDOORS = ['building', 'floor', 'castle', 'house', 'inn', 'shop', 'ship', 'station'];
const rows = value => (Array.isArray(value) ? value.filter(v => v && typeof v === 'object') : []);
const text = value => cleanName(typeof value === 'number' ? String(value) : typeof value === 'string' ? value : '');
const list = value => text(value).replace(/\s*,\s*/g, ' ');

// Builds the map from the filled-in form. Gives { text, problems }: what did not fit is left out
// and named; `text` is '' when no map comes of it.
export function mapFromForm(form, { userName = '' } = {}) {
    const problems = [];
    const map = { types: Object.create(null), places: [], entities: [], here: null };
    const typeFor = (raw, kind, fallback) => {
        const type = key(text(raw)).split(' ').pop().replace(/[^\p{L}\p{N}-]/gu, '') || fallback;
        if (BASE_TYPES[type]) return BASE_TYPES[type] === kind || (kind !== 'route' && BASE_TYPES[type] !== 'route') ? type : fallback;
        if (map.types[type] && map.types[type] !== kind) return fallback;
        map.types[type] = kind;
        return type;
    };
    const find = (name, from, what) => {
        const found = findPlace(map, String(name ?? ''), from);
        if (found.error) problems.push(`${what}: ${found.error}`);
        return found.place;
    };

    // A place may be listed before the one that contains it.
    let waiting = rows(form?.places).filter(p => text(p.name));
    for (let last = Infinity; waiting.length && waiting.length < last;) {
        last = waiting.length;
        waiting = waiting.filter(p => {
            const parent = text(p.inside) ? findPlace(map, String(p.inside)).place : null;
            if (text(p.inside) && !parent) return true;
            const siblings = parent ? parent.children : map.places;
            const name = text(p.name).split('/').pop().trim();
            if (siblings.some(s => same(s.name, name))) return false;
            const kind = p.kind === 'area' ? 'area' : 'site';
            // "kitchen kitchen" says nothing: a site whose type only repeats its name is a room or a spot.
            const plain = parent && [parent, ...ancestorsOf(parent)].some(a => INDOORS.includes(a.type)) ? 'room' : 'spot';
            const repeats = kind === 'site' && key(name).split(' ').includes(key(text(p.type)));
            const type = repeats ? plain : typeFor(p.type, kind, kind === 'area' ? 'area' : plain);
            siblings.push(newPlace({ name, type, kind: BASE_TYPES[type] ?? map.types[type], description: text(p.description), parent }));
            return false;
        });
    }
    for (const p of waiting) problems.push(`place "${text(p.name)}": there is no place "${text(p.inside)}" for it to be inside`);

    for (const e of rows(form?.exits)) {
        const what = `exit from "${text(e.from)}" to "${text(e.to)}"`;
        const from = find(e.from, null, what);
        const to = from && find(e.to, from, what);
        const way = key(e.direction);
        if (!from || !to) continue;
        if (from === to || !DIRECTIONS.includes(way)) { problems.push(`${what}: not a way with a direction`); continue; }
        if (from.exits.some(x => x.place === to) || to.exits.some(x => x.place === from && !x.oneway)) continue;
        // Between a place and what contains it there is only "out", said on the inner one.
        if (ancestorsOf(to).includes(from)) { if (!to.exits.some(x => x.place === to.parent)) to.exits.push({ direction: 'out', place: to.parent, oneway: false }); continue; }
        const outwards = ancestorsOf(from).includes(to);
        if (outwards && from.exits.some(x => x.place === from.parent)) continue;
        from.exits.push({ direction: outwards ? 'out' : way, place: outwards ? from.parent : to, oneway: e.one_way === true });
    }
    for (const r of rows(form?.routes)) {
        const what = `route from "${text(r.from)}" to "${text(r.to)}"`;
        const from = find(r.from, null, what);
        const to = from && find(r.to, from, what);
        if (!from || !to || from === to || routeBetween(from, to)) continue;
        const way = DIRECTIONS.includes(key(r.direction)) ? key(r.direction) : '';
        const type = typeFor(r.type, 'route', 'road');
        const data = time => [list(r.distance), list(time)].filter(Boolean).join(', ');
        from.routes.push({ type, direction: way, place: to, data: data(r.travel_time), description: text(r.description) });
        const back = list(r.travel_time_back);
        if (back && back !== list(r.travel_time)) {
            completeReturns(map);
            const other = routeBetween(to, from);
            if (other?.auto) Object.assign(other, { auto: false, data: data(back), description: '' });
        }
    }
    completeReturns(map);

    const names = rows(form?.who_and_what).map(e => text(e.name).replace(/^@/, ''));
    const things = rows(form?.who_and_what).map(e => {
        const name = text(e.name).replace(/^@/, '');
        return { name: isUser(name, userName) || (userName && !names.some(n => same(n, userName)) && shortFor(name, userName)) ? USER : name, where: String(e.where ?? '').trim(), spot: list(e.spot) };
    }).filter((e, i, all) => e.name && all.findIndex(x => same(x.name, e.name)) === i);
    for (const e of things) map.entities.push({ name: e.name, at: null, detail: e.spot });
    for (const e of things) {
        const entity = findEntity(map, e.name);
        if (e.where.startsWith('@')) {
            const asked = text(e.where.slice(1));
            const holder = findEntity(map, isUser(asked, userName) ? USER : asked);
            if (holder && holder !== entity) entity.at = { holder: holder.name };
        } else entity.at = findPlace(map, e.where).place ? { place: findPlace(map, e.where).place } : null;
        if (!entity.at) problems.push(`${e.name}: there is no "${e.where}"`);
    }
    // Whoever hangs on something without a place, or in a circle, goes with it.
    for (let lost = [null]; lost.length;) {
        lost = map.entities.filter(e => !whereIs(map, e));
        map.entities = map.entities.filter(e => !lost.includes(e));
    }
    if (map.places.length && !findEntity(map, USER)) {
        problems.push(`${userName || 'the user'} is not in who_and_what`);
        const other = map.entities.map(e => whereIs(map, e).place)[0];
        const all = [];
        const walk = l => l.forEach(p => { all.push(p); walk(p.children); });
        walk(map.places);
        map.entities.unshift({ name: USER, at: { place: other ?? all.find(p => p.kind === 'site') ?? all[0] }, detail: '' });
    }
    if (!map.places.length) return { text: '', problems: problems.length ? problems : ['there are no places'] };
    const written = write(map);
    const { errors } = parse(written);
    return errors ? { text: '', problems: errors.map(e => e.message) } : { text: written, problems };
}

// Asks for the map, and once more with what was wrong, or without the form where the provider
// refuses one. `ask({ system, prompt, schema })` gives the model's answer.
export async function deriveMap(request, ask, { userName = '' } = {}) {
    let best = null;
    let failure = null;
    let extra = '';
    let schema = FORM;
    for (let round = 0; round < 2; round++) {
        let form = null;
        try {
            form = readJson(await ask({ system: request.system, prompt: request.prompt + extra, schema }));
        } catch (error) {
            if (error?.name === 'AbortError') throw error;
            failure = error;
            if (!/JSON/.test(error?.message ?? '')) schema = null;
            continue;
        }
        const result = mapFromForm(form, { userName });
        if (result.text && (!best || result.problems.length < best.problems.length)) best = result;
        if (result.text && !result.problems.length) break;
        failure = new Error(result.problems[0]);
        extra = `\n\nYour last answer was:\n${JSON.stringify(form)}\n\nWrong in it:\n- ${result.problems.slice(0, 30).join('\n- ')}\n\nGive the whole JSON again, corrected.`;
    }
    if (!best) throw failure ?? new Error('no map came back');
    return best;
}
