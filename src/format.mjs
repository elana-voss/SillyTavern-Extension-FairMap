// The FairMap text format: parse(text) gives { map } or { errors: [{ line, message }] }, write(map)
// gives the text back. The map is a tree of places with their exits and routes, the characters and
// items, and the scene. Return exits and return routes the author left out are added to the map
// (`auto`) and never written.
export const KINDS = ['area', 'route', 'site'];
// Without a prototype, so that a word like "constructor" finds nothing.
const table = entries => Object.assign(Object.create(null), entries);
export const BASE_TYPES = Object.freeze(table({
    world: 'area', planet: 'area', country: 'area', region: 'area', island: 'area', forest: 'area', city: 'area', town: 'area',
    village: 'area', district: 'area', building: 'area', castle: 'area', house: 'area', inn: 'area', shop: 'area', ship: 'area',
    station: 'area', floor: 'area', area: 'area',
    road: 'route', path: 'route', trail: 'route', passage: 'route',
    room: 'site', spot: 'site', street: 'site', square: 'site',
}));
const OPPOSITE = Object.freeze(table({
    north: 'south', south: 'north', east: 'west', west: 'east', up: 'down', down: 'up', in: 'out', out: 'in',
    northeast: 'southwest', southwest: 'northeast', northwest: 'southeast', southeast: 'northwest',
}));
export const DIRECTIONS = Object.freeze(Object.keys(OPPOSITE));
export const USER = 'user';

