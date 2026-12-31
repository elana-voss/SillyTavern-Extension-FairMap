// The three tools: their forms (JSON schema) and what a call answers.
import { DIRECTIONS, findEntity, findLocation, locationText, sceneOf, scenePlace, typesOf, USER, whereIs } from './format.mjs';
import { copyMap, isUser, partOf, readAdditions, readMoves, userLabel } from './changes.mjs';
import { around, isWhole, wayText } from './view.mjs';

export const LOOK = 'fairmap_look';
export const MOVE = 'fairmap_move';
export const ADD = 'fairmap_add';
export const TOOL_NAMES = [LOOK, MOVE, ADD];

const string = description => ({ type: 'string', description });
const object = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required, additionalProperties: false });
const array = (items, description) => ({ type: 'array', items, description });

export function toolForms(map) {
    const types = Object.entries(typesOf(map));
    const of = (...kinds) => types.filter(([, k]) => kinds.includes(k)).map(([t]) => t);
    const direction = description => ({ type: 'string', enum: [...DIRECTIONS], description });
    return {
        [LOOK]: {
            title: 'Look at the map',
            description: 'Finds the way to a place, a character or an item, step by step, with distances and travel times, and shows where that is and who is there. Changes nothing.',
            parameters: object({
                place: string('What to find: a place by name or path (Town/Inn/hall), a road ("A to B"), or a character or item by name.'),
                from: string('Optional, where the way starts, when not at the present scene.'),
            }, ['place']),
        },
        [MOVE]: {
            title: 'Move on the map',
            description: 'Records where characters and items are after this reply. Call it before writing the reply, once, with everyone and everything that changes place, or that the story has elsewhere than the map. List those who come along with someone, newcomers who matter, and items that may matter later.',
            parameters: object({
                moves: array(object({
                    who: string('Name of the character or item, as on the map. Someone or something new is put on the map.'),
                    to: string('Where they end up: a place by name or path; "A to B" when still on the road between two places; "@Name" when someone carries it; "gone" when out of the story for good.'),
                    position: string('Optional, the spot within the place: "on the desk", "in the bakery"; on a road how far from its first-named end: "halfway", "10km". Never other people: they move on.'),
                    new: { type: 'boolean', description: 'Optional, true only for someone or something new whose name resembles one on the map.' },
                }, ['who', 'to']), 'Everyone and everything that changes place; may be empty.'),
                scene: string('Optional: the place the story cuts to while the user\'s character is elsewhere, or "user" when it comes back.'),
            }, ['moves']),
        },
        [ADD]: {
            title: 'Add to the map',
            description: 'Puts new places and routes on the map. Call it before the reply that first shows a place the map does not have, and before moving anyone there. Only places that last; not furniture.',
            parameters: object({
                places: array(object({
                    type: { type: 'string', enum: of('area', 'site'), description: 'What it is. Rooms and outdoor spots are where people stand; the others contain places.' },
                    name: string('A short name.'),
                    inside: string('The place that contains it, by name or path. Empty: the same place that contains the one it is reached from.'),
                    reached_from: string('The place next to it from which one gets there; for a place at the end of a new road, also list the road in "routes". For the entrance of a building: the place the building stands in.'),
                    direction: direction('The direction from "reached_from" to the new place.'),
                    description: string('What it is always like, in a few words; not what is happening there.'),
                }, ['type', 'name', 'reached_from', 'direction']), 'New places; one that another needs comes first.'),
                routes: array(object({
                    type: { type: 'string', enum: of('route') },
                    from: string('Where it starts.'),
                    to: string('Where it leads.'),
                    direction: direction('The direction from start to end.'),
                    distance: string('With unit: "30km".'),
                    travel_time: string('With unit and means: "1d walk | 4h ride".'),
                    description: string('What it is always like, in a few words.'),
                }, ['type', 'from', 'to', 'direction', 'distance', 'travel_time']), 'New roads, paths or passages between places that are not next door.'),
            }, []),
        },
    };
}

