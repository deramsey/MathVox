// "Convert a whole page" (whole-page.html): finds every equation in a pasted
// page and gives the page back with each one accessible. Four kinds:
//   - Canvas equation images and LaTeX in the text ($...$, \(...\), \[...\],
//     $$...$$): converted the same way the main page's "Canvas page" output
//     is (MathLive -> the MathML cleanup -> "Say what it means" intents).
//   - MathML already in the page, and MathType (Wiris) images with MathML
//     inside: checked with the same cleanup and meaning questions. MathML
//     that needs nothing is left byte for byte; MathType images become MathML.
// Everything else in the page is copied byte for byte.
//
// Nothing is saved: the pasted page stays in this tab only (unlike the main
// page's single equation, a whole page can hold anything).
import './page.js'; // Dark mode / Dyslexia font toggles, shared with help and privacy
import {
    findPageEquations,
    replacePageEquations,
    wrapPageMathml,
    rewriteLatexForExport,
    normalizeHtmlEntities,
    cleanUpMathLiveMathml,
    joinSpelledFunctionNames,
    findConversionProblems,
    findBraceImbalance,
    describeLatexError,
    findAmbiguousOccurrences,
    describeAmbiguities,
    meaningsFor,
    defaultMeaning,
    resolveIntentChoices,
    suggestMeaning,
    isSuppressedOccurrence,
    applyIntents
} from './pure-logic.js';

const MATHML_NS = 'http://www.w3.org/1998/Math/MathML';

const input = document.querySelector('#page-input');
const findBtn = document.querySelector('#find-equations');
const clearBtn = document.querySelector('#clear-page');
const resultsEl = document.querySelector('#wp-results');
const resultsHeading = document.querySelector('#wp-step2');
const summaryEl = document.querySelector('#wp-summary');
const listEl = document.querySelector('#eq-list');
const outputEl = document.querySelector('#wp-output');
const pageOutputEl = document.querySelector('#page-output');
const copyBtn = document.querySelector('#copy-page');
const copyFeedback = document.querySelector('#wp-copy-feedback');
const codeDetails = document.querySelector('#page-code-details');
const statusEl = document.querySelector('#wp-status');

let pageHtml = '';
let equations = [];   // from findPageEquations, plus { mode, result, choices }

function announce(message) {
    statusEl.textContent = '';
    setTimeout(() => { statusEl.textContent = message; }, 50);
}

// ---- Shared helpers -----------------------------------------------------------
function parseFragment(markup) {
    try {
        const doc = new DOMParser().parseFromString(`<root>${markup}</root>`, 'application/xml');
        return doc.querySelector('parsererror') ? null : doc;
    } catch (err) {
        return null;
    }
}

function serializeChildren(root) {
    const s = new XMLSerializer();
    return Array.from(root.childNodes).map((n) => s.serializeToString(n)).join('');
}

// Meaning questions, suggestions and intents for a tree (any root).
function auditMeanings(root, choices) {
    const occurrences = findAmbiguousOccurrences(root);
    const suggestions = {};
    for (const occ of occurrences) {
        const s = suggestMeaning(occ);
        if (s) suggestions[occ.key] = s;
    }
    const effective = resolveIntentChoices(occurrences, choices);
    const live = occurrences.filter((o) => !isSuppressedOccurrence(o, effective) && meaningsFor(o).length);
    const applied = applyIntents(occurrences, effective);
    return { occurrences, suggestions, live, applied };
}

// ---- LaTeX equations (mirrors the main page's Canvas page pipeline) ----------
function convertLatex(latex, choices) {
    let raw;
    let placeholders = [];
    try {
        const rewrite = rewriteLatexForExport(latex);
        placeholders = rewrite.placeholders;
        raw = window.MathLive.convertLatexToMathMl(rewrite.changed ? rewrite.latex : latex);
    } catch (err) {
        return { error: 'MathVox couldn’t read this LaTeX' };
    }
    const doc = parseFragment(normalizeHtmlEntities(raw));
    if (!doc) return { error: 'MathVox couldn’t read this LaTeX' };
    const root = doc.documentElement;
    cleanUpMathLiveMathml(root, placeholders);
    const problems = findConversionProblems(latex, root);
    // Things the main page reports under the LaTeX box (reportLatexErrors):
    // MathLive's own parse errors and unbalanced braces. On a page there's
    // no one to read that note, so the equation is left as it was instead.
    if (findBraceImbalance(latex) !== 0) problems.push('its { } braces don’t match');
    if (typeof window.MathLive.validateLatex === 'function') {
        for (const e of window.MathLive.validateLatex(latex) || []) problems.push(`it ${describeLatexError(e)}`);
    }
    const meanings = auditMeanings(root, choices);
    const presentation = serializeChildren(root);
    return { presentation, problems, ...meanings };
}

