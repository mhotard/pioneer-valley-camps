'use strict';
// Add controllable DOM/network/Leaflet edges to the accepted app VM harness.
// All filtering, event routing, loading and rendering logic comes from js/app.js.
const { loadApp, fixture } = require('../Y01-UI/harness');
function releaseApp(options = {}) {
    const a = loadApp(options), scripts = [], styles = [], listeners = new Map();
    const stats = { maps: 0, removes: 0, points: [], failCluster: false };
    const baseCreate = a.context.document.createElement;
    a.context.document.createElement = tag => {
        if (tag === 'script' || tag === 'link') return { tag, remove() { this.removed = true; } };
        return baseCreate(tag);
    };
    a.context.document.querySelector = selector => selector.startsWith('link[')
        ? styles.find(style => selector.includes(style.href)) || null : a.element(selector);
    a.context.document.head = { appendChild(node) { (node.tag === 'script' ? scripts : styles).push(node); } };
    a.context.document.addEventListener = (event, handler) => {
        if (!listeners.has(event)) listeners.set(event, []);
        listeners.get(event).push(handler);
    };
    function installCore() {
        a.context.L = {
            map() { stats.maps++; return { addLayer() {}, invalidateSize() {}, fitBounds() {}, setView() {}, remove() { stats.removes++; } }; },
            tileLayer() { return { addTo() {} }; },
            marker(point) { stats.points.push(point); return { bindPopup() {} }; },
            circleMarker(point) { stats.points.push(point); return { bindPopup() {} }; }
        };
    }
    function installCluster() {
        a.context.L.markerClusterGroup = () => {
            if (stats.failCluster) throw new Error('Synthetic map construction failure');
            return { clearLayers() { stats.points = []; }, addLayer() {} };
        };
    }
    function clickClosest(selector, value = {}) {
        const event = { target: { closest: s => s === selector ? value : null } };
        for (const handler of listeners.get('click') || []) handler(event);
    }
    async function flush() { for (let i = 0; i < 12; i++) await Promise.resolve(); }
    return { ...a, scripts, styles, stats, listeners, installCore, installCluster, clickClosest, flush, fixture };
}
module.exports = { releaseApp };
