import { ComputeEngine } from './vendor/compute-engine/compute-engine.min.esm.js';
import {
    findMathJsonError,
    unquote,
    describeMathJsonError,
    escapeXmlText,
    LATEX_ERROR_MESSAGES,
    describeLatexError,
    findBraceImbalance,
    describeAmbiguities,
    findAmbiguousOccurrences,
    meaningsFor,
    applyIntents,
    isSuppressedOccurrence,
    cleanUpMathLiveMathml,
    rewriteLatexForExport,
    findConversionProblems,
    normalizeHtmlEntities,
    buildAssistiveSnippet,
    stripAttributesForWord,
    markFunctionNamesForWord,
    wrapWordMathml,
    resolveIntentChoices,
    defaultMeaning,
    suggestMeaning
} from './pure-logic.js';
import { setupHandwriting } from './handwriting.js';
import { SVG_SIZES, SVG_COLOR_SCHEMES, svgLayoutFor } from './pure-logic.js';

// MathLive needs a Compute Engine instance available before it can export
// the "math-json" format. This must be set before any getValue('math-json')
// call is made.
window.MathfieldElement.computeEngine = new ComputeEngine();

// Use Speech Rule Engine's speech rules (MathSpeak or ClearSpeak, per the
// Description style picker; the same engine already used for Braille below,
// via the same vendored `sre.js`)
// for both the "spoken-text" format and the "Read Equation Aloud" button,
// instead of MathLive's simpler built-in speech rules. QA found the built-in
// rules wrap single-letter variables in literal quotes and capitalize them
// (e.g. "'x' equals..."), which reads like a typo in the Description panel
// and can make some TTS engines audibly say "quote" -- undercutting the
// exact thing this tool exists to do. Must be set before any getValue()
// or 'speak' command.
window.MathfieldElement.textToSpeechRules = 'sre';
// The two "Description style" choices, both Speech Rule Engine domains in
// the vendored en.json (no extra files): MathSpeak marks structure
// explicitly ("StartFraction a plus 1 Over 2 EndFraction"), ClearSpeak
// reads more naturally ("the fraction with numerator a plus 1 and
// denominator 2"). The person's choice drives everything that speaks:
// Description, Read Aloud, the SVG <title> and the suggested alt text.
const SPEECH_STYLES = {
    mathspeak: { domain: 'mathspeak', ruleset: 'mathspeak-default' },
    clearspeak: { domain: 'clearspeak', ruleset: 'clearspeak-default' }
};
function setMathLiveSpeechStyle(style) {
    window.MathfieldElement.textToSpeechRulesOptions = Object.assign({}, SPEECH_STYLES[style] || SPEECH_STYLES.mathspeak);
}
setMathLiveSpeechStyle('mathspeak');

const mf = document.querySelector('#formula');

// MathLive doesn't pass the host's aria-label (or the <label>) on to the
// role="textbox" element inside its shadow root that actually takes focus,
// so screen readers announced an unnamed edit field.
// What the equation field is called, kept in one place. MathLive replaces
// the inner textbox's name with its own reading of the equation (built from
// its raw MathML, so it says "times" inside |y|, and before the October 2026
// audit fix it could even come out as Braille dots). The observer below puts
// back ours: the visible label first (WCAG 2.5.3), then the same cleaned-up
// reading the Description shows, in the chosen style --
// "Your equation: x squared plus the absolute value of y".
const formulaLabel = document.querySelector('#formula-label');
const FIELD_LABEL = formulaLabel.textContent.trim();
let fieldName = FIELD_LABEL;
let fieldSink = null;

function labelMathfieldInput() {
    fieldSink = mf.shadowRoot && mf.shadowRoot.querySelector('[role="textbox"]');
    if (!fieldSink) return;
    const keepName = () => {
        if (fieldSink.getAttribute('aria-label') !== fieldName) fieldSink.setAttribute('aria-label', fieldName);
    };
    keepName();
    new MutationObserver(keepName).observe(fieldSink, { attributes: true, attributeFilter: ['aria-label'] });
    // The textbox already conveys the equation in reading order. Its visual
    // sibling otherwise exposes individual glyphs a second time.
    mf.shadowRoot.querySelector('[part="content"]')?.setAttribute('aria-hidden', 'true');
    // The native Math keyboard and Equation options buttons above the field
    // replace MathLive's internal shadow toggles (hidden via ::part() in
    // style.css). Also remove them from the accessibility tree so they never
    // expose unnamed role="button" elements.
    for (const part of ['virtual-keyboard-toggle', 'menu-toggle']) {
        const toggle = mf.shadowRoot.querySelector(`[part="${part}"]`);
        if (!toggle) continue;
        toggle.setAttribute('aria-hidden', 'true');
        toggle.removeAttribute('role');
    }
}

// Called from updateOutput(), which runs after every change to the
// equation or the Description style. Runs in the background; a newer call
// wins if two overlap.
let fieldNameRequest = 0;
// Also fills "Screen readers will hear" (#hear-text) with the same reading.
const HEAR_EMPTY = 'Enter an equation to see how it will be read.';
async function refreshFieldName() {
    const request = ++fieldNameRequest;
    let name = FIELD_LABEL;
    let reading = '';
    if ((mf.getValue('latex') || '').trim()) {
        try {
            reading = await getSpokenText();
            if (reading) name = `${FIELD_LABEL}: ${reading}`;
        } catch (err) {
            // Keep the plain label; the field still has a correct name.
        }
    }
    if (request !== fieldNameRequest) return;
    fieldName = name;
    if (fieldSink) fieldSink.setAttribute('aria-label', fieldName);
    document.querySelector('#hear-text').textContent = reading || HEAR_EMPTY;
}
labelMathfieldInput();
// <label for> only focuses native form controls, so clicking the visible
// "Your equation" label would otherwise do nothing.
formulaLabel.addEventListener('click', () => mf.focus());

function setupEquationTools() {
    const keyboard = window.mathVirtualKeyboard;
    const keyboardButton = document.querySelector('#math-keyboard');
    const optionsButton = document.querySelector('#equation-options');
    const menuContainer = mf.shadowRoot.querySelector('[part="container"]');
    const getMenu = () => menuContainer.querySelector('menu[role="menu"]');
    const syncKeyboard = () => keyboardButton.setAttribute('aria-expanded', String(keyboard.visible));
    const syncMenu = () => optionsButton.setAttribute('aria-expanded', String(Boolean(getMenu())));

    keyboard.addEventListener('virtual-keyboard-toggle', syncKeyboard);
    syncKeyboard();
    // MathLive mounts and removes the menu on opening, selection and dismissal.
    new MutationObserver(syncMenu).observe(menuContainer, { childList: true, subtree: true });
    // A pending virtual-keyboard or editor update can refocus the textbox
    // after the menu opens. Keep focus in the menu until it dismisses.
    mf.shadowRoot.addEventListener('focusin', (event) => {
        if (event.target === fieldSink) getMenu()?.focus({ preventScroll: true });
    });

    keyboardButton.addEventListener('click', () => {
        const wasOpen = keyboard.visible;
        mf.focus();
        if (wasOpen) keyboard.hide();
        else keyboard.show();
    });
    optionsButton.addEventListener('click', () => {
        const menu = getMenu();
        if (menu) {
            dismissMenu(menu);
            return;
        }
        keyboard.hide();
        const bounds = optionsButton.getBoundingClientRect();
        // MathLive initializes the menu lazily on the first menuItems read.
        // Open it directly so an editor command doesn't reclaim menu focus.
        void mf.menuItems;
        mf.showMenu({
            location: { x: bounds.left, y: bounds.bottom }
        });
    });

    function dismissMenu(menu) {
        // Forward Escape to MathLive's menu even if it has lost focus.
        menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        // MathLive can still consider the editor focused after restoring
        // focus to the launcher. Focus its actual textbox explicitly.
        fieldSink.focus();
    }

    document.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape') return;
        const menu = getMenu();
        if (!menu && !keyboard.visible) return;
        event.preventDefault();
        event.stopPropagation();
        if (menu) dismissMenu(menu);
        else mf.focus();
        keyboard.hide();
    }, { capture: true });
}
setupEquationTools();
// The output format and the reading style are radio groups in the
// redesigned page (destination tiles; a ClearSpeak/MathSpeak switch). These
// small adapters keep the old <select>-style interface (.value, a 'change'
// event) so the rest of this file didn't need to change.
function radioGroup(container, name, onSet) {
    const radios = () => [...container.querySelectorAll(`input[type="radio"][name="${name}"]`)];
    return {
        get value() {
            const checked = radios().find((r) => r.checked);
            return checked ? checked.value : '';
        },
        set value(v) {
            const match = radios().find((r) => r.value === v);
            if (match) match.checked = true;
            if (onSet) onSet(v);
        },
        addEventListener(type, fn) {
            container.addEventListener(type, fn);
        }
    };
}
const otherFormatsEl = document.querySelector('#other-formats');
const formatSelect = radioGroup(document.querySelector('#format-group'), 'format', (v) => {
    // A saved or linked "other math tool" format opens its section, so the
    // chosen tile is visible.
    if (otherFormatsEl.querySelector(`input[value="${v}"]`)) otherFormatsEl.open = true;
});
otherFormatsEl.addEventListener('toggle', () => {
    if (!otherFormatsEl.open && otherFormatsEl.querySelector('input:checked')) {
        otherFormatsEl.open = true;
    }
});
const speechStyleSelect = radioGroup(document.querySelector('#speech-style'), 'speech-style');
const formatNameEl = document.querySelector('#format-name');
const textCont = document.querySelector('#text-cont');
const copyBtn = document.querySelector('#copy');
const shareBtn = document.querySelector('#share-link');
const readBtn = document.querySelector('#read');
const themeToggle = document.querySelector('#theme-toggle');
const dyslexiaToggle = document.querySelector('#dyslexia-toggle');
const latexInput = document.querySelector('#latex-input');
const convertBtn = document.querySelector('#convert');
const clearBtn = document.querySelector('#clear');
const undoClearBtn = document.querySelector('#undo-clear');
const latexErrorEl = document.querySelector('#latex-error');
const svgPreviewEl = document.querySelector('#svg-preview');
const downloadSvgBtn = document.querySelector('#download-svg');
const svgAltWrapEl = document.querySelector('#svg-alt-wrap');
const suggestedAltEl = document.querySelector('#svg-alt-suggestion');
const copyAltTextBtn = document.querySelector('#copy-alt-text');
const mathmlNotesEl = document.querySelector('#mathml-notes');
const conversionWarningEl = document.querySelector('#conversion-warning');
const outputStatusEl = document.querySelector('#output-status');
const codeDetailsEl = document.querySelector('#code-details');
const codeSummaryEl = document.querySelector('#code-summary');
const outputChecksEl = document.querySelector('#output-checks');
const pasteHelpEl = document.querySelector('#paste-help');
const hearTextEl = document.querySelector('#hear-text');
const readingsEl = document.querySelector('#readings-compare');
const readingsHeadingEl = document.querySelector('#readings-heading');
const svgOptionsEl = document.querySelector('#svg-options');
const svgSizeSelect = document.querySelector('#svg-size');
const svgColorsSelect = document.querySelector('#svg-colors');

