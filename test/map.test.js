import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parse, write, findEntity, whereIs, pathOf, placesOf } from '../src/format.mjs';
import { copyMap, replay } from '../src/changes.mjs';
import { callTool, toolForms } from '../src/tools.mjs';
import { wayText } from '../src/view.mjs';
import { dropOldCalls, mapDepth, mapPrompt } from '../src/prompt.mjs';
import { clearOn, createTurn, highestIn, storedIn, storeOn } from '../src/turn.mjs';
import { deriveMap, deriveRequest, mapFromForm, readJson } from '../src/derive.mjs';
import { currentMap, numberChanges, saveText, startMap } from '../src/chat-map.mjs';

const example = name => fs.readFileSync(new URL(`../docs/examples/${name}.txt`, import.meta.url), 'utf8');
const ELDRA = example('eldra-full-map');
const eldra = () => parse(ELDRA).map;
const at = (map, who) => pathOf(whereIs(map, findEntity(map, who)).place);
const lines = text => parse(text).errors?.map(e => `${e.line}: ${e.message}`) ?? [];

test('the examples are read, and written text reads back the same', () => {
    for (const name of ['eldra-full-map', 'station-custom-types']) {
        const { map, errors } = parse(example(name));
        assert.equal(errors, undefined);
        assert.equal(write(parse(write(map)).map), write(map));
    }
});
test('return exits are added, one-way exits stay one-way, a return road keeps its own time', () => {
    const map = parse('building A\n  room a: east b, oneway down c\n  room b\n  room c\n@user: a').map;
    const [a, b, c] = map.places[0].children;
    assert.deepEqual(b.exits.map(e => [e.direction, e.place]), [['west', a]]);
    assert.equal(c.exits.length, 0);
    assert.match(write(eldra()), /road south to Millford: 30km, 6h walk/);
});
test('names with reserved words are quoted', () => {
    const map = parse('region R\n  town "Road to Nowhere"\n    road north to Kesh: 1km\n  town Kesh\n@Mira: R/"Road to Nowhere" to Kesh, halfway\n@user: Kesh').map;
    assert.match(write(map), /town "Road to Nowhere"/);
    assert.match(write(map), /@Mira: R\/"Road to Nowhere" to Kesh, halfway/);
});
test('someone on a return road the author did not write is read back', () => {
    const map = parse('region R\n  town A\n    road north to B: 5km\n  town B\n@user: B to A, halfway').map;
    assert.ok(map);
    assert.equal(parse(write(map)).errors, undefined);
});
test('mistakes are named with their line', () => {
    assert.match(lines('town X\n  room a: east b\n@user: a')[0], /^2: .*no place "b"/);
    assert.match(lines('marsh W\n@user: W')[0], /^1: "marsh" is not a known type/);
    assert.match(lines('town X')[0], /say where the story starts/);
    assert.match(lines('town X\n  room a\n  room A\n@user: a')[0], /^3: .*twice/);
    assert.match(lines('town X\n@user: @key\n@key: @user')[0], /circle/);
});
test('moves are applied, a wrong one changes nothing and names the places', () => {
    const map = eldra();
    const { answer, changes } = callTool('fairmap_move', { moves: [{ who: 'Alex', to: 'cellar' }, { who: 'lamp', to: '@Mira' }] }, map, { userName: 'Alex' });
    assert.match(answer, /The way: hall, east to kitchen, down to cellar/);
    const next = replay(ELDRA, changes.map((c, i) => ({ n: i + 1, ...c })));
    assert.match(at(next, 'user'), /Inn\/cellar$/);
    assert.match(at(next, 'lamp'), /Inn\/kitchen$/);
    const refused = callTool('fairmap_move', { moves: [{ who: 'Mira', to: 'hall' }, { who: 'Alex', to: 'attic' }] }, map, { userName: 'Alex' });
    assert.deepEqual(refused.changes, []);
    assert.match(refused.answer, /no place "attic".*hall; kitchen.*fixed.*position/);
    assert.match(at(map, 'Mira'), /kitchen$/);
});
test('a longer or shorter form of a known name is asked back, another thing of the same owner is not', () => {
    const map = eldra();
    assert.match(callTool('fairmap_move', { moves: [{ who: 'Mira Voss', to: 'hall' }] }, map).answer, /"Mira" is/);
    assert.equal(callTool('fairmap_move', { moves: [{ who: 'Mira Voss', to: 'hall', new: true }] }, map).changes.length, 1);
    assert.equal(callTool('fairmap_move', { moves: [{ who: 'iron key', to: 'hall' }] }, map).changes.length, 1);
});
test('odd arguments are answered, never thrown', () => {
    for (const args of [undefined, null, {}, { moves: 'x' }, { moves: [null] }, { moves: [{}] }, { moves: [{ who: 'Mira' }] }, { places: [{}] }, { place: 3 }]) {
        for (const name of ['fairmap_look', 'fairmap_move', 'fairmap_add']) assert.equal(typeof callTool(name, args, eldra(), { grows: true }).answer, 'string');
    }
    assert.equal(callTool('fairmap_move', { moves: '[{"who":"Mira","to":"hall"}]' }, eldra()).changes.length, 1);
});
test('places are added only to a map that may grow', () => {
    const args = { places: [{ type: 'building', name: 'Smithy', reached_from: 'Millford', direction: 'in' }, { type: 'room', name: 'forge', inside: 'Smithy', reached_from: 'Millford', direction: 'in' }, { type: 'room', name: 'attic', reached_from: 'landing', direction: 'up' }] };
    assert.deepEqual(callTool('fairmap_add', args, eldra(), { grows: false }).changes, []);
    const { changes } = callTool('fairmap_add', args, eldra(), { grows: true });
    const text = write(replay(ELDRA, changes.map((c, i) => ({ n: i + 1, ...c }))));
    assert.match(text, /room landing: .*up attic/);
    assert.match(text, /building Smithy\n\s+room forge: out/);
});
test('the way follows roads and entrances', () => {
    const map = eldra();
    const find = name => { const go = l => { for (const p of l) { if (p.name === name) return p; const f = go(p.children); if (f) return f; } return null; }; return go(map.places); };
    assert.match(wayText(map, { place: find('cellar') }, find('spring')), /up to kitchen, west to hall, out to Inn, .*path east \(2h walk\) to Whispering Woods/);
});
test('a turn keeps its changes over tool rounds and drops them at the next', () => {
    const turn = createTurn();
    assert.equal(turn.started('normal'), true);
    turn.add([{ n: 1 }]);
    turn.toolsPerformed([{ id: 'a' }]);
    assert.equal(turn.started('normal'), false);
    assert.equal(turn.changes.length, 1);
    assert.equal(turn.isOwn('a'), true);
    assert.equal(turn.started('quiet'), false);
    turn.stopped();
    turn.toolsPerformed([{ id: 'b' }]);
    assert.equal(turn.started('normal'), true);
    assert.equal(turn.changes.length, 0);
});
test('changes stand on the reply and its shown version, once', () => {
    const reply = { mes: 'x', extra: {}, swipe_id: 0, swipes: ['x'], swipe_info: [{ extra: {} }] };
    storeOn(reply, [{ n: 1 }]);
    storeOn(reply, [{ n: 1 }, { n: 2 }]);
    assert.deepEqual(storedIn([reply]).map(c => c.n), [1, 2]);
    assert.equal(reply.swipe_info[0].extra.fairMap.length, 2);
    clearOn(reply);
    assert.equal(storedIn([reply]).length, 0);
});
test('saving: only a changed text starts from itself', () => {
    const held = startMap(ELDRA, false);
    held.next = 5;
    assert.deepEqual(saveText(held, 'shown', 'shown', true).held, { ...held, grows: true });
    assert.equal(saveText(held, 'shown', ELDRA, true).held.after, 4);
    assert.ok(saveText(held, 'shown', 'nonsense', true).errors);
});
test('old calls of ours leave the request, the stored chat and other tools stay', () => {
    const stored = { extra: { tool_invocations: [{ id: '1', name: 'fairmap_move' }, { id: '2', name: 'other' }] } };
    const chat = [stored, { extra: { tool_invocations: [{ id: '3', name: 'fairmap_look' }] } }, { mes: 'hi', is_user: true }, { extra: { tool_invocations: [{ id: '4', name: 'fairmap_move' }] } }];
    dropOldCalls(chat, id => id === '4');
    assert.equal(chat.length, 3);
    assert.equal(chat[0].extra.tool_invocations.length, 1);
    assert.equal(stored.extra.tool_invocations.length, 2);
    assert.equal(mapDepth(chat), 2);
    assert.equal(mapDepth(chat.slice(0, 2)), 1);
});
test('the prompt names the user, and the tools only where they can be called', () => {
    const text = mapPrompt(eldra(), { userName: 'Alex', grows: true });
    assert.match(text, /@Alex: hall/);
    assert.match(text, /fairmap_add/);
    assert.doesNotMatch(mapPrompt(eldra(), { userName: 'Alex', tools: false }), /fairmap_/);
    assert.ok(toolForms(eldra()).fairmap_add.parameters.properties.places.items.properties.type.enum.includes('forest'));
    assert.notEqual(copyMap(eldra()).places[0], eldra().places[0]);
});

