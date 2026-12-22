/**
 * Pioneer Valley Kids Camps - Main Application
 */

// State
let allCamps = [];
let filteredCamps = [];
let categories = [];
let campById = new Map();      // id -> camp, built once in init()
let categoryById = new Map();  // id -> category
let currentView = 'grid'; // 'grid' or 'list' (table)
let currentSort = { column: 'name', direction: 'asc' };
let idAliases = new Map();
let plannerYear = 2026;
let storageNotice = '';
let storageReadFailed = false;
let linkNotice = '';
let pendingPlanImport = null;
const archiveHandoffs = new Map();

// DOM Elements
const searchInput = document.getElementById('search-input');
const viewButtons = document.querySelectorAll('.view-toggle [data-view]');
const ageMinSelect = document.getElementById('age-min');
const ageMaxSelect = document.getElementById('age-max');
const townSelect = document.getElementById('town-select');
const categorySelect = document.getElementById('category-select');
const costMaxSelect = document.getElementById('cost-max');
const weekSelect = document.getElementById('week-select');
const earlyDropoffCheckbox = document.getElementById('has-early-dropoff');
const financialAidCheckbox = document.getElementById('has-financial-aid');
const latePickupCheckbox = document.getElementById('has-late-pickup');
const currentOnlyCheckbox = document.getElementById('confirmed-current-only');
const clearFiltersBtn = document.getElementById('clear-filters');
const clearFiltersAltBtn = document.getElementById('clear-filters-alt');
const resultsCount = document.getElementById('results-count');
const campsGrid = document.getElementById('camps-grid');
const campsTableBody = document.getElementById('camps-table-body');
const noResults = document.getElementById('no-results');
const loading = document.getElementById('loading');
const lastUpdated = document.getElementById('last-updated');
const suggestBtn = document.getElementById('suggest-btn');
const suggestForm = document.getElementById('suggest-form');
const footerSuggest = document.getElementById('footer-suggest');
const modal = document.getElementById('camp-modal');
const modalBody = document.getElementById('modal-body');
const modalClose = document.querySelector('.modal-close');
const modalBackdrop = document.querySelector('.modal-backdrop');

// URL <-> filter state, so searches are bookmarkable and shareable
const FILTER_PARAMS = [
    ['q', searchInput, 'value'],
    ['agemin', ageMinSelect, 'value'],
    ['agemax', ageMaxSelect, 'value'],
    ['town', townSelect, 'value'],
    ['category', categorySelect, 'value'],
    ['cost', costMaxSelect, 'value'],
    ['week', weekSelect, 'value'],
    ['early', earlyDropoffCheckbox, 'checked'],
    ['aid', financialAidCheckbox, 'checked'],
    ['late', latePickupCheckbox, 'checked'],
    ['current', currentOnlyCheckbox, 'checked']
];

function updateURL() {
    const params = new URLSearchParams(location.search);
    for (const [key, el, prop] of FILTER_PARAMS) {
        params.delete(key);
        const val = el[prop];
        if (val === true) {
            params.set(key, '1');
        } else if (typeof val === 'string' && val.trim()) {
            params.set(key, val.trim());
        }
    }
    const query = params.toString();
    history.replaceState(null, '', location.pathname + (query ? '?' + query : '') + location.hash);
}

function applyFiltersFromURL() {
    const params = new URLSearchParams(location.search);
    for (const [key, el, prop] of FILTER_PARAMS) {
        if (!params.has(key)) continue;
        if (prop === 'checked') {
            el.checked = params.get(key) === '1';
        } else {
            el.value = params.get(key);
        }
    }
}

// Initialize
async function init() {
    try {
        // Load data files in parallel
        const [campsData, categoriesData] = await Promise.all([
            fetch('data/camps.json').then(r => r.json()),
            fetch('data/categories.json').then(r => r.json())
        ]);

        allCamps = campsData.camps || [];
        categories = categoriesData.categories || [];
        categoryById = new Map(categories.map(c => [c.id, c]));

        configureSeason(campsData);
        allCamps = allCamps.filter(c => currentEligible(c));
        campById = new Map(allCamps.map(c => [c.id, c]));

        // Update last updated date
        if (campsData.lastUpdated) {
            lastUpdated.textContent = campsData.lastUpdated;
        }

        // Restore saved planner state (stars + assignments)
        loadPlannerState();

        // Stage a shared plan without changing saved data or removing the original URL
        const planParam = new URLSearchParams(location.search).get('plan');
        const planImported = planParam !== null ? importPlanFromParam(planParam) : false;

        // Populate filter dropdowns
        populateFilters();

        // Restore any filters encoded in the URL, then render
        applyFiltersFromURL();
        applyFilters();

        loading.hidden = true;

        // Set up event listeners
        setupEventListeners();
        updatePlannerChip();

        // A shared plan lands directly on the planner view
        if (planImported) {
            setView('planner');
        }

        // Deep link: #camp-id opens that camp's modal
        const linkedId = location.hash.slice(1);
        const linkedCamp = getCamp(linkedId);
        if (linkedCamp) {
            openModal(linkedCamp, true);
        }
        refreshArchiveHandoffs();
        renderNotices();

    } catch (error) {
        console.error('Failed to load data:', error);
        loading.innerHTML = '<p>Failed to load camp data. Please try refreshing the page.</p>';
    }
}

// Date helpers (avoid new Date('YYYY-MM-DD') which parses as UTC)
function parseISODate(str) {
    const [y, m, d] = str.split('-').map(Number);
    return new Date(y, m - 1, d);
}