// localStorage can be unavailable (private browsing, blocked site data,
// quota) and then throws on *any* access -- including at startup, where an
// uncaught error would stop this whole module before a single listener is
// attached. Losing persistence isn't fatal, so every access goes through
// these.
function storageGet(key) {
    try {
        return localStorage.getItem(key);
    } catch (err) {
        return null;
    }
}

function storageSet(key, value) {
    try {
        localStorage.setItem(key, value);
    } catch (err) {
        // Skip persistence; see storageGet.
    }
}

// Short screen-reader announcement via the #output-status live region
// (the output panel itself isn't live -- see index.html). Cleared first so
// repeating the same message (e.g. copying twice) is still announced.
function announce(message) {
    outputStatusEl.textContent = '';
    setTimeout(() => { outputStatusEl.textContent = message; }, 50);
}

const MATHML_NAMESPACE = 'http://www.w3.org/1998/Math/MathML';
const LATEX_STORAGE_KEY = 'mathvox-latex';
const SVG_SIZE_STORAGE_KEY = 'mathvox-svg-size';
const SVG_COLORS_STORAGE_KEY = 'mathvox-svg-colors';
const FORMAT_STORAGE_KEY = 'mathvox-format';
// URL hash param names for the shareable-link feature (see updateUrlHash()/
// restoreEquationState() below) -- kept short since they end up in a URL
// someone might paste somewhere.
const EQ_HASH_PARAM = 'eq';
const FORMAT_HASH_PARAM = 'format';
// Description style (see SPEECH_STYLES below). Only put in a shared link
// when it isn't the default, so ordinary links stay as short as before.
const SPEECH_STYLE_STORAGE_KEY = 'mathvox-speech-style';
const SPEECH_STYLE_HASH_PARAM = 'speech';
const DEFAULT_SPEECH_STYLE = 'mathspeak';
// Author-chosen MathML intents (see "MathML intent" in pure-logic.js):
// an object mapping an ambiguous shape's key (e.g. "(0, 5)#1") to the
// intent concept picked for it (e.g. "open-interval"). Saved alongside the
// equation, and carried in shareable links, so a choice isn't lost on
// reload or when sending the link to someone.
const INTENT_HASH_PARAM = 'intent';
const INTENT_STORAGE_KEY = 'mathvox-intents';
let intentChoices = {};

function parseIntentChoices(raw) {
    if (!raw) return {};
    try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
        const clean = {};
        for (const [k, v] of Object.entries(parsed)) {
            if (typeof v === 'string') clean[k] = v;
        }
        return clean;
    } catch (err) {
        return {};
    }
}

// MathML "semantic ambiguity" audit + author-chosen intent (see
// docs/MATHML_SEMANTIC_LINT_PLAN.md for background, and docs/HISTORY.md for the
// September 2026 redesign and the intent feature built on top of it). The
// tree logic lives in pure-logic.js (findAmbiguousOccurrences/applyIntents)
// so it can be unit-tested in Node against @xmldom/xmldom-built trees; this
// file just handles the browser-only DOMParser/XMLSerializer steps.
function parseMathmlFragment(mathmlFragment) {
    try {
        // Wrapped in a synthetic root: mf.getValue('math-ml') isn't
        // guaranteed to have exactly one top-level element, and XML parsing
        // requires a single root.
        const doc = new DOMParser().parseFromString(`<root>${mathmlFragment}</root>`, 'application/xml');
        if (doc.querySelector('parsererror')) return null;
        return doc;
    } catch (err) {
        return null;
    }
}

// Forget choices for shapes that are no longer in the equation, so the
// saved state and shareable link don't accumulate stale entries.
function pruneIntentChoices(occurrences) {
    const live = new Set(occurrences.map((o) => o.key));
    let changed = false;
    for (const key of Object.keys(intentChoices)) {
        if (!live.has(key)) {
            delete intentChoices[key];
            changed = true;
        }
    }
    return changed;
}

function serializeChildren(root) {
    const serializer = new XMLSerializer();
    return Array.from(root.childNodes).map((n) => serializer.serializeToString(n)).join('');
}

// MathLive's MathML for the current equation. MathLive's exporter drops
// or garbles a handful of commands (\overline, \overrightarrow,
// \widehat, "\not=", ... -- see rewriteLatexForExport in pure-logic.js),
// so when the LaTeX contains one, convert a rewritten copy instead
// (MathLive.convertLatexToMathMl gives the same output as
// mf.getValue('math-ml') for everything else -- checked September 2026).
// The placeholders are swapped for the right symbols during cleanup.
function getRawMathml() {
    const latex = mf.getValue('latex') || '';
    const { latex: rewritten, placeholders, changed } = rewriteLatexForExport(latex);
    if (changed && window.MathLive && typeof window.MathLive.convertLatexToMathMl === 'function') {
        try {
            return { mathml: window.MathLive.convertLatexToMathMl(rewritten), placeholders };
        } catch (err) {
            console.error('Converting the rewritten LaTeX failed; using MathLive’s own MathML', err);
        }
    }
    return { mathml: mf.getValue('math-ml'), placeholders: [] };
}

// Parses and cleans up the current MathML once (see cleanUpMathLiveMathml
// in pure-logic.js). `raw` is the unparsed string, used as-is whenever
// nothing needed changing.
function getCleanedTree() {
    const { mathml: exported, placeholders } = getRawMathml();
    // "&ne;", "&nbsp;" etc. aren't valid XML (see normalizeHtmlEntities).
    const mathml = normalizeHtmlEntities(exported);
    const doc = parseMathmlFragment(mathml);
    if (!doc) return { raw: mathml, doc: null, changed: 0 };
    return { raw: mathml, doc, changed: cleanUpMathLiveMathml(doc.documentElement, placeholders) };
}

// MathLive's MathML with its known mistakes cleaned up (see
// cleanUpMathLiveMathml in pure-logic.js). E.g. a typed "|x|" otherwise
// comes out as "divides" characters with invisible multiplication, which
// Speech Rule Engine reads as "times" and brailles as Nemeth
// multiplication dots, and "f'(x)" loses its prime in braille entirely.
// Every output that feeds SRE or MathJax uses this, not the raw value.
function getCleanMathml() {
    try {
        const { raw, doc, changed } = getCleanedTree();
        if (!doc) return raw;
        return changed ? serializeChildren(doc.documentElement) : raw;
    } catch (err) {
        console.error('MathML cleanup failed; using MathLive’s MathML as-is', err);
        return mf.getValue('math-ml');
    }
}

// Formats built from MathML -- the ones a lost piece of the equation would
// silently break.
const MATHML_BASED_FORMATS = new Set(['math-ml', 'spoken-text', 'braille', 'svg', 'svg-mathml', 'word']);

