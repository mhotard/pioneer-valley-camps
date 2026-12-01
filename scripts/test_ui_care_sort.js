'use strict';

/**
 * Offline Node regressions for U01 (care detection and unknown-value sorting).
 * Loads the actual js/app.js directly in an isolated VM context without external
 * dependencies or a copied implementation.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const REPO_ROOT = path.resolve(__dirname, '..');
const APP_PATH = path.join(REPO_ROOT, 'js', 'app.js');
// U01 regressions exercise accepted legacy facts, independent of the active season.
const CAMPS_PATH = path.join(REPO_ROOT, 'data', '2026', 'camps.json');

function loadApp() {
    const appSource = fs.readFileSync(APP_PATH, 'utf8');
    const noop = () => {};
    const stubElement = () => ({
        addEventListener: noop,
        querySelectorAll: () => [],
        classList: { toggle: noop, add: noop, remove: noop },
        setAttribute: noop,
        style: {},
        dataset: {}
    });

    const sandbox = {
        document: {
            getElementById: stubElement,
            querySelector: stubElement,
            querySelectorAll: () => [],
            addEventListener: noop,
            createElement: () => {
                let text = '';
                return {
                    set textContent(value) {
                        text = String(value)
                            .replace(/&/g, '&amp;')
                            .replace(/</g, '&lt;')
                            .replace(/>/g, '&gt;');
                    },
                    get innerHTML() {
                        return text;
                    }
                };
            },
            body: { dataset: {}, classList: { add: noop, remove: noop } }
        },
        window: {},
        location: { pathname: '/', search: '', hash: '', origin: 'http://localhost' },
        history: { replaceState: noop },
        localStorage: { getItem: () => null, setItem: noop },
        URLSearchParams,
        Map,
        Set,
        Date,
        Array,
        Object,
        Math,
        Number,
        String,
        Boolean,
        RegExp,
        JSON,
        Promise,
        parseInt,
        isNaN,
        console
    };

    const context = vm.createContext(sandbox);
    vm.runInContext(appSource, context, { filename: 'js/app.js' });

    const runSortCamps = vm.runInContext(
        '(camps, column, direction) => { ' +
        'filteredCamps = camps.slice(); ' +
        'currentSort = { column, direction }; ' +
        'sortCamps(); ' +
        'return filteredCamps; }',
        context
    );

    return {
        hasEarlyDropoff: context.hasEarlyDropoff,
        hasLatePickup: context.hasLatePickup,
        compareCamps: context.compareCamps,
        sortCamps: runSortCamps,
        createCampCard: context.createCampCard,
        createModalContent: context.createModalContent
    };
}

const app = loadApp();
const campsData = JSON.parse(fs.readFileSync(CAMPS_PATH, 'utf8'));
const campById = new Map(campsData.camps.map(c => [c.id, c]));

let passed = 0;
function test(name, fn) {
    try {
        fn();
        passed++;
        console.log(`PASS: ${name}`);
    } catch (err) {
        console.error(`FAIL: ${name}`);
        throw err;
    }
}

// ----- Care detection tests -----

test('four real early-care false negatives now qualify for early drop-off', () => {
    const expectedIds = [
        'greenfield-recreation-discovery-camp',
        'greenfield-recreation-sizzlers-camp',
        'bement-day-camp',
        'camp-macduffie'
    ];
    for (const id of expectedIds) {
        const camp = campById.get(id);
        assert.ok(camp, `missing camp ${id} in data/2026/camps.json`);
        assert.equal(app.hasEarlyDropoff(camp), true, `${id} should match early drop-off`);
        assert.equal(app.hasLatePickup(camp), true, `${id} should still match late pickup`);
    }
});

test('direct early times and ordinary camp start times qualify', () => {
    assert.equal(app.hasEarlyDropoff({ dates: { hours: '7:30am-5:30pm' } }), true);
    assert.equal(app.hasEarlyDropoff({ dates: { hours: '8:00am-4:00pm' } }), true);
    assert.equal(app.hasEarlyDropoff({ dates: { hours: '9am-4pm (before-care from 8am available)' } }), true);
    assert.equal(app.hasEarlyDropoff({ dates: { extendedCare: 'Early Bird from 7:45am' } }), true);
    assert.equal(app.hasEarlyDropoff({ dates: { extendedCare: 'Early Riser 6:00am-7:30am (additional fee)' } }), true);
    assert.equal(app.hasEarlyDropoff({ dates: { extendedCare: 'Early drop-off 7:30am, late pickup until 5:00pm' } }), true);
    assert.equal(app.hasEarlyDropoff({ dates: { hours: '9:00am-3:00pm', extendedCare: 'Drop-off at 8:29am' } }), true);
    assert.equal(app.hasEarlyDropoff({ dates: { extendedCare: 'Morning care 7:30 a.m.-8:45 a.m.' } }), true);
});

test('hyphen and en-dash AM-only and PM-only care ranges parse accurately', () => {
    assert.equal(app.hasEarlyDropoff({ dates: { extendedCare: 'Early care 7:30-9:00am' } }), true);
    assert.equal(app.hasEarlyDropoff({ dates: { extendedCare: 'Before care 8:00\u20139:00am' } }), true);
    assert.equal(app.hasEarlyDropoff({ dates: { extendedCare: 'Morning care 7:30 \u2013 8:45am' } }), true);
    assert.equal(app.hasLatePickup({ dates: { extendedCare: 'After care 3:30-4:30pm' } }), true);
    assert.equal(app.hasLatePickup({ dates: { extendedCare: 'After care 3:30\u20134:30pm' } }), true);
    assert.equal(app.hasLatePickup({ dates: { extendedCare: 'Late care 4:00\u20135:30pm' } }), true);
});

test('8:30am boundary is strictly before 8:30am', () => {
    assert.equal(app.hasEarlyDropoff({ dates: { hours: '8:29am-3:00pm' } }), true);
    assert.equal(app.hasEarlyDropoff({ dates: { hours: '8:30am-3:00pm' } }), false);
    assert.equal(app.hasEarlyDropoff({ dates: { hours: '8:30am-4:30pm' } }), false);
    assert.equal(app.hasEarlyDropoff({ dates: { extendedCare: 'Pre-care 8:30-9am, after-care 3:00-6:00pm' } }), false);
    assert.equal(app.hasEarlyDropoff({ dates: { extendedCare: 'Pre-care 8:30\u20139:00am' } }), false);
    assert.equal(app.hasEarlyDropoff({ dates: { hours: '9:00am-4:00pm (drop-off 8:30am)' } }), false);
    assert.equal(app.hasEarlyDropoff(campById.get('brains-motion-umass-stem')), false);
    assert.equal(app.hasEarlyDropoff(campById.get('umass-womens-basketball-camp')), false);
});

test('unknown, missing, and text-only care strings do not establish thresholds', () => {
    const cases = [
        null,
        undefined,
        {},
        { dates: null },
        { dates: { hours: null, extendedCare: null } },
        { dates: { hours: 'Full day', extendedCare: null } },
        { dates: { hours: 'Camp day ends 2:00pm', extendedCare: 'Extended care available' } },
        { dates: { hours: null, extendedCare: 'Morning and afternoon extended care available' } },
        { dates: { hours: null, extendedCare: 'Before and after care available' } },
        { dates: { hours: null, extendedCare: 'Overnight options available' } },
        { dates: { hours: '7:30-9:00', extendedCare: null } }
    ];
    for (const camp of cases) {
        assert.equal(app.hasEarlyDropoff(camp), false);
        assert.equal(app.hasLatePickup(camp), false);
    }
    // Text-only early/late care on a 9am-4pm camp: late comes from hours, early stays false
    assert.equal(app.hasEarlyDropoff(campById.get('mass-soccer-school-umass')), false);
    assert.equal(app.hasLatePickup(campById.get('mass-soccer-school-umass')), true);
});

test('daytime 4pm+ end and explicit late care qualify; pre-4pm ends do not', () => {
    assert.equal(app.hasLatePickup({ dates: { hours: '9:00am-4:00pm' } }), true);
    assert.equal(app.hasLatePickup({ dates: { hours: '8:30am-4:30pm' } }), true);
    assert.equal(app.hasLatePickup({ dates: { hours: '9:00am-3:59pm' } }), false);
    assert.equal(app.hasLatePickup({ dates: { hours: '9:00am-3:30pm' } }), false);
    assert.equal(app.hasLatePickup({ dates: { hours: 'Until 1:00pm, 3:30pm, or 4:30pm (flexible)' } }), true);
    assert.equal(app.hasLatePickup({ dates: { hours: '9:00am-3:00pm', extendedCare: 'After care 3:00-4:00pm' } }), true);
    assert.equal(app.hasLatePickup({ dates: { hours: '9:00am-3:00pm', extendedCare: 'After care 3:00-3:55pm' } }), false);
    assert.equal(app.hasLatePickup({ dates: { hours: '9:00am-3:00pm', extendedCare: 'Late pickup until 5:00pm' } }), true);
    assert.equal(app.hasLatePickup({ dates: { hours: '9:00am-3:00pm, after-care 4:00-5:30pm' } }), true);
    assert.equal(app.hasLatePickup(campById.get('cushman-scott-summer')), true);
});

test('evening-only rehearsal range does not qualify as daytime late pickup', () => {
    const academy = campById.get('academy-of-music-youth');
    assert.ok(academy, 'missing academy-of-music-youth in data/2026/camps.json');
    assert.equal(app.hasLatePickup(academy), false);
    assert.equal(app.hasEarlyDropoff(academy), false);

    assert.equal(app.hasLatePickup({ dates: { hours: '5-7pm (rehearsals)' } }), false);
    assert.equal(app.hasLatePickup({ dates: { hours: '5:00pm\u20137:00pm (rehearsals)' } }), false);
    assert.equal(app.hasLatePickup({ dates: { hours: '4:00pm-6:00pm (evening rehearsals)' } }), false);
    assert.equal(app.hasLatePickup({ dates: { hours: 'Evening rehearsals until 7:00pm' } }), false);
    assert.equal(app.hasLatePickup({ dates: { hours: '5:00pm-7:00pm' } }), false);
});

test('noon, midnight, and ambiguous cross-meridiem ranges are handled conservatively', () => {
    // Noon is 12:00pm (neither early nor 4pm+ late pickup)
    assert.equal(app.hasEarlyDropoff({ dates: { hours: '9:00am-12:00pm' } }), false);
    assert.equal(app.hasLatePickup({ dates: { hours: '9:00am-12:00pm' } }), false);
    assert.equal(app.hasEarlyDropoff({ dates: { hours: 'lunch break 12-1pm, half day through 12pm' } }), false);
    assert.equal(app.hasLatePickup({ dates: { hours: 'lunch break 12-1pm, half day through 12pm' } }), false);
    assert.equal(app.hasLatePickup({ dates: { extendedCare: 'Until 12:30pm' } }), false);
    // Noon-to-4pm afternoon session qualifies for late pickup, not early drop-off
    assert.equal(app.hasEarlyDropoff({ dates: { hours: '12:00pm-4:00pm' } }), false);
    assert.equal(app.hasLatePickup({ dates: { hours: '12:00pm-4:00pm' } }), true);

    // Midnight (12:00am / 12:30am) is neither early morning drop-off nor daytime late pickup
    assert.equal(app.hasEarlyDropoff({ dates: { hours: '12:00am-1:00am' } }), false);
    assert.equal(app.hasLatePickup({ dates: { hours: '12:00am-1:00am' } }), false);
    assert.equal(app.hasEarlyDropoff({ dates: { extendedCare: '12:00am' } }), false);
    assert.equal(app.hasLatePickup({ dates: { extendedCare: '12:00am' } }), false);
    assert.equal(app.hasEarlyDropoff({ dates: { extendedCare: '12:30am' } }), false);
    assert.equal(app.hasEarlyDropoff({ dates: { hours: '12:00am-7:30am' } }), false);
    assert.equal(app.hasLatePickup({ dates: { hours: '9:00am-12:00am' } }), false);
    assert.equal(app.hasLatePickup({ dates: { extendedCare: 'Until 12:00am' } }), false);

    // Ambiguous cross-meridiem range without start am/pm does not guess early AM
    assert.equal(app.hasEarlyDropoff({ dates: { extendedCare: '7:30-12:00pm' } }), false);
    assert.equal(app.hasLatePickup({ dates: { extendedCare: '7:30-12:00pm' } }), false);
});

test('standalone end/cutoff times are not treated as early start times (F1)', () => {
    // Exact review reproduction: standalone end time must not establish early drop-off
    assert.equal(app.hasEarlyDropoff({
        dates: { hours: '9:00am-3:00pm', extendedCare: 'Morning care ends at 8:00am' }
    }), false);
    assert.equal(app.hasEarlyDropoff({
        dates: { hours: '9:00am-3:00pm', extendedCare: 'Before care until 8:15am' }
    }), false);
    assert.equal(app.hasEarlyDropoff({
        dates: { hours: '9:00am-3:00pm', extendedCare: 'Early care through 8:00am' }
    }), false);
    assert.equal(app.hasEarlyDropoff({
        dates: { hours: '9:00am-3:00pm', extendedCare: 'Early care to 8:00am' }
    }), false);
    assert.equal(app.hasEarlyDropoff({
        dates: { hours: '9:00am-3:00pm', extendedCare: 'Drop-off closes at 8:15am' }
    }), false);
    assert.equal(app.hasEarlyDropoff({
        dates: { hours: '9:00am-3:00pm', extendedCare: '8:00am cutoff for check-in' }
    }), false);
    assert.equal(app.hasEarlyDropoff({
        dates: { hours: '9:00am-3:00pm', extendedCare: 'No morning care; office opens at 7:30am' }
    }), false);

    // Supported standalone early starts continue to qualify
    assert.equal(app.hasEarlyDropoff({
        dates: { hours: '8:45am-3:00pm', extendedCare: 'Early Bird from 7:45am' }
    }), true);
    assert.equal(app.hasEarlyDropoff({
        dates: { hours: null, extendedCare: 'Pre-program option starting 7:45am (additional fee)' }
    }), true);
    assert.equal(app.hasEarlyDropoff({
        dates: { hours: '9:00am-3:00pm', extendedCare: 'Morning care from 7:30am, ends at 8:15am' }
    }), true);
    assert.equal(app.hasEarlyDropoff({
        dates: { hours: '9:00am-3:00pm', extendedCare: 'Before care 7:30am, after care to 5:00pm' }
    }), true);
    // Card badge and modal stay consistent with F1 fix
    const endOnlyCamp = {
        id: 'end-only-test',
        name: 'End Only Camp',
        dates: { hours: '9:00am-3:00pm', extendedCare: 'Morning care ends at 8:00am' }
    };
    assert.equal(app.createCampCard(endOnlyCamp).includes('Early drop-off'), false);
    assert.equal(app.createModalContent(endOnlyCamp).includes('<strong>Early drop-off:</strong> Available'), false);
});

test('unrelated or negated times in extendedCare do not assert late pickup; genuine care and bare ranges still qualify (F2)', () => {
    // Exact review reproduction: office hours after negated after-care must not match
    assert.equal(app.hasLatePickup({
        dates: {
            hours: '9:00am-3:00pm',
            extendedCare: 'No after care; pickup by 3:00pm, office open until 5:00pm'
        }
    }), false);
    assert.equal(app.hasLatePickup({
        dates: {
            hours: '9:00am-3:00pm',
            extendedCare: 'After care not available (3:30-5:30pm)'
        }
    }), false);
    assert.equal(app.hasLatePickup({
        dates: {
            hours: '9:00am-3:00pm',
            extendedCare: 'No late pickup; call office 9:00am-5:00pm'
        }
    }), false);
    assert.equal(app.hasLatePickup({
        dates: {
            hours: '9:00am-3:00pm',
            extendedCare: 'No after care; 4:00-5:30pm'
        }
    }), false);
    assert.equal(app.hasLatePickup({
        dates: {
            hours: '9:00am-3:00pm',
            extendedCare: 'Registration desk open until 5:00pm'
        }
    }), false);
    assert.equal(app.hasLatePickup({
        dates: {
            hours: '9:00am-3:00pm, office open until 5:00pm',
            extendedCare: null
        }
    }), false);
    assert.equal(app.hasLatePickup({
        dates: {
            hours: '9:00am-3:00pm, lobby open until 5:00pm',
            extendedCare: null
        }
    }), false);
    assert.equal(app.hasLatePickup({
        dates: {
            hours: '9:00am-3:00pm',
            extendedCare: 'No after care; pickup by 3:00pm, lobby open until 5:00pm'
        }
    }), false);

    // Genuine late care, negated-morning + positive-afternoon, and bare care ranges still qualify
    assert.equal(app.hasLatePickup({
        dates: { hours: '9:00am-3:00pm', extendedCare: '8:00am-5:00pm available' }
    }), true);
    assert.equal(app.hasLatePickup({
        dates: { hours: '9:00am-3:00pm', extendedCare: '3:30-5:30pm ($40/week)' }
    }), true);
    assert.equal(app.hasLatePickup({
        dates: { hours: '9:00am-3:00pm', extendedCare: 'No morning care; after care 3:30-5:30pm' }
    }), true);
    assert.equal(app.hasLatePickup({
        dates: { hours: '9:00am-3:00pm', extendedCare: 'After care 3:30-5:00pm at no extra cost' }
    }), true);
    assert.equal(app.hasLatePickup({
        dates: { hours: '9:00am-3:00pm', extendedCare: 'Late pickup until 5:00pm' }
    }), true);
    assert.equal(app.hasLatePickup(campById.get('springfield-jcc-summer-camp')), true);
});

test('pickup/end cues in hours stay scoped to their clause and preserve flexible pickup lists (F2 follow-up)', () => {
    // Exact follow-up review reproductions: earlier camp-end cue must not leak into unrelated later clauses
    assert.equal(app.hasLatePickup({
        dates: {
            hours: 'Camp day ends at 3:00pm; lobby open until 5:00pm',
            extendedCare: null
        }
    }), false);
    assert.equal(app.hasLatePickup({
        dates: {
            hours: 'Camp ends at 3:00pm; parent meeting at 5:00pm',
            extendedCare: null
        }
    }), false);

    // Additional clause-boundary checks (not reliant on a subject denylist)
    assert.equal(app.hasLatePickup({
        dates: {
            hours: 'Camp day ends at 3:00pm, lobby open until 5:00pm',
            extendedCare: null
        }
    }), false);
    assert.equal(app.hasLatePickup({
        dates: {
            hours: 'Camp ends at 3:00pm, parent meeting at 5:00pm',
            extendedCare: null
        }
    }), false);
    assert.equal(app.hasLatePickup({
        dates: {
            hours: 'Until 3:00pm, 5:00pm parent meeting',
            extendedCare: null
        }
    }), false);
    assert.equal(app.hasLatePickup({
        dates: {
            hours: 'Camp ends at 3:00pm; until 5:00pm for parent Q&A',
            extendedCare: null
        }
    }), false);
    assert.equal(app.hasLatePickup({
        dates: {
            hours: 'Until 1:00pm, 3:30pm (flexible); parent meeting at 5:00pm',
            extendedCare: null
        }
    }), false);
    assert.equal(app.hasLatePickup({
        dates: {
            hours: 'Until 1:00pm, 3:30pm, or 4:30pm (rehearsals)',
            extendedCare: null
        }
    }), false);

    // Supported flexible pickup list and explicit clause-scoped pickup/end cues still qualify
    assert.equal(app.hasLatePickup({
        dates: {
            hours: 'Until 1:00pm, 3:30pm, or 4:30pm (flexible)',
            extendedCare: null
        }
    }), true);
    assert.equal(app.hasLatePickup(campById.get('cushman-scott-summer')), true);
    assert.equal(app.hasLatePickup({
        dates: {
            hours: 'Camp day ends at 4:30pm',
            extendedCare: null
        }
    }), true);
    assert.equal(app.hasLatePickup({
        dates: {
            hours: 'Camp day ends at 3:00pm or 4:30pm',
            extendedCare: null
        }
    }), true);
    assert.equal(app.hasLatePickup({
        dates: {
            hours: 'Camp ends at 3:00pm; late pickup until 5:00pm',
            extendedCare: null
        }
    }), true);
    assert.equal(app.hasLatePickup({
        dates: {
            hours: 'Camp ends at 3:00pm; camp runs until 5:00pm on Fridays',
            extendedCare: null
        }
    }), true);
});

test('card badge and modal rendering stay consistent with hasEarlyDropoff', () => {
    const bement = campById.get('bement-day-camp');
    const cardHtml = app.createCampCard(bement);
    const modalHtml = app.createModalContent(bement);
    assert.ok(cardHtml.includes('Early drop-off'), 'bement card should include Early drop-off badge');
    assert.ok(modalHtml.includes('<strong>Early drop-off:</strong> Available'), 'bement modal should include Early drop-off line');

    const boundaryCamp = campById.get('brains-motion-umass-stem');
    const boundaryCard = app.createCampCard(boundaryCamp);
    const boundaryModal = app.createModalContent(boundaryCamp);
    assert.equal(boundaryCard.includes('Early drop-off'), false, '8:30am boundary card should not show Early drop-off badge');
    assert.equal(boundaryModal.includes('<strong>Early drop-off:</strong> Available'), false, '8:30am boundary modal should not show Early drop-off line');
});

// ----- Sorting tests -----

test('cost sort handles free ($0), high values above old 9999 sentinel, missing values, and ties in both directions', () => {
    const fixture = [
        { id: 'u2', name: 'Zulu Unknown', cost: {} },
        { id: 'c2', name: 'Beta Tie', cost: { perWeek: 300 } },
        { id: 'u1', name: 'Alpha Unknown', cost: { perWeek: null } },
        { id: 'free', name: 'Free Camp', cost: { perWeek: 0 } },
        { id: 'high', name: 'Expensive Camp', cost: { perWeek: 12500 } },
        { id: 'c1', name: 'Alpha Tie', cost: { perWeek: 300 } }
    ];

    const ascIds = app.sortCamps(fixture, 'cost', 'asc').map(c => c.id);
    assert.deepEqual(ascIds, ['free', 'c1', 'c2', 'high', 'u1', 'u2']);

    const descIds = app.sortCamps(fixture, 'cost', 'desc').map(c => c.id);
    assert.deepEqual(descIds, ['high', 'c1', 'c2', 'free', 'u1', 'u2']);
});

test('age sort handles age 0, values above old 99 sentinel, missing values, and ties in both directions', () => {
    const fixture = [
        { id: 'u2', name: 'Zulu No Age', ages: {} },
        { id: 'a2', name: 'Beta Age Five', ages: { min: 5, max: 10 } },
        { id: 'u1', name: 'Alpha No Age', ages: { min: null, max: null } },
        { id: 'zero', name: 'Infant Program', ages: { min: 0, max: 2 } },
        { id: 'a100', name: 'All Ages Centenarian', ages: { min: 100, max: 110 } },
        { id: 'a1', name: 'Alpha Age Five', ages: { min: 5, max: 12 } }
    ];

    const ascIds = app.sortCamps(fixture, 'ages', 'asc').map(c => c.id);
    assert.deepEqual(ascIds, ['zero', 'a1', 'a2', 'a100', 'u1', 'u2']);

    const descIds = app.sortCamps(fixture, 'ages', 'desc').map(c => c.id);
    assert.deepEqual(descIds, ['a100', 'a1', 'a2', 'zero', 'u1', 'u2']);
});

test('town sort handles Z-towns, blank/whitespace/missing towns, and ties in both directions', () => {
    const fixture = [
        { id: 'blank', name: 'Charlie Blank', location: { town: '' } },
        { id: 'zurich', name: 'Zurich Camp', location: { town: 'Zurich' } },
        { id: 'spaces', name: 'Bravo Spaces', location: { town: '   ' } },
        { id: 'amh2', name: 'Beta Amherst', location: { town: 'Amherst' } },
        { id: 'undef', name: 'Alpha Missing', location: {} },
        { id: 'zions', name: 'Zionsville Camp', location: { town: 'Zionsville' } },
        { id: 'amh1', name: 'Alpha Amherst', location: { town: 'Amherst' } }
    ];

    const ascIds = app.sortCamps(fixture, 'town', 'asc').map(c => c.id);
    assert.deepEqual(ascIds, ['amh1', 'amh2', 'zions', 'zurich', 'undef', 'spaces', 'blank']);

    const descIds = app.sortCamps(fixture, 'town', 'desc').map(c => c.id);
    assert.deepEqual(descIds, ['zurich', 'zions', 'amh1', 'amh2', 'undef', 'spaces', 'blank']);
});

test('name sort preserves ordinary asc/desc ordering and breaks ties deterministically by id', () => {
    const fixture = [
        { id: 'id-b', name: 'Beta Camp' },
        { id: 'id-a2', name: 'Alpha Camp' },
        { id: 'id-z', name: 'Zeta Camp' },
        { id: 'id-a1', name: 'alpha camp' }
    ];

    assert.deepEqual(
        app.sortCamps(fixture, 'name', 'asc').map(c => c.id),
        ['id-a1', 'id-a2', 'id-b', 'id-z']
    );
    assert.deepEqual(
        app.sortCamps(fixture, 'name', 'desc').map(c => c.id),
        ['id-z', 'id-b', 'id-a1', 'id-a2']
    );
});

test('real dataset sort keeps free camp and known values ahead of all unknowns in both directions', () => {
    const camps = campsData.camps;

    for (const dir of ['asc', 'desc']) {
        const byCost = app.sortCamps(camps, 'cost', dir);
        const firstMissingCost = byCost.findIndex(c => c.cost?.perWeek == null);
        assert.ok(firstMissingCost > 0, `expected known costs before missing in cost ${dir}`);
        assert.ok(
            byCost.slice(firstMissingCost).every(c => c.cost?.perWeek == null),
            `found known cost after missing in cost ${dir}`
        );

        const freeIndex = byCost.findIndex(c => c.id === 'springfield-parks-rec-summer-programs');
        if (dir === 'asc') {
            assert.equal(freeIndex, 0, 'free camp ($0) should sort first in cost asc');
        } else {
            assert.equal(freeIndex, firstMissingCost - 1, 'free camp ($0) should sort last among known costs in cost desc');
        }

        const byAges = app.sortCamps(camps, 'ages', dir);
        const firstMissingAge = byAges.findIndex(c => c.ages?.min == null);
        assert.ok(firstMissingAge > 0, `expected known ages before missing in ages ${dir}`);
        assert.ok(
            byAges.slice(firstMissingAge).every(c => c.ages?.min == null),
            `found known age after missing in ages ${dir}`
        );
    }
});

console.log(`\nAll ${passed} U01 care/sort regression tests passed.`);