function toISODate(date) {
    const pad = n => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// Normalize any session start date to the Monday of its camp week.
// Sunday starts (overnight camps) belong to the week beginning the next day.
function mondayOfWeek(dateStr) {
    const date = parseISODate(dateStr);
    const day = date.getDay(); // 0 = Sunday
    date.setDate(date.getDate() + (day === 0 ? 1 : 1 - day));
    return toISODate(date);
}

function addWeeksToMonday(monday, n) {
    const date = parseISODate(monday);
    date.setDate(date.getDate() + 7 * n);
    return toISODate(date);
}

let seasonYear = 2026; // Documented one-time legacy reading path; never infer from the clock.

// Standalone Elite events in the 2027 Amherst schedule. Other Sunday
// starts run into the week. Keep every published start in sessionDates.
const weekendEvents = new Map([
    ['nike-basketball-amherst-college', new Set(['2027-06-19', '2027-06-20'])]
]);
function weekendNotice(camp) {
    const dates = camp.dates?.weeks?.filter(w => weekendEvents.get(camp.id)?.has(w)) || [];
    return dates.length ? `Weekend only (${dates.map(formatDate).join(', ')}). Excluded from the week filter and planner.` : '';
}

// All plannable weeks: each eligible session start covers
// dates.weeksPerSession consecutive weeks (default 1).
function campCoveredWeeks(camp) {
    const starts = (camp.dates?.weeks || [])
        .filter(w => validISODate(w) && Number(w.slice(0, 4)) === seasonYear)
        .filter(w => !weekendEvents.get(camp.id)?.has(w))
        .map(mondayOfWeek).filter(w => Number(w.slice(0, 4)) === seasonYear);
    const covered = new Set(starts);
    // Historical session spans never expand a current assignment grid.
    const rawSpan = camp.dates?.weeksPerSession;
    const span = Number.isInteger(rawSpan) && rawSpan > 0 ? rawSpan : 1;
    starts.forEach(start => {
        for (let i = 1; i < span; i++) {
            const monday = addWeeksToMonday(start, i);
            if (Number(monday.slice(0, 4)) !== seasonYear) break;
            covered.add(monday);
        }
    });
    return covered;
}

// Every camp week in the data, as sorted Monday dates
function allSummerWeeks() {
    const weeks = new Set();
    allCamps.forEach(camp => {
        campCoveredWeeks(camp).forEach(w => weeks.add(w));
    });
    return Array.from(weeks).sort();
}

function formatWeekShort(monday) {
    return parseISODate(monday).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

// "Jun 22-Jun 26" (Mon-Fri) label for a week
function weekRangeLabel(monday) {
    const end = parseISODate(monday);
    end.setDate(end.getDate() + 4);
    return `${formatWeekShort(monday)}-${end.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
}

// ----- Summer Planner state (starred camps + week assignments) -----
// All reads/writes go through loadPlannerState/savePlannerState so the
// storage backend can be swapped later without touching render logic.
// v1 is retained permanently as a recovery source. v2 writes never delete it.
const LEGACY_PLANNER_KEY = 'pvcamps-planner-v1';
const PLANNER_KEY = 'pvcamps-planner-v2';
let plannerState = emptyPlannerState();

function emptyPlannerState() {
    return { version: 2, starred: [], plans: {}, recovery: { imports: [], entries: [] }, assignments: {} };
}

function bindPlannerAssignments() {
    const key = String(seasonYear);
    if (!plannerState.plans[key]) plannerState.plans[key] = { assignments: {} };
    plannerState.assignments = plannerState.plans[key].assignments;
}

function campRunsWeek(campId, weekMonday) {
    const camp = getCamp(campId);
    return validISODate(weekMonday) && Number(weekMonday.slice(0, 4)) === seasonYear &&
        !!camp && campCoveredWeeks(camp).has(weekMonday);
}

function retainAssignments(assignments, origin) {
    if (!assignments || typeof assignments !== 'object' || Array.isArray(assignments)) {
        if (assignments != null) plannerState.recovery.entries.push({ origin, value: assignments, reason: 'Invalid assignment container' });
        return;
    }
    for (const [week, value] of Object.entries(assignments)) {
        const ids = Array.isArray(value) ? value : [value];
        if (!validISODate(week) || mondayOfWeek(week) !== week) {
            plannerState.recovery.entries.push({ origin, week, value, reason: 'Invalid calendar date or non-Monday assignment; not shifted' });
            continue;
        }
        const year = week.slice(0, 4);
        if (!plannerState.plans[year]) plannerState.plans[year] = { assignments: {} };
        const target = plannerState.plans[year].assignments;
        for (const originalId of ids) {
            if (typeof originalId !== 'string' || !originalId) {
                plannerState.recovery.entries.push({ origin, week, value: originalId, reason: 'Invalid camp ID' });
                continue;
            }
            const id = resolveCampId(originalId);
            target[week] = Array.from(new Set([...(target[week] || []), id]));
        }
    }
}

function retainStars(stars, origin) {
    for (const id of stars) {
        if (typeof id !== 'string' || !id) {
            plannerState.recovery.entries.push({ origin, value: id, reason: 'Invalid saved camp ID' });
        } else {
            const resolved = resolveCampId(id);
            if (!plannerState.starred.includes(resolved)) plannerState.starred.push(resolved);
        }
    }
}

function loadPlannerState() {
    storageNotice = '';
    storageReadFailed = false;
    plannerState = emptyPlannerState();
    let v2Text = null;
    let v1Text = null;
    try {
        v2Text = localStorage.getItem(PLANNER_KEY);
        v1Text = localStorage.getItem(LEGACY_PLANNER_KEY);
    } catch (error) {
        storageReadFailed = true;
        storageNotice = 'Browser storage is unavailable. Changes work in this session; use Export recovery copy to keep them.';
        bindPlannerAssignments();
        return;
    }
    if (v2Text !== null) {
        try {
            const raw = JSON.parse(v2Text);
            if (!raw || raw.version !== 2 || !Array.isArray(raw.starred) || !raw.plans || typeof raw.plans !== 'object' || Array.isArray(raw.plans)) throw new Error('Invalid v2');
            const recoveryBefore = JSON.stringify(raw.recovery);
            plannerState.recovery = raw.recovery && typeof raw.recovery === 'object' && !Array.isArray(raw.recovery)
                ? raw.recovery : { imports: [], entries: [] };
            if (!Array.isArray(plannerState.recovery.imports)) plannerState.recovery.imports = [];
            if (!Array.isArray(plannerState.recovery.entries)) plannerState.recovery.entries = [];
            const previousEntries = plannerState.recovery.entries.length;
            retainStars(raw.starred, 'v2');
            for (const [year, plan] of Object.entries(raw.plans)) {
                // Dates decide their season; a corrupt outer year never shifts them.
                retainAssignments(plan?.assignments, `v2/${year}`);
            }
            bindPlannerAssignments();
            // Keep the raw payload only when normalization would discard information.
            // Ordinary v2 reloads must not nest a full second copy of the plan.
            const normalized = plannerState.recovery.entries.length !== previousEntries ||
                JSON.stringify(raw.starred) !== JSON.stringify(plannerState.starred) ||
                JSON.stringify(raw.plans) !== JSON.stringify(plannerState.plans) ||
                recoveryBefore !== JSON.stringify(plannerState.recovery) ||
                Object.keys(raw).some(key => !['version', 'starred', 'plans', 'recovery', 'updated'].includes(key));
            if (normalized && !Object.prototype.hasOwnProperty.call(plannerState.recovery, 'originalV2')) {
                plannerState.recovery.originalV2 = v2Text;
            }
        } catch (error) {
            plannerState = emptyPlannerState();
            plannerState.recovery.unreadableV2 = v2Text;
            storageNotice = 'The saved v2 plan could not be read. Its original text is preserved in the recovery export.';
        }
    }
    // Migrate v1 once; keep its complete original text, including unknown entries.
    if (v1Text !== null && !Object.prototype.hasOwnProperty.call(plannerState.recovery, 'legacyV1')) {
        plannerState.recovery.legacyV1 = v1Text;
        try {
            const raw = JSON.parse(v1Text);
            if (!raw || !Array.isArray(raw.starred)) throw new Error('Invalid v1');
            retainStars(raw.starred, 'v1');
            retainAssignments(raw.assignments, 'v1');
        } catch (error) {
            plannerState.recovery.entries.push({ origin: 'v1', reason: 'Old saved plan could not be fully read; complete original text retained' });
        }
        bindPlannerAssignments();
        if (!Object.prototype.hasOwnProperty.call(plannerState.recovery, 'unreadableV2')) savePlannerState();
    }
    bindPlannerAssignments();
}

function plannerExport() {
    const { assignments, ...saved } = plannerState;
    return JSON.stringify(saved, null, 2);
}

function retryPlannerPersistence() {
    const session = plannerState;
    const sessionCopy = plannerExport();
    loadPlannerState();
    if (storageReadFailed) {
        plannerState = session;
        storageNotice = 'Plan not saved: browser storage cannot be read safely. Retry saving or Export recovery copy. Existing storage has not been overwritten.';
        renderNotices();
        return false;
    }
    plannerState.starred = Array.from(new Set([...plannerState.starred, ...session.starred]));
    Object.entries(session.plans).forEach(([year, plan]) => retainAssignments(plan.assignments, `session/${year}`));
    for (const imported of session.recovery.imports) {
        if (!plannerState.recovery.imports.some(saved => saved.originalLink === imported.originalLink)) {
            plannerState.recovery.imports.push(imported);
        }
    }
    plannerState.recovery.entries.push({ origin: 'unsaved-session-before-storage-retry', value: JSON.parse(sessionCopy) });
    bindPlannerAssignments();
    return savePlannerState();
}

function savePlannerState() {
    if (storageReadFailed) return retryPlannerPersistence();
    plannerState.updated = new Date().toISOString();
    try {
        localStorage.setItem(PLANNER_KEY, plannerExport());
        storageNotice = '';
        renderNotices();
        return true;
    } catch (error) {
        storageNotice = 'Plan not saved: browser storage is unavailable or full. Retry saving or Export recovery copy; your session and original v1 data are retained.';
        renderNotices();
        return false;
    }
}

function isStarred(campId) {
    return plannerState.starred.includes(resolveCampId(campId));
}

function toggleStar(campId) {
    campId = resolveCampId(campId);
    if (isStarred(campId)) {
        plannerState.starred = plannerState.starred.filter(id => id !== campId);
        for (const [week, ids] of Object.entries(plannerState.assignments)) {
            const rest = ids.filter(id => id !== campId);
            if (rest.length > 0) {
                plannerState.assignments[week] = rest;
            } else {
                delete plannerState.assignments[week];
            }
        }
    } else {
        plannerState.starred.push(campId);
    }
    savePlannerState();
    refreshStarButtons(campId);
    updatePlannerChip();
}

// Sync every star button for this camp without a full re-render
function refreshStarButtons(campId) {
    const starred = isStarred(campId);
    document.querySelectorAll(`.star-btn[data-star-id="${campId}"]`).forEach(btn => {
        btn.setAttribute('aria-pressed', String(starred));
        btn.classList.toggle('starred', starred);
    });
}

function updatePlannerChip() {
    const chip = document.getElementById('planner-count');
    if (!chip) return;
    const count = plannerState.starred.length;
    chip.textContent = count > 0 ? count : '';
    chip.hidden = count === 0;
}

function createStarButton(camp) {
    const starred = isStarred(camp.id);
    return `<button class="star-btn${starred ? ' starred' : ''}" data-star-id="${escapeAttr(camp.id)}"
        aria-pressed="${starred}" aria-label="Save to Summer Planner" title="Save to Summer Planner">★</button>`;
}

function populateFilters() {
    // Populate towns from actual camp data
    const townsInData = new Set();
    allCamps.forEach(camp => {
        if (camp.location?.town) {
            townsInData.add(camp.location.town);
        }
    });
    Array.from(townsInData).sort().forEach(town => {
        const option = document.createElement('option');
        option.value = town;
        option.textContent = town;
        townSelect.appendChild(option);
    });

    // Populate weeks from actual camp data, normalized to Mondays
    allSummerWeeks().forEach(monday => {
        const option = document.createElement('option');
        option.value = monday;
        option.textContent = weekRangeLabel(monday);
        weekSelect.appendChild(option);
    });

    // Populate categories
    categories.forEach(cat => {
        const option = document.createElement('option');
        option.value = cat.id;
        option.textContent = cat.name;
        categorySelect.appendChild(option);
    });
}

function setupEventListeners() {
    // Search with debounce
    let searchTimeout;
    searchInput.addEventListener('input', () => {
        clearTimeout(searchTimeout);
        searchTimeout = setTimeout(applyFilters, 300);
    });

    // Filter changes
    [ageMinSelect, ageMaxSelect, townSelect, categorySelect, costMaxSelect, weekSelect].forEach(el => {
        el.addEventListener('change', applyFilters);
    });

    [earlyDropoffCheckbox, financialAidCheckbox, latePickupCheckbox, currentOnlyCheckbox].forEach(el => {
        el.addEventListener('change', applyFilters);
    });

    // Clear filters
    clearFiltersBtn.addEventListener('click', clearFilters);
    clearFiltersAltBtn?.addEventListener('click', clearFilters);

    // Suggest form toggle
    suggestBtn.addEventListener('click', (e) => {
        e.preventDefault();
        suggestForm.hidden = !suggestForm.hidden;
        if (!suggestForm.hidden) {
            suggestForm.scrollIntoView({ behavior: 'smooth' });
        }
    });

    footerSuggest?.addEventListener('click', (e) => {
        e.preventDefault();
        suggestForm.hidden = false;
        suggestForm.scrollIntoView({ behavior: 'smooth' });
    });

    // Modal events
    modalClose.addEventListener('click', closeModal);
    modalBackdrop.addEventListener('click', closeModal);
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !modal.hidden) {
            closeModal();
        }
    });

    // Trap Tab inside the open dialog
    modal.addEventListener('keydown', (e) => {
        if (e.key !== 'Tab') return;
        const focusables = modal.querySelectorAll(
            'button, a[href], input, select, textarea, summary, [tabindex]:not([tabindex="-1"])');
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
            e.preventDefault();
            last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first.focus();
        }
    });

    // View toggle: each button's data-view names the view it opens
    viewButtons.forEach(btn => {
        btn.addEventListener('click', () => setView(btn.dataset.view));
    });

    // Controls that appear in every view: star buttons toggle the planner;
    // camp titles, table rows and map popups open the modal. Star is checked
    // first so a star inside a table row never opens the row's modal.
    document.addEventListener('click', (e) => {
        if (e.target.closest('#accept-plan-import')) { acceptPlanImport(); return; }
        if (e.target.closest('#dismiss-plan-import')) { pendingPlanImport = null; renderNotices(); return; }
        if (e.target.closest('#retry-map')) { renderMap(); return; }
        if (e.target.closest('#retry-storage')) { savePlannerState(); return; }
        if (e.target.closest('#export-recovery, #copy-recovery')) { copyTextToClipboard(plannerExport()); return; }
        const star = e.target.closest('.star-btn');
        if (star) {
            toggleStar(star.dataset.starId);
            return;
        }
        if (e.target.closest('details')) return;
        const opener = e.target.closest('.camp-title-btn, .map-details-btn, tr[data-camp-id]');
        if (opener) {
            const camp = getCamp(opener.dataset.campId);
            if (camp) {
                openModal(camp);
            }
        }
    });

    document.getElementById('planner-body')?.addEventListener('change', (e) => {
        if (e.target.id === 'planner-season') { plannerYear = Number(e.target.value); renderPlanner(); }
    });

    // Planner-only interactions (assignment cells, unstar, actions)
    document.getElementById('planner-body')?.addEventListener('click', (e) => {
        const cell = e.target.closest('.cell-btn');
        if (cell) {
            toggleAssignment(cell.dataset.week, cell.dataset.camp);
            return;
        }
        const unstar = e.target.closest('.unstar-btn');
        if (unstar) {
            toggleStar(unstar.dataset.starId);
            renderPlanner();
            return;
        }
        if (e.target.closest('#planner-browse')) {
            setView('grid');
            return;
        }
        const copyBtn = e.target.closest('#copy-plan, #copy-table');
        if (copyBtn) {
            const label = copyBtn.textContent;
            const text = copyBtn.id === 'copy-table' ? buildPlanTable(plannerYear) : buildPlanLink(plannerYear);
            copyTextToClipboard(text).then(() => {
                copyBtn.textContent = 'Copied!';
                setTimeout(() => {
                    if (copyBtn.isConnected) copyBtn.textContent = label;
                }, 2000);
            });
            return;
        }
        if (e.target.closest('#clear-plan')) {
            if (confirm('Clear all week assignments? Saved camps stay saved.')) {
                plannerState.plans[String(seasonYear)].assignments = {};
                bindPlannerAssignments();
                savePlannerState();
                renderPlanner();
            }
        }
    });

    // Table sort headers (keyboard operable: Enter/Space)
    document.querySelectorAll('th.sortable').forEach(th => {
        th.setAttribute('tabindex', '0');
        th.setAttribute('role', 'button');
        th.addEventListener('click', () => handleSort(th.dataset.sort));
        th.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                handleSort(th.dataset.sort);
            }
        });
    });
}

// Helper functions for extended care detection
const EARLY_DROPOFF_MIN_MINUTES = 5 * 60;          // 5:00am (excludes midnight/overnight 12:00am-4:59am)
const EARLY_DROPOFF_CUTOFF_MINUTES = 8 * 60 + 30;  // strictly before 8:30am
const LATE_PICKUP_CUTOFF_MINUTES = 16 * 60;        // 4:00pm or later
const TIME_TOKEN_RE =
    /(?<![\d:])(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?(?![a-z])\s*[-–—]\s*(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)(?![a-z])|(?<![\d:])(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)(?![a-z])/gi;
const EARLY_CARE_CLAUSE_RE =
    /\b(?:early[-\s]*(?:care|bird|riser|drop[-\s]?off|arrival)|before[-\s]*(?:care|camp|program)|morning\s+(?:extended\s+)?care|pre[-\s]*(?:care|camp|program)|extended[-\s]*(?:care|day|hours)|drop[-\s]?off|care)\b/i;
const EARLY_END_BEFORE_RE =
    /\b(?:ends?|ending|until|til|till|through|thru|by|closes?|closing|finishes?|finishing|over\s+at|pickup|pick-up|pick\s+up)\b|\bto\s*$/i;
const EARLY_END_AFTER_RE =
    /^\s*(?:ends?|ending|cutoff|cut-off|closes?|closing|pickup|pick-up|pick\s+up)\b/i;
const LATE_CARE_CONTEXT_RE =
    /\b(?:after[-\s]*care|aftercare|afternoon\s+(?:extended\s+)?care|late[-\s]*(?:care|pickup|pick-up|pick\s+up)|extended[-\s]*(?:care|day|hours)|post[-\s]*(?:camp|care|program)|(?:pm|evening)\s+care|pickup|pick-up|pick\s+up)\b/i;
const PICKUP_END_CLAUSE_RE =
    /\b(?:camp(?:\s+day)?|day|program|session)\s+(?:ends?|runs?\s+(?:until|through|to)|until|through)\b/i;
const LEADING_PICKUP_END_RE = /^\s*(?:until|through|ends?)\b/i;
const TIME_LIST_SEPARATOR_RE = /^\s*(?:,\s*(?:or|and)\b|,|\/|\bor\b|\band\b)\s*$/i;
const TIME_LIST_TRAILING_RE = /^\s*(?:flexible|optional)?\s*$/i;
const REHEARSAL_CONTEXT_RE = /\brehearsals?\b/i;
const NON_CARE_SUBJECT_RE =
    /\b(?:office|desk|phone|hotline|registration|info\s+session|orientation)\b/i;
const NEGATION_RE =
    /\b(?:no|not|none|unavailable|without|never|discontinued)\b/i;
const FEE_NEGATION_RE =
    /\bno\s+(?:extra|additional)\s+(?:fee|cost|charge)s?\b/gi;
const NEGATED_LATE_CARE_RE =
    /\b(?:no|without)\s+(?:after[-\s]*care|aftercare|afternoon\s+(?:extended\s+)?care|late[-\s]*(?:care|pickup|pick-up)|extended[-\s]*(?:care|day|hours)|post[-\s]*(?:camp|care|program))|\b(?:after[-\s]*care|aftercare|afternoon\s+(?:extended\s+)?care|late[-\s]*(?:care|pickup|pick-up)|extended[-\s]*(?:care|day|hours)|post[-\s]*(?:camp|care|program))\s+(?:is\s+)?(?:not\s+(?:available|offered|provided)|unavailable|discontinued)/i;
const NEGATED_EARLY_CARE_RE =
    /\b(?:no|without)\s+(?:early[-\s]*(?:care|drop[-\s]?off|bird|riser|arrival)|before[-\s]*(?:care|camp|program)|morning\s+(?:extended\s+)?care|pre[-\s]*(?:care|camp|program)|extended[-\s]*(?:care|day|hours))|\b(?:early[-\s]*(?:care|drop[-\s]?off)|before[-\s]*(?:care|camp)|morning\s+(?:extended\s+)?care|pre[-\s]*(?:care|camp)|extended[-\s]*(?:care|day|hours))\s+(?:is\s+)?(?:not\s+(?:available|offered|provided)|unavailable|discontinued)/i;
const BARE_CARE_FILLER_RE =
    /^(?:[\s:–—-]|available|optional|free|included|daily|weekly|flexible|window|hours|options?)*$/i;

function parseTimeToMinutes(hourStr, minStr, meridiem) {
    if (!meridiem) return null;
    const hour = parseInt(hourStr, 10);
    const minute = minStr ? parseInt(minStr, 10) : 0;
    if (hour < 1 || hour > 12 || minute < 0 || minute > 59) return null;
    const period = meridiem.replace(/\./g, '').toLowerCase();
    const hour24 = period === 'am'
        ? (hour === 12 ? 0 : hour)
        : (hour === 12 ? 12 : hour + 12);
    return hour24 * 60 + minute;
}

// Parse explicit times and ranges from a schedule string.
// Conservative inference: when a range omits the start meridiem (e.g. "7:30-9:00am"
// or "3:30-4:30pm"), inherit the end meridiem only when start < end in that period.
// Ambiguous cross-meridiem ranges without a start am/pm (e.g. "7:30-12:00pm") leave
// start as null rather than guessing.
function extractTimeMentions(text) {
    if (!text || typeof text !== 'string') return [];
    const mentions = [];
    TIME_TOKEN_RE.lastIndex = 0;
    let match;
    while ((match = TIME_TOKEN_RE.exec(text)) !== null) {
        const endIndex = match.index + match[0].length;
        if (match[4]) {
            const endPeriod = match[6].replace(/\./g, '').toLowerCase();
            const endMin = parseTimeToMinutes(match[4], match[5], endPeriod);
            if (endMin === null) continue;
            let startMin = null;
            if (match[3]) {
                startMin = parseTimeToMinutes(match[1], match[2], match[3]);
            } else {
                const inferred = parseTimeToMinutes(match[1], match[2], endPeriod);
                if (inferred !== null && inferred < endMin) {
                    startMin = inferred;
                }
            }
            mentions.push({ type: 'range', start: startMin, end: endMin, index: match.index, endIndex });
        } else {
            const timeMin = parseTimeToMinutes(match[7], match[8], match[9]);
            if (timeMin !== null) {
                mentions.push({ type: 'single', time: timeMin, index: match.index, endIndex });
            }
        }
    }
    return mentions;
}

function isEarlyStartMinutes(minutes) {
    return minutes !== null &&
        minutes >= EARLY_DROPOFF_MIN_MINUTES &&
        minutes < EARLY_DROPOFF_CUTOFF_MINUTES;
}

function getClauseContext(text, startIndex, endIndex) {
    let clauseStart = 0;
    for (let i = startIndex - 1; i >= 0; i--) {
        const ch = text[i];
        if (ch === ',' || ch === ';' || ch === '(' || ch === ')' ||
            (ch === '.' && (i + 1 >= text.length || /\s/.test(text[i + 1])))) {
            clauseStart = i + 1;
            break;
        }
    }
    let clauseEnd = text.length;
    for (let i = endIndex; i < text.length; i++) {
        const ch = text[i];
        if (ch === ',' || ch === ';' || ch === '(' || ch === ')' ||
            (ch === '.' && (i + 1 >= text.length || /\s/.test(text[i + 1])))) {
            clauseEnd = i;
            break;
        }
    }
    return {
        before: text.slice(clauseStart, startIndex),
        after: text.slice(endIndex, clauseEnd),
        clause: text.slice(clauseStart, clauseEnd),
        clauseStart
    };
}

function isNegatedClause(clause) {
    return NEGATION_RE.test(clause.replace(FEE_NEGATION_RE, ''));
}

function isBareCareRangeClause(mention, before, after) {
    return mention.type === 'range' &&
        BARE_CARE_FILLER_RE.test(before) &&
        BARE_CARE_FILLER_RE.test(after);
}

function isStandaloneEndTime(before, after) {
    return EARLY_END_BEFORE_RE.test(before) || EARLY_END_AFTER_RE.test(after);
}

function hasEarlyDropoff(camp) {
    const extendedCare = camp?.dates?.extendedCare || '';
    const hours = camp?.dates?.hours || '';

    if (extendedCare) {
        const fieldNegatesEarly = NEGATED_EARLY_CARE_RE.test(extendedCare);
        for (const mention of extractTimeMentions(extendedCare)) {
            const candidate = mention.type === 'range' ? mention.start : mention.time;
            if (!isEarlyStartMinutes(candidate)) continue;
            const { before, after, clause } = getClauseContext(extendedCare, mention.index, mention.endIndex);
            if (isNegatedClause(clause)) continue;
            if (mention.type === 'single' && isStandaloneEndTime(before, after)) continue;
            if (EARLY_CARE_CLAUSE_RE.test(clause) ||
                (!fieldNegatesEarly && isBareCareRangeClause(mention, before, after))) {
                return true;
            }
        }
    }

    if (hours) {
        for (const mention of extractTimeMentions(hours)) {
            const candidate = mention.type === 'range' ? mention.start : mention.time;
            if (!isEarlyStartMinutes(candidate)) continue;
            const { before, after, clause } = getClauseContext(hours, mention.index, mention.endIndex);
            if (isNegatedClause(clause) || NON_CARE_SUBJECT_RE.test(clause)) continue;
            if (mention.type === 'single' && isStandaloneEndTime(before, after)) continue;
            return true;
        }
    }

    return false;
}

function hasLatePickup(camp) {
    const extendedCare = camp?.dates?.extendedCare || '';
    const hours = camp?.dates?.hours || '';

    // Explicit extended/after-care text: require a positive care/pickup clause (or a
    // bare care range when late care is not explicitly negated) reaching 4pm+.
    if (extendedCare) {
        const fieldNegatesLate = NEGATED_LATE_CARE_RE.test(extendedCare);
        for (const mention of extractTimeMentions(extendedCare)) {
            const endMin = mention.type === 'range' ? mention.end : mention.time;
            if (endMin < LATE_PICKUP_CUTOFF_MINUTES) continue;
            const { before, after, clause } = getClauseContext(extendedCare, mention.index, mention.endIndex);
            if (isNegatedClause(clause) || NON_CARE_SUBJECT_RE.test(clause)) continue;
            const hasPositiveCare = LATE_CARE_CONTEXT_RE.test(clause);
            const isBareRange = !fieldNegatesLate && isBareCareRangeClause(mention, before, after);
            if (hasPositiveCare || isBareRange) {
                return true;
            }
        }
    }

    // Ordinary camp hours: daytime ranges starting before 4pm (and at/after 5am) that end at/after 4pm,
    // explicit care clauses embedded in hours, or explicit pickup/end times scoped to their clause
    // (including direct list continuations such as "Until 1:00pm, 3:30pm, or 4:30pm (flexible)").
    // Evening-only ranges (e.g. "5:00pm-7:00pm (rehearsals)") and unrelated/negated clauses do not qualify.
    if (hours) {
        const hoursHasRehearsal = REHEARSAL_CONTEXT_RE.test(hours);
        let prevPickupEndIndex = null;
        for (const mention of extractTimeMentions(hours)) {
            const { before, after, clause, clauseStart } = getClauseContext(hours, mention.index, mention.endIndex);
            const isListContinuation = prevPickupEndIndex !== null &&
                TIME_LIST_SEPARATOR_RE.test(hours.slice(prevPickupEndIndex, mention.index)) &&
                TIME_LIST_TRAILING_RE.test(after);
            if (isNegatedClause(clause) || NON_CARE_SUBJECT_RE.test(clause)) {
                prevPickupEndIndex = null;
                continue;
            }
            const hasCareCue = LATE_CARE_CONTEXT_RE.test(before);
            const hasClausePickupEnd = !hoursHasRehearsal && (
                PICKUP_END_CLAUSE_RE.test(before) ||
                (clauseStart === 0 && LEADING_PICKUP_END_RE.test(before))
            );
            const hasPickupEnd = hasCareCue || hasClausePickupEnd || isListContinuation;
            if (mention.type === 'range') {
                prevPickupEndIndex = null;
                if (mention.end < LATE_PICKUP_CUTOFF_MINUTES) continue;
                if (hasCareCue) return true;
                if (mention.start !== null &&
                    mention.start >= EARLY_DROPOFF_MIN_MINUTES &&
                    mention.start < LATE_PICKUP_CUTOFF_MINUTES &&
                    mention.end > mention.start) {
                    return true;
                }
            } else {
                prevPickupEndIndex = hasPickupEnd ? mention.endIndex : null;
                if (mention.time >= LATE_PICKUP_CUTOFF_MINUTES && hasPickupEnd) {
                    return true;
                }
            }
        }
    }

    return false;
}

function applyFilters() {
    const searchTerm = searchInput.value.toLowerCase().trim();
    const ageMin = ageMinSelect.value ? parseInt(ageMinSelect.value) : null;
    const ageMax = ageMaxSelect.value ? parseInt(ageMaxSelect.value) : null;
    const town = townSelect.value;
    const category = categorySelect.value;
    const costMax = costMaxSelect.value ? parseInt(costMaxSelect.value) : null;
    const selectedWeek = weekSelect.value;
    const needsEarlyDropoff = earlyDropoffCheckbox.checked;
    const needsFinancialAid = financialAidCheckbox.checked;
    const needsLatePickup = latePickupCheckbox.checked;
    const strict = currentOnlyCheckbox.checked;

    filteredCamps = allCamps.filter(camp => {
        // Search term
        if (searchTerm) {
            const description = resolveField(camp, 'description');
            const searchable = [
                camp.name,
                camp.organization,
                !description.absent && (!strict || description.state === 'current') &&
                    typeof description.value === 'string' ? description.value : '',
                camp.location?.town
            ].filter(Boolean).join(' ').toLowerCase();

            if (!searchable.includes(searchTerm)) {
                return false;
            }
        }

        // Age filter - camp must accept children in the selected age range
        if (ageMin !== null && Number.isFinite(resolvedValue(camp, 'ages.max', strict)) && resolvedValue(camp, 'ages.max', strict) < ageMin) {
            return false;
        }
        if (ageMax !== null && Number.isFinite(resolvedValue(camp, 'ages.min', strict)) && resolvedValue(camp, 'ages.min', strict) > ageMax) {
            return false;
        }

        // Town filter
        if (town && camp.location?.town !== town) {
            return false;
        }

        // Category filter
        if (category && (!camp.category || !camp.category.includes(category))) {
            return false;
        }

        // Cost filter (0 = free, which passes any cap; unknown cost is excluded)
        if (costMax !== null && !matchesCost(camp, costMax, strict)) {
            return false;
        }

        // Week filter - camp must run during the selected week (Monday-
        // normalized, multi-week sessions cover all their weeks)
        if (selectedWeek && !campCoveredWeeks(camp).has(selectedWeek)) {
            return false;
        }

        // Early drop-off filter
        if (needsEarlyDropoff && !careMatches(camp, 'early', strict).length) {
            return false;
        }

        // Financial aid filter
        if (needsFinancialAid && resolvedValue(camp, 'cost.financialAid', strict) !== true) {
            return false;
        }

        // Late pickup filter
        if (needsLatePickup && !careMatches(camp, 'late', strict).length) {
            return false;
        }

        return true;
    });

    updateURL();
    render();
}

function clearFilters() {
    searchInput.value = '';
    ageMinSelect.value = '';
    ageMaxSelect.value = '';
    townSelect.value = '';
    categorySelect.value = '';
    costMaxSelect.value = '';
    weekSelect.value = '';
    earlyDropoffCheckbox.checked = false;
    financialAidCheckbox.checked = false;
    latePickupCheckbox.checked = false;
    currentOnlyCheckbox.checked = false;
    applyFilters();
}

function setView(view) {
    if (currentView === view) return;
    currentView = view;
    viewButtons.forEach(btn => btn.classList.toggle('active', btn.dataset.view === view));
    render();
}

// Route to the active view. Called after every filter change, sort, or view switch.
// body[data-view] drives which section CSS shows.
function render() {
    renderNotices();
    const count = filteredCamps.length;
    resultsCount.textContent = `${count} camp${count !== 1 ? 's' : ''} found${currentView === 'planner' ? ' in directory (plan unchanged by filters)' : ''}`;
    noResults.hidden = count > 0 || !['grid', 'list'].includes(currentView);
    document.body.dataset.view = currentView;
    if (currentView === 'planner') {
        renderPlanner();
    } else if (currentView === 'map') {
        renderMap();
    } else {
        renderResults();
    }
}

// Grid/table markup; render() updates the shared directory count and empty state.
function renderResults() {
    const count = filteredCamps.length;

    if (count === 0) {
        campsGrid.innerHTML = '';
        campsTableBody.innerHTML = '';
        return;
    }

    sortCamps();
    if (currentView === 'grid') {
        campsGrid.innerHTML = filteredCamps.map(createCampCard).join('');
    } else {
        campsTableBody.innerHTML = filteredCamps.map(createCampRow).join('');
    }
}

function createCampRow(camp) {
    return seasonalCampRow(camp);
}

function getSortValue(camp, column) {
    switch (column) {
        case 'name': {
            const name = typeof camp?.name === 'string' ? camp.name.trim().toLowerCase() : '';
            return name || null;
        }
        case 'cost': {
            return weeklyMinimum(resolvePricing(camp, currentOnlyCheckbox.checked));
        }
        case 'ages': {
            const result = resolveField(camp, 'ages.min');
            const minAge = result.absent || (currentOnlyCheckbox.checked && result.state !== 'current') ? null : result.value;
            return typeof minAge === 'number' && Number.isFinite(minAge) ? minAge : null;
        }
        case 'town': {
            const town = typeof camp?.location?.town === 'string' ? camp.location.town.trim().toLowerCase() : '';
            return town || null;
        }
        default:
            return null;
    }
}

function compareCampTieBreaker(a, b) {
    const nameA = typeof a?.name === 'string' ? a.name.trim().toLowerCase() : '';
    const nameB = typeof b?.name === 'string' ? b.name.trim().toLowerCase() : '';
    if (nameA < nameB) return -1;
    if (nameA > nameB) return 1;
    const idA = typeof a?.id === 'string' ? a.id : '';
    const idB = typeof b?.id === 'string' ? b.id : '';
    if (idA < idB) return -1;
    if (idA > idB) return 1;
    return 0;
}

function compareCamps(a, b, column = currentSort.column, direction = currentSort.direction) {
    if (!['name', 'cost', 'ages', 'town'].includes(column)) return 0;

    const valA = getSortValue(a, column);
    const valB = getSortValue(b, column);
    const missingA = valA === null;
    const missingB = valB === null;

    // Unknown/missing values always sort after known values in both directions.
    if (missingA !== missingB) {
        return missingA ? 1 : -1;
    }

    if (!missingA) {
        if (valA < valB) return direction === 'asc' ? -1 : 1;
        if (valA > valB) return direction === 'asc' ? 1 : -1;
    }

    return compareCampTieBreaker(a, b);
}

function sortCamps() {
    filteredCamps.sort((a, b) => compareCamps(a, b, currentSort.column, currentSort.direction));
    updateSortHeaders();
}

function updateSortHeaders() {
    document.querySelectorAll('th.sortable').forEach(th => {
        th.classList.remove('sorted-asc', 'sorted-desc');
        if (th.dataset.sort === currentSort.column) {
            th.classList.add(currentSort.direction === 'asc' ? 'sorted-asc' : 'sorted-desc');
            th.setAttribute('aria-sort', currentSort.direction === 'asc' ? 'ascending' : 'descending');
        } else {
            th.setAttribute('aria-sort', 'none');
        }
    });
}

function handleSort(column) {
    if (currentSort.column === column) {
        currentSort.direction = currentSort.direction === 'asc' ? 'desc' : 'asc';
    } else {
        currentSort.column = column;
        currentSort.direction = 'asc';
    }
    render();
}

function createCampCard(camp) {
    return seasonalCampCard(camp);
}

// ----- Summer Planner view -----

// Share link format: ?plan=2026-06-22:camp-a,2026-06-29:camp-b (week repeats for multi-camp weeks)
function buildPlanLink(year = plannerYear) {
    const parts = [];
    const assignments = plannerState.plans[String(year)]?.assignments || {};
    Object.keys(assignments).sort().forEach(week => {
        assignments[week].forEach(id => parts.push(`${week}:${id}`));
    });
    const params = new URLSearchParams();
    params.set('plan', parts.join(','));
    params.set('planYear', String(year));
    params.set('stars', plannerState.starred.join(','));
    return `${location.origin}${location.pathname}?${params.toString()}`;
}

// Parsing is a preview only. Import requires an explicit, non-destructive merge.
function importPlanFromParam(planParam) {
    const params = new URLSearchParams(location.search);
    const parsed = { originalLink: `${location.origin}${location.pathname}${location.search}${location.hash}`,
        raw: planParam, assignments: {}, stars: [], issues: [], years: [] };
    if (typeof planParam !== 'string') return false;
    if (planParam) planParam.split(',').forEach(entry => {
        const pieces = entry.split(':');
        const [week, originalId] = pieces;
        if (pieces.length !== 2 || !validISODate(week) || mondayOfWeek(week) !== week || !originalId) {
            parsed.issues.push({ entry, reason: 'Malformed entry or invalid/non-Monday date; not shifted' });
            return;
        }
        const id = resolveCampId(originalId);
        parsed.assignments[week] = Array.from(new Set([...(parsed.assignments[week] || []), id]));
        parsed.stars.push(id);
        if (!getCamp(id)) parsed.issues.push({ entry, reason: 'Unknown camp ID; retained for recovery' });
        else if (Number(week.slice(0, 4)) === seasonYear && !campRunsWeek(id, week)) parsed.issues.push({ entry, reason: 'Current dates do not support this assignment; retained outside the grid' });
    });
    for (const originalId of (params.get('stars') || '').split(',').filter(Boolean)) {
        const id = resolveCampId(originalId);
        parsed.stars.push(id);
        if (!getCamp(id)) parsed.issues.push({ entry: originalId, reason: 'Unknown saved camp ID; retained for recovery' });
    }
    parsed.stars = Array.from(new Set(parsed.stars));
    parsed.years = Array.from(new Set(Object.keys(parsed.assignments).map(w => Number(w.slice(0, 4))))).sort();
    const stated = params.get('planYear');
    if (stated && (!/^\d{4}$/.test(stated) || Number(stated) < 2000 || Number(stated) > 2100 || parsed.years.some(y => y !== Number(stated)))) parsed.issues.push({ entry: stated, reason: 'Declared season does not match assignment dates; actual dates determine seasons' });
    if (!planParam && !parsed.stars.length) parsed.issues.push({ entry: '', reason: 'No recoverable assignments or stars' });
    pendingPlanImport = parsed;
    refreshArchiveHandoffs();
    return true;
}

function acceptPlanImport() {
    if (!pendingPlanImport) return false;
    const incoming = pendingPlanImport;
    retainAssignments(incoming.assignments, 'shared-link');
    plannerState.starred = Array.from(new Set([...plannerState.starred, ...incoming.stars]));
    // Keep the whole original link and every rejected token, even after a partial merge.
    if (!plannerState.recovery.imports.some(item => item.originalLink === incoming.originalLink)) plannerState.recovery.imports.push(incoming);
    bindPlannerAssignments();
    if (incoming.years.length === 1) plannerYear = incoming.years[0];
    linkNotice = 'Shared plan merged. Existing assignments and saved camps were kept. The original link and import details are in Export recovery copy.';
    pendingPlanImport = null;
    const saved = savePlannerState();
    updatePlannerChip();
    render();
    return saved;
}

function toggleAssignment(week, campId) {
    campId = resolveCampId(campId);
    if (!campRunsWeek(campId, week)) return false;
    const ids = plannerState.assignments[week] || [];
    const next = ids.includes(campId)
        ? ids.filter(id => id !== campId)
        : [...ids, campId];
    if (next.length > 0) {
        plannerState.assignments[week] = next;
    } else {
        delete plannerState.assignments[week];
    }
    savePlannerState();
    renderPlanner();
}

function renderPlanner() {
    refreshArchiveHandoffs();
    const container = document.getElementById('planner-body');
    if (!container) return;
    const years = Array.from(new Set([seasonYear, ...Object.keys(plannerState.plans).map(Number)])).sort();
    const selector = `<h2>Summer planner</h2><label for="planner-season">Plan season</label>
        <select id="planner-season">${years.map(y => `<option value="${y}"${y === plannerYear ? ' selected' : ''}>${y}${y === seasonYear ? '' : y === seasonYear - 1 ? ' — saved history' : ' — saved other season'}</option>`).join('')}</select>`;
    const recovery = `<div class="planner-actions"><button id="copy-recovery" class="btn-secondary">Export recovery copy</button></div>
        <p class="planner-note">Recovery includes all saved years, unresolved IDs, original v1 text and imported links. Copy and save it as JSON. Historical plans are kept separately; dates are never shifted.</p>`;
    if (plannerYear !== seasonYear) {
        const assignments = plannerState.plans[String(plannerYear)]?.assignments || {};
        const rows = Object.keys(assignments).sort().flatMap(w => assignments[w].map(id => `<tr><td>${escapeHtml(w)}</td><td>${escapeHtml(getCamp(id)?.name || id)}${getCamp(id) ? '' : ' (unavailable ID)'}</td></tr>`)).join('');
        container.innerHTML = selector + `<p>Saved ${plannerYear} assignments. This plan is kept in its own season; availability and costs are not confirmed for ${seasonYear}.</p>
            ${plannerYear < seasonYear ? `<p><a href="${ArchiveData.link(null, plannerYear)}">Open ${plannerYear} archive</a> (where available).</p>` : ''}
            <table class="archive-plan"><thead><tr><th>Week</th><th>Saved camp</th></tr></thead><tbody>${rows || '<tr><td colspan="2">No saved assignments.</td></tr>'}</tbody></table>
            <div class="planner-actions"><button id="copy-plan" class="btn-primary">Copy plan link</button><button id="copy-table" class="btn-secondary">Copy for spreadsheet</button></div>` + recovery;
        return;
    }
    const starredCamps = plannerState.starred.map(getCamp).filter(Boolean).sort((a, b) => a.name.localeCompare(b.name));
    const weeks = allSummerWeeks();
    const withDates = starredCamps.filter(c => campCoveredWeeks(c).size);
    const noDates = starredCamps.filter(c => !campCoveredWeeks(c).size);
    let html = selector + `<p>Assignments and totals below use confirmed ${seasonYear} dates and prices only.</p>`;
    if (!starredCamps.length) html += `<div class="planner-empty"><p>Star camps while browsing to plan your summer.</p><button id="planner-browse" class="btn-primary">Browse camps</button></div>`;
    html += plannerSummaryHtml(weeks);
    if (withDates.length) html += plannerGridHtml(withDates, weeks);
    else html += `<p class="planner-note">No saved camps have weeks available on the ${seasonYear} grid.</p>`;
    if (noDates.length) html += plannerNoDatesHtml(noDates);
    const unresolved = Object.entries(plannerState.assignments).flatMap(([week, ids]) => ids.filter(id => !campRunsWeek(id, week)).map(id => `${week}: ${id}`));
    const missingStars = plannerState.starred.filter(id => !getCamp(id));
    if (unresolved.length || missingStars.length || plannerState.recovery.entries.length) html += `<div class="planner-note"><strong>Entries retained for recovery</strong><p>${escapeHtml([...unresolved, ...missingStars.map(id => `Saved camp: ${id}`)].join('; ')) || 'Some entries have malformed dates or IDs.'} These are excluded from the grid and totals. Export recovery copy preserves their original details.</p></div>`;
    html += `<div class="planner-actions"><button id="copy-plan" class="btn-primary">Copy plan link</button><button id="copy-table" class="btn-secondary">Copy for spreadsheet</button><button id="clear-plan" class="btn-secondary">Clear ${seasonYear} assignments</button></div>` + recovery;
    container.innerHTML = html;
}

function plannerSummaryHtml(weeks) {
    const cells = weeks.map(week => {
        const names = (plannerState.assignments[week] || [])
            .filter(id => campRunsWeek(id, week)).map(id => getCamp(id)?.name)
            .filter(Boolean);
        let label = '<span class="summary-none">&mdash;</span>';
        if (names.length > 2) {
            label = `<span class="summary-camp">${names.length} camps</span>`;
        } else if (names.length > 0) {
            label = names.map(n => `<span class="summary-camp">${escapeHtml(n)}</span>`).join('');
        }
        return `
            <div class="summary-week${names.length > 0 ? ' covered' : ''}">
                <div class="summary-date">${formatWeekShort(week)}</div>
                ${label}
            </div>`;
    }).join('');

    const covered = weeks.filter(w => (plannerState.assignments[w] || []).some(id => campRunsWeek(id, w))).length;

    return `
        <div class="planner-summary" aria-live="polite">
            <div class="summary-strip">${cells}</div>
            <p class="summary-totals"><strong>${covered} of ${weeks.length} weeks covered.</strong> Estimated cost: ${planTotals().text}.</p>
        </div>`;
}

function planTotals() {
    let cost = 0, maxCost = 0, tbd = 0;
    for (const [week, ids] of Object.entries(plannerState.assignments)) {
        for (const id of ids) {
            if (!campRunsWeek(id, week)) continue;
            const price = resolvePricing(getCamp(id), true);
            const min = weeklyMinimum(price);
            if (min === null) { tbd++; continue; }
            cost += min;
            maxCost += price.cost.perWeekMax ?? min;
        }
    }
    let text = cost === maxCost ? `$${cost.toLocaleString()}` : `$${cost.toLocaleString()}–$${maxCost.toLocaleString()} (option-dependent)`;
    if (tbd) text += ` + ${tbd} variable/TBD camp-week${tbd === 1 ? '' : 's'}`;
    return { cost, maxCost, tbd, text };
}

// Include the year, original IDs and unavailable assignments in historical exports.
function buildPlanTable(year = plannerYear) {
    const clean = value => String(value ?? '').replace(/[\t\r\n]/g, ' ');
    const lines = [['Season', 'Week', 'Camp', 'Camp ID', 'Town', 'Status'].join('\t')];
    const assignments = plannerState.plans[String(year)]?.assignments || {};
    const weeks = Array.from(new Set([...Object.keys(assignments), ...(year === seasonYear ? allSummerWeeks() : [])])).sort();
    weeks.forEach(week => {
        const ids = assignments[week] || [];
        if (!ids.length) lines.push([year, week, '', '', '', 'Unassigned'].join('\t'));
        ids.forEach(id => {
            const camp = getCamp(id);
            const status = !camp ? 'Unavailable ID; retained' : year !== seasonYear ? (year < seasonYear ? 'Historical saved assignment' : 'Other-season saved assignment') : campRunsWeek(id, week) ? 'Current confirmed dates' : 'Dates unconfirmed; retained';
            lines.push([year, week, camp?.name || '', id, camp?.location?.town || '', status].map(clean).join('\t'));
        });
    });
    return lines.join('\n');
}

function copyTextToClipboard(text) {
    if (navigator.clipboard?.writeText) {
        return navigator.clipboard.writeText(text).catch(() => legacyCopy(text));
    }
    return Promise.resolve(legacyCopy(text));
}

function legacyCopy(text) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
        ok = document.execCommand('copy');
    } catch (e) { /* fall through to prompt */ }
    ta.remove();
    if (!ok) {
        prompt('Copy this:', text);
    }
}

function plannerGridHtml(camps, weeks) {
    const head = `<tr>
        <th scope="col" class="planner-camp-col">Camp</th>
        ${weeks.map(w => `<th scope="col">${formatWeekShort(w)}</th>`).join('')}
    </tr>`;

    const rows = camps.map(camp => {
        const campWeeks = campCoveredWeeks(camp);
        const cells = weeks.map(week => {
            if (!campWeeks.has(week)) {
                return '<td class="cell-na"></td>';
            }
            const assigned = (plannerState.assignments[week] || []).includes(camp.id);
            return `
                <td class="${assigned ? 'cell-assigned' : 'cell-avail'}">
                    <button class="cell-btn" data-week="${week}" data-camp="${escapeAttr(camp.id)}"
                        aria-pressed="${assigned}"
                        aria-label="${assigned ? 'Remove' : 'Add'} ${escapeAttr(camp.name)}, week of ${formatWeekShort(week)}">${assigned ? '&check;' : '+'}</button>
                </td>`;
        }).join('');

        const meta = [escapeHtml(camp.location?.town || ''), escapeHtml(pricingText(resolvePricing(camp, true))), escapeHtml(weekendNotice(camp))].filter(Boolean).join(' &middot; ');
        const cue = compactCue(camp, true);

        return `<tr>
            <th scope="row" class="planner-camp-col">
                <button class="camp-title-btn" data-camp-id="${escapeAttr(camp.id)}">${escapeHtml(camp.name)}</button>
                <span class="planner-camp-meta">${meta}</span>${cue}
                <button class="unstar-btn" data-star-id="${escapeAttr(camp.id)}">Remove</button>
            </th>
            ${cells}
        </tr>`;
    }).join('');

    return `
        <div class="planner-grid-wrap">
            <table class="planner-grid">
                <thead>${head}</thead>
                <tbody>${rows}</tbody>
            </table>
        </div>`;
}

function plannerNoDatesHtml(camps) {
    const hasSchedules = camps.some(camp => factPresent(camp.dates?.sessionLength));
    const items = camps.map(camp => `
        <li>
            <button class="camp-title-btn" data-camp-id="${escapeAttr(camp.id)}">${escapeHtml(camp.name)}</button>
            <span class="planner-camp-meta">${escapeHtml(camp.location?.town || '')} &middot; ${escapeHtml(camp.dates?.sessionLength || `Check website for ${seasonYear} dates`)}</span>
            <button class="unstar-btn" data-star-id="${escapeAttr(camp.id)}">Remove</button>
        </li>`).join('');
    return `
        <div class="planner-no-dates">
            <h3>${hasSchedules ? 'Schedules outside the weekly grid' : 'Dates unknown'}</h3>
            <p>These camps need more scheduling detail to appear on the grid. Check each listing for dates.</p>
            <ul>${items}</ul>
        </div>`;
}

// ----- Map view (Leaflet, lazy-loaded on first open) -----

const AMHERST_CENTER = [42.3732, -72.5199];
let mapInstance = null;
let markerLayer = null;
let leafletLoading = null;
let mapRenderPending = null;

function loadScript(src) {
    return new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = src;
        s.onload = resolve;
        s.onerror = () => { s.remove(); reject(new Error(`Failed to load ${src}`)); };
        document.head.appendChild(s);
    });
}

function loadStyle(href) {
    if (document.querySelector(`link[href="${href}"]`)) return;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    document.head.appendChild(link);
}

function mapDependenciesReady() {
    return typeof L !== 'undefined' && typeof L.markerClusterGroup === 'function';
}

function loadLeaflet() {
    if (mapDependenciesReady()) return Promise.resolve();
    if (leafletLoading) return leafletLoading;
    leafletLoading = (async () => {
        loadStyle('vendor/leaflet/leaflet.css');
        loadStyle('vendor/leaflet.markercluster/MarkerCluster.css');
        loadStyle('vendor/leaflet.markercluster/MarkerCluster.Default.css');
        if (typeof L === 'undefined') await loadScript('vendor/leaflet/leaflet.js');
        if (typeof L.markerClusterGroup !== 'function') await loadScript('vendor/leaflet.markercluster/leaflet.markercluster.js');
        if (!mapDependenciesReady()) throw new Error('Map dependencies unavailable');
    })().catch(error => {
        leafletLoading = null; // A failed request must not poison the next retry.
        throw error;
    });
    return leafletLoading;
}

function showMapStatus(message = '', retry = false) {
    const status = document.getElementById('map-status');
    if (status) status.hidden = !message;
    const text = document.getElementById('map-status-text');
    if (text) text.textContent = message;
    const button = document.getElementById('retry-map');
    if (button) button.hidden = !retry;
}

function renderMap() {
    const mapEl = document.getElementById('map');
    if (!mapEl) return;
    const empty = document.getElementById('map-empty');
    const note = document.getElementById('map-unmapped');
    if (empty) empty.hidden = filteredCamps.length > 0;
    if (note) note.textContent = '';
    mapEl.hidden = filteredCamps.length === 0;
    if (!filteredCamps.length) {
        if (markerLayer) markerLayer.clearLayers();
        showMapStatus();
        return;
    }

    if (!mapDependenciesReady()) {
        mapEl.hidden = true;
        showMapStatus('Loading map…');
        // Share a single load/render continuation across rapid filter/view changes.
        if (!mapRenderPending) {
            mapRenderPending = loadLeaflet().then(() => {
                mapRenderPending = null;
                if (currentView === 'map') renderMap(); // Use the latest filters.
            }, () => {
                mapRenderPending = null;
                if (currentView === 'map' && filteredCamps.length) {
                    showMapStatus('Map failed to load. You can retry without refreshing the page.', true);
                }
            });
        }
        return;
    }

    showMapStatus();
    try {
        if (!mapInstance) {
            mapEl.innerHTML = '';
            mapInstance = L.map('map');
            L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
                maxZoom: 18,
                attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
            }).addTo(mapInstance);
            markerLayer = L.markerClusterGroup({ maxClusterRadius: 45 });
            mapInstance.addLayer(markerLayer);
        }
        mapInstance.invalidateSize();
        markerLayer.clearLayers();
        const bounds = [];
        const unmapped = [];
        filteredCamps.forEach(camp => {
            const { lat, lng } = camp.location || {};
            if (lat == null || lng == null) {
                unmapped.push(camp.name);
                return;
            }
            const approximate = camp.location.geo?.approximate;
            const marker = approximate
                ? L.circleMarker([lat, lng], {
                    radius: 8, color: '#d97706', weight: 2,
                    fillColor: '#fbbf24', fillOpacity: 0.5
                })
                : L.marker([lat, lng]);
            marker.bindPopup(mapPopupHtml(camp, approximate));
            markerLayer.addLayer(marker);
            bounds.push([lat, lng]);
        });
        if (bounds.length) mapInstance.fitBounds(bounds, { padding: [30, 30], maxZoom: 13 });
        else mapInstance.setView(AMHERST_CENTER, 10);
        if (note && unmapped.length) {
            const shown = unmapped.slice(0, 3).join(', ');
            const more = unmapped.length > 3 ? `, and ${unmapped.length - 3} more` : '';
            note.textContent = `${unmapped.length} camp${unmapped.length !== 1 ? 's' : ''} `
                + `couldn't be placed on the map (no location data): ${shown}${more}.`;
        }
    } catch (error) {
        // Dispose any partial construction so retry never reuses a broken map.
        if (mapInstance) mapInstance.remove();
        mapInstance = null;
        markerLayer = null;
        mapEl.innerHTML = '';
        mapEl.hidden = true;
        showMapStatus('Map could not be displayed. You can retry without refreshing the page.', true);
    }
}