const FORM = {
    places: [
        { name: 'hall', kind: 'site', type: 'room', inside: 'Inn', description: '' }, { name: 'cellar', kind: 'site', type: 'room', inside: 'Inn', description: 'Cold' },
        { name: 'Inn', kind: 'area', type: 'building', inside: 'Millford', description: '' }, { name: 'Millford', kind: 'area', type: 'town', inside: '', description: '' },
        { name: 'Deep Wood', kind: 'area', type: 'Dark Forest', inside: '', description: '' },
    ],
    exits: [{ from: 'hall', direction: 'down', to: 'cellar', one_way: false }, { from: 'cellar', direction: 'up', to: 'hall', one_way: false }, { from: 'hall', direction: 'out', to: 'Millford', one_way: false }],
    routes: [{ from: 'Millford', direction: 'east', to: 'Deep Wood', type: 'path', distance: '', travel_time: '2h walk', travel_time_back: '3h walk', description: '' }],
    who_and_what: [{ name: 'Alex', where: 'hall', spot: 'at the bar, alone' }, { name: 'Mira', where: 'hall', spot: '' }, { name: 'key', where: '@Mira', spot: '' }],
};
test('a filled-in form becomes a map', () => {
    const { text, problems } = mapFromForm(FORM, { userName: 'Alex' });
    assert.deepEqual(problems, []);
    assert.match(text, /^building|^town|town Millford/);
    assert.match(text, /room hall: down cellar, out\n/);
    assert.match(text, /path east to "?Deep Wood"?: 2h walk/);
    assert.match(text, /path west to Millford: 3h walk/);
    assert.match(text, /@user: Millford\/Inn\/hall, at the bar alone/);
    assert.match(text, /@key: @Mira/);
});
test('a type that only repeats the name becomes a room indoors and a spot outdoors', () => {
    const { text } = mapFromForm({ places: [{ name: 'Inn', kind: 'area', type: 'building', inside: '' }, { name: 'kitchen', kind: 'site', type: 'kitchen', inside: 'Inn' }, { name: 'well yard', kind: 'site', type: 'yard', inside: '' }], who_and_what: [{ name: 'Alex', where: 'kitchen' }] }, { userName: 'Alex' });
    assert.match(text, /^building Inn\n  room kitchen\nspot well yard/);
});
test('what does not fit is left out and named, whatever comes back', () => {
    const { text, problems } = mapFromForm({ ...FORM, exits: [...FORM.exits, { from: 'hall', direction: 'east', to: 'moon' }], who_and_what: [{ name: 'key', where: '@box' }, { name: 'box', where: '@key' }] }, { userName: 'Alex' });
    assert.match(text, /@user: Millford\/Inn\/hall/);
    assert.doesNotMatch(text, /@key/);
    assert.match(problems.join(' '), /moon.*Alex is not/);
    for (const form of [null, {}, { places: 3 }, { places: [null, {}, { name: 'x', inside: 'y' }] }, { places: [{ name: 'a, "b": c/to d' }], exits: [{}], routes: [{}], who_and_what: [{}] }]) assert.equal(typeof mapFromForm(form).text, 'string');
});
test('a wrong answer is asked for again, without the form where that is refused', async () => {
    const asked = [];
    const answers = [new Error('Bad Request'), JSON.stringify(FORM)];
    const ask = async q => { asked.push(q); const a = answers.shift(); if (a instanceof Error) throw a; return a; };
    assert.deepEqual((await deriveMap({ system: '', prompt: 'P' }, ask, { userName: 'Alex' })).problems, []);
    assert.equal(asked[1].schema, null);
    answers.push('```json\n{"places": [', `<think>{x}</think>${JSON.stringify(FORM)}`);
    asked.length = 0;
    assert.ok((await deriveMap({ system: '', prompt: 'P' }, ask, { userName: 'Alex' })).text);
    assert.ok(asked[1].schema);
    answers.push('no', 'no');
    await assert.rejects(deriveMap({ system: '', prompt: 'P' }, ask), /no JSON/);
    assert.throws(() => readJson(null));
});
test('what does not fit the context is left out: cards stay, lorebook entries are counted', async () => {
    const count = async t => t.length / 4;
    const made = await deriveRequest({ cards: [{ name: 'Mira', text: 'Innkeeper.' }], lore: ['a'.repeat(400), 'b'.repeat(40000), 'c'.repeat(400)], chat: [{ name: 'Alex', text: 'Hi' }], userName: 'Alex', room: 3000, count });
    assert.equal(made.left, 1);
    assert.match(made.prompt, /Innkeeper[^]*ccc[^]*Alex: Hi/);
});

