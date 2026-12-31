// The extension inside SillyTavern: the map window, the settings, the tools, the map in each
// request, and the changes kept on the replies. Everything that needs no SillyTavern is in src/.
import { parse, write } from './src/format.mjs';
import { callTool, TOOL_NAMES, toolForms, ADD } from './src/tools.mjs';
import { clearOn, createTurn, highestIn, STORE, storedIn, storeOn } from './src/turn.mjs';
import { currentMap, hasMap, numberChanges, saveText, startMap } from './src/chat-map.mjs';
import { deriveMap, deriveRequest } from './src/derive.mjs';
import { dropOldCalls, mapDepth, mapPrompt } from './src/prompt.mjs';

const TITLE = 'FairMap';
const DEFAULTS = { enabled: true, showCalls: false };
// Where SillyTavern asks for several swipes at once and then sends no tools (openai.js createGenerationParameters).
const MULTI_SWIPE_SOURCES = ['openai', 'custom', 'xai', 'aimlapi', 'moonshot', 'azure_openai'];
// SillyTavern's extension_prompt_types.IN_CHAT and extension_prompt_roles.SYSTEM (script.js).
const IN_CHAT = 1;
const SYSTEM = 0;
const UNSET = '__@@UNSET@@__'; // SillyTavern's UNSET_VALUE (extensions.js)
const EXAMPLE = `world Eldra
  town Millford
    "Small walled market town on a river"
    road north to Kesh: 30km, 1d walk | 4h ride
    building Inn
      room hall: east kitchen, up landing, out
      room kitchen: down cellar
        "Cramped, old iron stove, low ceiling"
      room landing
      room cellar
  town Kesh

@user: Eldra/Millford/Inn/hall
@Mira: Eldra/Millford/Inn/kitchen
@brass key: @Mira`;

// Messages that are announced but are no reply of the AI: greetings, /sendas, pictures.
const OTHER_MESSAGES = ['first_message', 'command', 'extension'];

const st = () => SillyTavern.getContext();
const turn = createTurn();
const settings = () => (st().extensionSettings[STORE] = { ...DEFAULTS, ...st().extensionSettings[STORE] });
const held = () => st().chatMetadata?.[STORE] ?? null;

// Why the map is not used in this chat, or ''.
function trouble() {
    const oai = st().chatCompletionSettings;
    if (st().mainApi !== 'openai') return 'The map needs a Chat Completion connection; this one cannot call tools.';
    if (!oai.function_calling) return 'Turn on "Enable function calling" in the Chat Completion Presets panel. The map needs it.';
    if (Number(oai.n) > 1 && MULTI_SWIPE_SOURCES.includes(oai.chat_completion_source)) return 'Set "Multiple swipes per generation" to 1. SillyTavern sends no tools otherwise.';
    if (!st().isToolCallingSupported()) return 'No tool calling: choose a model that supports it, and set Prompt Post-Processing to None or a "with tools" option.';
    return '';
}
const inUse = () => settings().enabled && hasMap(held()) && !trouble();

// The map as the chat stands; within a turn also with the turn's changes, which are not on a reply
// yet, or on one that was deleted.
function mapNow(inTurn = false) {
    const changes = [...storedIn(st().chat), ...(inTurn ? turn.changes : [])];
    return currentMap(held(), changes.sort((a, b) => a.n - b.n));
}

// The number for the next change: above every one in the chat, also from a map removed since.
const numberNext = () => Math.max(held()?.next ?? 1, highestIn(st().chat) + 1);

// The forms name the map's own types, so they are made again when the map changes.
function registerTools() {
    const map = hasMap(held()) ? parse(held().text).map : null;
    for (const name of TOOL_NAMES) st().unregisterFunctionTool(name);
    if (!map) return;
    for (const [name, form] of Object.entries(toolForms(map))) {
        st().registerFunctionTool({
            name,
            displayName: form.title,
            description: form.description,
            parameters: form.parameters,
            shouldRegister: () => inUse() && (name !== ADD || held().grows),
            formatMessage: () => (settings().showCalls ? `${form.title}…` : ''),
            action: async args => {
                const now = mapNow(true);
                if (!now) return 'Not done: this chat has no map.';
                const { answer, changes } = callTool(name, args, now, { userName: st().name1, grows: held().grows });
                turn.add(numberChanges(held(), changes));
                return answer;
            },
            stealth: false,
        });
    }
}