// Shows a warning above the output when the final MathML is visibly
// missing something (see findConversionProblems), so an incomplete
// description or braille string isn't passed on as if it were complete.
function updateConversionWarning(format, label) {
    conversionWarningEl.textContent = '';
    if (!MATHML_BASED_FORMATS.has(format)) return;
    const latex = (mf.getValue('latex') || '').trim();
    if (!latex) return;
    let problems = [];
    try {
        const { doc } = getCleanedTree();
        problems = findConversionProblems(latex, doc ? doc.documentElement : null);
    } catch (err) {
        problems = ['the equation could not be checked'];
    }
    if (problems.length) {
        conversionWarningEl.textContent = `Heads up: part of this equation didn’t convert correctly (${problems.join('; ')}), so the ${label} output below may be incomplete. Check it against the equation above before sharing it.`;
    }
}

// Returns the presentation MathML (bars cleaned up, chosen and default
// intents applied), the ambiguous-shape occurrences found, and any
// suggested meanings (both for the picker UI). Falls back to the untouched
// original markup whenever nothing changed or parsing fails, so the common
// case never goes through a re-serialization at all.
function buildIntentMathml() {
    const { raw: inner, doc, changed: cleaned } = getCleanedTree();
    if (!doc) return { markup: inner, occurrences: [], suggestions: {} };
    const root = doc.documentElement;
    const occurrences = findAmbiguousOccurrences(root);
    if (pruneIntentChoices(occurrences)) saveEquationState();
    // Suggestions look at the tree around each shape, so take them before
    // applyIntents regroups anything.
    const suggestions = {};
    for (const occ of occurrences) {
        const s = suggestMeaning(occ);
        if (s) suggestions[occ.key] = s;
    }
    const applied = applyIntents(occurrences, resolveIntentChoices(occurrences, intentChoices));
    if (!applied && !cleaned) return { markup: inner, occurrences, suggestions };
    return { markup: serializeChildren(root), occurrences, suggestions };
}

// mf.getValue('math-ml') returns only the inner markup (e.g. <mrow>...</mrow>),
// not a full document. Wrap it in the root <math> element with the required
// namespace so this can be pasted straight into HTML and actually render/be
// recognized as MathML.
//
// Also wrap the presentation markup in <semantics> with an
// <annotation encoding="application/x-tex"> sibling containing the
// original LaTeX -- the standard MathML "parallel markup" pattern
// (the same thing MathJax's own MathML output does). Gives any
// downstream tool/screen reader that looks for it a LaTeX fallback
// alongside the presentation markup, for free.
function wrapMathmlDocument(presentation, latex) {
    const annotation = `<annotation encoding="application/x-tex">${escapeXmlText(latex)}</annotation>`;
    return `<math xmlns="${MATHML_NAMESPACE}" display="block">\n  <semantics>\n    ${presentation}\n    ${annotation}\n  </semantics>\n</math>`;
}

// The Word equation format's text: the same cleaned-up MathML (and the
// "function" choices, which are characters) as the MathML format, minus
// what Word can't keep (see stripAttributesForWord in pure-logic.js).
function buildWordMathml() {
    const { markup } = buildIntentMathml();
    const doc = parseMathmlFragment(markup);
    if (!doc) return wrapWordMathml(markup);
    stripAttributesForWord(doc.documentElement);
    markFunctionNamesForWord(doc.documentElement);
    return wrapWordMathml(serializeChildren(doc.documentElement));
}

// Re-renders just the MathML text after a picker change -- deliberately
// not a full updateOutput(), which would rebuild the picker and pull
// keyboard focus out of the <select> the person just used.
function refreshMathmlText() {
    if (formatSelect.value !== 'math-ml') return;
    const latex = (mf.getValue('latex') || '').trim();
    if (!latex) return;
    const { markup } = buildIntentMathml();
    textCont.textContent = wrapMathmlDocument(markup, latex);
}

// The accessibility note(s) for flagged shapes, plus a "what does this
// mean?" <select> for each one that can take an intent.
function renderIntentPicker(occurrences, suggestions = {}) {
    mathmlNotesEl.textContent = '';
    if (!occurrences.length) return 0;

    const effective = resolveIntentChoices(occurrences, intentChoices);
    const live = occurrences.filter((o) => !isSuppressedOccurrence(o, effective));
    if (!live.length) return 0;
    const notes = describeAmbiguities(new Set(live.map((o) => o.kind)));
    const noteEl = document.createElement('p');
    noteEl.className = 'hint';
    noteEl.textContent = `Accessibility note${notes.length > 1 ? 's' : ''}: ${notes.join(' ')}`;
    mathmlNotesEl.append(noteEl);

    // Questions made moot by another answer (the "(x, y)" inside "u(x, y)"
    // once u is a function) aren't shown -- see `live` above.
    const pickable = live.filter((o) => meaningsFor(o).length);
    if (!pickable.length) return 0;

    const fieldset = document.createElement('fieldset');
    fieldset.className = 'intent-picker';
    const legend = document.createElement('legend');
    legend.textContent = 'Say what it means';
    fieldset.append(legend);

    const help = document.createElement('p');
    help.className = 'hint';
    help.textContent = 'Your choices are written into the MathML output (as an "intent" attribute, or for a function, as the marker that says "of"), which screen readers using MathCAT (NVDA, JAWS) read instead of guessing. They don\u2019t change the Description, Braille, or Read Aloud output.';
    fieldset.append(help);

    const status = document.createElement('p');
    status.className = 'hint intent-status';

    pickable.forEach((occ, idx) => {
        const id = `intent-choice-${idx}`;
        const row = document.createElement('div');
        row.className = 'intent-row';

        const label = document.createElement('label');
        label.htmlFor = id;
        const code = document.createElement('code');
        code.textContent = occ.label;
        label.append(code);
        const n = Number(occ.key.split('#').pop());
        label.append(n > 1 ? ` (occurrence ${n}) means:` : ' means:');

        // Bracketed intervals get their intent by default (defaultMeaning),
        // so "none" there is an explicit opt-out, stored as ''.
        const hasDefault = Boolean(defaultMeaning(occ));
        const suggestion = suggestions[occ.key];

        const select = document.createElement('select');
        select.id = id;
        select.dataset.key = occ.key;
        const none = document.createElement('option');
        none.value = '';
        none.textContent = occ.kind === 'function-or-product'
            ? 'Multiplication ("times") \u2014 default'
            : hasDefault ? 'Something else (no intent)' : 'Not specified (screen readers guess)';
        select.append(none);
        for (const meaning of meaningsFor(occ)) {
            const opt = document.createElement('option');
            opt.value = meaning.value;
            opt.textContent = suggestion && suggestion.value === meaning.value
                ? `${meaning.label} (suggested)`
                : meaning.label;
            select.append(opt);
        }
        select.value = resolveIntentChoices([occ], intentChoices)[occ.key] || '';
        select.addEventListener('change', () => {
            const picked = meaningsFor(occ).find((m) => m.value === select.value);
            const isFn = occ.kind === 'function-or-product';
            let message;
            if (picked) {
                intentChoices[occ.key] = picked.value;
                message = isFn
                    ? `Marked ${occ.label} as a function in the MathML output.`
                    : `Added intent "${picked.value}" for ${occ.label} to the MathML output.`;
            } else {
                if (hasDefault) intentChoices[occ.key] = '';
                else delete intentChoices[occ.key];
                message = isFn ? `${occ.label} is multiplication again.` : `Removed the intent for ${occ.label}.`;
            }
            saveEquationState();
            if (isFn) {
                // This answer can add or remove other questions ("u(x, y)"),
                // so rebuild the panel, then put focus back on this select
                // and confirm the change through the persistent live region.
                updateOutput().then(() => {
                    const again = Array.from(mathmlNotesEl.querySelectorAll('select')).find((s) => s.dataset.key === occ.key);
                    if (again) again.focus();
                    const st = mathmlNotesEl.querySelector('.intent-status');
                    if (st) st.textContent = message;
                    announce(message);
                });
                return;
            }
            status.textContent = message;
            refreshMathmlText();
            announce(message);
        });

        row.append(label, select);
        if (suggestion) {
            const why = document.createElement('p');
            why.className = 'hint intent-suggestion';
            why.id = `${id}-why`;
            const picked = meaningsFor(occ).find((m) => m.value === suggestion.value);
            why.textContent = `Suggested: ${picked ? picked.label.toLowerCase() : suggestion.value}, because ${suggestion.reason}.`;
            select.setAttribute('aria-describedby', why.id);
            row.append(why);
        }
        fieldset.append(row);
    });

    fieldset.append(status);
    mathmlNotesEl.append(fieldset);
    return pickable.length;
}

const FORMAT_LABELS = {
    'latex': 'LaTeX',
    'ascii-math': 'ASCII Math',
    'math-ml': 'MathML for a Canvas page',
    'math-json': 'MathJSON',
    'spoken-text': 'Description (plain-language text)',
    'braille': 'Braille (Nemeth)',
    'svg': 'Portable SVG image',
    'svg-mathml': 'SVG + hidden MathML for a web page',
    'word': 'Word equation'
};