// ---- MathML already in the page -----------------------------------------------
// Parses one <math> element. Pages often hold MathML without its namespace,
// or with HTML entities XML doesn't know (&nbsp;, &InvisibleTimes;), so try
// XML after entity normalization first, then the browser's HTML parser.
function parseMathElement(markup) {
    const doc = parseFragment(normalizeHtmlEntities(markup));
    if (doc) {
        const math = Array.from(doc.documentElement.childNodes).find((n) => n.nodeType === 1 && n.localName === 'math');
        if (math) return { doc, math };
    }
    try {
        const html = new DOMParser().parseFromString(`<!doctype html><body>${markup}</body>`, 'text/html');
        const el = html.body.querySelector('math');
        if (!el) return null;
        const again = parseFragment(new XMLSerializer().serializeToString(el));
        if (!again) return null;
        const math = again.documentElement.firstElementChild;
        return math ? { doc: again, math } : null;
    } catch (err) {
        return null;
    }
}

// The presentation part of a <math> (inside <semantics>, its first child),
// for speech; annotations aren't read.
function presentationOf(math) {
    const semantics = Array.from(math.children).find((n) => n.localName === 'semantics');
    if (!semantics) return serializeChildren(math);
    const first = semantics.firstElementChild;
    return first ? new XMLSerializer().serializeToString(first) : '';
}

function checkExistingMathml(markup, choices) {
    const parsed = parseMathElement(markup);
    if (!parsed) return { error: 'MathVox couldn’t read this MathML' };
    const { math } = parsed;
    // The same cleanup as MathLive's MathML. Every fix looks for one specific
    // pattern, so MathML from other tools only changes where that pattern
    // (a misread bar, a function written as multiplication...) appears.
    const cleaned = cleanUpMathLiveMathml(math, []) + joinSpelledFunctionNames(math);
    const meanings = auditMeanings(math, choices);
    const mathml = new XMLSerializer().serializeToString(math);
    return {
        mathml,
        cleaned,
        changed: cleaned + meanings.applied > 0,
        speechSource: presentationOf(math),
        problems: [],
        ...meanings
    };
}

// ---- Converting one equation --------------------------------------------------
function convert(eq) {
    eq.result = eq.mode === 'mathml'
        ? checkExistingMathml(eq.mathml, eq.choices)
        : convertLatex(eq.latex, eq.choices);
    return eq.result;
}

// An equation that didn't convert cleanly stays as it was in the page.
function isUsable(eq) {
    return eq.result && !eq.result.error && !eq.result.problems.length;
}

// What goes into the page for this equation.
function replacementFor(eq) {
    const r = eq.result;
    if (eq.mode === 'latex') return wrapPageMathml(r.presentation, eq.latex, eq.display);
    // Existing MathML: untouched unless something was fixed. MathType images
    // always become MathML (that's the point of converting them).
    if (eq.source === 'mathml' && !r.changed) return eq.original;
    return r.mathml;
}

// Spoken preview in the person's Description style (saved by the main page).
let sreReady = null;
function speak(presentation) {
    if (!sreReady) {
        let style = 'mathspeak';
        try { style = localStorage.getItem('mathvox-speech-style') === 'clearspeak' ? 'clearspeak' : 'mathspeak'; } catch (err) { /* default */ }
        sreReady = SRE.setupEngine({ modality: 'speech', domain: style, style: 'default', locale: 'en', markup: 'none' });
    }
    return sreReady.then(() => SRE.toSpeech(`<math xmlns="${MATHML_NS}">${presentation}</math>`) || '');
}

// ---- Output ---------------------------------------------------------------------
function buildOutput() {
    copyFeedback.textContent = '';
    const replacements = equations.filter(isUsable).map((eq) => ({
        start: eq.start,
        end: eq.end,
        text: replacementFor(eq)
    }));
    pageOutputEl.textContent = replacePageEquations(pageHtml, replacements);
    updateSummary();
}

// A meaning question still open: not answered, and no default (bracketed
// intervals get theirs automatically).
function needsAnswer(eq, occ) {
    return !(occ.key in eq.choices) && !defaultMeaning(occ);
}

function counts() {
    const ready = equations.filter(isUsable);
    return {
        total: equations.length,
        ready: ready.length,
        unchanged: equations.length - ready.length,
        toCheck: ready.filter((eq) => eq.result.live.some((o) => needsAnswer(eq, o))).length,
        existing: equations.filter((eq) => eq.source === 'mathml' || eq.source === 'mathtype-image').length
    };
}