globalThis.FairMapIntercept = function (chat, _contextSize, _abort, type) {
    dropOldCalls(chat, turn.isOwn);
    // As an injected prompt, not as a message: lorebook keys are looked for in the messages.
    const inject = (text, depth) => st().setExtensionPrompt(STORE, text, IN_CHAT, depth, false, SYSTEM);
    const map = type !== 'quiet' && inUse() ? mapNow(true) : null;
    if (!map) return inject('', 0);
    const tools = !['continue', 'impersonate'].includes(type);
    inject(mapPrompt(map, { userName: st().name1, grows: held().grows, tools }), mapDepth(chat));
};

// Lines and boxes in the chat that hold nothing but our calls.
function hideCalls() {
    const hide = !settings().showCalls;
    const only = calls => Array.isArray(calls) && calls.length > 0 && calls.every(c => TOOL_NAMES.includes(c.name));
    for (const line of document.querySelectorAll('#chat .mes')) {
        const message = st().chat[Number(line.getAttribute('mesid'))];
        line.classList.toggle('fairmap-hidden', hide && only(message?.extra?.tool_invocations));
        const boxes = line.querySelectorAll('.mes_swipe_tool_calls > details');
        const calls = (message?.extra?.swipe_tool_calls ?? []).filter(c => Array.isArray(c?.tool_invocations));
        boxes.forEach((box, i) => box.classList.toggle('fairmap-hidden', hide && only(calls[i]?.tool_invocations)));
    }
}

function refresh() {
    registerTools();
    hideCalls();
    const status = $('.fairmap-status').first();
    const problem = settings().enabled ? trouble() : '';
    status.text(problem).toggleClass('warn', Boolean(problem));
}

async function store(value) {
    st().chatMetadata[STORE] = value;
    await st().saveMetadata();
    refresh();
}

// The cards of the chat's characters, the active lorebook entries and the chat, for deriving a map.
async function storyTexts() {
    const context = st();
    const { characters, characterId, groupId, groups, name1, chat } = context;
    if (groupId) await context.unshallowGroupMembers?.(groupId);
    else await context.unshallowCharacter?.(characterId);
    const members = groupId ? groups.find(g => g.id === groupId)?.members ?? [] : [];
    const people = groupId ? st().characters.filter(c => members.includes(c.avatar)) : [st().characters[characterId]].filter(Boolean);
    const named = (text, name) => String(text ?? '').replace(/{{user}}|<user>/gi, name1).replace(/{{char}}|<bot>|<char>/gi, name).trim();
    const cards = people.map(c => ({
        name: c.name,
        text: [['Description', c.description], ['Personality', c.personality], ['Scenario', st().chatMetadata.scenario || c.scenario]]
            .filter(([, t]) => t?.trim()).map(([label, t]) => `${label}: ${named(t, c.name)}`).join('\n\n'),
    }));
    // SillyTavern's own list: the books of the settings, the chat, the persona and the open character.
    const { getSortedEntries } = await import('/scripts/world-info.js');
    const entries = (await getSortedEntries()).filter(e => !e.disable).map(e => named(e.content, people[0]?.name ?? ''));
    for (const c of people) {
        const book = c.data?.extensions?.world ? await context.loadWorldInfo(c.data.extensions.world) : null;
        const own = book ? Object.values(book.entries).filter(e => !e.disable) : (c.data?.character_book?.entries ?? []).filter(e => e.enabled !== false);
        entries.push(...own.map(e => named(e.content, c.name)));
    }
    return {
        cards,
        lore: [...new Set(entries.filter(Boolean))],
        chat: chat.filter(m => !m.is_system && m.mes?.trim()).map(m => ({ name: m.name, text: m.mes })),
        userName: name1,
    };
}

const MOST_ANSWER = 8000;
const MOST_CONTEXT = 64000;
// `wanted` says whether the user still waits for it.
async function makeMap(wanted) {
    const context = st();
    const total = Math.min(MOST_CONTEXT, Number(context.chatCompletionSettings.openai_max_context) || 8000);
    const responseLength = Math.min(MOST_ANSWER, Math.floor(total / 4));
    const texts = await storyTexts();
    const request = await deriveRequest({ ...texts, room: total - responseLength * 2, count: t => context.getTokenCountAsync(t) });
    const ask = async ({ system, prompt, schema }) => {
        const check = () => { if (!wanted()) throw new DOMException('Stopped', 'AbortError'); };
        check();
        try {
            return await context.generateRaw({ systemPrompt: system, prompt, responseLength, jsonSchema: schema, trimNames: false });
        } catch (error) {
            check();
            throw error;
        }
    };
    const result = await deriveMap(request, ask, texts);
    return { ...result, left: request.left };
}