// The main button's wording for each destination (step 3).
const COPY_LABELS = {
    'latex': 'Copy LaTeX',
    'ascii-math': 'Copy ASCII Math',
    'math-ml': 'Copy for Canvas',
    'math-json': 'Copy MathJSON',
    'spoken-text': 'Copy description',
    'braille': 'Copy braille',
    'svg': 'Copy SVG code',
    'svg-mathml': 'Copy HTML for your page',
    'word': 'Copy for Word'
};

// "How to use it" for each destination, shown under the Copy button.
// Strings are trusted, fixed HTML written here (no user input).
const PASTE_HELP = {
    'math-ml': ['Pasting into Canvas', ['In the page editor, select the <strong>&lt;/&gt;</strong> (HTML editor) button.', 'Paste where the equation goes, then switch back. Screen readers can explore it piece by piece.']],
    'word': ['Pasting into Word', ['Click where the equation goes and paste (Ctrl+V, or Cmd+V on a Mac). Word turns it into an editable equation; no alt text needed.', 'If you see code instead, undo and use <strong>Paste Special &gt; Unformatted Text</strong>. For an equation inside a sentence, choose <strong>Inline</strong> from the equation&rsquo;s menu.']],
    'svg-mathml': ['Pasting into a web page', ['Paste into the page&rsquo;s HTML (or your LMS page&rsquo;s HTML view). Sighted readers see the image; screen readers read the hidden MathML instead.', 'If the destination strips MathML or inline styles, use <strong>Slides or image</strong> instead.']],
    'svg': ['Using the image', ['Download the .svg file and insert it (in Word: Insert &gt; Pictures).', 'Paste the suggested alt text below into the image&rsquo;s alt text field; Word and most apps ignore the one built into the file.']],
    'braille': ['Using the braille', ['Copy the Unicode braille for a braille display, embosser software, or a document.', 'This is Nemeth Code; UEB isn&rsquo;t available yet.']],
    'spoken-text': ['Using the description', ['Paste it as alt text, a caption, or a spoken script.', 'Compare both reading styles below, and listen to each.']]
};

function renderPasteHelp(format) {
    pasteHelpEl.textContent = '';
    const help = PASTE_HELP[format];
    if (!help) return;
    const heading = document.createElement('h3');
    heading.textContent = help[0];
    const list = document.createElement('ol');
    for (const step of help[1]) {
        const li = document.createElement('li');
        li.innerHTML = step;
        list.append(li);
    }
    pasteHelpEl.append(heading, list);
}

// Short checks for the chosen destination, each "ok" or "todo".
function renderChecks(items) {
    outputChecksEl.textContent = '';
    for (const { ok, text } of items) {
        const li = document.createElement('li');
        li.className = ok ? 'check-ok' : 'check-todo';
        const mark = document.createElement('span');
        mark.className = 'check-mark';
        mark.setAttribute('aria-hidden', 'true');
        mark.textContent = ok ? '\u2713' : '!';
        const label = document.createElement('span');
        label.className = 'sr-only';
        label.textContent = ok ? 'Done: ' : 'To check: ';
        const body = document.createElement('span');
        body.textContent = text;
        li.append(mark, label, body);
        outputChecksEl.append(li);
    }
}

const EMPTY_MESSAGE = 'Enter an equation in step 1 to see it here.';

// Speech Rule Engine (SRE) is a single shared engine with a stateful
// "modality" (braille vs. speech) -- MathVox uses it both directly (Braille
// output below) and indirectly (MathLive's textToSpeechRules='sre' bridge,
// for spoken-text/Read Aloud, configured above). Whichever modality was
// configured most recently wins for BOTH, so -- unlike a one-time setup --
// this has to be reasserted immediately before each actual use, not cached
// permanently after the first call. Verified directly in a Node sandbox: a
// stale/wrong modality doesn't error, it just silently returns output for
// the wrong modality (e.g. Braille dot patterns when speech text was
// expected), which is exactly the kind of silent-wrong-output bug this
// project has been hunting all along.
function setSreModality(modality, options) {
    return SRE.setupEngine(Object.assign({ modality }, options));
}

// Runs setup-then-use as one step, one at a time. setupEngine is async, so
// two overlapping requests (a Braille render and a Description render, or
// Read Aloud during an SVG render) could otherwise interleave as
// "setup A, setup B, use A" -- and A would get B's modality.
let sreQueue = Promise.resolve();
function runSre(setup, use) {
    const run = sreQueue.then(async () => {
        await setup();
        return use();
    });
    sreQueue = run.catch(() => {});
    return run;
}

function getSreBrailleReady() {
    return setSreModality('braille', { locale: 'nemeth' });
}

// Matches the exact config verified in a Node sandbox to produce clean,
// correctly-spaced text (e.g. MathSpeak's "x equals StartFraction negative b
// plus or minus StartRoot ... EndFraction") -- domain/style names here are
// SRE's own option names, distinct from (but equivalent to) the
// domain/ruleset names MathLive's textToSpeechRulesOptions uses above.
// The domain follows the Description style picker. markup: 'none' is
// passed every time because SRE options are sticky between setupEngine
// calls, so plain text is reasserted rather than assumed.
function getSpeechStyle() {
    return SPEECH_STYLES[speechStyleSelect.value] ? speechStyleSelect.value : DEFAULT_SPEECH_STYLE;
}
function getSreSpeechReady(style = getSpeechStyle()) {
    return setSreModality('speech', { domain: SPEECH_STYLES[style].domain, style: 'default', locale: 'en', markup: 'none' });
}

// The cleaned-up MathML read in one particular style, whatever the
// Description style is set to (for the side-by-side comparison).
function getSpokenTextIn(style) {
    return runSre(() => getSreSpeechReady(style), () => SRE.toSpeech(getCleanMathml()) || '');
}

// Generates the spoken-language description directly via SRE, rather than
// trusting mf.getValue('spoken-text') (MathLive's own bridge to the same
// SRE engine) -- QA found that path missing spaces between words in
// practice. Calling SRE directly, the same way Braille output already does,
// sidesteps whatever's going on in MathLive's internal bridging and gives a
// result that's been verified to come out correctly spaced.
function getSpokenText() {
    return runSre(getSreSpeechReady, () => SRE.toSpeech(getCleanMathml()) || '');
}

// After Braille, put SRE back in speech mode before releasing the queue.
// MathLive builds the equation field's accessible name from the same shared
// engine whenever it likes, outside runSre, so a leftover braille modality
// made screen readers announce the field as Braille dot patterns (found in
// the October 2026 audit: the startup preload below did it on every load).
async function leaveSreInSpeech() {
    await getSreSpeechReady();
}

function getBraille() {
    return runSre(getSreBrailleReady, async () => {
        const braille = SRE.toSpeech(getCleanMathml()) || '';
        await leaveSreInSpeech();
        return braille;
    });
}

// Kick off loading the Nemeth ruleset as soon as the page loads, so the
// first Braille request doesn't have to wait on the network fetch. The
// modality is reasserted again immediately before each actual use (above),
// since it may have been switched to 'speech' in between.
runSre(getSreBrailleReady, leaveSreInSpeech);

// MathJax (modular input/mml + output/svg only -- see
// docs/MATHJAX_SVG_IMPLEMENTATION_PLAN.md for why not a combined component) is
// only needed for the Portable SVG format. Same lazy-readiness pattern as
// SRE above: MathJax.mathml2svgPromise doesn't exist as a callable function
// until MathJax's own startup sequence finishes creating it, so anything
// that calls it must wait on this first.
let mathJaxReady = null;
function getMathJaxReady() {
    if (!mathJaxReady) {
        mathJaxReady = MathJax.startup.promise;
    }
    return mathJaxReady;
}
getMathJaxReady();

// Produces a standalone, self-contained SVG string for the current MathML --
// following MathJax's own documented recipe for stand-alone SVG images
// (inlining the handful of CSS rules the SVG output depends on, since a
// snippet copied out of this page won't have MathVox's stylesheet available
// wherever it's pasted).
const SVG_INLINE_CSS = [
    'svg a{fill:blue;stroke:blue}',
    '[data-mml-node="merror"]>g{fill:red;stroke:red}',
    '[data-mml-node="merror"]>rect[data-background]{fill:yellow;stroke:none}',
    '[data-frame],[data-line]{stroke-width:70px;fill:none}',
    '.mjx-dashed{stroke-dasharray:140}',
    '.mjx-dotted{stroke-linecap:round;stroke-dasharray:0,140}',
    'use[data-c]{stroke-width:3px}'
].join('');

// `decorative: true` is for the "SVG + hidden MathML" format, where the
// hidden MathML beside the SVG is the accessible version: the SVG gets
// aria-hidden (and no <title>/role), so screen readers skip it instead of
// reading the equation twice.
// The Portable SVG's size and colors, from the two selects.
function getSvgLook() {
    return {
        scale: (Number(svgSizeSelect.value) || 100) / 100,
        scheme: SVG_COLOR_SCHEMES[svgColorsSelect.value] || SVG_COLOR_SCHEMES.default
    };
}

