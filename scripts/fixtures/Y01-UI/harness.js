'use strict';
// Test-only environment. Application logic is executed directly from js/app.js.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '../../..');
const fixture = name => JSON.parse(fs.readFileSync(path.join(root, 'scripts/fixtures/Y01', name + '.json'), 'utf8'));
function loadApp(options = {}) {
    const elements = new Map();
    const noop = () => {};
    function element(id) {
        if (!elements.has(id)) elements.set(id, { value: '', checked: false, hidden: false, textContent: '', innerHTML: '', dataset: {}, style: {},
            addEventListener: noop, querySelectorAll: () => [], appendChild: noop, setAttribute: noop, focus: noop,
            classList: { toggle: noop, add: noop, remove: noop } });
        return elements.get(id);
    }
    const storage = options.storage || new Map();
    const flags = { failGet: !!options.failGet, failSet: !!options.failSet };
    const url = new URL(options.url || 'http://localhost/');
    const sandbox = {
        document: { getElementById: element, querySelector: element, querySelectorAll: () => [], addEventListener: noop,
            body: { dataset: {}, classList: { add: noop, remove: noop } },
            createElement: () => { let text = ''; return { set textContent(value) { text = String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }, get innerHTML() { return text; } }; } },
        location: { origin: url.origin, pathname: url.pathname, search: url.search, hash: url.hash },
        history: { replaceState: (_state, _title, value) => { const next = new URL(value, url.origin); sandbox.location.search = next.search; sandbox.location.hash = next.hash; sandbox.lastURL = next.href; } },
        window: {}, localStorage: {
            getItem: key => { if (flags.failGet) throw new Error('Storage read failure'); return storage.get(key) ?? null; },
            setItem: (key, value) => { if (flags.failSet) throw new Error('Storage write failure'); storage.set(key, value); }
        }, URLSearchParams, console, confirm: () => { throw new Error('Unexpected destructive confirmation'); }
    };
    const context = vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.join(root, 'js/archive-data.js'), 'utf8'), context);
    vm.runInContext(fs.readFileSync(path.join(root, 'js/app.js'), 'utf8'), context, { filename: 'js/app.js' });
    const run = expression => vm.runInContext(expression, context);
    const data = options.dataset || fixture('partial-2027');
    sandbox.inputDataset = data;
    run('allCamps = inputDataset.camps; campById = new Map(allCamps.map(c => [c.id, c])); configureSeason(inputDataset); allCamps=allCamps.filter(currentEligible); campById=new Map(allCamps.map(c=>[c.id,c])); loadPlannerState();');
    return { context, run, storage, flags, element, json: expression => JSON.parse(run(`JSON.stringify(${expression})`)) };
}
module.exports = { loadApp, fixture };
