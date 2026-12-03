'use strict';
const assert = require('node:assert/strict');
const { releaseApp } = require('./fixtures/UI-RELEASE/harness');
const tests = [];
function test(name, fn) { tests.push([name, fn]); }
function ready() { const a = releaseApp(); a.installCore(); a.installCluster(); return a; }
function startMap(a) { a.run('filteredCamps = allCamps.slice(); currentView="map"; render()'); }
function fail(script) { script.onerror(new Error('Synthetic dependency failure')); }

test('F1 map counts and no-match feedback update immediately with filters', () => {
    const a = ready(); startMap(a);
    assert.equal(a.element('results-count').textContent, '7 camps found');
    a.element('has-late-pickup').checked = true;
    a.element('confirmed-current-only').checked = true; a.run('applyFilters()');
    assert.equal(a.element('results-count').textContent, '1 camp found');
    a.element('search-input').value = 'does not exist'; a.run('applyFilters()');
    assert.equal(a.element('results-count').textContent, '0 camps found');
    assert.equal(a.element('map-empty').hidden, false); assert.equal(a.element('map').hidden, true);
    assert.equal(a.element('no-results').hidden, true);
    a.run('clearFilters()'); assert.equal(a.element('map-empty').hidden, true);
});
test('F1 planner count is directory-specific and filters never mutate plans', () => {
    const a = ready(); a.run("plannerState.starred=['free-full']; toggleAssignment('2027-07-05','free-full'); currentView='planner'");
    const before = a.run('plannerExport()');
    a.element('search-input').value = 'does not exist'; a.run('applyFilters()');
    assert.match(a.element('results-count').textContent, /0 camps found in directory \(plan unchanged by filters\)/);
    assert.equal(a.run('plannerExport()'), before); assert.equal(a.run('planTotals().cost'), 100);
});
test('F2 core failure resets promise, removes failed script and Retry reloads once', async () => {
    const a = releaseApp(); startMap(a);
    assert.equal(a.scripts.length, 1); fail(a.scripts[0]); await a.flush();
    assert.equal(a.scripts[0].removed, true); assert.equal(a.run('leafletLoading'), null);
    assert.equal(a.element('retry-map').hidden, false);
    a.run('setupEventListeners()'); a.clickClosest('#retry-map');
    assert.equal(a.scripts.length, 2);
    a.installCore(); a.scripts[1].onload(); await a.flush();
    assert.equal(a.scripts.length, 3); a.installCluster(); a.scripts[2].onload(); await a.flush();
    assert.equal(a.stats.maps, 1); assert.equal(a.element('map-status').hidden, true);
    assert.equal(a.element('map').hidden, false); assert.equal(a.styles.length, 3);
});
test('F2 cluster-only failure retries plugin without reloading existing Leaflet core', async () => {
    const a = releaseApp(); a.installCore(); startMap(a);
    assert.match(a.scripts[0].src, /markercluster/); fail(a.scripts[0]); await a.flush();
    assert.equal(a.stats.maps, 0); a.run('renderMap()');
    assert.equal(a.scripts.length, 2); assert.match(a.scripts[1].src, /markercluster/);
    a.installCluster(); a.scripts[1].onload(); await a.flush();
    assert.equal(a.stats.maps, 1); assert.equal(a.element('retry-map').hidden, true);
});
test('F2 repeated failures stay retryable and share concurrent load attempts', async () => {
    const a = releaseApp(); startMap(a);
    a.run('renderMap(); renderMap()'); assert.equal(a.scripts.length, 1);
    fail(a.scripts[0]); await a.flush();
    a.run('renderMap(); renderMap()'); assert.equal(a.scripts.length, 2);
    fail(a.scripts[1]); await a.flush();
    assert.equal(a.element('retry-map').hidden, false); assert.equal(a.run('mapRenderPending'), null);
    a.run('renderMap()'); assert.equal(a.scripts.length, 3);
});
test('F2 partial map construction is disposed before a successful retry', () => {
    const a = ready(); a.stats.failCluster = true; startMap(a);
    assert.equal(a.stats.removes, 1); assert.equal(a.run('mapInstance'), null);
    assert.equal(a.run('markerLayer'), null); assert.equal(a.element('retry-map').hidden, false);
    a.stats.failCluster = false; a.run('renderMap()');
    assert.equal(a.stats.maps, 2); assert.equal(a.element('map-status').hidden, true);
});
test('F2 pending success uses latest filters and waits for visible map view', async () => {
    const a = releaseApp(); startMap(a);
    a.run("currentView='grid'; filteredCamps=[allCamps[0]]; allCamps[0].location.lat=42; allCamps[0].location.lng=-72");
    a.installCore(); a.scripts[0].onload(); await a.flush();
    a.installCluster(); a.scripts[1].onload(); await a.flush(); assert.equal(a.stats.maps, 0);
    a.run("currentView='map'; render()"); assert.equal(a.stats.maps, 1);
    assert.equal(a.stats.points.length, 1); assert.equal(a.element('results-count').textContent, '1 camp found');
});
test('F2 zero matches while loading remain empty after dependencies finish', async () => {
    const a = releaseApp(); startMap(a); a.run('filteredCamps=[]; render()');
    a.installCore(); a.scripts[0].onload(); await a.flush();
    a.installCluster(); a.scripts[1].onload(); await a.flush();
    assert.equal(a.stats.maps, 0); assert.equal(a.element('map-empty').hidden, false);
    assert.equal(a.element('map-status').hidden, true);
});
test('F3 row contains a semantic details button with escaped camp ID', () => {
    const a = ready(); a.context.camp = { id:'a"b',name:'Keyboard Camp',dates:{} };
    const html = a.run('createCampRow(camp)');
    assert.match(html, /<button class="camp-title-btn" data-camp-id="a&quot;b">Keyboard Camp<\/button>/);
    assert.doesNotMatch(html, /<tr[^>]*tabindex=/);
});
test('F3 details dispatch opens camp once and star dispatch stays separate', () => {
    const a = ready(); a.run('setupEventListeners(); globalThis.opened=[]; globalThis.saved=[]; openModal=c=>opened.push(c.id); toggleStar=id=>saved.push(id)');
    a.clickClosest('.camp-title-btn, .map-details-btn, tr[data-camp-id]', { dataset:{campId:'free-full'} });
    assert.deepEqual(a.json('opened'), ['free-full']);
    a.clickClosest('.star-btn', { dataset:{starId:'free-full'} });
    assert.deepEqual(a.json('opened'), ['free-full']); assert.deepEqual(a.json('saved'), ['free-full']);
});
test('U03a review F1 expanded table attribution body never opens the row modal', () => {
    const a = ready(); a.run('setupEventListeners(); globalThis.opened=[]; openModal=c=>opened.push(c.id)');
    function rowClick(inDetails) {
        const event = { target: { closest: selector => {
            if (selector === 'details' && inDetails) return { open: true };
            if (selector === '.camp-title-btn, .map-details-btn, tr[data-camp-id]') return { dataset: { campId: 'free-full' } };
            return null;
        } } };
        for (const handler of a.listeners.get('click') || []) handler(event);
    }
    rowClick(true); assert.deepEqual(a.json('opened'), []);
    rowClick(false); assert.deepEqual(a.json('opened'), ['free-full']);
});
test('F4 known zero age maximum excludes ages starting at three', () => {
    const a = ready(); a.run("getCamp('free-full').ages={min:0,max:0}; allCamps=[getCamp('free-full')]");
    a.element('age-min').value='3'; a.run('applyFilters()'); assert.deepEqual(a.json('filteredCamps'), []);
    a.element('age-min').value='0'; a.run('applyFilters()'); assert.equal(a.run('filteredCamps.length'), 1);
});
test('F4 unknown/nonfinite/nonnumeric bounds remain conservative; known ranges still exclude', () => {
    const a = ready(); a.run("allCamps=[getCamp('free-full')]"); a.element('age-min').value='3'; a.element('age-max').value='6';
    for (const ages of [{},{min:null,max:null},{min:NaN,max:Infinity},{min:'9',max:'0'}]) {
        a.context.ages=ages; a.run('allCamps[0].ages=ages; applyFilters()'); assert.equal(a.run('filteredCamps.length'), 1);
    }
    for (const ages of [{min:7,max:10},{min:0,max:2}]) {
        a.context.ages=ages; a.run('allCamps[0].ages=ages; applyFilters()'); assert.equal(a.run('filteredCamps.length'), 0);
    }
});
(async () => {
    let passed=0;
    for (const [name,fn] of tests) { await fn(); console.log('PASS: '+name); passed++; }
    console.log(`All ${passed} U02 UI release tests passed.`);
})().catch(error => { console.error(error); process.exitCode=1; });
