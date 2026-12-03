'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {loadApp} = require('./fixtures/Y01-UI/harness');
(async () => {
    const a = loadApp({dataset:{seasonYear:2028,camps:[
        {id:'free',name:'Free',cost:{perWeek:0}}, {id:'absent',confirmedAbsent:['notes']},
        {id:'false',lastSeason:{year:2027,cost:{financialAid:false}}},
        {id:'retired',location:{town:'Hidden'},lastSeason:{year:2026,cost:{perWeek:1}}},
        {id:'metadata',registration:{url:'https://example.org'}}]}});
    assert.deepEqual(a.json('allCamps.map(c=>c.id)'),['free','absent','false']);
    assert.equal(a.run("getCamp('retired')"),undefined);
    // Exercise real init, not just test-harness setup: prune before filters/indexes.
    const initial = loadApp();
    initial.context.fetch=async path=>({ok:true,json:async()=>path==='data/camps.json'?{seasonYear:2028,totalCamps:2,camps:[{id:'live',name:'Live',location:{town:'Visible'},cost:{perWeek:0}},{id:'retired',name:'Old',location:{town:'Hidden'},lastSeason:{year:2026,description:'Old'}}]}:{categories:[]}});
    await initial.run('init()');
    assert.deepEqual(initial.json('allCamps.map(c=>c.id)'),['live']);
    assert.equal(initial.run("getCamp('retired')"),undefined);
    assert.equal(initial.element('results-count').textContent,'1 camp found');
    const calls=[];
    const manifest={schemaVersion:1,archives:[{seasonYear:2026,path:'data/2026/camps.json'},{seasonYear:2027,path:'data/2027/camps.json'}]};
    const data=year=>({seasonYear:year,totalCamps:1,aliases:{old:'retired'},camps:[{id:'retired',name:`Archived ${year}`,cost:{perWeek:900}}]});
    let fail=true;
    a.context.fetch=async path=>{calls.push(path); if(fail) throw Error('offline'); return {ok:true,json:async()=>path==='data/archives.json'?manifest:data(Number(path.split('/')[1]))};};
    assert.deepEqual(calls,[]); // no manifest loaded during normal browsing
    a.run("plannerState.starred=['retired','unknown']; plannerState.plans['2028']={assignments:{'2028-07-03':['retired']}};bindPlannerAssignments()");
    const saved=a.run('plannerExport()');
    await a.run("requestArchiveHandoff('retired')");
    assert.equal(a.run("archiveHandoffs.get('retired').status"),'error');
    assert.match(a.element('app-notices').innerHTML,/Retry archive lookup/);
    fail=false; await a.run("requestArchiveHandoff('retired')");
    assert.equal(a.run("archiveHandoffs.get('retired').year"),2027);
    assert.match(a.element('app-notices').innerHTML,/Archived 2027/);
    const found=await a.run("ArchiveData.lookup('old')");assert.equal(found.camp.id,'retired');
    const older=await a.run("ArchiveData.lookup('retired',2026)");assert.equal(older.year,2026);
    await a.run("requestArchiveHandoff('unknown')");
    assert.equal(a.run("archiveHandoffs.get('unknown').status"),'unknown');
    assert.equal(a.run('plannerExport()'),saved);assert.equal(a.run('planTotals().cost'),0);
    assert.equal(a.run("getCamp('retired')"),undefined);
    assert.throws(()=>a.run("ArchiveData.entries({schemaVersion:1,archives:[{seasonYear:2026,path:'../private'}]})"));
    // Test real historical viewer with isolated DOM and network.
    const elements=new Map(); const el=id=>{if(!elements.has(id))elements.set(id,{value:'',innerHTML:'',textContent:'',hidden:false,addEventListener(){}});return elements.get(id);};
    const context=vm.createContext({document:{getElementById:el},URLSearchParams,location:{search:'?id=old'},fetch:async path=>({ok:true,json:async()=>path==='data/archives.json'?manifest:data(Number(path.split('/')[1]))})});
    for(const file of ['js/archive-data.js','js/archive.js'])vm.runInContext(fs.readFileSync(file,'utf8'),context);
    await vm.runInContext('loadArchive()',context);
    assert.match(el('archive-results').innerHTML,/Archived 2027/);assert.match(el('archive-results').innerHTML,/ID: retired/);
    assert.doesNotMatch(el('archive-results').innerHTML,/Register|star-btn|Visit Camp Website/);
    el('archive-search').value='no match';vm.runInContext('renderArchive()',context);assert.match(el('archive-status').textContent,/0 historical/);
    const regressionFailures=[];
    async function regression(name, check) {
        try { await check(); console.log('PASS: '+name); }
        catch(error) { regressionFailures.push(name+': '+error.message); }
    }
    async function viewer(search) {
        const nodes=new Map();
        const node=id=>{if(!nodes.has(id))nodes.set(id,{value:'',innerHTML:'',textContent:'',hidden:false,addEventListener(){}});return nodes.get(id);};
        const page=vm.createContext({document:{getElementById:node},URLSearchParams,location:{search},fetch:async path=>({ok:true,json:async()=>path==='data/archives.json'?manifest:data(Number(path.split('/')[1]))})});
        for(const file of ['js/archive-data.js','js/archive.js'])vm.runInContext(fs.readFileSync(file,'utf8'),page);
        await vm.runInContext('loadArchive()',page);
        return {page,node};
    }
    await regression('F1 unavailable season keeps a working season selector and fallback link',async()=>{
        const {page,node}=await viewer('?season=2025&id=old');
        assert.match(node('archive-season').innerHTML,/value="2026"/);
        assert.match(node('archive-navigation').innerHTML,/Browse available archive seasons/);
        assert.match(node('archive-status').textContent,/unavailable/);
        node('archive-season').value='2026';await vm.runInContext('loadArchive()',page);
        assert.match(node('archive-results').innerHTML,/Archived 2026/);
        assert.equal(vm.runInContext('location.search',page),'?season=2025&id=old');
    });
    await regression('F4 sparse records omit empty metadata separators',async()=>{
        const {page}=await viewer('');
        for(const metadata of [{},{organization:'Org'},{location:{town:'Town'}}]) {
            page.sparse={id:'sparse',name:'Sparse',...metadata};
            assert.doesNotMatch(vm.runInContext('archiveCard(sparse,2026)',page),/<p>[^<]* · [^<]*<\/p>/);
        }
    });
    await regression('F4 missing hash uses the archive handoff as its single notice',async()=>{
        const missing=loadApp({url:'http://localhost/#retired'});
        missing.context.fetch=async path=>({ok:true,json:async()=>path==='data/camps.json'?{seasonYear:2028,totalCamps:0,camps:[]}:path==='data/categories.json'?{categories:[]}:path==='data/archives.json'?manifest:data(Number(path.split('/')[1]))});
        await missing.run('init()');await missing.run("requestArchiveHandoff('retired')");
        assert.match(missing.element('app-notices').innerHTML,/Archived 2027/);
        assert.doesNotMatch(missing.element('app-notices').innerHTML,/is unavailable/);
        assert.equal(missing.context.location.hash,'#retired');
    });
    if(regressionFailures.length) throw Error(regressionFailures.join('\n'));
    console.log('PASS: U03b retention, lazy lookup/retry, newest season, aliases, recovery preservation, totals and read-only viewer');
})().catch(error=>{console.error(error);process.exitCode=1;});