function mapPopupHtml(camp, approximate) {
    return seasonalMapPopup(camp, approximate);
}

let lastFocusedBeforeModal = null;

function openModal(camp, preserveHash = false) {
    const html = createModalContent(camp);
    modalBody.innerHTML = html;
    modal.hidden = false;
    document.body.classList.add('modal-open');
    if (!preserveHash) history.replaceState(null, '', location.pathname + location.search + '#' + camp.id);
    // Move focus into the dialog; return it on close
    lastFocusedBeforeModal = document.activeElement;
    modalClose.focus();
}

function closeModal() {
    modal.hidden = true;
    document.body.classList.remove('modal-open');
    if (location.hash) {
        history.replaceState(null, '', location.pathname + location.search);
    }
    if (lastFocusedBeforeModal?.isConnected) {
        lastFocusedBeforeModal.focus();
    }
    lastFocusedBeforeModal = null;
}

function createModalContent(camp) {
    return seasonalModalContent(camp);
}

function escapeHtml(text) {
    if (!text) return '';
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}

// For interpolation inside double-quoted HTML attributes
function escapeAttr(text) {
    return escapeHtml(text).replace(/"/g, '&quot;');
}

// Known cost -> "$350/week" or "Free"; unknown (null) -> null so callers show TBD
function formatCost(perWeek, suffix = '/week') {
    if (perWeek == null) return null;
    return perWeek === 0 ? 'Free' : `$${perWeek}${suffix}`;
}

// "6-12 yrs" (either bound may be "?"); null when no ages are known
function ageRangeText(camp) {
    const { min, max } = camp.ages || {};
    if (!Number.isFinite(min) && !Number.isFinite(max)) return null;
    return `${Number.isFinite(min) ? min : '?'}–${Number.isFinite(max) ? max : '?'} yrs`;
}

// Category tag spans for a camp; limit caps how many are shown (cards use 2)
function categoryTagsHtml(camp, limit = Infinity) {
    return (camp.category || []).slice(0, limit)
        .map(id => categoryById.get(id))
        .filter(Boolean)
        .map(cat => `<span class="camp-tag category">${escapeHtml(cat.name)}</span>`)
        .join('');
}

function formatDate(dateStr) {
    if (!dateStr) return '';
    // If it looks like YYYY-MM-DD, format it nicely
    if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
        return parseISODate(dateStr).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
    }
    // Otherwise return as-is (supports "February 2026", "Early January", etc.)
    return dateStr;
}

