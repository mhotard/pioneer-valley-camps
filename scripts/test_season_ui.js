'use strict';
const assert = require('node:assert/strict');
const { loadApp, fixture } = require('./fixtures/Y01-UI/harness');
let passed = 0;
function test(name, fn) { fn(); console.log('PASS: ' + name); passed++; }
const app = loadApp();
const run = app.run;
const camp = id => `getCamp(${JSON.stringify(id)})`;

test('explicit 2027 season with no current weeks ignores clock and 2026 edit date', () => {
    const empty = loadApp({ dataset: fixture('empty-2027') });
    assert.equal(empty.run('seasonYear'), 2027);
    assert.deepEqual(empty.json('allSummerWeeks()'), []);
    assert.match(empty.element('season-heading').textContent, /2027/);
});
test('legacy reading is explicitly 2026 and rejects incompatible dates', () => {
    const data = fixture('legacy-2026'); data.lastUpdated = '2030-01-01';
    assert.equal(loadApp({ dataset: data }).run('seasonYear'), 2026);
    data.camps[0].dates.weeks = ['2027-07-05'];
    assert.throws(() => loadApp({ dataset: data }), /match.*season/);
});
test('all accepted paths resolve current, current absent, historical, historical absent, unknown independently', () => {
    const values = { 'dates.weeks': ['2027-07-05'], 'dates.hours': '9am-4pm', 'dates.extendedCare': '8am-5pm', 'dates.sessionLength': '1 week', 'dates.weeksPerSession': 1,
        'cost.perWeek': 0, 'cost.perWeekMin': 100, 'cost.perWeekMax': 200, 'cost.sessionPrice': {min:694,max:794,basis:'4-day session'}, 'cost.notes': 'Resident price', 'cost.financialAid': false, 'registration.opens': 'Rolling admission', 'registration.deadline': '2027-06-01',
        'ages.min': 0, 'ages.max': 12, description: 'Program description', notes: 'Notes', waitlist: false };
    for (const [path, value] of Object.entries(values)) {
        function record(v) { const result = {}; let target = result; const keys = path.split('.'); for (const key of keys.slice(0, -1)) target = target[key] = {}; target[keys.at(-1)] = v; return result; }
        const current = record(value), history = record(value);
        const cases = [ [current, 'current', false], [{ confirmedAbsent: [path], lastSeason: { year: 2026, ...history } }, 'current', true],
            [{ lastSeason: { year: 2026, ...history } }, 'historical', false], [{ lastSeason: { year: 2026, confirmedAbsent: [path] } }, 'historical', true], [{}, 'unknown', false] ];
        for (const [input, state, absent] of cases) {
            app.context.testCamp = input;
            const result = app.json(`resolveField(testCamp, ${JSON.stringify(path)})`);
            assert.equal(result.state, state, path); assert.equal(result.absent, absent, path);
        }
    }
});
test('accepted partial fixtures retain mixed provenance and current known zero', () => {
    assert.equal(run(`resolveField(${camp('free-full')}, 'cost.perWeek').value`), 100);
    assert.equal(run(`resolveField(${camp('free-full')}, 'dates.extendedCare').absent`), true);
    assert.equal(run(`resolveField(${camp('hours-only')}, 'cost.perWeek').value`), 0);
    assert.equal(run(`resolveField(${camp('registration-only')}, 'registration.opens').year`), 2026);
    assert.equal(run(`resolveField(${camp('age-aid-prose')}, 'cost.financialAid').value`), false);
});
test('known current prices never fall back for a cheaper match and unknowns fail caps', () => {
    assert.equal(run(`matchesCost(${camp('free-full')}, 50)`), false);
    assert.equal(run(`matchesCost(${camp('hours-only')}, 0, true)`), true);
    assert.equal(run(`matchesCost({}, 500)`), false);
    const empty = loadApp({ dataset: fixture('empty-2027') });
    assert.equal(empty.run("matchesCost(getCamp('free-full'), 0)"), true);
    assert.equal(empty.run("matchesCost(getCamp('free-full'), 0, true)"), false);
});
test('late-care search uses independent fields and strict mode suppresses historical matches', () => {
    assert.equal(run(`careMatches(${camp('care-only')}, 'late').length`), 1);
    assert.equal(run(`careMatches(${camp('care-only')}, 'late', true).length`), 0);
    assert.equal(run(`careMatches(${camp('free-full')}, 'late', true).length`), 1); // current ordinary hours
    assert.equal(run(`careMatches(${camp('free-full')}, 'early').length`), 0); // current no-care
    app.context.testCamp = { dates: { hours: '9am-3pm' }, lastSeason: { year: 2026, dates: { hours: '8am-5pm' } } };
    assert.equal(run("careMatches(testCamp, 'late').length"), 0);
    app.context.testCamp = { dates: { extendedCare: 'After camp care available' } };
    assert.equal(run("careMatches(testCamp, 'late').length"), 0);
});
test('actual filter application supports default late care, strict late care and confirmed weeks', () => {
    app.element('has-late-pickup').checked = true; run('applyFilters()');
    assert.deepEqual(app.json('filteredCamps.map(c => c.id)'), ['care-only', 'free-full']);
    app.element('confirmed-current-only').checked = true; run('applyFilters()');
    assert.deepEqual(app.json('filteredCamps.map(c => c.id)'), ['free-full']);
    app.element('has-late-pickup').checked = false; app.element('week-select').value = '2026-07-06'; run('applyFilters()');
    assert.deepEqual(app.json('filteredCamps'), []);
    app.element('week-select').value = '2027-07-05'; run('applyFilters()');
    assert.deepEqual(app.json('filteredCamps.map(c => c.id)'), ['free-full']);
    run('clearFilters()'); assert.equal(app.json('filteredCamps').length, 7);
});
test('strict filter survives bookmark round trip and original shared plan is retained', () => {
    const a = loadApp({ url: 'http://localhost/?current=1&late=1&plan=broken' });
    a.run('applyFiltersFromURL(); applyFilters()');
    assert.equal(a.element('confirmed-current-only').checked, true);
    assert.match(a.context.lastURL, /current=1/); assert.match(a.context.lastURL, /plan=broken/);
});
test('current weeks never borrow the historical session span', () => {
    assert.deepEqual(app.json("Array.from(campCoveredWeeks(getCamp('free-full')))"), ['2027-07-05']);
    assert.deepEqual(app.json('allSummerWeeks()'), ['2027-07-05']);
    assert.equal(run("validISODate('2027-02-30')"), false);
    assert.equal(run("validISODate('2028-02-29')"), true);
});
test('bottom attribution and full qualifications on cards/details; compact views and current-only planner', () => {
    const data = fixture('empty-2027'); const c = data.camps[0]; c.lastSeason.cost.notes = '$210 half-day member session; $310 full-day nonmember session';
    const a = loadApp({ dataset: data });
    for (const expression of ["createCampCard(getCamp('free-full'))", "createCampRow(getCamp('free-full'))", "createModalContent(getCamp('free-full'))", "mapPopupHtml(getCamp('free-full'), true)"]) {
        const html = a.run(expression); assert.match(html, /Info from 2026/); assert.doesNotMatch(html, /season-year|price pending/);
        if (expression.includes('Card') || expression.includes('Modal')) assert.match(html, /\$210 half-day member session; \$310 full-day nonmember session/);
        else { assert.doesNotMatch(html, /\$210 half-day/); assert.match(html, /See details for price\/age restrictions/); }
    }
    const planner = a.run("plannerGridHtml([getCamp('free-full')], [])");
    assert.doesNotMatch(planner, /half-day|>Free<|Info from 2026/); assert.match(planner, /Price not available/);
    assert.match(run("createModalContent(getCamp('free-full'))"), /\$100\/week/);
});
test('boolean negatives and uncertain waitlist objects never assert positive availability', () => {
    for (const [value, expected] of [[false, /No waitlist reported/], [true, /Waitlist reported/], ['2026 full', /2026 full/], [{ status: 'unknown', notes: 'Contact provider' }, /Status: unknown; Contact provider/], [{ status: null, notes: '' }, /Availability uncertain/]]) {
        app.context.testCamp = { waitlist: value, cost: { financialAid: false }, lastSeason: { year: 2026, waitlist: true, cost: { financialAid: true } } };
        const html = run('createModalContent(testCamp)'); assert.match(html, expected); assert.doesNotMatch(html, /\[object Object\]/);
        assert.match(html, /No financial aid/); assert.doesNotMatch(html, /Financial aid available/);
    }
});
test('current totals count current free prices and leave historical prices TBD', () => {
    const a = loadApp();
    a.run("allCamps.push({id:'pending', name:'Pending', dates:{weeks:['2027-07-05']}, lastSeason:{year:2026,cost:{perWeek:300}}}); campById=new Map(allCamps.map(c=>[c.id,c])); plannerState.assignments['2027-07-05']=['free-full','pending','unknown-id'];");
    assert.deepEqual(a.json('planTotals()'), { cost: 100, maxCost: 100, tbd: 1, text: '$100 + 1 variable/TBD camp-week' });
    a.run("getCamp('free-full').cost.perWeek=0"); assert.equal(a.run('planTotals().cost'), 0);
    a.run("toggleAssignment('2026-07-06','free-full')"); assert.equal(a.run("plannerState.assignments['2026-07-06']"), undefined);
});
test('pending camps stay discoverable and historical prose keeps its own year', () => {
    const a = loadApp({ dataset: fixture('empty-2027') });
    a.run("plannerState.starred=['free-full']; renderPlanner()");
    assert.match(a.element('planner-body').innerHTML, /Dates unknown/);
    assert.match(a.element('planner-body').innerHTML, /2027/);
    assert.match(a.run("createCampCard(getCamp('free-full'))"), /2026 program for ages 0-12[\s\S]*Info from 2026/);
});
test('mixed care provenance labels each year and stays within the hours section', () => {
    const a = loadApp();
    a.run("getCamp('free-full').dates.hours='8am-4pm'; delete getCamp('free-full').confirmedAbsent");
    const badges = a.run("careBadges(getCamp('free-full'))");
    assert.match(badges, /Early drop-off/); assert.doesNotMatch(badges, /2026|2027|historical/);
    const modal = a.run("seasonalModalContent(getCamp('free-full'))");
    assert.match(modal, /<strong>Early drop-off:<\/strong> Available/); assert.match(modal, /Info from 2026, 2027/);
    assert.doesNotMatch(modal, /<\/div><ul>|<ul><\/ul>/);
});
test('cards and map popups label regular hours, extended care and age bounds', () => {
    for (const expr of ["seasonalCampCard(getCamp('free-full'))", "seasonalMapPopup(getCamp('free-full'), true)"]) {
        assert.match(run(expr), /<strong>Regular hours:<\/strong>/);
        assert.match(run(expr), /<strong>Extended care:<\/strong>/);
    }
    assert.match(run("seasonalCampCard(getCamp('free-full'))"), /Ages 0–12/);
});
test('cost and age sorting use displayed fallback only outside strict mode', () => {
    const a = loadApp();
    a.run("getCamp('care-only').lastSeason.cost={perWeek:50}; getCamp('care-only').lastSeason.ages={min:7}");
    assert.equal(a.run("getSortValue(getCamp('care-only'),'cost')"), 50);
    assert.equal(a.run("getSortValue(getCamp('care-only'),'ages')"), 7);
    a.element('confirmed-current-only').checked = true;
    assert.equal(a.run("getSortValue(getCamp('care-only'),'cost')"), null);
    assert.equal(a.run("getSortValue(getCamp('care-only'),'ages')"), null);
    assert.equal(a.run("getSortValue(getCamp('hours-only'),'cost')"), 0);
    assert.equal(a.run("getSortValue(getCamp('free-full'),'cost')"), 100);
});
test('star and planner attributes escape synthetic IDs and empty aliases are rejected', () => {
    const data = fixture('partial-2027'); data.aliases = {'': 'free-full', 'bad-target': ''};
    const a = loadApp({dataset:data});
    assert.equal(a.run("resolveCampId('bad-target')"), 'bad-target');
    a.context.unsafe = {...data.camps[0], id: 'a" onclick="alert(1)'};
    for (const expr of ['createStarButton(unsafe)', "plannerGridHtml([unsafe], ['2027-07-05'])", 'plannerNoDatesHtml([unsafe])']) {
        const html = a.run(expr);
        assert.match(html, /a&quot; onclick=&quot;alert\(1\)/);
        assert.doesNotMatch(html, /onclick="alert/);
    }
});
// Y01-F: load the real shared implementation, with a separate synthetic dataset.
function sessionFixture() { return require('./fixtures/Y01-UI/y01-f-search-session.json'); }
function sessionApp() { return loadApp({ dataset: JSON.parse(JSON.stringify(sessionFixture())) }); }
test('Y01-F lone current two/three-week sessions are independent of other session starts', () => {
    for (const span of [2, 3]) {
        const a = sessionApp();
        a.context.span = span;
        a.run("getCamp('three-week').dates.weeksPerSession=span; configureSeason(inputDataset)");
        const expected = ['2027-07-05', '2027-07-12', '2027-07-19'].slice(0, span);
        assert.deepEqual(a.json("Array.from(campCoveredWeeks(getCamp('three-week')))"), expected);
        // Another record's start cannot shorten or lengthen this session.
        for (const start of ['2027-07-12','2027-08-02']) {
            a.context.start=start;
            a.run("getCamp('current-description').dates.weeks=[start]; configureSeason(inputDataset)");
            assert.deepEqual(a.json("Array.from(campCoveredWeeks(getCamp('three-week')))"), expected);
        }
    }
});
test('Y01-F overlapping expanded sessions deduplicate and exclude other-season/invalid starts', () => {
    const a=sessionApp();
    a.run("getCamp('three-week').dates.weeks=['2027-07-05','2027-07-12','2027-07-12','2026-07-06','bad-date','2027-02-30']");
    assert.deepEqual(a.json('allSummerWeeks()'), ['2027-07-05','2027-07-12','2027-07-19','2027-07-26']);
    assert.deepEqual(loadApp({dataset:fixture('empty-2027')}).json('allSummerWeeks()'), []);
});
test('Y01-F missing or invalid current spans never borrow historical spans', () => {
    const a=sessionApp();
    for(const span of [undefined,null,0,-1,1.5,'3',Infinity,NaN]) {
        a.context.span=span; a.run("getCamp('three-week').dates.weeksPerSession=span");
        assert.deepEqual(a.json("Array.from(campCoveredWeeks(getCamp('three-week')))"), ['2027-07-05']);
    }
});
test('Y01-F session coverage stays within the current year, including Sunday normalization', () => {
    const a=sessionApp();
    a.run("getCamp('three-week').dates.weeks=['2027-12-27']; getCamp('three-week').dates.weeksPerSession=3");
    assert.deepEqual(a.json('allSummerWeeks()'), ['2027-12-27']);
    a.run("getCamp('three-week').dates.weeks=['2027-01-01']");
    assert.deepEqual(a.json('allSummerWeeks()'), []); // normalized Monday is in 2026
    a.run("getCamp('three-week').dates.weeks=['2027-07-04']");
    assert.deepEqual(a.json('allSummerWeeks()'), ['2027-07-05','2027-07-12','2027-07-19']);
});
test('Y01-F week dropdown/filter, planner grid, eligibility and totals agree on later weeks', () => {
    const a=sessionApp(), options=[];
    a.element('week-select').appendChild=option=>options.push(option.value);
    a.run('populateFilters()');
    assert.deepEqual(options,['2027-07-05','2027-07-12','2027-07-19']);
    for(const week of options) {
        a.element('week-select').value=week; a.run('applyFilters()');
        assert.deepEqual(a.json('filteredCamps.map(c=>c.id)'),['three-week']);
        a.context.week=week;
        assert.equal(a.run("campRunsWeek('three-week',week)"),true);
        a.run("toggleAssignment(week,'three-week')");
    }
    a.run("plannerState.starred=['three-week'];renderPlanner()");
    for(const week of options) assert.match(a.element('planner-body').innerHTML,new RegExp('data-week="'+week+'"'));
    assert.deepEqual(a.json('planTotals()'),{cost:300,maxCost:300,tbd:0,text:'$300'});
    a.run("toggleAssignment('2027-07-26','three-week')");
    assert.equal(a.run("plannerState.assignments['2027-07-26']"),undefined);
});
test('Y01-F historical-only descriptions match default search and are excluded in strict mode', () => {
    const a=sessionApp(); a.element('search-input').value='POTTERY'; a.run('applyFilters()');
    assert.deepEqual(a.json('filteredCamps.map(c=>c.id)'),['three-week']);
    a.element('confirmed-current-only').checked=true; a.run('applyFilters()');
    assert.deepEqual(a.json('filteredCamps'),[]);
    assert.match(a.element('season-filter-note').textContent,/description search/);
});
test('Y01-F current descriptions and confirmed absence suppress historical search', () => {
    const a=sessionApp();
    for(const strict of [false,true]) {
        a.element('confirmed-current-only').checked=strict;
        for(const term of ['fossil','canoe']) {
            a.element('search-input').value=term; a.run('applyFilters()');
            assert.deepEqual(a.json('filteredCamps'),[]);
        }
        a.element('search-input').value='robotics';a.run('applyFilters()');
        assert.deepEqual(a.json('filteredCamps.map(c=>c.id)'),['current-description']);
    }
    a.run("getCamp('three-week').confirmedAbsent=['description']");
    a.element('confirmed-current-only').checked=false;
    a.element('search-input').value='pottery';a.run('applyFilters()');assert.deepEqual(a.json('filteredCamps'),[]);
});
test('Y01-F stable identity search survives strict mode and bookmarked historical search respects it', () => {
    for(const strict of [false,true]) {
        const a=sessionApp();a.element('confirmed-current-only').checked=strict;
        for(const term of ['Three Week Studio','Synthetic Arts Collective','Amherst']) {
            a.element('search-input').value=term;a.run('applyFilters()');
            assert.deepEqual(a.json('filteredCamps.map(c=>c.id)'),['three-week']);
        }
    }
    const a=loadApp({dataset:JSON.parse(JSON.stringify(sessionFixture())),url:'http://localhost/?q=pottery&current=1&plan=broken'});
    a.run('applyFiltersFromURL();applyFilters()');assert.deepEqual(a.json('filteredCamps'),[]);
    assert.match(a.context.lastURL,/current=1/);assert.match(a.context.lastURL,/plan=broken/);
    a.element('confirmed-current-only').checked=false;a.run('applyFilters()');
    assert.deepEqual(a.json('filteredCamps.map(c=>c.id)'),['three-week']);
});
// U03a contract regressions, using the real application in isolated VM contexts.
test('U03a canonical path parity and Y−2 expiry across resolver, search, filters and renderers', () => {
    const a=loadApp();
    assert.equal(a.run('Object.keys(FIELD_LABELS).length'),18);
    const cp=require('node:child_process');
    const paths=JSON.parse(cp.execFileSync('python3',['-c','import sys,json;sys.path.insert(0,"scripts");from check_data import ABSENCE_PATHS;print(json.dumps(sorted(ABSENCE_PATHS)))'],{encoding:'utf8'}));
    assert.deepEqual(a.json('Object.keys(FIELD_LABELS).sort()'),paths);
    a.run("allCamps=[{id:'expired',name:'Expired',lastSeason:{year:2025,ages:{min:0,max:2},description:'expiredkeyword',cost:{perWeek:0,financialAid:true},dates:{hours:'8am-5pm'}}}];campById=new Map(allCamps.map(c=>[c.id,c]));configureSeason({seasonYear:2027})");
    for(const path of paths) assert.equal(a.run(`resolveField(allCamps[0],${JSON.stringify(path)}).state`),'unknown');
    assert.doesNotMatch(a.run("seasonalCampCard(getCamp('expired'))"),/2025|expiredkeyword|Free/);
    assert.equal(a.run("matchesCost(getCamp('expired'),500)"),false);
    assert.equal(a.run("careMatches(getCamp('expired'),'late').length"),0);
    a.element('search-input').value='expiredkeyword';a.run('applyFilters()');assert.equal(a.run('filteredCamps.length'),0);
});
test('U03a pricing group precedence, ranges, non-weekly fees, zero and path absence', () => {
    const a=loadApp();
    const history={year:2026,cost:{perWeek:450,notes:'OLD QUALIFIER'}};
    for(const cost of [{notes:'Current variable fee'},{perWeek:0},{perWeekMin:325,perWeekMax:425},{sessionPrice:{min:694,max:794,basis:'4-day session'}}]) {
        a.context.c={id:'price',name:'Price',cost,lastSeason:history};
        for(const expr of ['seasonalCampCard(c)','seasonalCampRow(c)','seasonalMapPopup(c,false)','seasonalModalContent(c)']) {
            const html=a.run(expr); assert.doesNotMatch(html,/450|OLD QUALIFIER|Info from 2026/);assert.match(html,/Info from 2027/);
        }
    }
    a.context.c={cost:{perWeekMin:325,perWeekMax:425}};
    assert.equal(a.run('matchesCost(c,325)'),true);assert.equal(a.run('matchesCost(c,324)'),false);
    assert.equal(a.run('pricingText(resolvePricing(c))'),'$325–$425/week');
    a.context.c={cost:{sessionPrice:{min:694,max:794,basis:'4-day session'}}};
    assert.equal(a.run('matchesCost(c,1000)'),false);assert.match(a.run('pricingText(resolvePricing(c))'),/4-day session/);
    a.context.c={confirmedAbsent:['cost.perWeekMin'],lastSeason:{year:2026,cost:{perWeekMin:325,perWeekMax:425}}};
    assert.equal(a.run('matchesCost(c,500)'),false);assert.equal(a.run('weeklyMinimum(resolvePricing(c))'),null);
    a.context.c={confirmedAbsent:['cost.perWeek'],lastSeason:history};assert.equal(a.run('matchesCost(c,500)'),false);
});
test('U03a split ages, zero, registration and actual displayed-field footers', () => {
    const a=loadApp();a.context.c={id:'split',name:'Split',ages:{min:0},registration:{opens:'Winter 2027'},lastSeason:{year:2026,ages:{min:3,max:13},description:'Overview',cost:{perWeek:400},waitlist:true}};
    const card=a.run('seasonalCampCard(c)');assert.match(card,/Ages 0–13/);assert.match(card,/Registration opens:<\/strong> Winter 2027/);
    assert.match(card,/2027: registration opens, minimum age/);assert.match(card,/2026:.*maximum age/);assert.doesNotMatch(card,/waitlist status/);
    const map=a.run('seasonalMapPopup(c,false)');assert.doesNotMatch(map,/overview|registration opens|waitlist status/);
    a.element('confirmed-current-only').checked=true;
    assert.match(a.run('seasonalCampCard(c)'),/Ages 0–\?/);assert.doesNotMatch(a.run('seasonalCampCard(c)'),/Info from 2026|400|Overview/);
});
test('U03a age/aid filters align with historical display, false, absence and strict mode', () => {
    const a=loadApp();a.run("allCamps=[{id:'old',name:'Old',lastSeason:{year:2026,ages:{min:0,max:2},cost:{financialAid:true}}},{id:'negative',name:'Negative',cost:{financialAid:false},lastSeason:{year:2026,cost:{financialAid:true}}},{id:'absent',name:'Absent',confirmedAbsent:['cost.financialAid'],lastSeason:{year:2026,cost:{financialAid:true}}},{id:'unknown',name:'Unknown'}];campById=new Map(allCamps.map(c=>[c.id,c]))");
    a.element('age-min').value='3';a.run('applyFilters()');assert.deepEqual(a.json('filteredCamps.map(c=>c.id)'),['absent','negative','unknown']);
    a.element('age-min').value='';a.element('has-financial-aid').checked=true;a.run('applyFilters()');assert.deepEqual(a.json('filteredCamps.map(c=>c.id)'),['old']);
    a.element('confirmed-current-only').checked=true;a.run('applyFilters()');assert.equal(a.run('filteredCamps.length'),0);
    a.element('has-financial-aid').checked=false;a.element('age-min').value='3';a.run('applyFilters()');assert.equal(a.run('filteredCamps.length'),4);
});
test('U03a weekly ranges sort by minimum and unknown/session fees stay last both directions', () => {
    const a=loadApp();a.run("allCamps=[{id:'s',name:'Session',cost:{sessionPrice:{min:1,max:1,basis:'2 days'}}},{id:'r',name:'Range',cost:{perWeekMin:325,perWeekMax:425}},{id:'f',name:'Free',cost:{perWeek:0}},{id:'u',name:'Unknown'}]");
    assert.deepEqual(a.json("allCamps.slice().sort((a,b)=>compareCamps(a,b,'cost','asc')).map(c=>c.id)"),['f','r','s','u']);
    assert.deepEqual(a.json("allCamps.slice().sort((a,b)=>compareCamps(a,b,'cost','desc')).map(c=>c.id)"),['r','f','s','u']);
});
test('U03a planner sums only current weekly exact/range facts and marks non-weekly costs TBD', () => {
    const a=loadApp();a.run("allCamps=[{id:'r',name:'Range',dates:{weeks:['2027-07-05']},cost:{perWeekMin:325,perWeekMax:425,notes:'LONG QUALIFICATION'}},{id:'s',name:'Session',dates:{weeks:['2027-07-05']},cost:{sessionPrice:{min:694,max:794,basis:'4-day session'}}},{id:'h',name:'History',dates:{weeks:['2027-07-05']},lastSeason:{year:2026,cost:{perWeek:100}}},{id:'f',name:'Free',dates:{weeks:['2027-07-05']},cost:{perWeek:0}}];campById=new Map(allCamps.map(c=>[c.id,c]));plannerState.assignments={'2027-07-05':['r','s','h','f']}");
    assert.deepEqual(a.json('planTotals()'),{cost:325,maxCost:425,tbd:2,text:'$325–$425 (option-dependent) + 2 variable/TBD camp-weeks'});
    const html=a.run("plannerGridHtml(allCamps,['2027-07-05'])");assert.doesNotMatch(html,/LONG QUALIFICATION|100\/week/);assert.match(html,/4-day session/);assert.match(html,/See details/);
});
test('U03a review F2 planner cue has no dangling separator and modal ages are a paragraph', () => {
    const a=loadApp();a.context.c={id:'session',name:'Session',location:{town:'Amherst'},ages:{min:0,max:12},cost:{sessionPrice:{min:694,max:794,basis:'4-day session'},notes:'Extended day or overnight options'}};
    const planner=a.run('plannerGridHtml([c],[])');
    assert.match(planner, /<span class="planner-camp-meta">Amherst &middot; \$694–\$794 \/ 4-day session<\/span><button class="camp-title-btn details-cue"/);
    assert.doesNotMatch(planner,/&middot; <\/span>/);
    assert.match(a.run('seasonalModalContent(c)'),/<h3>Age range & eligibility<\/h3><p>Ages 0–12<\/p>/);
});
test('U03a review F4 fully blocked historical pricing has unknown provenance', () => {
    const a=loadApp();a.context.c={confirmedAbsent:['cost.perWeek','cost.notes'],lastSeason:{year:2026,cost:{perWeek:450,notes:'Old rate'}}};
    assert.equal(a.run('resolvePricing(c).state'),'unknown');
    assert.equal(a.run('resolvePricing(c).year'),undefined);
    assert.deepEqual(a.json('resolvePricing(c).fields'),[]);
    assert.equal(a.run('pricingText(resolvePricing(c))'),'Price not available');
    assert.doesNotMatch(a.run('seasonalCampCard(c)'),/Info from 2026/);
});
test('weekly overview without exact starts is displayed without an invented schedule or unknown age placeholder', () => {
    const a = loadApp();
    a.context.c = { id: 'summer-example', name: 'Example', category: [], location: {}, ages: { min: 3 },
        notes: 'Each program has different age limits.', dates: { sessionLength: 'Weekly programs, June 21–July 30' } };
    for (const strict of [true, false]) {
        a.run('currentOnlyCheckbox.checked=' + strict);
        for (const fn of ['seasonalModalContent', 'seasonalCampRow']) {
            const html = a.run(fn + '(c)');
            assert.match(html, /June 21–July 30/);
            assert.match(html, /Minimum age 3/);
            assert.doesNotMatch(html, /Dates not available|3–[?]/);
        }
        assert.equal(a.run('campCoveredWeeks(c).size'), 0);
    }
});
// U04: synthetic facts exercise the reviewed season-specific display rules.
test('weekend Elite starts stay visible without counting as weekly care', () => {
    const id = 'nike-basketball-amherst-college';
    const dates = { weeks: ['2027-06-19', '2027-06-20', '2027-06-28', '2027-07-11', '2027-07-18'] };
    const a = loadApp({dataset: {seasonYear: 2027, camps: [{id, name:'Basketball', dates}]}});
    a.context.id = id;
    const options = [];
    a.element('week-select').appendChild = option => options.push(option.value);
    a.run('populateFilters()');
    assert.deepEqual(options, ['2027-06-28', '2027-07-12', '2027-07-19']);
    const modal = a.run('seasonalModalContent(getCamp(id))');
    assert.match(modal, /June 19, 2027; June 20, 2027/);
    assert.match(modal, /Weekend only/);
    for (const week of ['2027-06-14','2027-06-21']) {
        a.context.week = week;
        a.element('week-select').value = week;
        a.run('applyFilters()');
        assert.deepEqual(a.json('filteredCamps'), []);
        assert.equal(a.run('toggleAssignment(week,id)'), false);
        a.run('plannerState.assignments[week]=[id]');
    }
    a.run('plannerState.starred=[id];renderPlanner()');
    const grid = a.element('planner-body').innerHTML;
    assert.doesNotMatch(grid, /data-week="2027-06-(14|21)"/);
    assert.match(grid, /Entries retained for recovery/);
    assert.match(grid, /0 of 3 weeks covered/);
    assert.equal(a.run('planTotals().tbd'),0);
    assert.match(a.run('buildPlanTable()'), /Dates unconfirmed; retained/);
    assert.deepEqual(a.json("Array.from(campCoveredWeeks({id:'other', dates:{weeks:['2027-06-20']}}))"), ['2027-06-21']);
});
test('new session descriptions replace older calendars without creating grid assignments', () => {
    const a = loadApp();
    a.context.c = {id:'mixed',name:'Mixed',dates:{sessionLength:'One or two weeks, June 28–August 20'},
        lastSeason:{year:2026,dates:{weeks:['2026-06-29'], weeksPerSession:2},cost:{perWeek:300}}};
    for (const strict of [true,false]) {
        a.run('currentOnlyCheckbox.checked='+strict);
        for (const fn of ['seasonalCampRow','seasonalModalContent']) {
            const html = a.run(fn+'(c)');
            assert.match(html,/June 28–August 20/);
            assert.doesNotMatch(html,/June 29|Jun 29|Weeks per session|Dates not available/);
        }
        assert.equal(a.run('campCoveredWeeks(c).size'),0);
        assert.match(a.run('plannerNoDatesHtml([c])'),/June 28–August 20/);
    }
    assert.equal(a.run('resolvePricing(c).cost.perWeek'), 300);
    a.context.c = {id:'forest-park-zoo-camp',notes:'Dates forthcoming',lastSeason:{year:2026,dates:{weeks:['2026-06-29']}}};
    assert.equal(a.run("resolveField(c,'dates.weeks').state"),'unknown');
});
test('conflicting program history is excluded across both modes, including search and price filters', () => {
    const ids = ['nike-basketball-amherst-college','hartsbrook-farm-camp','hartsbrook-fiddle-camp',
        'hartsbrook-creativity-camp','hartsbrook-cooking-camp'];
    const lastSeason = {year:2026,description:'staledetail',registration:{opens:'staledate'},
        cost:{perWeek:200},dates:{weeks:['2026-06-29'],hours:'8am-5pm'},ages:{min:7}};
    const a=loadApp({dataset:{seasonYear:2027,camps:ids.map(id=>({id,name:id,notes:'Updated',lastSeason}))}});
    for(const strict of [false,true]){
        a.run('currentOnlyCheckbox.checked='+strict);
        for (const id of ids) {
            a.context.id=id;
            for(const fn of ['seasonalCampCard','seasonalCampRow','seasonalModalContent','seasonalMapPopup']){
                assert.doesNotMatch(a.run(fn+'(getCamp(id))'), /staledetail|staledate|200|2026|8am-5pm/);
            }
            assert.equal(a.run('matchesCost(getCamp(id),250)'),false);
            assert.equal(a.run("careMatches(getCamp(id),'late').length"),0);
        }
        a.element('search-input').value='staledetail';
        a.run('applyFilters()');
        assert.deepEqual(a.json('filteredCamps'),[]);
    }
    a.run("getCamp(id).description='Current'");
    assert.equal(a.run("resolveField(getCamp(id),'description').value"),'Current');
    a.run('seasonYear=2028;getCamp(id).lastSeason.year=2027');
    assert.equal(a.run('resolvePricing(getCamp(id)).cost.perWeek'),200);
});
console.log(`All ${passed} Y01 seasonal UI tests passed.`);