// Answers a call. `map` is the present map; gives { answer, changes }: a refused call has no
// changes and changes nothing, whatever part of it would have fitted.
export function callTool(name, args, map, { userName = '', grows = false } = {}) {
    const label = who => (who === USER ? userLabel(map, userName) : who);
    const told = at => (at.holder ? `carried by ${label(at.holder)}` : locationText(at));
    try {
        const next = copyMap(map);
        if (name === LOOK) {
            const scene = scenePlace(map);
            const find = asked => {
                const text = String(asked ?? '').trim();
                const found = findLocation(map, text, scene);
                if (found.at && !found.at.holder) return found;
                const name = text.replace(/^@/, '');
                const who = isUser(name, userName, map) ? findEntity(map, USER) : findEntity(map, name) ?? map.entities.find(e => e.name !== USER && partOf(e.name, name));
                return who ? { at: whereIs(map, who), who } : found;
            };
            const found = find(args?.place);
            if (found.error) return { answer: `${found.error}, and no one and nothing of that name is on the map.`, changes: [] };
            const start = String(args?.from ?? '').trim() ? find(args.from) : { at: sceneOf(map) };
            if (start.error) return { answer: `${start.error} on the map.`, changes: [] };
            const { at, who } = found;
            const place = at.place ?? at.from;
            const there = map.entities.filter(e => locationText(whereIs(map, e)) === locationText(at)).map(e => `${label(e.name)}${e.detail ? ` (${e.detail})` : ''}`);
            return {
                answer: [
                    isWhole(map) ? '' : around(map, place, at.to),
                    who ? `${label(who.name)}: ${who.at.holder ? `${told(who.at)}, at ` : ''}${locationText(at)}${who.detail ? `, ${who.detail}` : ''}.` : '',
                    `The way: ${wayText(map, start.at, place)}${at.to ? `, then along the road to ${at.to.name}` : ''}.`,
                    there.length ? `There now: ${there.join(', ')}.` : '',
                ].filter(Boolean).join('\n'),
                changes: [],
            };
        }
        if (name === MOVE) {
            const start = Object.fromEntries(next.entities.map(e => [e.name, whereIs(next, e)]));
            const changes = readMoves(next, args, { userName, grows });
            const lines = changes.map(c => {
                if (c.op === 'scene') return next.here ? `The scene is now ${c.to}.` : `The scene is with ${label(USER)} again.`;
                if (c.op === 'gone') return `${c.who} is off the map.`;
                const entity = findEntity(next, c.who);
                if (!entity) return '';
                const before = start[entity.name] ?? null;
                const now = entity.at;
                const rooms = now.place?.kind === 'area' ? now.place.children.filter(p => p.kind === 'site').map(p => p.name) : [];
                const inside = rooms.length ? ` (inside it are: ${rooms.slice(0, 12).join(', ')})` : '';
                const trip = now.place && before && before.place !== now.place ? ` The way: ${wayText(next, before, now.place)}.` : '';
                return `${label(entity.name)}: ${told(now)}${inside}${entity.detail ? `, ${entity.detail}` : ''}.${trip}`;
            });
            return { answer: `Recorded. ${lines.filter(Boolean).join('\n')}\nNow write the reply.`, changes };
        }
        if (name === ADD) {
            if (!grows) return { answer: 'Not done: this map is fixed. Keep to its places.', changes: [] };
            const changes = readAdditions(next, args);
            return { answer: `Added: ${changes.map(c => (c.op === 'route' ? `${c.type} ${c.from} to ${c.to}` : `${c.inside ? `${c.inside}/` : ''}${c.name}`)).join('; ')}. Record who goes there with fairmap_move.`, changes };
        }
        return { answer: 'Not done: unknown tool.', changes: [] };
    } catch (error) {
        return { answer: `Not done, nothing was changed: ${error.message}`, changes: [] };
    }
}