function updateSummary() {
    const c = counts();
    const parts = [`Found ${c.total} equation${c.total === 1 ? '' : 's'}: ${c.ready} ready`];
    if (c.toCheck) parts.push(`${c.toCheck} with meanings to check`);
    if (c.unchanged) parts.push(`${c.unchanged} left unchanged`);
    let text = parts.join(', ') + '.';
    if (c.existing) text += ` ${c.existing} of them ${c.existing === 1 ? 'was' : 'were'} already MathML or MathType.`;
    summaryEl.textContent = text;
}

// ---- The list of equations ------------------------------------------------------
const SOURCE_NAMES = {
    'canvas-image': 'Canvas equation image',
    'latex': 'LaTeX in the text',
    'mathml': 'Already MathML',
    'mathtype-image': 'MathType image'
};

function checkItem(ok, text) {
    const li = document.createElement('li');
    li.className = ok ? 'check-ok' : 'check-todo';
    const mark = document.createElement('span');
    mark.className = 'check-mark';
    mark.setAttribute('aria-hidden', 'true');
    mark.textContent = ok ? '✓' : '!';
    const sr = document.createElement('span');
    sr.className = 'sr-only';
    sr.textContent = ok ? 'Done: ' : 'To check: ';
    const body = document.createElement('span');
    body.textContent = text;
    li.append(mark, sr, body);
    return li;
}

function editorLink(eq) {
    const params = new URLSearchParams({ eq: eq.latex, format: 'math-ml' });
    return `./#${params.toString()}`;
}

// A safe copy of a MathML tree for the on-page preview (the browser draws
// MathML itself): MathML elements and their presentation attributes only,
// so nothing pasted can run script or load anything.
const PREVIEW_ATTRS = new Set(['display', 'mathvariant', 'stretchy', 'fence', 'separator', 'form', 'lspace', 'rspace',
    'linethickness', 'accent', 'accentunder', 'columnalign', 'rowalign', 'displaystyle', 'scriptlevel', 'width', 'height', 'depth', 'notation']);
function safeMathmlCopy(node) {
    if (node.nodeType === 3) return document.createTextNode(node.nodeValue);
    if (node.nodeType !== 1) return null;
    const name = node.localName;
    if (!/^(math|m[a-z]+|semantics|none|mprescripts)$/.test(name)) return null;
    const el = document.createElementNS(MATHML_NS, name);
    for (const attr of Array.from(node.attributes)) {
        if (PREVIEW_ATTRS.has(attr.name)) el.setAttribute(attr.name, attr.value);
    }
    for (const child of Array.from(node.childNodes)) {
        const copy = safeMathmlCopy(child);
        if (copy) el.append(copy);
    }
    return el;
}

function renderPreview(eq, preview) {
    if (eq.mode === 'latex') {
        try {
            preview.innerHTML = window.MathLive.convertLatexToMarkup(eq.latex);
        } catch (err) {
            preview.textContent = eq.latex;
        }
        return;
    }
    const parsed = eq.result && !eq.result.error ? parseFragment(eq.result.mathml) : null;
    const math = parsed && parsed.documentElement.firstElementChild;
    const copy = math ? safeMathmlCopy(math) : null;
    if (copy) preview.append(copy);
    else preview.textContent = '(MathML)';
}

