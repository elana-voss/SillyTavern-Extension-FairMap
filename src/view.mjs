// What the AI reads: the part of the map around a place, and the way between two places.
import {
    ancestorsOf, entityLine, findEntity, key, locationText, placeLine, placesOf, routeLine, sceneOf, typesOf, USER, whereIs,
} from './format.mjs';
import { userLabel } from './changes.mjs';

// A map up to this size is shown whole; of a larger one the part around the scene.
const WHOLE = 60;
const MOST_CHILDREN = 40;
const MOST_ENTITIES = 30;

// The places from the top down to `place`, and on each level what lies beside it. The place itself,
// its neighbours and what leads there carry their descriptions.
export const isWhole = map => [...placesOf(map)].length <= WHOLE;
export function around(map, place, also = null, whole = false) {
    const chain = new Set(whole ? placesOf(map) : [place, ...ancestorsOf(place), ...(also ? [also] : [])]);
    const told = new Set([...chain, ...place.exits.map(e => e.place)]);
    const out = [];
    const put = (list, pad) => {
        const shown = list.filter((p, i) => i < MOST_CHILDREN || chain.has(p));
        for (const p of shown) {
            out.push(pad + (p.kind === 'site' || chain.has(p) ? placeLine(map, p, { returns: true }) : `${placeLine(map, { ...p, exits: [] })}`));
            if (p.description && told.has(p)) out.push(`${pad}  "${p.description}"`);
            if (!chain.has(p)) continue;
            for (const r of p.routes) {
                out.push(`${pad}  ${routeLine(map, p, r)}`);
                if (r.description) out.push(`${pad}    "${r.description}"`);
            }
            put(p.children, `${pad}  `);
        }
        if (list.length > shown.length) out.push(`${pad}(and ${list.length - shown.length} more)`);
    };
    put(map.places, '');
    return out.join('\n');
}

const named = (line, label) => line.replace(/^@user:/, () => `@${label}:`).replace(/: @user(?=,|$)/, () => `: @${label}`);

export function sceneText(map, userName = '') {
    const scene = sceneOf(map);
    const place = scene.place ?? scene.from;
    const user = findEntity(map, USER);
    const detail = !map.here && user?.detail && !user.at.holder ? `, ${user.detail}` : '';
    // The user and those present first: at the same place or road, then nearby, then everyone else.
    const near = e => {
        const at = whereIs(map, e);
        const spot = at.place ?? at.from;
        if (e === user) return 0;
        if (at.place ? at.place === scene.place : [at.from, at.to].includes(scene.from) && [at.from, at.to].includes(scene.to)) return 1;
        return spot === place || spot.parent === place.parent ? 2 : 3;
    };
    const entities = map.entities.map(e => [near(e), e]).sort((a, b) => a[0] - b[0]).map(([, e]) => e);
    const label = userLabel(map, userName);
    return [
        around(map, place, scene.to, isWhole(map)), '',
        ...entities.slice(0, MOST_ENTITIES).map(e => named(entityLine(e, map, place), label)),
        ...(entities.length > MOST_ENTITIES ? [`(and ${entities.length - MOST_ENTITIES} more elsewhere: ${entities.slice(MOST_ENTITIES).map(e => e.name).join(', ')})`] : []),
        `HERE: ${locationText(scene)}${detail}`,
    ].join('\n');
}

const MINUTES = { min: 1, minute: 1, minutes: 1, h: 60, hour: 60, hours: 60, d: 1440, day: 1440, days: 1440, w: 10080, week: 10080, weeks: 10080 };
const KM = { m: 0.001, km: 1, mi: 1.6, mile: 1.6, miles: 1.6, league: 5, leagues: 5 };
// How long a route takes, in minutes, from its text: the first travel time, else the distance on
// foot. Only for choosing between ways; the AI reads the author's own words.
function lengthOf(data) {
    const values = [...data.matchAll(/(\d+(?:[.,]\d+)?)\s*(\p{L}+)/gu)].map(([, n, unit]) => [Number(n.replace(',', '.')), key(unit)]);
    const time = values.find(([, unit]) => unit in MINUTES);
    if (time) return time[0] * MINUTES[time[1]];
    const distance = values.find(([, unit]) => unit in KM);
    return distance ? distance[0] * KM[distance[1]] * 12 : 30;
}
// Stepping through the surrounding area where the map draws no way: only when there is no other.
const UNDRAWN = 1e7;

// The ways out of a place, each with its cost.
function* ways(p) {
    for (const e of p.exits) yield { to: e.place, cost: 1, text: e.place === p.parent ? 'out' : e.direction };
    for (const r of p.routes) yield { to: r.place, cost: lengthOf(r.data), text: `${r.type}${r.direction ? ` ${r.direction}` : ''}${r.data ? ` (${r.data})` : ''}` };
    const doors = c => c.children.filter(x => x.exits.some(e => e.place === c));
    for (const c of p.children) {
        const entries = doors(p);
        if (c.kind === 'site' && entries.length && !entries.includes(c)) continue;
        yield { to: c, cost: entries.includes(c) ? 1 : UNDRAWN, text: 'in' };
    }
    if (p.parent) {
        const entries = doors(p.parent);
        if (!(p.kind === 'site' && entries.length)) yield { to: p.parent, cost: UNDRAWN, text: 'out' };
    }
}
export function way(map, from, to) {
    const best = new Map([[from, { cost: 0, steps: [] }]]);
    const open = new Set([from]);
    while (open.size) {
        const p = [...open].reduce((a, b) => (best.get(b).cost < best.get(a).cost ? b : a));
        if (p === to) return best.get(p).steps;
        open.delete(p);
        for (const w of ways(p)) {
            const cost = best.get(p).cost + w.cost;
            if (cost < (best.get(w.to)?.cost ?? Infinity)) {
                best.set(w.to, { cost, steps: [...best.get(p).steps, w] });
                open.add(w.to);
            }
        }
    }
    return null;
}
// `from` is a location: from a road one goes on to its nearer or farther end first.
export function wayText(map, from, to) {
    if (from.from) {
        const [a, b] = [from.from, from.to].map(end => ({ end, steps: way(map, end, to) }));
        const passes = x => x.steps?.some(s => s.to === (x === a ? b.end : a.end));
        const best = passes(a) || !a.steps ? b : passes(b) || !b.steps ? a : b;
        const rest = best.end === to ? '' : `, then ${tell(best.steps ?? [])}`;
        return `from the road between ${a.end.name} and ${b.end.name}, the rest of it to ${best.end.name}${rest}`;
    }
    if (from.place === to) return `already at ${to.name}`;
    const steps = way(map, from.place, to);
    return steps ? `${from.place.name}, ${tell(steps)}` : `no way from ${from.place.name} to ${to.name} on the map`;
}
const tell = steps => steps.map(s => `${s.text} to ${s.to.name}`).join(', ');

export function legend(map) {
    const kinds = Object.entries(typesOf(map));
    const used = new Set([...placesOf(map)].map(p => p.type));
    const sites = kinds.filter(([t, k]) => k === 'site' && used.has(t)).map(([t]) => t);
    return [
        'Indentation = inside. Each place line starts with its type.',
        `"to" = a route, with its distance and travel time. ${sites.length ? `Lines like ${sites.join(', ')} list` : 'A colon after a place lists'} the exits: direction, then where it leads; "out" leads to the place around it, "oneway" has no way back.`,
        'A quoted line describes the place or route above it. "@" = a character or item and where it is. HERE = the present scene.',
    ].join('\n');
}