const change = (map, name, args, options) => callTool(name, args, map, options);
const after = (text, ...calls) => calls.reduce((map, [name, args, options]) => { const { changes, answer } = change(map, name, args, options); assert.ok(changes.length, answer); return replay(write(map), changes.map((c, i) => ({ n: i + 1, ...c }))); }, parse(text).map);

test('a map made after another was removed starts clean', () => {
    const reply = { extra: {}, swipe_id: 0, swipes: ['x', 'y'], swipe_info: [{ extra: {} }, { extra: { fairMap: [{ n: 9, op: 'move', who: 'Mira', to: 'K' }] } }] };
    storeOn(reply, [{ n: 7, op: 'move', who: 'Mira', to: 'Inn/kitchen', detail: '' }]);
    const held = saveText({ next: highestIn([reply]) + 1 }, '', 'building Inn\n  room hall: east kitchen\n  room kitchen\n@user: Inn/hall\n@Mira: Inn/hall', false).held;
    assert.equal(held.next, 10);
    assert.match(at(currentMap(held, storedIn([reply])), 'Mira'), /hall$/);
    assert.equal(numberChanges(held, [{ op: 'x' }])[0].n, 10);
});
test('saving while a reply is made keeps what that reply records', () => {
    const held = { ...startMap(ELDRA, false), next: 3 };
    const { held: saved } = saveText(held, 'shown', ELDRA.replace('old but busy', 'quiet'), false, 2);
    assert.equal(saved.after, 1);
    assert.equal(saved.next, 3);
});
test('a stray quote is refused, never saved into something unreadable', () => {
    assert.match(lines('building A\n  room 6" shaft: out\n@user: A')[0], /^2: a double quote/);
});
test('a road is found under any name, and its end before another place of that name', () => {
    const road = 'region R\n  town "Road to Nowhere"\n    road north to B: 5km\n    building B\n  town A\n    road east to R/B: 3km\n    building B\n  town B\n@user: A\n@Mira: R/A to R/B, 1km';
    const { map } = parse(road.replace('road north to B', 'road north to R/B'));
    assert.equal(parse(write(map)).errors, undefined);
    assert.equal(change(map, 'fairmap_move', { moves: [{ who: 'Mira', to: 'Road to Nowhere' }] }).changes.length, 1);
});
test('words that JavaScript objects know are ordinary words', () => {
    assert.match(lines('constructor X\n@user: X')[0], /not a known type/);
    assert.match(lines('building A\n  room a: constructor b\n@user: a')[0], /direction/);
    const { map } = parse('types: toString = area\ntoString X\n  room __proto__\n@user: __proto__\n@constructor: X');
    assert.equal(parse(write(map)).errors, undefined);
    assert.equal(typeof mapFromForm({ places: [{ name: 'constructor', kind: 'site', type: 'constructor', inside: '' }] }).text, 'string');
});
test('accents, wide colons and "to" in an exit are read', () => {
    const { map, errors } = parse('types: fore\u0302t = area\nfore\u0302t Noire\n  room 台所：north to 玄関，out\n  room 玄関\n@user: Noire');
    assert.equal(errors, undefined);
    assert.equal(map.places[0].children[0].exits.length, 2);
});
test('the persona: part of its name, a name shared with a character, odd signs', () => {
    const user = (name, who) => change(eldra(), 'fairmap_move', { moves: [{ who, to: 'kitchen' }] }, { userName: name }).changes[0]?.who;
    assert.equal(user('Alex Harrow', 'Alex'), 'user');
    assert.equal(user('The Traveler', 'Traveler'), 'user');
    assert.equal(user('Alex', 'Alex Junior'), undefined);
    assert.equal(user('Mira', 'Mira'), 'Mira');
    assert.equal(user('Mira', 'Mira (the user)'), 'user');
    assert.match(mapPrompt(eldra(), { userName: 'Mira' }), /@Mira \(the user\): hall/);
    assert.match(mapPrompt(eldra(), { userName: 'A$&B' }), /@A\$&B: hall/);
});
test('a bare name means the place the AI sees from the scene', () => {
    const two = 'town T\n  building Inn\n    room hall: out\n    room kitchen: west hall\n  building Smithy\n    room hall: out\n@user: Smithy/hall\n@Mira: Inn/kitchen';
    const { answer, changes } = change(parse(two).map, 'fairmap_move', { moves: [{ who: 'Mira', to: 'hall' }] });
    assert.equal(changes[0].to, 'T/Smithy/hall');
    assert.match(answer, /T\/Smithy\/hall/);
});
test('the quicker way wins, not the one with fewer roads; from a road only the rest is told', () => {
    const map = parse('region R\n  town A\n    road north to B: 300km, 10d walk\n    road east to C: 20km, 1d walk\n  town C\n    road north to B: 30km, 1d walk\n  town B\n@user: A\n@Tom: A to C, 5km').map;
    assert.match(change(map, 'fairmap_look', { place: 'B' }).answer, /A, road east \(20km, 1d walk\) to C, road north \(30km, 1d walk\) to B/);
    assert.match(change(map, 'fairmap_move', { moves: [{ who: 'Tom', to: 'C' }] }).answer, /the rest of it to C\./);
    assert.match(change(map, 'fairmap_look', { place: 'Tom' }).answer, /Tom: R\/A to C, 5km/);
    assert.match(change(map, 'fairmap_look', { place: 'A to C' }).answer, /There now: Tom \(5km\)/);
});
test('the scene cuts away and comes back; the gone leave what they carried', () => {
    const away = after(ELDRA, ['fairmap_move', { scene: 'Kesh' }]);
    assert.match(write(away), /HERE: .*Kesh/);
    assert.doesNotMatch(write(after(write(away), ['fairmap_move', { moves: [], scene: 'user' }])), /HERE/);
    const gone = after(ELDRA, ['fairmap_move', { moves: [{ who: 'brass key', to: '@Mira' }, { who: 'Mira', to: 'gone' }] }]);
    assert.equal(findEntity(gone, 'Mira'), undefined);
    assert.match(at(gone, 'brass key'), /kitchen$/);
    assert.deepEqual(change(eldra(), 'fairmap_move', { moves: [{ who: 'user', to: 'gone' }] }).changes, []);
});
test('a camp on a new road gets the road, not also a door', () => {
    const map = after(ELDRA, ['fairmap_add', { places: [{ type: 'spot', name: 'camp', inside: 'Varn', reached_from: 'Millford', direction: 'north' }], routes: [{ type: 'path', from: 'Millford', to: 'camp', direction: 'north', distance: '15km', travel_time: '' }] }, { grows: true }]);
    assert.match(change(map, 'fairmap_look', { place: 'camp' }).answer, /path north \(15km\) to camp/);
});
test('those present are listed before the crowd elsewhere, and the rest is named', () => {
    const crowd = Array.from({ length: 40 }, (_, i) => `@npc ${i}: Kesh`).join('\n');
    const text = mapPrompt(parse(`region R\n  town A\n    road north to Kesh: 9km\n  town Kesh\n${crowd}\n@user: A to Kesh\n@Tobin: A to Kesh`).map, { userName: 'Alex' });
    assert.match(text, /@Alex: A to Kesh\n@Tobin: A to Kesh\n/);
    assert.match(text, /and 12 more elsewhere: npc 28/);
});
test('what is called after the text was written stays with that text', () => {
    const turn = createTurn();
    const reply = { mes: 'Text.', extra: {} };
    turn.started('normal');
    turn.received(reply);
    turn.add([{ n: 1 }]);
    turn.toolsPerformed([]);
    storeOn(turn.reply, turn.changes);
    assert.deepEqual(storedIn([reply]), [{ n: 1 }]);
});
test('any map that is read is written so that it reads back the same', () => {
    let seed = 7;
    const r = n => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    const pick = l => l[r(l.length)];
    const names = ['hall', 'Hall B', 'Road to Nowhere', 'A/B', 'Smith, Jones', 'to', 'x:y', '台所', 'Küche', '@home', 'here', 'types', "o'Neil", '6', 'out'];
    const q = n => (/[/,:@]|(^|\s)to(\s|$)/i.test(n) ? `"${n}"` : n);
    let read = 0;
    for (let k = 0; k < 3000; k++) {
        const out = [];
        const level = (depth, pad) => { const used = new Set(); for (let i = 0; i <= r(4); i++) { const n = pick(names); if (used.has(n)) continue; used.add(n); out.push(`${pad}${pick(['town', 'building', 'room', 'spot'])} ${q(n)}${r(2) ? `: ${pick(['north', 'up', 'oneway down'])} ${q(pick(names))}` : ''}`); if (r(3) === 0) out.push(`${pad}  "Some, text: here"`); if (r(3) === 0) out.push(`${pad}  road ${pick(['north', 'east'])} to ${q(pick(names))}: 5km`); if (depth < 3 && r(2)) level(depth + 1, `${pad}  `); } };
        level(0, '');
        out.push(`@user: ${q(pick(names))}`, `@Mira: ${r(2) ? `${q(pick(names))} to ${q(pick(names))}` : '@user'}`);
        const first = parse(out.join('\n'));
        if (first.errors) continue;
        read++;
        const text = write(first.map);
        const second = parse(text);
        assert.equal(second.errors, undefined, `${JSON.stringify(second.errors)}\n${out.join('\n')}\n---\n${text}`);
        assert.equal(write(second.map), text);
        assert.equal([...placesOf(second.map)].map(p => p.exits.length + p.routes.length).join(), [...placesOf(first.map)].map(p => p.exits.length + p.routes.length).join(), text);
    }
    assert.ok(read > 50, String(read));
});
