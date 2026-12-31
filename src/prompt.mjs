// What goes into a request: the map with its instructions, and our old tool calls taken out.
import { isWhole, legend, sceneText } from './view.mjs';
import { userLabel } from './changes.mjs';
import { ADD, LOOK, MOVE, TOOL_NAMES } from './tools.mjs';

export function mapPrompt(map, { userName = '{{user}}', grows = false, tools = true } = {}) {
    const user = userLabel(map, userName);
    const rules = [
        `Keep the places, exits, directions, distances and travel times of the map. People go through exits and along routes and arrive when the travel time has passed, unless the story has other means, like magic. What the map leaves open, you may describe. The map is for you as narrator: characters know only what they saw or were told, not what lies or moves elsewhere. Never mention the map or its notation in the story.`,
    ];
    if (tools) {
        rules.push(
            `Before you write, decide who and what will have changed place by the end of your reply: through ${user}'s message and through what happens in the reply. If anyone or anything has, call ${MOVE} first, then write the reply once. If nothing changes place, call nothing. Do not decide for ${user} to go somewhere; record where ${user}'s message leads, or where the story takes ${user} against their will.`,
            `If the story already has someone or something elsewhere than the map says, the story is right: correct the map with ${MOVE}. Memories, dreams and tales change nothing on the map.`,
            grows
                ? `If the reply needs a lasting place that is not on the map, add it with ${ADD} first, then move people there. Use what is on the map before you add to it.`
                : `This map is fixed: add no places of your own. If ${user} goes to one it does not list and that could be there, like a shop in a town, it is a spot in the listed place around it: move ${user} to that place and say the spot in "position".`,
            `${isWhole(map) ? 'For a way through several places' : 'The excerpt shows only the surroundings of the scene. For anything distant or a way through several places'}, look with ${LOOK} instead of working it out.`,
        );
    }
    return `[Map]\n${legend(map)}\n\n${sceneText(map, userName)}\n\n${rules.join('\n')}\n[/Map]`;
}

const calls = message => (Array.isArray(message?.extra?.tool_invocations) ? message.extra.tool_invocations : null);

// Leaves only the present turn's calls of ours in the request; what older ones said is outdated and
// the map says how things stand. The stored chat is not touched.
export function dropOldCalls(chat, isOwn) {
    for (let i = chat.length - 1; i >= 0; i--) {
        const all = calls(chat[i]);
        if (!all) continue;
        const kept = all.filter(c => !TOOL_NAMES.includes(c.name) || isOwn(c.id));
        if (kept.length === all.length) continue;
        if (kept.length) chat[i] = { ...chat[i], extra: { ...chat[i].extra, tool_invocations: kept } };
        else chat.splice(i, 1);
    }
}

// How far from the end the map goes: before the latest message that is no tool call, where a full
// context never cuts it.
export function mapDepth(chat) {
    let depth = 1;
    while (depth < chat.length && calls(chat[chat.length - depth])) depth++;
    return depth;
}