async function getStandaloneSvg(mathml, spokenText, { decorative = false, look = null } = {}) {
    await getMathJaxReady();
    const result = await MathJax.mathml2svgPromise(mathml, { display: true });
    const adaptor = MathJax.startup.adaptor;
    const svg = adaptor.tags(result, 'svg')[0];

    const defs = adaptor.tags(svg, 'defs')[0] || adaptor.append(svg, adaptor.create('defs'));
    adaptor.append(defs, adaptor.node('style', {}, [adaptor.text(SVG_INLINE_CSS)]));

    // Give the exported SVG its own accessible name, since once it's pasted
    // elsewhere none of MathVox's own accessibility features (Description,
    // Braille, Read Aloud) travel with it -- it's on its own from that point
    // on. <title> as the SVG's first child is the standard SVG equivalent of
    // an <img> alt attribute; explicit role="img" makes accessible-name
    // computation reliable across browsers/AT rather than depending on
    // SVG's historically inconsistent implicit default role. Reuses the same
    // spoken-text string (via SRE in the chosen Description style, see the
    // textToSpeechRules config above) already used for the Description
    // format and Read Equation Aloud -- one source of truth, not a second
    // description to keep in sync.
    if (decorative) {
        adaptor.setAttribute(svg, 'aria-hidden', 'true');
        adaptor.setAttribute(svg, 'focusable', 'false');
        adaptor.removeAttribute(svg, 'role');
    } else if (spokenText) {
        const titleNode = adaptor.node('title', {}, [adaptor.text(spokenText)]);
        const firstChild = adaptor.firstChild(svg);
        if (firstChild) {
            adaptor.insert(titleNode, firstChild);
        } else {
            adaptor.append(svg, titleNode);
        }
        adaptor.setAttribute(svg, 'role', 'img');
    } else {
        // No description available (shouldn't normally happen) -- fall back
        // to the original standalone-export behavior rather than claim an
        // image role with nothing backing it.
        adaptor.removeAttribute(svg, 'role');
    }

    // These two attributes assume the SVG stays live on a MathJax-managed
    // page, where a hidden MathML sibling is the accessible layer. This is a
    // standalone export with no such sibling, so strip them regardless of
    // whether a title was added above.
    if (!decorative) {
        adaptor.removeAttribute(svg, 'focusable');
        adaptor.removeAttribute(svg, 'aria-hidden');
    }

    // Explicit black: a standalone SVG has no way to know what background
    // it'll be pasted onto, so this (MathJax's own recommended default for
    // stand-alone images) is the safest universal choice.
    const g = adaptor.tags(svg, 'g')[0];
    const scheme = (look && look.scheme) || SVG_COLOR_SCHEMES.default;
    const scale = (look && look.scale) || 1;
    adaptor.setAttribute(g, 'stroke', scheme.ink);
    adaptor.setAttribute(g, 'fill', scheme.ink);

    // Large print / colors (Portable SVG options): scale the size, and with
    // a background, add a quarter-em margin and a rectangle behind the ink.
    if (scale !== 1 || scheme.background) {
        const style = adaptor.getAttribute(svg, 'style') || '';
        const va = /vertical-align:\s*([^;]+)/.exec(style);
        const layout = svgLayoutFor({
            viewBox: adaptor.getAttribute(svg, 'viewBox'),
            width: adaptor.getAttribute(svg, 'width'),
            height: adaptor.getAttribute(svg, 'height'),
            verticalAlign: va ? va[1].trim() : ''
        }, { scale, pad: scheme.background ? 250 : 0 });
        adaptor.setAttribute(svg, 'viewBox', layout.viewBox);
        adaptor.setAttribute(svg, 'width', layout.width);
        adaptor.setAttribute(svg, 'height', layout.height);
        if (va && layout.verticalAlign) {
            adaptor.setAttribute(svg, 'style', style.replace(va[0], `vertical-align: ${layout.verticalAlign}`));
        }
        if (scheme.background) {
            const b = layout.background;
            const rect = adaptor.node('rect', {
                x: b.x, y: b.y, width: b.width, height: b.height,
                fill: scheme.background, stroke: 'none'
            });
            adaptor.insert(rect, g);
        }
    }

    return adaptor.outerHTML(svg);
}

// Last successfully generated SVG markup / suggested alt text, kept around
// so the Download and Copy-alt-text buttons (both format-specific to
// Portable SVG) have something to act on without re-generating anything --
// cleared any time updateOutput() runs for a different format or fails.
let lastSvgMarkup = '';
let lastAltText = '';

// Portable SVG's markup runs to thousands of characters, so in that format
// the code sits in a collapsed <details> (the preview above it is what
// people check) and the Copy/Link buttons stay close by. Whether it's open
// is remembered for the session, so re-rendering while typing doesn't keep
// snapping it shut. Every other format shows its output open, with no
// summary, as before.
let codeOpen = false;

function setCodeCollapsible(on) {
    codeDetailsEl.classList.toggle('collapsible', on);
    codeDetailsEl.open = on ? codeOpen : true;
    updateCodeSummary();
}

// Formats whose output is long markup, shown collapsed once rendered.
const COLLAPSIBLE_FORMATS = new Set(['svg', 'svg-mathml', 'math-ml', 'word', 'math-json']);
const CODE_NAMES = { 'svg': 'SVG code', 'svg-mathml': 'HTML code', 'math-ml': 'MathML code', 'word': 'MathML code', 'math-json': 'MathJSON' };

function updateCodeSummary() {
    const code = codeDetailsEl.classList.contains('collapsible') ? textCont.textContent : '';
    const size = code ? ` (${code.length.toLocaleString()} characters)` : '';
    const what = CODE_NAMES[formatSelect.value] || 'code';
    codeSummaryEl.textContent = `${codeDetailsEl.open ? 'Hide' : 'Show'} ${what}${size}`;
}

function debounce(fn, delay) {
    let timer;
    return (...args) => {
        clearTimeout(timer);
        timer = setTimeout(() => fn(...args), delay);
    };
}

// Incremented by every updateOutput() call. The async formats (Braille,
// Description, SVG) check it after each await and drop their result if a
// newer render has started -- otherwise switching SVG -> LaTeX quickly left
// the SVG markup (and preview) showing under the "LaTeX" heading, and Copy
// copied it.
let renderId = 0;

