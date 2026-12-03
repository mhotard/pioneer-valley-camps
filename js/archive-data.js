/* Shared, lazy archive access. No current data or planner mutation. */
const ArchiveData = (() => {
    let manifestPromise;
    const datasets = new Map();
    function entries(data) {
        if (!data || Object.keys(data).sort().join() !== 'archives,schemaVersion' || data.schemaVersion !== 1 || !Array.isArray(data.archives)) throw new Error('Invalid archive manifest');
        const years = new Set();
        for (const e of data.archives) {
            if (!e || Object.keys(e).sort().join() !== 'path,seasonYear' || !Number.isInteger(e.seasonYear) || e.seasonYear < 2000 || e.seasonYear > 2100 || years.has(e.seasonYear) || e.path !== `data/${e.seasonYear}/camps.json`) throw new Error('Unsafe archive entry');
            years.add(e.seasonYear);
        }
        return [...data.archives].sort((a, b) => b.seasonYear - a.seasonYear);
    }
    async function read(path) {
        const response = await fetch(path);
        if (!response.ok) throw new Error('Archive request failed');
        return response.json();
    }
    function manifest() {
        if (!manifestPromise) manifestPromise = read('data/archives.json').then(entries).catch(error => { manifestPromise = null; throw error; });
        return manifestPromise;
    }
    function alias(id, aliases = {}) {
        const original = id, seen = new Set();
        while (Object.prototype.hasOwnProperty.call(aliases, id)) {
            if (seen.has(id) || typeof aliases[id] !== 'string' || !aliases[id].trim()) return original;
            seen.add(id); id = aliases[id];
        }
        return id;
    }
    function dataset(entry) {
        if (!datasets.has(entry.path)) datasets.set(entry.path, read(entry.path).then(data => {
            if ((data.seasonYear ?? 2026) !== entry.seasonYear || !Array.isArray(data.camps) || data.totalCamps !== data.camps.length) throw new Error('Invalid archive dataset');
            const ids = new Set();
            for (const c of data.camps) {
                if (typeof c.id !== 'string' || !c.id.trim() || ids.has(c.id)) throw new Error('Invalid archive IDs');
                ids.add(c.id);
            }
            return data;
        }).catch(error => { datasets.delete(entry.path); throw error; }));
        return datasets.get(entry.path);
    }
    async function lookup(id, year = null) {
        for (const entry of await manifest()) {
            if (year !== null && entry.seasonYear !== year) continue;
            const data = await dataset(entry);
            const camp = data.camps.find(c => c.id === id) || data.camps.find(c => c.id === alias(id, data.aliases));
            if (camp) return { camp, year: entry.seasonYear };
        }
        return null;
    }
    function link(id, year = null) {
        const params = new URLSearchParams();
        if (year !== null) params.set('season', year);
        if (id) params.set('id', id);
        const query = params.toString();
        return 'archive.html' + (query ? '?' + query : '');
    }
    return { entries, manifest, dataset, lookup, link, alias };
})();