// ----- Seasonal facts: accepted Y01-S field-level contract -----
function validISODate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const [year, month, day] = value.split('-').map(Number);
    if (year < 2000 || year > 2100) return false;
    const date = new Date(year, month - 1, day);
    return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
}

function configureSeason(data) {
    const explicit = Object.prototype.hasOwnProperty.call(data, 'seasonYear');
    if (explicit && (!Number.isInteger(data.seasonYear) || data.seasonYear < 2000 || data.seasonYear > 2100)) throw new Error('Invalid seasonYear');
    seasonYear = explicit ? data.seasonYear : 2026;
    plannerYear = seasonYear;
    // Legacy UI reading is explicitly attributed to 2026, independent of edit date.
    for (const camp of allCamps) {
        for (const week of camp.dates?.weeks || []) {
            if (!validISODate(week) || Number(week.slice(0, 4)) !== seasonYear) throw new Error('Current dates do not match the dataset season');
        }
    }
    idAliases = new Map(Object.entries(data.aliases || {}).filter(([from, to]) => typeof from === 'string' && from.length > 0 && typeof to === 'string' && to.length > 0));
    const heading = document.getElementById('season-heading');
    if (heading) heading.textContent = `Planning for ${seasonYear}`;
    const note = document.getElementById('season-filter-note');
    if (note) note.textContent = `Age, aid, price, care and description search use ${seasonYear} or previous-season facts by default. Weekly caps match the lowest weekly option; higher options may cost more. Weeks and planner availability/costs always use ${seasonYear}. Name, organization and town search work in either mode.`;
    const strictLabel = document.getElementById('current-only-label');
    if (strictLabel) strictLabel.textContent = `${seasonYear} info only`;
    const archiveNote = document.getElementById('archive-limitations');
    if (archiveNote) archiveNote.hidden = false;
}

