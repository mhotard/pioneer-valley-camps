/* Read-only historical viewer. Never reads or writes planner storage. */
const archiveSeason = document.getElementById('archive-season');
const archiveSearch = document.getElementById('archive-search');
const archiveStatus = document.getElementById('archive-status');
const archiveResults = document.getElementById('archive-results');
const archiveRetry = document.getElementById('archive-retry');
const archiveParams = new URLSearchParams(location.search);
let archiveRecords = [];
let archiveYear;
let archiveSelectedId;
let archiveLoadVersion = 0;
const archiveFields = {
    'ages.min': 'Minimum age', 'ages.max': 'Maximum age',
    'dates.weeks': 'Session start dates', 'dates.hours': 'Hours', 'dates.extendedCare': 'Extended care',
    'dates.sessionLength': 'Session length', 'dates.weeksPerSession': 'Weeks per session',
    'cost.perWeek': 'Weekly price (USD)', 'cost.perWeekMin': 'Lowest weekly option (USD)', 'cost.perWeekMax': 'Highest weekly option (USD)',
    'cost.sessionPrice': 'Session price (USD)', 'cost.notes': 'Price qualifications', 'cost.financialAid': 'Financial aid',
    'registration.opens': 'Registration opened', 'registration.deadline': 'Registration deadline',
    description: 'Description', notes: 'Notes', waitlist: 'Historical waitlist status'
};
function archiveEscape(value) {
    return String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
function archiveValue(value) {
    if (typeof value === 'boolean') return value ? 'Yes' : 'No';
    if (Array.isArray(value)) return value.map(archiveValue).join(', ');
    if (value && typeof value === 'object') return Object.entries(value).map(([k, v]) => `${k}: ${archiveValue(v)}`).join('; ');
    return String(value ?? 'Unknown');
}
function archiveFacts(block) {
    return Object.entries(archiveFields).map(([path, label]) => {
        const value = path.split('.').reduce((v, key) => v?.[key], block);
        if (block.confirmedAbsent?.includes(path)) return `<dt>${label}</dt><dd>Confirmed absent in this season</dd>`;
        if (value == null || value === '' || (typeof value === 'object' && !Object.keys(value).length)) return '';
        return `<dt>${label}</dt><dd>${archiveEscape(archiveValue(value))}</dd>`;
    }).join('');
}
function archiveCard(camp, year) {
    const previous = camp.lastSeason;
    const metadata = [camp.organization, camp.location?.town].filter(Boolean).map(archiveEscape).join(' · ');
    return `<article class="camp-card archive-card" id="archive-${archiveEscape(camp.id)}"><h2>${archiveEscape(camp.name || camp.id)}</h2>
        ${metadata ? `<p>${metadata}</p>` : ''}<p><strong>Historical ${year} record</strong> · ID: ${archiveEscape(camp.id)}</p>
        <dl>${archiveFacts(camp) || '<dt>Seasonal information</dt><dd>No recorded facts for this season</dd>'}</dl>
        ${previous?.year ? `<details><summary>Older context from ${archiveEscape(previous.year)}</summary><dl>${archiveFacts(previous)}</dl></details>` : ''}
        <p><a href="${archiveEscape(ArchiveData.link(camp.id, year))}">Link to this historical record</a></p></article>`;
}
function renderArchive() {
    if (archiveYear === undefined) return;
    const query = archiveSearch.value.trim().toLowerCase();
    const requested = archiveParams.get('id');
    const chosen = archiveRecords.find(c => c.id === archiveSelectedId);
    const records = archiveRecords.filter(c => (!requested || !chosen || query || c.id === archiveSelectedId) &&
        [c.id, c.name, c.organization, c.location?.town, c.description, c.lastSeason?.description].join(' ').toLowerCase().includes(query));
    archiveStatus.textContent = `${records.length} historical ${records.length === 1 ? 'record' : 'records'} from ${archiveYear}.${requested && !chosen ? ` ID “${requested}” was not found in this season. The original ID is retained; search or choose another season.` : ''}`;
    document.getElementById('archive-navigation').innerHTML = requested ? `<a href="${archiveEscape(ArchiveData.link(null, archiveYear))}">Browse all records in this season</a>` : '';
    archiveResults.className = `camps-grid${records.length === 1 ? ' archive-single' : ''}`;
    archiveResults.innerHTML = records.map(c => archiveCard(c, archiveYear)).join('');
}
async function loadArchive() {
    const version = ++archiveLoadVersion;
    archiveRetry.hidden = true;
    archiveStatus.textContent = 'Loading historical records…';
    archiveResults.innerHTML = '';
    archiveYear = undefined;
    try {
        const entries = await ArchiveData.manifest();
        let year = archiveSeason.value || archiveParams.get('season');
        const id = archiveParams.get('id');
        if (!year && id) {
            const found = await ArchiveData.lookup(id);
            if (found) year = String(found.year);
        }
        if (version !== archiveLoadVersion) return;
        const available = entries.some(e => String(e.seasonYear) === year);
        archiveSeason.innerHTML = (year && !available ? '<option value="" disabled selected>Choose an available season</option>' : '') +
            entries.map(e => `<option value="${e.seasonYear}">${e.seasonYear}</option>`).join('');
        archiveSeason.value = available ? year : '';
        document.getElementById('archive-navigation').innerHTML = '<a href="archive.html">Browse available archive seasons</a>';
        if (year && !available) throw new Error('Requested archive season is unavailable');
        const entry = entries.find(e => String(e.seasonYear) === year) || entries[0];
        if (!entry) throw new Error('No historical archives are listed');
        const data = await ArchiveData.dataset(entry);
        if (version !== archiveLoadVersion) return;
        archiveYear = entry.seasonYear;
        archiveSeason.value = String(archiveYear);
        archiveRecords = data.camps;
        archiveSelectedId = id;
        // Archive aliases are local identity redirects; retain the original URL.
        if (id && !archiveRecords.some(c => c.id === id)) {
            const target = ArchiveData.alias(id, data.aliases);
            const found = archiveRecords.find(c => c.id === target);
            if (found) archiveSelectedId = found.id;
        }
        renderArchive();
    } catch (error) {
        if (version !== archiveLoadVersion) return;
        archiveStatus.textContent = `${error.message}. Your original link and ID are retained. Retry, or return to current camps and export your plan recovery copy.`;
        archiveRetry.hidden = false;
    }
}
archiveSeason.addEventListener('change', loadArchive);
archiveSearch.addEventListener('input', renderArchive);
archiveRetry.addEventListener('click', loadArchive);
loadArchive();