export const same = (a, b) => key(a) === key(b);
export const key = name => String(name ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
export const typesOf = map => table({ ...BASE_TYPES, ...map.types });

// Splits at a separator that stands outside double quotes.
export function splitOutside(text, separator, limit = Infinity) {
    const parts = [];
    let quoted = false;
    let start = 0;
    for (let i = 0; i < text.length && parts.length < limit - 1; i++) {
        if (text[i] === '"') quoted = !quoted;
        else if (!quoted && text.startsWith(separator, i)) {
            parts.push(text.slice(start, i));
            i += separator.length - 1;
            start = i + 1;
        }
    }
    parts.push(text.slice(start));
    return parts;
}

export const unquote = text => {
    const t = text.trim();
    return t.length > 1 && t.startsWith('"') && t.endsWith('"') ? t.slice(1, -1).trim() : t;
};
const quote = name => (/[/,:@]|(^|\s)to(\s|$)/i.test(name) ? `"${name}"` : name);
export const cleanName = name => String(name ?? '').replace(/["\n\r]/g, ' ').replace(/\s+/g, ' ').trim();

export function* placesOf(map, list = map.places) {
    for (const place of list) {
        yield place;
        yield* placesOf(map, place.children);
    }
}
export function pathOf(place) {
    const names = [];
    for (let p = place; p; p = p.parent) names.unshift(quote(p.name));
    return names.join('/');
}
export function ancestorsOf(place) {
    const list = [];
    for (let p = place?.parent; p; p = p.parent) list.push(p);
    return list;
}

// Whether these names, outermost first, lead to the place.
function isNamed(place, names) {
    let p = place;
    for (let i = names.length - 1; i >= 0; i--, p = p.parent) if (!p || !same(p.name, names[i])) return false;
    return names.length > 0;
}

// The place a text names, seen from `from`: nearest level first, then outward, then a name found
// only once on the whole map. Gives { place } or { error }.
export function findPlace(map, text, from = null) {
    const names = splitOutside(String(text ?? ''), '/').map(unquote).filter(Boolean);
    if (!names.length) return { error: 'no place given' };
    const levels = [];
    if (from) {
        levels.push(from.children);
        for (let p = from; p; p = p.parent) levels.push(p.parent ? p.parent.children : map.places);
        levels.push([from, ...ancestorsOf(from)]);
    } else levels.push(map.places);
    const walk = list => {
        let level = list;
        let found = null;
        for (const name of names) {
            found = level.find(p => same(p.name, name));
            if (!found) return null;
            level = found.children;
        }
        return found;
    };
    for (const level of levels) {
        const found = walk(level);
        if (found) return { place: found };
    }
    const matches = [...placesOf(map)].filter(p => isNamed(p, names));
    if (matches.length === 1) return { place: matches[0] };
    if (matches.length > 1) return { error: `"${names.join('/')}" could be ${matches.map(pathOf).join(' or ')}` };
    return { error: `there is no place "${names.join('/')}"` };
}

// The path of a place as seen from another: only what is not shared, as long as that finds it.
export function pathFrom(map, place, from) {
    const shared = new Set(from ? [from, ...ancestorsOf(from)] : []);
    const names = [];
    for (let p = place; p && !(shared.has(p) && names.length); p = p.parent) names.unshift(quote(p.name));
    const near = names.join('/');
    return findPlace(map, near, from).place === place ? near : pathOf(place);
}

export const findEntity = (map, name) => map.entities.find(e => same(e.name, name));
export const routeBetween = (a, b) => a.routes.find(r => r.place === b) ?? null;

// Where an entity is, from its text: a place, a route ("A to B") or a holder ("@Name").
export function findLocation(map, text, from = null) {
    const t = String(text ?? '').trim();
    if (t.startsWith('@')) {
        const holder = findEntity(map, unquote(t.slice(1)));
        return holder ? { at: { holder: holder.name } } : { error: `there is no one and nothing called "${t.slice(1)}"` };
    }
    const found = findPlace(map, t, from);
    const ends = splitOutside(t, ' to ');
    if (found.error && ends.length === 2) {
        const a = findPlace(map, ends[0], from);
        if (a.error) return a;
        // The end is one of the places a route from there leads to, before any other of that name.
        const names = splitOutside(ends[1], '/').map(unquote).filter(Boolean);
        const route = a.place.routes.find(r => isNamed(r.place, names));
        if (route) return { at: { from: a.place, to: route.place } };
        const b = findPlace(map, ends[1], a.place);
        return b.error ? b : { error: `there is no route from ${a.place.name} to ${b.place.name}` };
    }
    return found.error ? found : { at: { place: found.place } };
}
// Its text: with full paths, as it is stored, or as seen from a place, as the AI reads it.
export function locationText(at, map = null, seenFrom = null) {
    if (at.holder) return `@${quote(at.holder)}`;
    const path = p => (map ? pathFrom(map, p, seenFrom) : pathOf(p));
    if (at.from) return `${path(at.from)} to ${at.from.parent === at.to.parent ? quote(at.to.name) : pathOf(at.to)}`;
    return path(at.place);
}

// Follows holders to a place or route; null for a circle.
export function whereIs(map, entity) {
    const seen = new Set();
    let at = entity?.at;
    while (at?.holder) {
        if (seen.has(key(at.holder))) return null;
        seen.add(key(at.holder));
        at = findEntity(map, at.holder)?.at;
    }
    return at ?? null;
}
// The scene: where the story was sent, else where the user is.
export const sceneOf = map => map.here ?? whereIs(map, findEntity(map, USER));
export const scenePlace = map => { const s = sceneOf(map); return s?.place ?? s?.from ?? null; };

export function newPlace(fields) {
    return { type: 'room', name: '', kind: 'site', details: '', description: '', children: [], exits: [], routes: [], parent: null, ...fields };
}

// Drops the added returns and adds them again from what stands.
export function completeReturns(map) {
    const all = [...placesOf(map)];
    for (const p of all) {
        p.exits = p.exits.filter(e => !e.auto);
        p.routes = p.routes.filter(r => !r.auto);
    }
    for (const p of all) {
        for (const e of p.exits.filter(x => !x.auto && !x.oneway && x.place !== p.parent)) {
            if (!e.place.exits.some(x => x.place === p)) e.place.exits.push({ direction: OPPOSITE[e.direction], place: p, oneway: false, auto: true });
        }
        for (const r of p.routes.filter(x => !x.auto && !x.inherited)) {
            const back = routeBetween(r.place, p);
            if (!back) r.place.routes.push({ ...r, direction: r.direction ? OPPOSITE[r.direction] : '', place: p, auto: true });
            else if (!back.description || back.inherited) Object.assign(back, { description: r.description, inherited: Boolean(r.description) });
        }
    }
}

function parseExits(text) {
    return splitOutside(text, ',').map(part => part.trim()).filter(Boolean).map(part => {
        const words = part.split(/\s+/);
        const oneway = key(words[0]) === 'oneway';
        if (oneway) words.shift();
        const direction = key(words.shift());
        if (!OPPOSITE[direction]) return { error: `the exit "${part}" must start with a direction: ${DIRECTIONS.join(', ')}` };
        if (key(words[0]) === 'to' && words.length > 1) words.shift();
        const to = words.join(' ');
        if (!to && direction !== 'out') return { error: `the exit "${part}" does not say where it leads` };
        return { direction, to, oneway };
    });
}

const STRAY = 'a double quote stands only around a whole name, or around a description on a line of its own';

export function parse(text) {
    const errors = [];
    const map = { types: {}, places: [], entities: [], here: null };
    const later = []; // exits and routes, which may name a place further down
    const whereabouts = []; // characters, items and HERE, which may be on a return route
    const stack = [];
    let last = null;
    const fail = (line, message) => errors.push({ line, message });
    const lines = String(text ?? '').replace(/\t/g, '  ').split(/\r?\n/);

    lines.forEach((raw, i) => {
        const n = i + 1;
        let line = raw.trim();
        if (!line) return;
        const indent = raw.length - raw.trimStart().length;

        if (line.startsWith('"')) {
            if (!last) return fail(n, 'a description must stand under the place or route it describes');
            last.description = unquote(line).replace(/"/g, "'");
            last = null;
            return;
        }
        // The wide colon and comma of Chinese and Japanese keyboards.
        line = splitOutside(splitOutside(line, '：').join(':'), '，').join(',');
        if (/^types\s*:/i.test(line)) {
            for (const part of line.slice(line.indexOf(':') + 1).split(',')) {
                const [name, kind] = part.split('=').map(key);
                if (!name || /\s/.test(name) || !KINDS.includes(kind)) fail(n, `"${part.trim()}" must read like "forest = area" (area, route or site)`);
                else map.types[name] = kind;
            }
            last = null;
            return;
        }
        if (line.startsWith('@')) {
            const [name, ...rest] = splitOutside(line.slice(1), ':', 2);
            if (!rest.length || !unquote(name)) return fail(n, 'a character or item is written "@Name: place"');
            const [where, detail = ''] = splitOutside(rest[0], ',', 2);
            const entity = { name: unquote(name), at: null, detail: detail.trim() };
            if (entity.name.includes('"')) return fail(n, STRAY);
            if (findEntity(map, entity.name)) return fail(n, `@${entity.name} is there twice`);
            map.entities.push(entity);
            whereabouts.push(() => {
                const found = findLocation(map, where);
                if (found.error) fail(n, `@${entity.name}: ${found.error}`);
                else entity.at = found.at;
            });
            last = null;
            return;
        }
        if (/^here\s*:/i.test(line)) {
            whereabouts.push(() => {
                const found = findLocation(map, splitOutside(line.slice(line.indexOf(':') + 1), ',', 2)[0]);
                if (found.error || found.at.holder) fail(n, `HERE: ${found.error ?? 'must be a place'}`);
                else map.here = found.at;
            });
            last = null;
            return;
        }

        const word = line.split(/\s+/)[0];
        const type = key(word);
        const kind = typesOf(map)[type];
        const rest = line.slice(word.length).trim();
        if (!kind) return fail(n, `"${type}" is not a known type. Use ${Object.keys(typesOf(map)).join(', ')}, or put "types: ${type} = area" (or route, site) at the top`);
        while (stack.length && stack.at(-1).indent >= indent) stack.pop();
        const parent = stack.at(-1)?.place ?? null;

        if (kind === 'route') {
            const [head, data = ''] = splitOutside(rest, ':', 2);
            const [before, to, more] = splitOutside(` ${head} `, ' to ');
            const direction = key(before);
            if (!parent) return fail(n, `this ${type} must be indented under the place it starts from`);
            if (to === undefined || more !== undefined || !to.trim() || (direction && !OPPOSITE[direction])) return fail(n, `a ${type} is written "${type} north to Kesh: 30km, 1d walk"`);
            const route = { type, direction, place: null, data: data.trim(), description: '' };
            last = route;
            later.push(() => {
                const found = findPlace(map, to, parent);
                if (found.error) return fail(n, found.error);
                if (found.place === parent) return fail(n, `this ${type} leads back to where it starts`);
                route.place = found.place;
                parent.routes.push(route);
            });
            return;
        }
        const [head, exits] = splitOutside(rest, ':', 2);
        const [name, details = ''] = splitOutside(head, ',', 2);
        const place = newPlace({ type, kind, name: unquote(name), details: details.trim(), parent });
        if (!place.name) return fail(n, `this ${type} has no name`);
        if (place.name.includes('"') || place.details.includes('"')) return fail(n, STRAY);
        const siblings = parent ? parent.children : map.places;
        if (siblings.some(p => same(p.name, place.name))) return fail(n, `"${place.name}" is there twice in ${parent ? parent.name : 'the map'}`);
        siblings.push(place);
        stack.push({ indent, place });
        last = place;
        for (const exit of parseExits(exits ?? '')) {
            if (exit.error) { fail(n, exit.error); continue; }
            later.push(() => {
                if (!exit.to) {
                    if (parent) place.exits.push({ direction: 'out', place: parent, oneway: exit.oneway });
                    else fail(n, `"out" leads nowhere: ${place.name} is not inside anything`);
                    return;
                }
                const found = findPlace(map, exit.to, place);
                if (found.error) fail(n, `exit ${exit.direction}: ${found.error}`);
                else if (found.place === place) fail(n, `the exit ${exit.direction} leads back to ${place.name} itself`);
                else place.exits.push({ direction: exit.direction, place: found.place, oneway: exit.oneway });
            });
        }
    });

    if (!errors.length) {
        later.forEach(step => step());
        completeReturns(map);
        whereabouts.forEach(step => step());
    }
    if (!map.places.length && !errors.length) fail(1, 'the map has no places yet');
    if (!errors.length) {
        for (const e of map.entities) if (!whereIs(map, e)) fail(1, `@${e.name} is carried in a circle`);
        if (!sceneOf(map)) fail(lines.length, 'say where the story starts, with a last line like "@user: ' + pathOf([...placesOf(map)].at(-1)) + '"');
    }
    if (errors.length) return { errors: errors.sort((a, b) => a.line - b.line) };
    // HERE where the user is anyway: the scene follows the user.
    const user = whereIs(map, findEntity(map, USER));
    if (map.here && user && locationText(map.here) === locationText(user)) map.here = null;
    return { map };
}

export function exitText(map, place, exit) {
    const isOut = exit.direction === 'out' && exit.place === place.parent;
    return `${exit.oneway ? 'oneway ' : ''}${exit.direction}${isOut ? '' : ` ${pathFrom(map, exit.place, place)}`}`;
}
export function placeLine(map, place, { returns = false } = {}) {
    const exits = place.exits.filter(e => returns || !e.auto).map(e => exitText(map, place, e));
    return `${place.type} ${quote(place.name)}${place.details ? `, ${place.details}` : ''}${exits.length ? `: ${exits.join(', ')}` : ''}`;
}
export function routeLine(map, place, route) {
    const to = pathFrom(map, route.place, place);
    return `${route.type}${route.direction ? ` ${route.direction}` : ''} to ${to}${route.data ? `: ${route.data}` : ''}`;
}
export const entityLine = (e, map, seenFrom) => `@${quote(e.name)}: ${locationText(e.at, map, seenFrom)}${e.detail ? `, ${e.detail}` : ''}`;

export function write(map) {
    const out = [];
    const types = Object.entries(map.types);
    if (types.length) out.push(`types: ${types.map(([n, k]) => `${n} = ${k}`).join(', ')}`, '');
    const put = (list, pad) => {
        for (const p of list) {
            out.push(pad + placeLine(map, p));
            if (p.description) out.push(`${pad}  "${p.description}"`);
            for (const r of p.routes.filter(x => !x.auto)) {
                out.push(`${pad}  ${routeLine(map, p, r)}`);
                if (r.description && !r.inherited) out.push(`${pad}    "${r.description}"`);
            }
            put(p.children, `${pad}  `);
        }
    };
    put(map.places, '');
    if (map.entities.length) out.push('', ...map.entities.map(e => entityLine(e)));
    if (map.here) out.push('', `HERE: ${locationText(map.here)}`);
    return out.join('\n');
}