async function openWindow() {
    const { Popup, POPUP_TYPE, characterId, groupId, characters, chatId } = st();
    if (!chatId) return toastr.info('Open a chat first: the map belongs to a chat.', TITLE);
    const root = $(`
        <div class="fairmap-window">
            <h3>Map of this chat</h3>
            <small class="fairmap-intro">Indent what lies inside a place. After a colon, list the ways out: direction, then where it leads. <b>@Name</b> says where someone or something is; <b>@user</b> is you.</small>
            <div class="fairmap-status warn"></div>
            <textarea class="text_pole" spellcheck="false" wrap="off" aria-label="Map"></textarea>
            <ul class="fairmap-errors" role="alert"></ul>
            <small class="fairmap-note" role="status"></small>
            <label class="checkbox_label"><input type="checkbox" class="fairmap-grows"> <span>The AI may add new places</span></label>
            <div class="fairmap-buttons">
                <div class="menu_button fairmap-make" tabindex="0" role="button">Make a map from the card and lorebook</div>
                <div class="menu_button fairmap-stop" tabindex="0" role="button">Stop</div>
                <div class="menu_button fairmap-example" tabindex="0" role="button">Start from an example</div>
                <div class="menu_button fairmap-card" tabindex="0" role="button">Start new chats with this map</div>
                <div class="menu_button fairmap-uncard" tabindex="0" role="button">Start new chats without a map</div>
                <div class="menu_button fairmap-remove" tabindex="0" role="button">Remove map</div>
            </div>
        </div>`);
    const area = root.find('textarea');
    const grows = root.find('.fairmap-grows');
    const errors = root.find('.fairmap-errors');
    const now = mapNow();
    const unreadable = hasMap(held()) && !now;
    const shown = now ? write(now) : held()?.text ?? '';
    const next = numberNext();
    area.val(shown);
    grows.prop('checked', held()?.grows ?? false);
    root.find('.fairmap-status').text(settings().enabled ? trouble() : 'FairMap is turned off in the extension settings.');

    let popup = null;
    let making = null; // the attempt that is running; another value means its answer is not wanted
    const note = root.find('.fairmap-note');
    const buttons = () => {
        const empty = !area.val().trim();
        root.find('.fairmap-make').prop('hidden', !empty || Boolean(making) || Boolean(trouble()));
        root.find('.fairmap-stop').prop('hidden', !making);
        root.find('.fairmap-example').prop('hidden', !empty || Boolean(making));
        root.find('.fairmap-card').prop('hidden', empty || Boolean(groupId) || Boolean(making));
        root.find('.fairmap-uncard').prop('hidden', Boolean(groupId) || Boolean(making) || !hasMap(characters[characterId]?.data?.extensions?.[STORE]));
        root.find('.fairmap-remove').prop('hidden', !hasMap(held()) || Boolean(making));
        grows.parent().prop('hidden', empty || Boolean(making));
        popup?.okButton.toggleAttribute('hidden', empty || Boolean(making));
        area.prop('readonly', Boolean(making));
    };
    const stopMaking = () => {
        if (!making) return;
        making = null;
        st().stopGeneration();
        note.text('');
        buttons();
    };
    root.find('.fairmap-stop').on('click', stopMaking);
    root.find('.fairmap-make').on('click', async () => {
        const mine = making = {};
        note.html('<i class="fa-solid fa-spinner fa-spin"></i> ').append(document.createTextNode('The AI is reading the card, the lorebook and the chat. This can take a minute.'));
        showErrors([]);
        buttons();
        try {
            const { text, problems, left } = await makeMap(() => making === mine);
            if (making !== mine) return;
            area.val(text);
            grows.prop('checked', true);
            note.text([
                'Check the map, change what you like, then save.',
                problems.length ? `Left out, as it did not fit: ${problems.join('; ')}.` : '',
                left ? `${left} lorebook ${left === 1 ? 'entry' : 'entries'} did not fit into the model's context.` : '',
            ].filter(Boolean).join(' '));
        } catch (error) {
            if (making !== mine) return;
            console.error(`[${TITLE}]`, error);
            note.text(`No map came back (${error?.message || error?.error?.message || 'the model did not answer'}). Try again, or write one yourself.`);
        }
        making = null;
        buttons();
    });
    const showErrors = list => errors.empty().append((list ?? []).map(({ line, message }) => $('<li>').append(
        $('<button type="button">').text(`Line ${line}`).on('click', () => {
            const lines = area.val().split('\n');
            const start = lines.slice(0, line - 1).join('\n').length + (line > 1 ? 1 : 0);
            area.trigger('focus')[0].setSelectionRange(start, start + (lines[line - 1]?.length ?? 0));
        }), document.createTextNode(`: ${message}`))));
    const check = () => {
        const result = saveText({ ...held(), next: numberNext() }, unreadable ? null : shown, area.val(), grows.prop('checked'), next);
        showErrors(result.errors);
        return result;
    };
    area.on('input', () => { buttons(); if (errors.children().length) check(); });
    root.find('.fairmap-example').on('click', () => { area.val(EXAMPLE).trigger('input'); });
    root.find('.fairmap-card').on('click', async () => {
        const { map, errors: found } = parse(area.val());
        showErrors(found);
        if (!map) return;
        await st().writeExtensionField(characterId, STORE, { text: write(map), grows: grows.prop('checked') });
        toastr.success(`New chats with ${characters[characterId].name} start with this map.`, TITLE, { escapeHtml: true });
        buttons();
    });
    root.find('.fairmap-uncard').on('click', async () => {
        await st().writeExtensionField(characterId, STORE, UNSET);
        toastr.success(`New chats with ${characters[characterId].name} start without a map.`, TITLE, { escapeHtml: true });
        buttons();
    });
    if (unreadable) showErrors(parse(shown).errors);
    let removed = false;
    popup = new Popup(root, POPUP_TYPE.CONFIRM, '', {
        okButton: 'Save', cancelButton: 'Cancel', large: true, wide: true,
        onClosing: async p => {
            if (p.result === 1 && making) return false;
            stopMaking();
            if (removed || p.result !== 1) return true;
            if (!area.val().trim() && !hasMap(held())) return true;
            const { held: value, errors: found } = check();
            if (found) return false;
            await store(value);
            return true;
        },
    });
    buttons();
    root.find('.fairmap-remove').on('click', async () => {
        if (!await Popup.show.confirm('Remove the map from this chat?', 'The AI plays on without a map.')) return;
        removed = true;
        // The number stays, so that a later map does not take up what the replies recorded on this one.
        await store({ next: numberNext() });
        await popup.completeCancelled();
    });
    root.find('.menu_button').on('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); $(event.currentTarget).trigger('click'); } });
    await popup.show();
}

// A new chat takes the map kept with the character.
async function chatOpened() {
    turn.chatChanged();
    const { chat, characterId, groupId, characters, chatId } = st();
    const own = groupId ? null : characters[characterId]?.data?.extensions?.[STORE];
    if (chatId && !held() && hasMap(own) && !chat.some(m => m.is_user)) await store(startMap(own.text, own.grows, numberNext()));
    else refresh();
}

jQuery(async () => {
    const { eventSource, eventTypes: on, saveSettingsDebounced } = st();
    $('#extensions_settings2').append(await $.get(new URL('./settings.html', import.meta.url).href));
    const bind = (selector, name) => $(selector).prop('checked', settings()[name]).on('change', function () {
        st().extensionSettings[STORE][name] = $(this).prop('checked');
        saveSettingsDebounced();
        refresh();
    });
    bind('#fairmap_enabled', 'enabled');
    bind('#fairmap_show_calls', 'showCalls');
    $('#extensionsMenu').append(`
        <div id="fairmap_menu" class="list-group-item flex-container flexGap5" title="See and edit the map of this chat">
            <div class="fa-solid fa-map extensionsMenuExtensionButton"></div>
            <span>Map</span>
        </div>`);
    $('#fairmap_menu').on('click', openWindow);

    eventSource.on(on.GENERATION_STARTED, (type, _options, dryRun) => {
        if (turn.started(type, dryRun) && type === 'swipe') clearOn(st().chat.at(-1));
    });
    eventSource.on(on.TOOL_CALLS_PERFORMED, calls => {
        turn.toolsPerformed(calls);
        // Should no further message come, the calls belong to the text they came with.
        if (st().chat.includes(turn.reply)) storeOn(turn.reply, turn.changes);
    });
    eventSource.on(on.GENERATION_STOPPED, () => turn.stopped());
    // First, before another extension's handler that waits for a model.
    eventSource.makeFirst(on.MESSAGE_RECEIVED, (id, type) => {
        if (!OTHER_MESSAGES.includes(type)) turn.received(st().chat[id]);
    });
    eventSource.on(on.CHAT_CHANGED, chatOpened);
    for (const event of [on.MAIN_API_CHANGED, on.CHATCOMPLETION_SOURCE_CHANGED, on.CHATCOMPLETION_MODEL_CHANGED, on.OAI_PRESET_CHANGED_AFTER, on.SETTINGS_UPDATED]) {
        eventSource.on(event, refresh);
    }
    new MutationObserver(records => {
        if (records.some(r => r.addedNodes.length)) hideCalls();
    }).observe(document.getElementById('chat'), { childList: true, subtree: true });
    refresh();
});
