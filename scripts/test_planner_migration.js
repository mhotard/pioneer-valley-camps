'use strict';
const assert = require('node:assert/strict');
const { loadApp, fixture } = require('./fixtures/Y01-UI/harness');
const V1 = 'pvcamps-planner-v1', V2 = 'pvcamps-planner-v2';
let passed = 0;
function test(name, fn) { fn(); console.log('PASS: ' + name); passed++; }
function seeded(value) { return new Map([[V1, typeof value === 'string' ? value : JSON.stringify(value)]]); }
const legacy = { starred: ['free-full', 'old-unknown'], assignments: { '2026-07-06': ['free-full', 'old-unknown'], '2027-07-05': ['free-full'], '2027-02-30': ['bad-date'], '2027-07-06': ['not-monday'] } };

test('v1 migration preserves all stars, years, unresolved IDs, invalid entries and exact original text', () => {
    const storage = seeded(legacy), original = storage.get(V1), a = loadApp({ storage });
    assert.deepEqual(a.json('plannerState.starred'), legacy.starred);
    assert.deepEqual(a.json("plannerState.plans['2026'].assignments['2026-07-06']"), ['free-full', 'old-unknown']);
    assert.deepEqual(a.json('plannerState.assignments'), { '2027-07-05': ['free-full'] });
    assert.equal(a.run('plannerState.recovery.entries.length'), 2);
    assert.equal(a.run('plannerState.recovery.legacyV1'), original);
    assert.equal(storage.get(V1), original);
    assert.equal(JSON.parse(storage.get(V2)).version, 2);
});
test('failed migration persistence retains original and succeeds on retry without filtering', () => {
    const storage = seeded(legacy), original = storage.get(V1), a = loadApp({ storage, failSet: true });
    assert.equal(storage.has(V2), false); assert.equal(storage.get(V1), original);
    assert.match(a.run('storageNotice'), /not saved/);
    a.flags.failSet = false; assert.equal(a.run('savePlannerState()'), true);
    assert.equal(JSON.parse(storage.get(V2)).recovery.legacyV1, original);
    assert.deepEqual(a.json("plannerState.plans['2026'].assignments['2026-07-06']"), ['free-full', 'old-unknown']);
});
test('loading migrated state repeatedly is idempotent and does not resurrect cleared assignments', () => {
    const storage = seeded(legacy), a = loadApp({ storage });
    a.run("plannerState.plans['2027'].assignments={}; bindPlannerAssignments(); savePlannerState()");
    const b = loadApp({ storage }), c = loadApp({ storage });
    assert.deepEqual(b.json('plannerState.assignments'), {});
    assert.deepEqual(b.json('plannerState'), c.json('plannerState'));
    assert.equal(b.run('plannerState.recovery.entries.length'), 2);
});
test('unavailable storage supports in-memory work and recovery export', () => {
    const a = loadApp({ failGet: true, failSet: true });
    a.run("toggleStar('free-full'); toggleAssignment('2027-07-05', 'free-full')");
    assert.match(a.run('plannerExport()'), /2027-07-05/);
    assert.equal(a.run('savePlannerState()'), false);
    a.flags.failGet = false; a.flags.failSet = false;
    assert.equal(a.run('savePlannerState()'), true);
});
test('malformed v1 and v2 remain exportable with their complete original text', () => {
    const storage = seeded('{not-json'); storage.set(V2, '[broken');
    const a = loadApp({ storage });
    assert.equal(a.run('plannerState.recovery.legacyV1'), '{not-json');
    assert.equal(a.run('plannerState.recovery.unreadableV2'), '[broken');
    assert.equal(storage.get(V1), '{not-json');
    assert.match(a.run('plannerExport()'), /not-json/);
});
test('aliases apply to stars, assignments, imports and deep-link lookup; cycles do not drop IDs', () => {
    const data = fixture('partial-2027'); data.aliases = { old: 'middle', middle: 'free-full', cycleA: 'cycleB', cycleB: 'cycleA' };
    const a = loadApp({ dataset: data, storage: seeded({ starred: ['old','cycleA'], assignments: { '2027-07-05': ['old','cycleA'] } }) });
    assert.deepEqual(a.json('plannerState.starred'), ['free-full','cycleA']);
    assert.equal(a.run("getCamp('old').id"), 'free-full');
    assert.equal(a.run("campRunsWeek('old','2027-07-05')"), true);
    a.run("importPlanFromParam('2026-07-06:old'); acceptPlanImport()");
    assert.deepEqual(a.json("plannerState.plans['2026'].assignments['2026-07-06']"), ['free-full']);
    assert.match(a.run('plannerExport()'), /2026-07-06:old/);
});
test('old and mixed-year shared links stage a preview with no persistence or replacement', () => {
    const a = loadApp({ storage: seeded(legacy), url: 'http://localhost/?plan=2026-07-06:free-full,2027-07-05:free-full' });
    const before = a.run('plannerExport()'), saved = a.storage.get(V2);
    assert.equal(a.run("importPlanFromParam(new URLSearchParams(location.search).get('plan'))"), true);
    assert.equal(a.run('plannerExport()'), before); assert.equal(a.storage.get(V2), saved);
    assert.deepEqual(a.json('pendingPlanImport.years'), [2026, 2027]);
    a.run('renderNotices()'); assert.match(a.element('app-notices').innerHTML, /Historical assignments stay separate/);
    a.run('updateURL()'); assert.match(a.context.lastURL, /plan=/);
});
test('partial and malformed links disclose issues and retain every original token', () => {
    const raw = '2027-07-05:free-full,2027-07-05:missing-id,2027-02-30:free-full,garbage,2027-07-06:free-full';
    const a = loadApp({ url: 'http://localhost/?plan=' + encodeURIComponent(raw) });
    a.context.raw = raw; a.run('importPlanFromParam(raw); renderNotices()');
    assert.equal(a.run('pendingPlanImport.issues.length'), 4);
    assert.match(a.element('app-notices').innerHTML, /Unknown camp ID/);
    a.run('acceptPlanImport()');
    assert.equal(a.run('plannerState.recovery.imports[0].raw'), raw);
    assert.deepEqual(a.json("plannerState.assignments['2027-07-05']"), ['free-full', 'missing-id']);
    assert.equal(a.run('planTotals().cost'), 100);
});
test('merge preserves existing assignments and stars, including unresolved entries', () => {
    const a = loadApp({ storage: seeded({ starred: ['unknown'], assignments: { '2027-07-05': ['unknown'] } }) });
    a.run("importPlanFromParam('2027-07-05:free-full'); acceptPlanImport()");
    assert.deepEqual(a.json("plannerState.assignments['2027-07-05']"), ['unknown', 'free-full']);
    assert.deepEqual(a.json('plannerState.starred'), ['unknown', 'free-full']);
    assert.match(a.run('plannerExport()'), /originalLink/);
});
test('repeated import is idempotent and declared year cannot shift assignments', () => {
    const a = loadApp({ url: 'http://localhost/?plan=2026-07-06:free-full&planYear=2027' });
    a.run("importPlanFromParam('2026-07-06:free-full')");
    assert.match(a.run('pendingPlanImport.issues[0].reason'), /does not match/);
    a.run("acceptPlanImport(); importPlanFromParam('2026-07-06:free-full'); acceptPlanImport()");
    assert.equal(a.run('plannerState.recovery.imports.length'), 1);
    assert.deepEqual(a.json("plannerState.plans['2026'].assignments['2026-07-06']"), ['free-full']);
    assert.deepEqual(a.json('plannerState.assignments'), {});
});
test('declining an import keeps local plan and original URL', () => {
    const a = loadApp({ storage: seeded(legacy), url: 'http://localhost/?plan=broken' });
    const before = a.run('plannerExport()');
    a.run("importPlanFromParam('broken'); pendingPlanImport=null; updateURL()");
    assert.equal(a.run('plannerExport()'), before);
    assert.match(a.context.lastURL, /plan=broken/);
});
test('historical exports and view preserve year and unknown IDs independently of current dataset', () => {
    const a = loadApp({ storage: seeded(legacy) });
    assert.match(a.run('buildPlanTable(2026)'), /2026\t2026-07-06\t\told-unknown/);
    a.run('plannerYear=2026; renderPlanner()');
    assert.match(a.element('planner-body').innerHTML, /Saved 2026 assignments/);
    assert.match(a.element('planner-body').innerHTML, /old-unknown \(unavailable ID\)/);
    const link = a.run('buildPlanLink(2026)');
    const b = loadApp({ url: link }); b.run("importPlanFromParam(new URLSearchParams(location.search).get('plan')); acceptPlanImport()");
    assert.deepEqual(b.json("plannerState.plans['2026'].assignments"), a.json("plannerState.plans['2026'].assignments"));
    assert.deepEqual(b.json('plannerState.starred'), a.json('plannerState.starred'));
});
test('star-only links round trip through explicit merge', () => {
    const a = loadApp(); a.run("plannerState.starred=['free-full','missing-id']");
    const b = loadApp({ url: a.run('buildPlanLink(2027)') });
    b.run("importPlanFromParam(new URLSearchParams(location.search).get('plan')); acceptPlanImport()");
    assert.deepEqual(b.json('plannerState.starred'), ['free-full','missing-id']);
});
test('read failure never overwrites unread existing storage even when writes are allowed; retry merges both', () => {
    const storage = seeded(legacy), original = storage.get(V1);
    const existing = { version: 2, starred: ['existing-id'], plans: { '2026': { assignments: { '2026-07-13': ['existing-id'] } } }, recovery: { imports: [], entries: [] } };
    storage.set(V2, JSON.stringify(existing)); const originalV2 = storage.get(V2);
    const a = loadApp({ storage, failGet: true });
    a.run("toggleStar('free-full'); toggleAssignment('2027-07-05', 'free-full')");
    assert.equal(storage.get(V2), originalV2); assert.equal(storage.get(V1), original);
    a.flags.failGet = false; assert.equal(a.run('savePlannerState()'), true);
    assert.deepEqual(a.json("plannerState.plans['2026'].assignments['2026-07-13']"), ['existing-id']);
    assert.deepEqual(a.json("plannerState.assignments['2027-07-05']"), ['free-full']);
    assert.equal(a.run('plannerState.recovery.originalV2'), originalV2);
});
test('empty malformed v1 and partially invalid v2 retain original text across repeated loads', () => {
    const storage = seeded('');
    const original = JSON.stringify({ version: 2, starred: ['missing', 42], plans: { 'bad-year': { assignments: { '2026-07-06': ['missing', null] } }, '2027': null }, extra: 'Keep me' });
    storage.set(V2, original);
    const a = loadApp({ storage }); a.run('savePlannerState()');
    const b = loadApp({ storage });
    assert.equal(b.run('plannerState.recovery.legacyV1'), '');
    assert.equal(b.run('plannerState.recovery.originalV2'), original);
    assert.equal(b.run('plannerState.recovery.entries.length'), a.run('plannerState.recovery.entries.length'));
});
test('corrupt v2 with valid v1 stays untouched on load and recovery remains accessible after saving', () => {
    const storage=seeded(legacy); storage.set(V2, '[broken');
    const a=loadApp({storage});
    assert.equal(storage.get(V2), '[broken');
    a.run('renderNotices()'); assert.match(a.element('app-notices').innerHTML, /id="export-recovery"/);
    assert.equal(a.run('savePlannerState()'), true);
    assert.equal(a.run('storageNotice'), '');
    assert.match(a.element('app-notices').innerHTML, /id="export-recovery"/);
    assert.equal(a.run('plannerState.recovery.unreadableV2'), '[broken');
});
test('clean repeated v2 loads and saves never embed a duplicate originalV2', () => {
    const storage=seeded(legacy); loadApp({storage});
    for(let i=0;i<4;i++) {
        const a=loadApp({storage}); a.run('savePlannerState()');
        assert.equal(a.run("Object.hasOwn(plannerState.recovery, 'originalV2')"), false);
    }
    assert.ok(storage.get(V2).length < 1500);
});
test('read-failure retry retains structured import provenance exactly once', () => {
    const a=loadApp({failGet:true});
    a.run("importPlanFromParam('2027-07-05:free-full'); acceptPlanImport()");
    const incoming=a.json('plannerState.recovery.imports');
    a.flags.failGet=false; assert.equal(a.run('savePlannerState()'), true);
    assert.deepEqual(a.json('plannerState.recovery.imports'), incoming);
    a.run('savePlannerState(); loadPlannerState()');
    assert.deepEqual(a.json('plannerState.recovery.imports'), incoming);
});
test('both storage versions reject blank and nonstring stars with recovery records', () => {
    for(const version of [1,2]) {
        const raw={starred:['',42,null,'free-full'], assignments:{}};
        if(version===2) Object.assign(raw,{version:2,plans:{'2027':{assignments:{}}},recovery:{imports:[],entries:[]}});
        const storage=new Map([[version===1?V1:V2,JSON.stringify(raw)]]);
        const a=loadApp({storage});
        assert.deepEqual(a.json('plannerState.starred'), ['free-full']);
        assert.equal(a.run('plannerState.recovery.entries.length'),3);
        assert.deepEqual(a.json('plannerState.recovery.entries.map(e=>e.value)'), ['',42,null]);
    }
});
console.log(`All ${passed} Y01-U planner migration tests passed.`);