function renderEquation(eq, index) {
    const li = eq.el || document.createElement('li');
    li.className = 'eq-item';
    li.textContent = '';
    eq.el = li;

    const head = document.createElement('h3');
    head.id = `eq-${index}-title`;
    head.className = 'eq-title';
    head.textContent = `Equation ${index + 1}`;
    const source = document.createElement('span');
    source.className = 'eq-source';
    const edited = eq.mode === 'latex' && (eq.source === 'mathml' || eq.source === 'mathtype-image') ? ', replaced from LaTeX' : '';
    source.textContent = ` · ${SOURCE_NAMES[eq.source]}${eq.display ? ', on its own line' : ''}${edited}`;
    head.append(source);
    li.append(head);

    const preview = document.createElement('div');
    preview.className = 'eq-preview';
    preview.setAttribute('aria-hidden', 'true');
    renderPreview(eq, preview);
    li.append(preview);

    const reads = document.createElement('p');
    reads.className = 'eq-reads';
    li.append(reads);

    if (eq.latex) {
        const tex = document.createElement('p');
        tex.className = 'eq-latex';
        tex.append('LaTeX: ');
        const code = document.createElement('code');
        code.textContent = eq.latex;
        tex.append(code);
        li.append(tex);
    }

    const checks = document.createElement('ul');
    checks.className = 'checks';
    li.append(checks);

    const r = eq.result;
    if (r.error) {
        checks.append(checkItem(false, eq.latex
            ? `${r.error}, so it was left unchanged. Fix its LaTeX below.`
            : `${r.error}, so it was left unchanged.`));
    } else if (r.problems.length) {
        checks.append(checkItem(false, `Part of it didn’t convert (${r.problems.join('; ')}), so it was left unchanged. Fix its LaTeX below.`));
    } else {
        if (eq.mode === 'latex') {
            checks.append(checkItem(true, 'Will become MathML that screen readers can explore.'));
        } else if (eq.source === 'mathtype-image') {
            checks.append(checkItem(true, 'Will become MathML (from the MathType image) that screen readers can explore.'));
            if (r.cleaned) checks.append(checkItem(true, `Fixed ${r.cleaned} spot${r.cleaned === 1 ? '' : 's'} screen readers would misread.`));
        } else if (r.cleaned) {
            checks.append(checkItem(true, `Fixed ${r.cleaned} spot${r.cleaned === 1 ? '' : 's'} screen readers would misread.`));
        } else if (!r.applied && !r.live.length) {
            checks.append(checkItem(true, 'Already accessible; left exactly as it was.'));
        } else if (!r.applied) {
            checks.append(checkItem(true, 'Nothing to fix; it stays exactly as it was unless you choose a meaning below.'));
        }
        if (r.live.length) {
            const unanswered = r.live.filter((o) => needsAnswer(eq, o)).length;
            checks.append(unanswered
                ? checkItem(false, `${r.live.length === 1 ? 'Part of it could' : `${r.live.length} parts could`} mean more than one thing. Say what below.`)
                : checkItem(true, 'Meanings set (you can still change them below).'));
            li.append(renderPicker(eq, index));
        }
    }

    // LaTeX can be fixed in place for anything that has LaTeX (including
    // MathML that carries a LaTeX annotation).
    if (eq.latex) {
        li.append(renderLatexEditor(eq, index, Boolean(r.error || r.problems.length)));
        const actions = document.createElement('p');
        actions.className = 'eq-actions';
        const open = document.createElement('a');
        open.href = editorLink(eq);
        open.target = '_blank';
        open.rel = 'noopener';
        open.textContent = `Open equation ${index + 1} in the main editor (new tab)`;
        actions.append(open);
        li.append(actions);
    }

    if (isUsable(eq)) {
        const source = eq.mode === 'latex' ? r.presentation : r.speechSource;
        // Speech can load after the review controls. Keep focus and copied
        // HTML in sync with the edit while the reading is generated.
        Promise.resolve()
            .then(() => speak(source))
            .then((spoken) => {
                if (spoken) reads.textContent = `Reads as: ${spoken}`;
            })
            .catch(() => {});
    }
    return li;
}

// Fix an equation's LaTeX right here; the fixed version replaces the
// original in the page. Open by default when the equation didn't convert.
function renderLatexEditor(eq, index, open) {
    const details = document.createElement('details');
    details.className = 'eq-edit';
    details.open = open;
    const summary = document.createElement('summary');
    summary.textContent = `Edit the LaTeX for equation ${index + 1}`;
    const id = `eq-${index}-latex`;
    const label = document.createElement('label');
    label.htmlFor = id;
    label.append('LaTeX');
    const labelSuffix = document.createElement('span');
    labelSuffix.className = 'sr-only';
    labelSuffix.textContent = ` for equation ${index + 1}`;
    label.append(labelSuffix);
    const field = document.createElement('input');
    field.type = 'text';
    field.id = id;
    field.value = eq.latex;
    field.spellcheck = false;
    field.autocomplete = 'off';
    const apply = document.createElement('button');
    apply.type = 'button';
    apply.className = 'btn';
    apply.append('Update equation');
    const buttonSuffix = document.createElement('span');
    buttonSuffix.className = 'sr-only';
    buttonSuffix.textContent = ` ${index + 1}`;
    apply.append(buttonSuffix);
    const update = () => {
        const latex = field.value.trim();
        if (!latex || latex === eq.latex) return;
        eq.latex = latex;
        eq.mode = 'latex';
        eq.choices = {};
        convert(eq);
        renderEquation(eq, index);
        buildOutput();
        const title = document.getElementById(`eq-${index}-title`);
        if (title) {
            title.tabIndex = -1;
            title.focus();
        }
        announce(isUsable(eq)
            ? `Equation ${index + 1} updated and ready.`
            : `Equation ${index + 1} updated, but it still didn’t convert.`);
    };
    apply.addEventListener('click', update);
    field.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
            event.preventDefault();
            update();
        }
    });
    const row = document.createElement('div');
    row.className = 'eq-edit-row';
    row.append(label, field, apply);
    details.append(summary, row);
    return details;
}