// `announce: true` (format change, Convert) also posts a short "... output
// updated" to the live region; not done while typing, where it would be
// announced on every pause.
async function updateOutput({ announce: shouldAnnounce = false } = {}) {
    const myRender = ++renderId;
    refreshFieldName();
    const isStale = () => myRender !== renderId;
    const format = formatSelect.value;
    const label = FORMAT_LABELS[format] || format;
    const done = () => {
        if (shouldAnnounce && !isStale()) announce(`Output updated: ${label}.`);
    };
    formatNameEl.textContent = label;
    copyBtn.querySelector('span').textContent = COPY_LABELS[format] || 'Copy';
    // Slides or image: the download is the main action, Copy the code a
    // secondary one.
    copyBtn.classList.toggle('btn-primary', format !== 'svg');
    renderPasteHelp(format);
    renderChecks([]);
    textCont.classList.toggle('braille-output', format === 'braille');

    // Only the "svg" branch below populates/shows the preview (and the
    // suggested-alt-text note); every other path (including the
    // early-returns) should leave both hidden and empty.
    svgPreviewEl.hidden = true;
    svgPreviewEl.textContent = '';
    downloadSvgBtn.hidden = true;
    lastSvgMarkup = '';
    svgOptionsEl.hidden = format !== 'svg';
    svgAltWrapEl.hidden = true;
    suggestedAltEl.textContent = '';
    lastAltText = '';
    mathmlNotesEl.textContent = '';
    readingsEl.hidden = true;
    updateConversionWarning(format, label);

    const latex = (mf.getValue('latex') || '').trim();
    // Only a successfully rendered SVG collapses (see the "svg" branch), so
    // messages like "Generating SVG..." or an error never end up hidden.
    // Left alone while re-rendering an SVG, so the layout doesn't jump.
    if (!COLLAPSIBLE_FORMATS.has(format) || !latex) setCodeCollapsible(false);
    if (!latex) {
        textCont.textContent = EMPTY_MESSAGE;
        return;
    }

    if (format === 'braille') {
        textCont.textContent = 'Generating Braille…';
        try {
            const braille = await getBraille();
            if (isStale()) return;
            textCont.textContent = braille || 'No Braille output was generated for this expression.';
            if (braille) renderChecks([{ ok: false, text: 'Have a braille transcriber check it before it reaches a student.' }]);
        } catch (err) {
            if (isStale()) return;
            console.error('Braille generation failed', err);
            textCont.textContent = 'Braille output is unavailable right now.';
        }
        done();
        return;
    }

    if (format === 'math-json') {
        try {
            const rawJson = mf.getValue('math-json');
            // mf.getValue('math-json') returns a JSON *string* in this
            // MathLive version, not an already-parsed structure -- confirmed
            // via real-browser testing (this was previously only verified
            // with Node-level Compute Engine tests in isolation, which
            // didn't catch this). Without parsing it, findMathJsonError()
            // below can never match (Array.isArray() is false on a string),
            // so the plain-language explanation never fires, and the
            // "happy path" output is a double-escaped string instead of
            // clean JSON.
            const json = typeof rawJson === 'string' ? JSON.parse(rawJson) : rawJson;
            const errorNode = findMathJsonError(json);
            if (errorNode) {
                const reason = describeMathJsonError(errorNode);
                textCont.textContent = `MathJSON couldn't fully represent this expression: it ${reason}.\n\nThe raw (partially broken) MathJSON is shown below for reference:\n\n${JSON.stringify(json, null, 2)}`;
            } else {
                textCont.textContent = JSON.stringify(json, null, 2);
                setCodeCollapsible(true);
            }
        } catch (err) {
            console.error('MathJSON generation failed', err);
            textCont.textContent = 'MathJSON output is unavailable right now.';
        }
        done();
        return;
    }

    if (format === 'math-ml') {
        const inner = mf.getValue('math-ml');
        // Semantic ambiguity audit + chosen intents (see buildIntentMathml).
        // Any failure here falls back to the plain MathLive markup -- the
        // audit and intents are extras, never a reason to lose the output.
        let markup = inner;
        let occurrences = [];
        let suggestions = {};
        try {
            ({ markup, occurrences, suggestions } = buildIntentMathml());
        } catch (err) {
            console.error('MathML ambiguity audit / intent pass failed', err);
            markup = inner;
            occurrences = [];
        }
        textCont.textContent = wrapMathmlDocument(markup, latex);
        setCodeCollapsible(true);
        let toChoose = 0;
        try {
            toChoose = renderIntentPicker(occurrences, suggestions) || 0;
        } catch (err) {
            console.error('Rendering the MathML meaning picker failed', err);
        }
        renderChecks([
            { ok: true, text: 'Screen readers can read and explore it (MathML).' },
            toChoose
                ? { ok: false, text: `${toChoose} part${toChoose > 1 ? 's' : ''} could mean more than one thing. Say what ${toChoose > 1 ? 'they mean' : 'it means'} below.` }
                : { ok: true, text: 'Nothing ambiguous found.' }
        ]);
        done();
        return;
    }

    if (format === 'word') {
        try {
            textCont.textContent = buildWordMathml();
            setCodeCollapsible(true);
            renderChecks([{ ok: true, text: 'Pastes as an editable Word equation that screen readers can explore.' }]);
        } catch (err) {
            console.error('Word equation generation failed', err);
            textCont.textContent = 'Word equation output is unavailable right now.';
        }
        done();
        return;
    }

    if (format === 'spoken-text') {
        textCont.textContent = 'Generating description…';
        try {
            const spoken = await getSpokenText();
            if (isStale()) return;
            textCont.textContent = spoken || 'No description was generated for this expression.';
            const readings = {};
            for (const style of Object.keys(SPEECH_STYLES)) {
                readings[style] = style === getSpeechStyle() ? spoken : await getSpokenTextIn(style);
            }
            if (isStale()) return;
            renderReadingsCompare(readings);
        } catch (err) {
            if (isStale()) return;
            console.error('Spoken-text generation failed', err);
            textCont.textContent = 'Description output is unavailable right now.';
        }
        done();
        return;
    }

    if (format === 'svg-mathml') {
        textCont.textContent = 'Generating SVG with hidden MathML…';
        try {
            // Same cleaned-up MathML (and chosen intents) as the MathML
            // format, used both to draw the SVG and as the hidden copy.
            const { markup } = buildIntentMathml();
            const svgMarkup = await getStandaloneSvg(
                `<math xmlns="${MATHML_NAMESPACE}">${markup}</math>`, '', { decorative: true });
            if (isStale()) return;
            const snippet = buildAssistiveSnippet(svgMarkup, markup, latex);
            textCont.textContent = snippet;
            svgPreviewEl.innerHTML = svgMarkup;
            svgPreviewEl.hidden = false;
            setCodeCollapsible(true);
            renderChecks([{ ok: true, text: 'Screen readers read the hidden MathML and skip the picture.' }]);
        } catch (err) {
            if (isStale()) return;
            console.error('SVG + hidden MathML generation failed', err);
            textCont.textContent = 'SVG with hidden MathML is unavailable right now.';
            svgPreviewEl.hidden = true;
            svgPreviewEl.textContent = '';
            setCodeCollapsible(false);
        }
        done();
        return;
    }

    if (format === 'svg') {
        textCont.textContent = 'Generating SVG…';
        try {
            const inner = getCleanMathml();
            const mathmlForConversion = `<math xmlns="${MATHML_NAMESPACE}">${inner}</math>`;
            let spokenText = '';
            try {
                spokenText = await getSpokenText();
            } catch (speechErr) {
                // Non-fatal: the SVG itself is the point of this format, so a
                // description hiccup shouldn't block it -- it'll just export
                // without an embedded accessible title this one time.
                console.error('spoken-text generation for SVG title failed', speechErr);
            }
            const svgMarkup = await getStandaloneSvg(mathmlForConversion, spokenText, { look: getSvgLook() });
            if (isStale()) return;
            textCont.textContent = svgMarkup;
            svgPreviewEl.innerHTML = svgMarkup;
            svgPreviewEl.hidden = false;
            lastSvgMarkup = svgMarkup;
            downloadSvgBtn.hidden = false;
            setCodeCollapsible(true);
            lastAltText = spokenText || '';
            suggestedAltEl.textContent = spokenText
                ? `Suggested alt text: ${spokenText}`
                : '';
            svgAltWrapEl.hidden = !spokenText;
            if (spokenText) renderChecks([{ ok: true, text: 'Alt text is built into the image, and suggested below for apps that ignore it.' }]);
        } catch (err) {
            if (isStale()) return;
            console.error('SVG generation failed', err);
            textCont.textContent = 'SVG output is unavailable right now.';
            svgPreviewEl.hidden = true;
            svgPreviewEl.textContent = '';
            downloadSvgBtn.hidden = true;
            lastSvgMarkup = '';
            setCodeCollapsible(false);
            suggestedAltEl.textContent = '';
            svgAltWrapEl.hidden = true;
            lastAltText = '';
        }
        done();
        return;
    }

    textCont.textContent = mf.getValue(format);
    done();
}

async function speakEquation() {
    // Reads the same verified text the Description format shows (SRE, in
    // the chosen Description style, over the cleaned-up MathML -- see getCleanMathml), via the
    // browser's own Web Speech API. MathLive's built-in "speak" command
    // sends MathLive's raw MathML to SRE, so it would still say "times"
    // inside every typed "|x|"; it's kept only as a fallback for browsers
    // without speechSynthesis.
    try {
        if ('speechSynthesis' in window && 'SpeechSynthesisUtterance' in window) {
            const text = await getSpokenText();
            if (text) {
                window.speechSynthesis.cancel();
                const utterance = new SpeechSynthesisUtterance(text);
                utterance.lang = 'en-US';
                window.speechSynthesis.speak(utterance);
                return;
            }
        }
    } catch (err) {
        console.error('Web Speech read-aloud failed; falling back to MathLive', err);
    }
    // See getSreSpeechReady() -- MathLive's own "speak" command draws on the
    // same shared SRE engine as everything else here, so its modality needs
    // to be correctly set immediately before use.
    await runSre(getSreSpeechReady, () => mf.executeCommand('speak'));
}

// Keep the plain-text LaTeX box in sync with whatever is in the visual
// math-field, but never overwrite it while someone is actively typing in it
// (Convert is the explicit, predictable moment their edits get applied).
function syncLatexInputFromField() {
    if (document.activeElement === latexInput) return;
    const latex = mf.getValue('latex');
    if (latexInput.value !== latex) {
        latexInput.value = latex;
        setLatexError('');
    }
    autoGrowLatexInput();
}

// The textarea should grow with its content instead of scrolling, so long
// equations stay fully visible.
function autoGrowLatexInput() {
    latexInput.style.height = 'auto';
    latexInput.style.height = `${latexInput.scrollHeight}px`;
}

function setLatexError(message) {
    if (message) latexInput.setAttribute('aria-invalid', 'true');
    else latexInput.removeAttribute('aria-invalid');
    latexInput.setAttribute('aria-describedby', message ? 'latex-hint latex-error' : 'latex-hint');
    latexErrorEl.textContent = message;
}