// Optional alias map is infrastructure only; D02 IDs are not merged or chosen here.
function resolveCampId(id) {
    const original = id;
    const seen = new Set();
    while (idAliases.has(id)) {
        if (seen.has(id)) return original;
        seen.add(id);
        id = idAliases.get(id);
    }
    return id;
}
function getCamp(id) { return campById.get(resolveCampId(id)); }
function valueAt(object, path) { return path.split('.').reduce((value, key) => value?.[key], object); }
function currentEligible(camp) {
    const useful = block => Object.keys(FIELD_LABELS).some(path => factPresent(valueAt(block, path)) || block?.confirmedAbsent?.includes(path));
    return useful(camp) || (camp.lastSeason?.year === seasonYear - 1 && useful(camp.lastSeason));
}
function factPresent(value) {
    if (value == null) return false;
    if (typeof value === 'string') return value.trim().length > 0;
    if (typeof value === 'number') return Number.isFinite(value);
    if (Array.isArray(value)) return value.length > 0;
    if (typeof value === 'object') return Object.keys(value).length > 0;
    return typeof value === 'boolean';
}
// Reviewed 2027 conflicts. Hartsbrook has a school-wide notice only.
// Nike changed eligibility and formats. Old program details are misleading.
// Keep the archive intact and allow any subsequently confirmed fields.
const currentOnlyListings2027 = new Set([
    'hartsbrook-farm-camp', 'hartsbrook-creativity-camp',
    'hartsbrook-fiddle-camp', 'hartsbrook-cooking-camp',
    'nike-basketball-amherst-college'
]);
function fallbackSeason(camp) {
    if (seasonYear === 2027 && currentOnlyListings2027.has(camp.id)) return null;
    return seasonYear > 2000 && camp.lastSeason?.year === seasonYear - 1 ? camp.lastSeason : null;
}
function resolveField(camp, path) {
    const value = valueAt(camp, path);
    if (factPresent(value)) return { state: 'current', year: seasonYear, value, absent: false };
    if (camp.confirmedAbsent?.includes(path)) return { state: 'current', year: seasonYear, value: null, absent: true };
    // A new schedule can be prose only (e.g. Norwich). Old starts or
    // uniform durations must never fill holes in a new schedule.
    const schedule = ['dates.weeks', 'dates.weeksPerSession', 'dates.sessionLength'];
    const currentSchedule = schedule.includes(path) && (
        factPresent(camp.dates?.weeks) || factPresent(camp.dates?.sessionLength) ||
        (seasonYear === 2027 && camp.id === 'forest-park-zoo-camp' && factPresent(camp.notes))
    );
    const history = currentSchedule ? null : fallbackSeason(camp);
    if (history) {
        const previous = valueAt(history, path);
        if (factPresent(previous)) return { state: 'historical', year: history.year, value: previous, absent: false };
        if (history.confirmedAbsent?.includes(path)) return { state: 'historical', year: history.year, value: null, absent: true };
    }
    return { state: 'unknown', year: seasonYear, value: null, absent: false };
}