function renderPicker(eq, index) {
    const fieldset = document.createElement('fieldset');
    fieldset.className = 'intent-picker';
    const legend = document.createElement('legend');
    legend.textContent = `Say what it means (equation ${index + 1})`;
    fieldset.append(legend);
    const kinds = new Set(eq.result.live.map((o) => o.kind));
    const note = document.createElement('p');
    note.className = 'hint';
    note.textContent = describeAmbiguities(kinds).join(' ');
    fieldset.append(note);

    eq.result.live.forEach((occ, k) => {
        const id = `eq-${index}-intent-${k}`;
        const row = document.createElement('div');
        row.className = 'intent-row';
        const label = document.createElement('label');
        label.htmlFor = id;
        const code = document.createElement('code');
        code.textContent = occ.label;
        label.append(code, ' means:');
        const select = document.createElement('select');
        select.id = id;
        const hasDefault = Boolean(defaultMeaning(occ));
        const none = document.createElement('option');
        none.value = '';
        none.textContent = occ.kind === 'function-or-product'
            ? 'Multiplication ("times") — default'
            : hasDefault ? 'Something else (no intent)' : 'Not specified (screen readers guess)';
        select.append(none);
        const suggestion = eq.result.suggestions[occ.key];
        for (const meaning of meaningsFor(occ)) {
            const opt = document.createElement('option');
            opt.value = meaning.value;
            opt.textContent = suggestion && suggestion.value === meaning.value ? `${meaning.label} (suggested)` : meaning.label;
            select.append(opt);
        }
        select.value = resolveIntentChoices([occ], eq.choices)[occ.key] || '';
        select.addEventListener('change', () => {
            // Any answer, including "not specified", counts as checked.
            eq.choices[occ.key] = select.value;
            convert(eq);
            renderEquation(eq, index);
            buildOutput();
            const again = document.getElementById(id);
            if (again) again.focus();
            announce(`Equation ${index + 1} updated.`);
        });
        row.append(label, select);
        fieldset.append(row);
    });
    return fieldset;
}

// ---- Wiring ---------------------------------------------------------------------
function findEquations() {
    outputEl.hidden = true;
    copyFeedback.textContent = '';
    pageHtml = input.value;
    equations = findPageEquations(pageHtml).map((eq) => ({
        ...eq,
        mode: eq.source === 'mathml' || eq.source === 'mathtype-image' ? 'mathml' : 'latex',
        choices: {}
    }));
    listEl.textContent = '';
    resultsEl.hidden = false;
    if (!equations.length) {
        summaryEl.textContent = pageHtml.trim()
            ? 'No equations found. MathVox looks for MathML, Canvas and MathType equation images, and LaTeX between $...$, \\(...\\), \\[...\\] or $$...$$.'
            : 'Paste a page first.';
        resultsHeading.focus();
        announce(summaryEl.textContent);
        return;
    }
    for (const [i, eq] of equations.entries()) {
        convert(eq);
        listEl.append(renderEquation(eq, i));
    }
    buildOutput();
    outputEl.hidden = false;
    resultsHeading.focus();
    announce(summaryEl.textContent);
}

findBtn.addEventListener('click', findEquations);
input.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        event.preventDefault();
        findEquations();
    }
});
clearBtn.addEventListener('click', () => {
    input.value = '';
    pageHtml = '';
    equations = [];
    listEl.textContent = '';
    resultsEl.hidden = true;
    outputEl.hidden = true;
    copyFeedback.textContent = '';
    input.focus();
    announce('Cleared.');
});

copyBtn.addEventListener('click', async () => {
    const currentEquations = equations;
    const { ready } = counts();
    const html = pageOutputEl.textContent;
    copyFeedback.textContent = '';
    try {
        await navigator.clipboard.writeText(html);
    } catch (err) {
        if (currentEquations !== equations || html !== pageOutputEl.textContent) return;
        codeDetails.open = true;
        copyFeedback.textContent = 'Couldn’t copy the page. Select and copy the HTML shown below.';
        return;
    }
    if (currentEquations !== equations || html !== pageOutputEl.textContent) return;
    copyFeedback.textContent = `Copied the fixed page with ${ready} accessible equation${ready === 1 ? '' : 's'}.`;
});