function reportLatexErrors(rawLatex) {
    const messages = [];

    const errors = mf.errors || [];
    if (errors.length) {
        messages.push(`this LaTeX ${errors.map(describeLatexError).join('; ')}`);
    }

    const imbalance = findBraceImbalance(rawLatex);
    if (imbalance > 0) {
        messages.push(`it looks like ${imbalance} closing brace${imbalance === 1 ? '' : 's'} (}) ${imbalance === 1 ? 'is' : 'are'} missing`);
    } else if (imbalance < 0) {
        const extra = -imbalance;
        messages.push(`it looks like ${extra} extra closing brace${extra === 1 ? '' : 's'} (}) ${extra === 1 ? 'is' : 'are'} present without a matching opening brace`);
    }

    const message = messages.length
        ? `Heads up: ${messages.join(', and ')}. It was applied as best MathLive could interpret it — double-check the equation field above.`
        : '';
    setLatexError(message);
    return Boolean(message);
}

// Push the text box's content into the math-field. This is the primary way
// for someone to fix something (like a stray brace) that's awkward to edit
// inside the rendered math-field directly: edit the LaTeX as plain text,
// then apply it.
function convertLatex() {
    const rawLatex = latexInput.value;
    mf.setValue(rawLatex);
    const invalid = reportLatexErrors(rawLatex);
    updateOutput({ announce: true });
    if (!invalid) syncLatexInputFromField();
    saveEquationState();
}

// Description format: both reading styles side by side, the current one
// marked, each with Listen (Web Speech) and "Use" (switches the Description
// style). See #readings-compare in index.html.
function renderReadingsCompare(readings) {
    const current = getSpeechStyle();
    for (const card of readingsEl.querySelectorAll('.reading-card')) {
        const style = card.dataset.style;
        card.querySelector('.reading-text').textContent = readings[style] || '';
        const isCurrent = style === current;
        card.classList.toggle('is-current', isCurrent);
        card.querySelector('.reading-current').hidden = !isCurrent;
        card.querySelector('.reading-use').hidden = isCurrent;
        card.querySelector('.reading-listen').hidden = !('speechSynthesis' in window);
    }
    readingsEl.hidden = false;
}

readingsEl.addEventListener('click', async (event) => {
    const button = event.target.closest('button');
    if (!button) return;
    const card = button.closest('.reading-card');
    const style = card.dataset.style;
    const name = card.querySelector('h4').firstChild.textContent.trim();
    if (button.classList.contains('reading-listen')) {
        const text = card.querySelector('.reading-text').textContent;
        if (!text || !('speechSynthesis' in window)) return;
        window.speechSynthesis.cancel();
        const utterance = new SpeechSynthesisUtterance(text);
        utterance.lang = 'en-US';
        window.speechSynthesis.speak(utterance);
    } else if (button.classList.contains('reading-use')) {
        // The Use button disappears once its style is current, so move focus
        // to the comparison's heading rather than leave it nowhere.
        setSpeechStyle(style);
        saveEquationState();
        await updateOutput();
        if (!readingsEl.hidden) readingsHeadingEl.focus();
        announce(`Description style set to ${name}.`);
    }
});

// Handwriting panel (handwriting.js): the recognized LaTeX goes in at the
// cursor, like typing it, then everything downstream updates as usual.
function insertRecognizedLatex(latex) {
    hideUndoClear();
    mf.focus();
    mf.insert(latex, { format: 'latex', insertionMode: 'replaceSelection', selectionMode: 'after' });
    reportLatexErrors(mf.getValue('latex'));
    updateOutput();
    syncLatexInputFromField();
    saveEquationState();
}

// Spoken text for the recognized result, in the chosen Description style,
// so screen reader users hear "x squared plus 1" rather than LaTeX.
function speakLatex(latex) {
    return runSre(getSreSpeechReady, () =>
        SRE.toSpeech(`<math xmlns="${MATHML_NAMESPACE}">${window.MathLive.convertLatexToMathMl(latex)}</math>`) || '');
}

// Clear Equation: empties both inputs and forgets the meaning choices
// (they belong to the equation being cleared), saved state and link
// included. Format, Description style, theme and font are settings, not
// fields, so they stay. MathLive's own undo doesn't cover setValue(), so
// the cleared equation is kept for one "Undo Clear" until the next edit.
let clearedState = null;

function hideUndoClear() {
    clearedState = null;
    if (undoClearBtn.hidden) return;
    // Don't strand keyboard focus on a button that's about to disappear.
    if (document.activeElement === undoClearBtn) clearBtn.focus();
    undoClearBtn.hidden = true;
}

function clearEquation() {
    const latex = mf.getValue('latex') || '';
    if (!latex && !latexInput.value && !Object.keys(intentChoices).length) {
        setLatexError('');
        announce('The equation is already empty.');
        mf.focus();
        return;
    }
    const saved = { latex, latexText: latexInput.value, intents: intentChoices };
    mf.setValue('');
    latexInput.value = '';
    autoGrowLatexInput();
    setLatexError('');
    intentChoices = {};
    updateOutput();
    saveEquationState();
    clearedState = saved;
    undoClearBtn.hidden = false;
    // Focus goes where the next equation will be typed.
    mf.focus();
    announce('Equation cleared. Select Undo Clear beside Clear to restore it.');
}

function undoClear() {
    if (!clearedState) return;
    const { latex, latexText, intents } = clearedState;
    hideUndoClear();
    mf.setValue(latex);
    latexInput.value = latexText;
    autoGrowLatexInput();
    intentChoices = intents;
    reportLatexErrors(latexText);
    updateOutput();
    saveEquationState();
    mf.focus();
    announce('Equation restored.');
}

// Keep the address-bar hash in sync with the current equation/format, so
// the page's own URL at any moment is a valid shareable link -- same
// pattern as the OrgChart app. replaceState (not pushState) so typing
// doesn't spam browser history with one entry per keystroke.
function updateUrlHash() {
    try {
        const params = new URLSearchParams();
        const latex = mf.getValue('latex') || '';
        if (latex) {
            params.set(EQ_HASH_PARAM, latex);
        }
        params.set(FORMAT_HASH_PARAM, formatSelect.value);
        if (getSpeechStyle() !== DEFAULT_SPEECH_STYLE) {
            params.set(SPEECH_STYLE_HASH_PARAM, getSpeechStyle());
        }
        if (Object.keys(intentChoices).length) {
            params.set(INTENT_HASH_PARAM, JSON.stringify(intentChoices));
        }
        history.replaceState(null, '', `${location.pathname}${location.search}#${params.toString()}`);
    } catch (err) {
        // Not fatal -- the app still works, just without a shareable URL.
        console.warn('Could not update the shareable link', err);
    }
}

// Persist the current equation and chosen output format so a reload (or
// coming back later) doesn't lose someone's work -- matches the existing
// pattern used for the theme and dyslexia-font toggles. Also keeps the
// shareable-link hash (see updateUrlHash() above) current.
function saveEquationState() {
    storageSet(LATEX_STORAGE_KEY, mf.getValue('latex') || '');
    storageSet(FORMAT_STORAGE_KEY, formatSelect.value);
    storageSet(SPEECH_STYLE_STORAGE_KEY, getSpeechStyle());
    storageSet(INTENT_STORAGE_KEY, JSON.stringify(intentChoices));
    updateUrlHash();
}

// A shared link (equation/format in the URL hash) takes priority over
// locally saved state -- that's the point of following one. Falls back to
// the locally saved equation only when there's nothing in the hash.
function setSpeechStyle(style) {
    if (!SPEECH_STYLES[style]) return false;
    speechStyleSelect.value = style;
    setMathLiveSpeechStyle(style);
    return true;
}

function restoreEquationState() {
    let restoredFromLink = false;
    // The Description style is a reading preference: a shared link that
    // names one applies it, otherwise the person's own saved choice stays.
    let styleFromLink = false;
    try {
        const hashParams = new URLSearchParams(location.hash.slice(1));
        const hashFormat = hashParams.get(FORMAT_HASH_PARAM);
        const hashLatex = hashParams.get(EQ_HASH_PARAM);
        styleFromLink = setSpeechStyle(hashParams.get(SPEECH_STYLE_HASH_PARAM));
        if (hashFormat && FORMAT_LABELS[hashFormat]) {
            formatSelect.value = hashFormat;
            restoredFromLink = true;
        }
        if (hashLatex) {
            mf.setValue(hashLatex);
            restoredFromLink = true;
        }
        if (restoredFromLink) {
            // A shared link's meanings travel with its equation; a link
            // without any means "none chosen", not "keep my local ones".
            intentChoices = parseIntentChoices(hashParams.get(INTENT_HASH_PARAM));
        }
    } catch (err) {
        console.warn('Could not parse the shared link', err);
    }

    if (!styleFromLink) {
        setSpeechStyle(storageGet(SPEECH_STYLE_STORAGE_KEY));
    }

    if (!restoredFromLink) {
        const savedFormat = storageGet(FORMAT_STORAGE_KEY);
        if (savedFormat && FORMAT_LABELS[savedFormat]) {
            formatSelect.value = savedFormat;
        }
        const savedLatex = storageGet(LATEX_STORAGE_KEY);
        if (savedLatex) {
            mf.setValue(savedLatex);
        }
        intentChoices = parseIntentChoices(storageGet(INTENT_STORAGE_KEY));
    }

    // Whichever source won above (or neither), make sure localStorage and
    // the URL hash both reflect it -- this also means following a shared
    // link "sticks" as your last-used equation on future visits.
    saveEquationState();
}