// Canonical paths match Python ABSENCE_PATHS; sessionPrice is atomic evidence.
const FIELD_LABELS = {
    'cost.perWeek': 'Weekly price', 'cost.perWeekMin': 'Weekly price minimum', 'cost.perWeekMax': 'Weekly price maximum',
    'cost.sessionPrice': 'Session price', 'cost.notes': 'Price details', 'cost.financialAid': 'Financial aid',
    'dates.weeks': 'Sessions', 'dates.hours': 'Regular hours', 'dates.extendedCare': 'Extended care',
    'dates.sessionLength': 'Session length', 'dates.weeksPerSession': 'Weeks per session',
    'registration.opens': 'Registration opens', 'registration.deadline': 'Registration deadline',
    'ages.min': 'Minimum age', 'ages.max': 'Maximum age', description: 'Overview', notes: 'Eligibility / program notes', waitlist: 'Waitlist status'
};
const PRICE_PATHS = ['cost.perWeek', 'cost.perWeekMin', 'cost.perWeekMax', 'cost.sessionPrice', 'cost.notes'];
function resolvedValue(camp, path, strict = false) {
    const r = resolveField(camp, path);
    return r.absent || (strict && r.state !== 'current') ? null : r.value;
}
// Select the price group first: current notes alone suppress every old headline.
function resolvePricing(camp, strict = false) {
    const current = PRICE_PATHS.some(path => factPresent(valueAt(camp, path)));
    const block = current ? camp : strict ? null : fallbackSeason(camp);
    const cost = {}, fields = [];
    if (block) for (const path of PRICE_PATHS) {
        if (camp.confirmedAbsent?.includes(path) || block.confirmedAbsent?.includes(path)) continue;
        const value = valueAt(block, path);
        if (factPresent(value)) { cost[path.split('.')[1]] = value; fields.push(path); }
    }
    // A blocked endpoint must not create a partial historical range.
    if (!Number.isFinite(cost.perWeekMin) || !Number.isFinite(cost.perWeekMax)) {
        delete cost.perWeekMin; delete cost.perWeekMax;
        for (const path of ['cost.perWeekMin', 'cost.perWeekMax']) {
            const i = fields.indexOf(path); if (i >= 0) fields.splice(i, 1);
        }
    }
    return { cost, fields, year: current ? seasonYear : fields.length ? block.year : undefined, state: current ? 'current' : fields.length ? 'historical' : 'unknown' };
}
function weeklyMinimum(price) {
    const value = price.cost.perWeek ?? price.cost.perWeekMin;
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
function amountRange(min, max) {
    if (min === max) return min === 0 ? 'Free' : `$${min.toLocaleString()}`;
    return `$${min.toLocaleString()}–$${max.toLocaleString()}`;
}
function pricingText(price) {
    const c = price.cost, parts = [];
    if (Number.isFinite(c.perWeek)) parts.push(formatCost(c.perWeek));
    else if (Number.isFinite(c.perWeekMin) && Number.isFinite(c.perWeekMax)) parts.push(`${amountRange(c.perWeekMin, c.perWeekMax)}${c.perWeekMax === 0 ? '' : '/week'}`);
    if (c.sessionPrice) parts.push(`${amountRange(c.sessionPrice.min, c.sessionPrice.max)} / ${c.sessionPrice.basis}`);
    return parts.join('; ') || (c.notes ? 'Variable pricing — see details' : 'Price not available');
}
function negativeFactText(path) {
    if (path === 'dates.extendedCare') return 'No extended care';
    if (path === 'cost.financialAid') return 'No financial aid';
    if (path === 'waitlist') return 'No waitlist reported';
    return `No ${String(FIELD_LABELS[path] || path).toLowerCase()} reported`;
}
function waitlistText(value) {
    if (value === false) return 'No waitlist reported';
    if (value === true) return 'Waitlist reported; contact provider';
    if (typeof value === 'string') return value;
    if (value && typeof value === 'object') return [typeof value.status === 'string' && value.status.trim() ? `Status: ${value.status}` : '', value.notes].filter(v => typeof v === 'string' && v.trim()).join('; ') || 'Availability uncertain; contact provider';
    return 'Availability unknown';
}
function sessionDates(value, compact = false) {
    const weeks = value.filter(validISODate).sort();
    if (!weeks.length) return 'Dates not available';
    if (compact && weeks.length === 1) return `1 session start (${formatWeekShort(weeks[0])})`;
    return compact ? `${weeks.length} session starts (${formatWeekShort(weeks[0])} – ${formatWeekShort(weeks[weeks.length - 1])})` : weeks.map(formatDate).join('; ');
}
function factText(path, value) {
    if (path === 'waitlist') return waitlistText(value);
    if (path === 'cost.perWeek') return formatCost(value) || 'Price not available';
    if (path === 'dates.extendedCare' && value === false) return 'No extended care';
    if (path === 'cost.financialAid') return value === true ? 'Financial aid available' : value === false ? 'No financial aid' : String(value);
    if (path === 'dates.weeks') return sessionDates(value);
    if (path.startsWith('registration.')) return formatDate(value);
    return typeof value === 'object' ? 'Details require provider confirmation' : String(value);
}
function fieldDisplayHtml(camp, path) {
    const r = resolveField(camp, path);
    return r.state === 'unknown' ? '' : escapeHtml(r.absent ? negativeFactText(path) : factText(path, r.value));
}
function matchesCost(camp, cap, strict = false) {
    const min = weeklyMinimum(resolvePricing(camp, strict));
    return min !== null && min <= cap;
}
function careMatches(camp, kind, strict = false) {
    const predicate = kind === 'early' ? hasEarlyDropoff : hasLatePickup;
    return ['hours', 'extendedCare'].map(key => ({ key, ...resolveField(camp, `dates.${key}`) }))
        .filter(r => !r.absent && r.state !== 'unknown' && (!strict || r.state === 'current') &&
            typeof r.value === 'string' && predicate({ dates: { [r.key]: r.value } }));
}
function careBadges(camp, strict = currentOnlyCheckbox.checked) {
    return [['early', 'Early drop-off'], ['late', 'Late pickup (4pm+)']].map(([kind, label]) =>
        careMatches(camp, kind, strict).length ? `<span class="badge badge-early">${label}</span>` : '').join('');
}
// Each surface records only the facts it actually renders, then emits its footer.
function seasonalView(camp) {
    const used = new Map(), strict = currentOnlyCheckbox.checked;
    const record = (path, year) => used.set(path, year);
    const get = path => {
        const r = resolveField(camp, path);
        if (r.state === 'unknown' || (strict && r.state !== 'current')) return null;
        record(path, r.year); return r;
    };
    const field = (path, label = true, compact = false) => {
        const r = resolveField(camp, path);
        if (r.state === 'unknown' || (strict && r.state !== 'current')) return '';
        const text = r.absent ? negativeFactText(path) : path === 'dates.weeks' ? sessionDates(r.value, compact) : factText(path, r.value);
        if (compact && text.length > 85) return '';
        record(path, r.year);
        return `${label ? `<strong>${FIELD_LABELS[path]}:</strong> ` : ''}${escapeHtml(text)}`;
    };
    const ages = () => {
        const lo = get('ages.min'), hi = get('ages.max');
        const min = lo?.value, max = hi?.value;
        const text = ageRangeText({ages:{min,max}});
        const detailedAges = Number.isFinite(min) && !hi && factPresent(camp.notes);
        const parts = detailedAges ? [`Minimum age ${min} · See program ages`] :
            text ? [`Ages ${escapeHtml(text.replace(' yrs',''))}`] : [];
        if (lo?.absent) parts.push(escapeHtml(negativeFactText('ages.min')));
        if (hi?.absent) parts.push(escapeHtml(negativeFactText('ages.max')));
        return parts.join('; ');
    };
    const price = (full = false) => {
        const p = resolvePricing(camp, strict);
        p.fields.filter(path => full || path !== 'cost.notes' || !Number.isFinite(weeklyMinimum(p)) && !p.cost.sessionPrice).forEach(path => record(path, p.year));
        return escapeHtml(pricingText(p)) + (full && p.cost.notes ? `<p class="camp-qualification">${escapeHtml(p.cost.notes)}</p>` : '');
    };
    const footer = () => {
        const years = [...new Set(used.values())].filter(Number.isInteger).sort();
        if (!years.length) return '';
        const breakdown = years.length > 1 ? `<details><summary>Information by year</summary>${[...years].reverse().map(year => `<p>${year}: ${escapeHtml([...used].filter(([, y]) => y === year).map(([path]) => FIELD_LABELS[path].toLowerCase()).join(', '))}</p>`).join('')}</details>` : '';
        return `<div class="season-attribution">Info from ${years.join(', ')}${breakdown}</div>`;
    };
    // A published session description may be the only timing information.
    const sessions = (compact = false) => {
        const dates = field('dates.weeks', !compact, compact);
        if (dates) return dates;
        if (factPresent(camp.dates?.sessionLength)) {
            return compact ? field('dates.sessionLength', false) : '';
        }
        return 'Dates not available';
    };
    return {field, ages, price, footer, sessions};
}
function compactCue(camp, strict = currentOnlyCheckbox.checked) {
    const pricing = resolvePricing(camp, strict);
    const notes = resolvedValue(camp, 'notes', strict);
    const longCare = ['dates.hours','dates.extendedCare'].some(path => String(resolvedValue(camp,path,strict) || '').length > 85);
    return pricing.cost.notes || notes || longCare ? `<button class="camp-title-btn details-cue" data-camp-id="${escapeAttr(camp.id)}">See details for price/age restrictions${longCare ? ' and care' : ''}</button>` : '';
}
function seasonalCampCard(camp) {
    const v = seasonalView(camp);
    const optional = ['notes','description','dates.hours','dates.extendedCare','cost.financialAid'].map(path => {
        const text = v.field(path, !['description','notes','cost.financialAid'].includes(path));
        return text ? `<p class="camp-season-detail">${text}</p>` : '';
    }).join('');
    const registration = factPresent(camp.registration?.opens) ? v.field('registration.opens') : '';
    const ages = v.ages(), price = v.price(true);
    return `<article class="camp-card"><div class="camp-card-header">${createStarButton(camp)}
        <h3><button class="camp-title-btn" data-camp-id="${escapeAttr(camp.id)}">${escapeHtml(camp.name)}</button></h3>
        <p class="camp-organization">${escapeHtml(camp.organization || '')}</p></div>
        <div class="camp-card-body"><div class="camp-meta"><div class="camp-price">${price}</div><span>${escapeHtml(camp.location?.town || 'Location TBD')}</span></div>
        ${ages ? `<p>${ages}</p>` : ''}${optional}${registration ? `<p>${registration}</p>` : ''}
        <div class="camp-badges">${careBadges(camp)}</div><div class="camp-tags">${categoryTagsHtml(camp, 2)}</div>${v.footer()}</div></article>`;
}
function seasonalCampRow(camp) {
    const v = seasonalView(camp);
    const price = v.price(), ages = v.ages();
    const dates = v.sessions(true);
    const care = ['dates.hours','dates.extendedCare'].map(path => v.field(path, true, true)).filter(Boolean).join('<br>');
    return `<tr data-camp-id="${escapeAttr(camp.id)}"><td class="star-col">${createStarButton(camp)}</td>
        <td><strong><button class="camp-title-btn" data-camp-id="${escapeAttr(camp.id)}">${escapeHtml(camp.name)}</button></strong><br><span class="camp-row-org">${escapeHtml(camp.organization || '')}</span>${compactCue(camp)}</td>
        <td>${price}</td><td>${ages || 'Ages not available'}</td><td>${escapeHtml(camp.location?.town || 'TBD')}</td><td>${dates}${care ? `<br>${care}` : ''}${v.footer()}</td></tr>`;
}
function seasonalMapPopup(camp, approximate) {
    const v = seasonalView(camp);
    const content = [v.ages(),v.price(),v.field('dates.hours',true,true),v.field('dates.extendedCare',true,true)].filter(Boolean).join('<br>');
    return `<div class="map-popup"><strong>${escapeHtml(camp.name)}</strong><br>${escapeHtml(camp.location?.town || '')}<br>${content}${compactCue(camp)}
        ${approximate ? '<br><em>Approximate location (town center)</em>' : ''}
        <br><button class="map-details-btn" data-camp-id="${escapeAttr(camp.id)}">View details</button>${v.footer()}</div>`;
}
function seasonalModalContent(camp) {
    const v = seasonalView(camp);
    const section = (title, content) => content ? `<section class="modal-section"><h3>${title}</h3>${content}</section>` : '';
    const rows = paths => paths.map(path => v.field(path)).filter(Boolean).map(text => `<p>${text}</p>`).join('');
    const rawUrl = camp.registration?.url || camp.source?.url || '';
    const url = /^https?:\/\//i.test(rawUrl) ? escapeAttr(rawUrl) : '#';
    const early = careMatches(camp,'early',currentOnlyCheckbox.checked).length ? '<p><strong>Early drop-off:</strong> Available</p>' : '';
    const ages = v.ages();
    const sessionDatesText = v.sessions();
    const weekend = weekendNotice(camp);
    const body = section('Age range & eligibility', (ages ? `<p>${ages}</p>` : '') + rows(['notes'])) +
        section('Cost & Financial Aid', `<div class="modal-price">${v.price(true)}</div>${rows(['cost.financialAid'])}`) +
        section('Dates, Hours & Extended Care', (sessionDatesText ? `<p>${sessionDatesText}</p>` : '') + (weekend ? `<p>${escapeHtml(weekend)}</p>` : '') + rows(['dates.sessionLength','dates.weeksPerSession','dates.hours','dates.extendedCare']) + early) +
        section('Registration',rows(['registration.opens','registration.deadline'])) +
        section('Program overview',rows(['description','waitlist']));
    return `<div class="modal-header">${createStarButton(camp)}<h2>${escapeHtml(camp.name)}</h2><p class="organization">${escapeHtml(camp.organization || '')}</p></div>${body}
        <div class="modal-section"><h3>Location</h3><p>${escapeHtml([camp.location?.town,camp.location?.address].filter(Boolean).join(' — '))}</p></div>
        <div class="modal-tags">${categoryTagsHtml(camp)}</div><p>Confirm details with the camp before registering.</p>
        <a href="${url}" target="_blank" rel="noopener" class="modal-link">Visit Camp Website</a>
        <details class="source-details"><summary>About the source</summary><p>Source last verified: ${escapeHtml(camp.source?.lastVerified || 'Unknown')}. This date does not verify every field or a new season.</p></details>${v.footer()}`;
}
function renderNotices() {
    const container = document.getElementById('app-notices');
    if (!container) return;
    let html = archiveHandoffHtml();
    if (Object.prototype.hasOwnProperty.call(plannerState.recovery, 'unreadableV2')) html += '<p>The saved v2 plan could not be read. Its complete original text is in Export recovery copy.</p>';
    if (!storageNotice && Object.prototype.hasOwnProperty.call(plannerState.recovery, 'unreadableV2')) html += '<button id="export-recovery" class="btn-secondary">Export recovery copy</button>';
    if (storageNotice) html += `<p>${escapeHtml(storageNotice)} <button id="retry-storage" class="btn-secondary">Retry saving</button> <button id="export-recovery" class="btn-secondary">Export recovery copy</button></p>`;
    if (linkNotice) html += `<p>${escapeHtml(linkNotice)}</p>`;
    if (pendingPlanImport) {
        const incoming = pendingPlanImport;
        const count = Object.values(incoming.assignments).reduce((sum, ids) => sum + ids.length, 0);
        html += `<div class="import-preview"><h2>Shared plan preview</h2><p>${count} dated assignments; ${incoming.stars.length} saved camps. Seasons: ${incoming.years.join(', ') || 'unknown'}. ${incoming.years.some(y => y !== seasonYear) ? 'Historical assignments stay separate from the current plan.' : ''} Existing plans will be kept.</p>
            ${incoming.issues.length ? `<p>${incoming.issues.length} entries need attention:</p><ul>${incoming.issues.map(issue => `<li>${escapeHtml(issue.entry)}: ${escapeHtml(issue.reason)}</li>`).join('')}</ul>` : ''}
            <p><a href="${escapeAttr(incoming.originalLink)}">Original shared link</a></p>
            <button id="accept-plan-import" class="btn-primary">Merge shared plan and keep existing entries</button> <button id="dismiss-plan-import" class="btn-secondary">Keep current plan</button></div>`;
    }
    container.innerHTML = html;
    container.hidden = !html;
}

function missingArchiveIds() {
    const ids = new Set(plannerState.starred);
    for (const plan of Object.values(plannerState.plans)) for (const values of Object.values(plan.assignments || {})) values.forEach(id => ids.add(id));
    if (pendingPlanImport) {
        pendingPlanImport.stars.forEach(id => ids.add(id));
        Object.values(pendingPlanImport.assignments).forEach(values => values.forEach(id => ids.add(id)));
    }
    const hash = location.hash.slice(1);
    if (hash && hash !== 'suggest-form') ids.add(hash);
    return [...ids].filter(id => !getCamp(id));
}
function refreshArchiveHandoffs() {
    for (const id of missingArchiveIds()) if (!archiveHandoffs.has(id)) requestArchiveHandoff(id);
}
async function requestArchiveHandoff(id) {
    archiveHandoffs.set(id, { status: 'loading' });
    renderNotices();
    try {
        const found = await ArchiveData.lookup(resolveCampId(id));
        archiveHandoffs.set(id, found ? { status: 'found', ...found } : { status: 'unknown' });
    } catch (error) { archiveHandoffs.set(id, { status: 'error' }); }
    renderNotices();
}
function archiveHandoffHtml() {
    return missingArchiveIds().map(id => {
        const result = archiveHandoffs.get(id);
        const text = result?.status === 'found' ? `${result.camp.name} — historical ${result.year} listing.`
            : result?.status === 'error' ? 'Archive could not be loaded.'
            : result?.status === 'unknown' ? 'No matching archived listing found.' : 'Looking for archived information…';
        return `<p>Saved or linked ID: <strong>${escapeHtml(id)}</strong>. ${escapeHtml(text)} <a href="${escapeAttr(ArchiveData.link(resolveCampId(id), result?.year ?? null))}">Open archive</a>. Entries and original links are retained; use the planner’s Export recovery copy.
            ${['error', 'unknown'].includes(result?.status) ? `<button class="btn-secondary" data-archive-retry="${escapeAttr(id)}">Retry archive lookup</button>` : ''}</p>`;
    }).join('');
}
document.addEventListener('click', event => {
    const button = event.target.closest('[data-archive-retry]');
    if (button) requestArchiveHandoff(button.dataset.archiveRetry);
});

// Start the app
document.addEventListener('DOMContentLoaded', init);