// Copies `text` and confirms it both ways: announced for screen readers,
// and a brief checkmark on the button itself (its accessible name comes
// from aria-label, so swapping the visible glyph doesn't change it).
const COPIED_MARK = '✓';
async function copyWithFeedback(button, text, what) {
    const visible = button.querySelector('span') || button;
    try {
        await navigator.clipboard.writeText(text);
    } catch (err) {
        console.error(`Failed to copy ${what}`, err);
        announce(`Couldn’t copy the ${what}. Your browser may have blocked clipboard access.`);
        return;
    }
    announce(`Copied the ${what} to the clipboard.`);
    const mark = visible === button ? COPIED_MARK : 'Copied';
    if (visible.textContent !== mark) visible.dataset.label = visible.textContent;
    visible.textContent = mark;
    clearTimeout(button.copiedTimer);
    button.copiedTimer = setTimeout(() => {
        // Only put the label back if nothing (a format change) replaced it.
        if (visible.textContent === mark) visible.textContent = visible.dataset.label;
    }, 1500);
}

async function copyOutput() {
    if (!(mf.getValue('latex') || '').trim()) {
        announce('Nothing to copy yet. Enter an equation first.');
        return;
    }
    const label = FORMAT_LABELS[formatSelect.value] || formatSelect.value;
    await copyWithFeedback(copyBtn, textCont.textContent, `${label} output`);
}

// Copies the current page URL, whose hash already encodes the equation and
// chosen format (kept current by updateUrlHash()) -- following it
// reproduces this exact equation/format instead of the blank app.
async function copyShareLink() {
    updateUrlHash();
    await copyWithFeedback(shareBtn, location.href, 'shareable link');
}

// Copies just the suggested-alt-text payload (lastAltText), not the whole
// "Suggested alt text (if you save this..." lead-in sentence shown on the
// page -- see the "svg" branch of updateOutput() for where it's set.
async function copyAltText() {
    if (!lastAltText) {
        return;
    }
    await copyWithFeedback(copyAltTextBtn, lastAltText, 'suggested alt text');
}

// Saves the last generated Portable SVG (lastSvgMarkup) as a standalone
// .svg file, for anyone who wants an actual image file rather than pasting
// the markup shown on the page. Prepends an XML declaration, since a
// downloaded file (unlike markup pasted inline into an existing HTML
// document) is meant to stand alone.
function downloadSvgFile() {
    if (!lastSvgMarkup) {
        return;
    }
    const xmlDeclaration = '<?xml version="1.0" encoding="UTF-8"?>\n';
    const blob = new Blob([xmlDeclaration + lastSvgMarkup], { type: 'image/svg+xml' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'mathvox-equation.svg';
    document.body.appendChild(link);
    link.click();
    link.remove();
    // Give the download a moment to actually start before freeing the URL.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function setTheme(dark) {
    document.documentElement.classList.toggle('theme-dark', dark);
    themeToggle.setAttribute('aria-checked', String(dark));
    // The name stays "Dark mode" in both states: with role="switch" and
    // aria-checked, a name that flipped to "Light mode" would announce as
    // "Light mode, switch, on" while dark mode is active.
    storageSet('mathvox-theme', dark ? 'dark' : 'light');
}

function setDyslexiaFont(on) {
    document.documentElement.classList.toggle('dyslexia-font', on);
    dyslexiaToggle.setAttribute('aria-checked', String(on));
    storageSet('mathvox-dyslexia-font', on ? 'on' : 'off');
}

// Restore saved preferences, falling back to the OS-level color scheme
// for the theme when the user hasn't chosen one yet.
const savedTheme = storageGet('mathvox-theme');
const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
setTheme(savedTheme ? savedTheme === 'dark' : prefersDark);
setDyslexiaFont(storageGet('mathvox-dyslexia-font') === 'on');

mf.addEventListener('input', debounce(() => {
    updateOutput();
    syncLatexInputFromField();
    saveEquationState();
}, 300));
formatSelect.addEventListener('change', () => {
    updateOutput({ announce: true });
    saveEquationState();
});
speechStyleSelect.addEventListener('change', () => {
    setSpeechStyle(speechStyleSelect.value);
    updateOutput({ announce: true });
    saveEquationState();
});
readBtn.addEventListener('click', speakEquation);
copyBtn.addEventListener('click', copyOutput);
shareBtn.addEventListener('click', copyShareLink);
downloadSvgBtn.addEventListener('click', downloadSvgFile);
// Record the person's own open/close (click fires before the toggle, and
// also for Enter/Space on the summary) -- not the 'toggle' event, which
// also fires for setCodeCollapsible's programmatic changes.
codeSummaryEl.addEventListener('click', () => {
    if (codeDetailsEl.classList.contains('collapsible')) codeOpen = !codeDetailsEl.open;
});
codeDetailsEl.addEventListener('toggle', updateCodeSummary);
copyAltTextBtn.addEventListener('click', copyAltText);
themeToggle.addEventListener('click', () => setTheme(!document.documentElement.classList.contains('theme-dark')));
dyslexiaToggle.addEventListener('click', () => setDyslexiaFont(!document.documentElement.classList.contains('dyslexia-font')));

convertBtn.addEventListener('click', convertLatex);

// Portable SVG size/colors: fill the selects, restore the saved choice,
// and re-render on change (focus stays on the select; updateOutput leaves
// these controls alone).
for (const size of SVG_SIZES) {
    // At 100% the math matches 12 pt (16 px) text, so 150% is the usual
    // 18 pt large-print size.
    const pt = (Number(size) * 12) / 100;
    const note = size === '100' ? 'normal, like 12 pt text' : size === '150' ? `large print, like ${pt} pt text` : `like ${pt} pt text`;
    svgSizeSelect.append(new Option(`${size}% (${note})`, size));
}
for (const [key, s] of Object.entries(SVG_COLOR_SCHEMES)) {
    svgColorsSelect.append(new Option(s.label, key));
}
const savedSvgSize = storageGet(SVG_SIZE_STORAGE_KEY);
if (SVG_SIZES.includes(savedSvgSize)) svgSizeSelect.value = savedSvgSize;
const savedSvgColors = storageGet(SVG_COLORS_STORAGE_KEY);
if (SVG_COLOR_SCHEMES[savedSvgColors]) svgColorsSelect.value = savedSvgColors;
for (const [select, key] of [[svgSizeSelect, SVG_SIZE_STORAGE_KEY], [svgColorsSelect, SVG_COLORS_STORAGE_KEY]]) {
    select.addEventListener('change', () => {
        storageSet(key, select.value);
        updateOutput({ announce: true });
    });
}
const handwriting = setupHandwriting({ onInsert: insertRecognizedLatex, toSpeech: speakLatex, announce });

// "Ways to enter the equation" tabs (Type / LaTeX / Draw): the ARIA tabs
// pattern with automatic activation -- arrow keys, Home and End move between
// tabs and show their panel; only the selected tab is in the Tab order.
function setupInputTabs() {
    const tabs = [...document.querySelectorAll('.input-tabs [role="tab"]')];
    const select = (tab, focus) => {
        for (const t of tabs) {
            const on = t === tab;
            t.setAttribute('aria-selected', String(on));
            t.tabIndex = on ? 0 : -1;
            document.getElementById(t.getAttribute('aria-controls')).hidden = !on;
        }
        if (focus) tab.focus();
        if (tab.id === 'tab-draw' && handwriting) handwriting.show();
        if (tab.id === 'tab-latex') autoGrowLatexInput();
    };
    for (const tab of tabs) {
        tab.addEventListener('click', () => select(tab, false));
        tab.addEventListener('keydown', (event) => {
            const i = tabs.indexOf(tab);
            const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[event.key];
            if (next === undefined) return;
            event.preventDefault();
            select(tabs[(next + tabs.length) % tabs.length], true);
        });
    }
}
setupInputTabs();
clearBtn.addEventListener('click', clearEquation);
undoClearBtn.addEventListener('click', undoClear);
// Any new edit after a clear makes the new work the thing to keep; an undo
// at that point would throw it away.
mf.addEventListener('input', hideUndoClear);
latexInput.addEventListener('input', hideUndoClear);
latexInput.addEventListener('input', () => setLatexError(''));
latexInput.addEventListener('input', autoGrowLatexInput);
// Ctrl/Cmd+Enter converts without leaving the text box (documented in the
// on-page keyboard help and the hint text next to the box).
latexInput.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        event.preventDefault();
        convertLatex();
    }
});

// Restore any previously saved equation/format before the first render so
// there's nothing to visibly "jump" after load.
restoreEquationState();
updateOutput();
syncLatexInputFromField();

// A pasted share link can change only the fragment of the page already open.
window.addEventListener('hashchange', () => {
    restoreEquationState();
    updateOutput({ announce: true });
    syncLatexInputFromField();
});
