// The drill screen in real Chromium at the kiosk's 1280x800: the header (tempo track, click volume, state-aware
// actions), Listen inside the drill, the result in the step strip's slot, pedals as any key, and the chosen-tempo
// test-out, through the real ScorePlayer -> LearnCoach -> LearnLab -> ExerciseRun -> outbox -> service path.
// Only hardware, roster/config, logging, and HTTP are replaced. Notation is engraved by OSMD.
import { beforeAll, afterAll, describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { pianoCoachFixture } from '../../../../../../../tests/_lib/pianoCoachFixture.mjs';
import { validateAssessment } from '../../../../portable/music/assessmentRecord.mjs';
import { PianoLearnCoachService } from '../../../../server/application/PianoLearnCoachService.mjs';
// A step where the hands join with no timed take yet opens playing its bars (LISTEN FIRST, 2026-12-02). These journeys are
// about the takes and the layout, so they stop it as a child would with Stop; the auto listen has its own specs.
const quietListen=async(page)=>{if(await page.locator('.piano-exercise-run[data-listening]').count()){await page.getByRole('button',{name:'Stop',exact:true}).click();await page.locator('.piano-exercise-run:not([data-listening])').waitFor();}};

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../../../../../..');
const require = createRequire(path.join(ROOT, 'frontend/package.json'));
const ARTIFACTS = path.join(ROOT, '.superpowers/2026-11-29-drill-layout');
const SCORE_ID = 'files:coach-journey.musicxml';
const STAVES = Number(process.env.DRILL_LAYOUT_STAVES || 0);
const melody = (staves) => `<?xml version="1.0"?><score-partwise version="3.1"><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1">${[1, 2].map((number) => `<measure number="${number}">${number === 1 ? `<attributes><divisions>1</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><staves>${staves}</staves><clef number="1"><sign>G</sign><line>2</line></clef>${staves === 2 ? '<clef number="2"><sign>F</sign><line>4</line></clef>' : ''}</attributes><direction><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>240</per-minute></metronome></direction-type><sound tempo="240"/></direction>` : ''}${Array.from({ length: staves }, (_, i) => i + 1).map((staff) => `${staff === 2 ? '<backup><duration>4</duration></backup>' : ''}${['C','D','E','F'].map((step) => `<note><pitch><step>${step}</step><octave>${staff === 1 ? 4 : 3}</octave></pitch><duration>1</duration><voice>${staff}</voice><type>quarter</type><staff>${staff}</staff></note>`).join('')}`).join('')}</measure>`).join('')}</part></score-partwise>`;
let xml = melody(1);
const stubs = [
 // The ceremony curtain reads the game registry only for the game gate; its lazy games are not part of Learn.
 [/browser\/gameRegistry\.js$/, `export const getGameEntry=()=>null;`],
 [/lib\/logging\/Logger\.js$/, `const L={}; for(const level of ['info','warn','error','debug','sampled']) L[level]=(event,data)=>{ (window.__logs??=[]).push({level,event,data,at:Date.now()}); }; L.child=()=>L; export default ()=>L; export const getLogger=()=>L;`],
 [/PianoKiosk\/PianoConfig\.jsx$/, `const config={ timezone:'America/Los_Angeles', keyboard:{startNote:21,endNote:108}, sheetmusic:{ defaultMode:'learn', learn:{ skipping:{ default:'open' }, certification:{ testOutFirst:false } } } }; export const usePianoKioskConfig=()=>({config}); export const usePianoKioskConfigOptional=()=>({config});`],
 [/PianoKiosk\/PianoUserContext\.jsx$/, `import {useSyncExternalStore} from 'react'; let user='learner4'; const subs=new Set(); const sub=f=>{subs.add(f);return()=>subs.delete(f)}; window.__profile=id=>{user=id;for(const f of subs)f()}; export const usePianoUser=()=>({currentUser:useSyncExternalStore(sub,()=>user,()=>user)});`],
 [/PianoKiosk\/PianoMidiContext\.jsx$/, `import {useSyncExternalStore} from 'react'; import {flushSync} from 'react-dom'; let notes=new Map();const subs=new Set(),events=new Set(),raws=new Set();window.__cc=(cc,v)=>{for(const f of raws)f({data:new Uint8Array([0xb0,cc,v])});};const sub=f=>{subs.add(f);return()=>subs.delete(f)}; const midi={connected:true,subscribe:f=>{events.add(f);return()=>events.delete(f)},subscribeRaw:f=>{raws.add(f);return()=>raws.delete(f)},pressNote:()=>{},releaseNote:()=>{},sendNoteAt:(note)=>{(window.__audio??=[]).push(note)},sendNoteOffAt:()=>{},sendPanic:()=>{}}; window.__hold=midis=>{const now=Date.now();const before=notes;flushSync(()=>{notes=new Map(midis.map(m=>[m,before.get(m)??{timestamp:now,velocity:80}]));for(const f of subs)f();});for(const midi of midis) if(!before.has(midi))for(const f of events)f({type:'note_on',note:midi,velocity:80,timeStamp:performance.now()});};export const usePianoMidi=()=>midi;export const usePianoMidiOptional=()=>midi;export const usePianoMidiNotes=()=>({activeNotes:useSyncExternalStore(sub,()=>notes,()=>notes),noteHistory:[],sustainPedal:false});`],
 [/PianoKiosk\/PianoBreadcrumbContext\.jsx$/, `export const usePianoBreadcrumb=()=>{};`],
 [/PianoKiosk\/usePianoPlayback\.js$/, `export const usePianoPlayback=()=>({setPlaying:()=>{}});`],
 [/PianoKiosk\/useReloadGuard\.js$/, `export default ()=>{};`],
 [/SheetMusic\/useMetronomeClick\.js$/, `export const useMetronomeClick=()=>{}; export default useMetronomeClick;`],
 [/lib\/api\.mjs$/, `export const DaylightAPI=(url,body={},method='GET')=>window.__request({url,body,method});export const DaylightAPIText=async()=>window.__xml;export const DaylightMediaPath=p=>p;export const DaylightImagePath=p=>p;export const ContentDisplayUrl=p=>p;export const DaylightHostPath=()=>'';export const DaylightStatusCheck=async()=>({});export const DaylightWebsocketSubscribe=()=>{};export const DaylightWebsocketUnsubscribe=()=>{};export const normalizeImageUrl=u=>u;`],
];
let browser, js, css;
beforeAll(async () => {
 const sheets = new Set(); const esbuild = require('esbuild');
 const bundle = await esbuild.build({ stdin:{ contents:`import React from 'react';import{createRoot}from'react-dom/client';import{MemoryRouter}from'react-router-dom';import ScorePlayer from './ScorePlayer.jsx';window.__mount=()=>{window.__root?.unmount();window.__root=createRoot(document.getElementById('root'));window.__root.render(<MemoryRouter><ScorePlayer score={{id:${JSON.stringify(SCORE_ID)},title:'Samsung Washing Machine Jingle',musicXml:window.__xml}}/></MemoryRouter>);};window.__mount();`, resolveDir: HERE, loader:'jsx' }, bundle:true,write:false,format:'iife',nodePaths:[path.resolve(HERE,'../../../../../../../frontend/node_modules')],jsx:'automatic',loader:{'.js':'jsx','.jsx':'jsx'},define:{'process.env.NODE_ENV':'"production"','import.meta.env':'{"MODE":"production","DEV":false,"PROD":true}'},logLevel:'silent', plugins:[{name:'io-only',setup(build){
  build.onResolve({filter:/\.(scss|css)$/},args=>{ const file=args.path.startsWith('.')?path.resolve(args.resolveDir,args.path):require.resolve(args.path);sheets.add(file);return{path:file,namespace:'sheet'};});
  build.onLoad({filter:/.*/,namespace:'sheet'},()=>({contents:'',loader:'js'}));
  build.onLoad({filter:/\.(jsx|js|mjs)$/},args=>{for(const [pattern,contents] of stubs)if(pattern.test(args.path))return{contents,loader:'jsx'};
    if(args.path.endsWith('/ui/icons/Icon.jsx')){const dir=path.join(path.dirname(args.path),'svg');const files=[...fs.readdirSync(dir).filter(f=>f.endsWith('.svg')),...fs.readdirSync(path.join(dir,'generated')).filter(f=>f.endsWith('.svg')).map(f=>`generated/${f}`)];const assets=Object.fromEntries(files.map(f=>[`./svg/${f}`,fs.readFileSync(path.join(dir,f),'utf8')]));return{contents:fs.readFileSync(args.path,'utf8').replace(/import\.meta\.glob\([^\n]+\)/,JSON.stringify(assets)),loader:'jsx'};}return null;});
 }}] });js=bundle.outputFiles[0].text;
 const sass = await import('sass-embedded'); const out=[];
 for(const file of new Set([path.join(ROOT,'__capabilities/music-notation/browser/styles/tokens.scss'),path.join(ROOT,'__app_modules/learning/piano/browser/pianoTokens.scss'),path.join(ROOT,'__app_modules/learning/piano/browser/PianoApp.scss'),...sheets]))out.push(file.endsWith('.css')?fs.readFileSync(file,'utf8'):(await sass.compileAsync(file,{loadPaths:[path.join(ROOT,'frontend'),path.dirname(file)]})).css);
 css=out.join('\n').replace(/@font-face\s*\{[^}]*\}/g,'');
 const {chromium}=await import('playwright');browser=await chromium.launch();fs.mkdirSync(ARTIFACTS,{recursive:true});
},180000);
afterAll(async()=>{await browser?.close();},60000); // closing Chromium under parallel journeys outruns the 20 s default
async function open(viewport={width:1280,height:800},{seed=null}={}){
 const f=pianoCoachFixture(); f.pieceNotes=[]; if(seed)for(const[k,v]of seed)f.records.set(k,structuredClone(v)); const service=new PianoLearnCoachService({...f,skipping:SKIPPING,pieceLog:{note:(entry)=>{f.pieceNotes.push(entry);return entry;}}});const page=await browser.newPage({viewport});const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.exposeFunction('__request',async({url,body,method})=>{
  const [,user]=url.match(/users\/([^/]+)/)??[];
  if(f.offline && method==='POST')throw new Error('offline');
  if(url.includes('/preferences'))return{};
  if(url.includes('/attempts')){const checked=validateAssessment(body);if(!checked.valid)throw new Error(checked.errors.join('; '));f.attempts.set(body.attempt_id,{...body,user_id:user});return{attempt_id:body.attempt_id};}
  const [,key]=url.match(/practice\/([^/?]+)/)??[];
  if(url.includes('/coach'))return method==='POST'?service.record(user,key,body):service.get(user,key);
  if(key)return f.datastore.getPractice(user,key);return{};
 });
 await page.route('http://learn.test/**',route=>route.fulfill({status:200,body:'<!doctype html>'}));await page.goto('http://learn.test');
 // No app bar: a Learn drill claims the kiosk's full screen, so the app's top bar steps aside and the drill has the canvas (LearnLab.test).
 await page.setContent(`<style>${css}html,body{margin:0}#root{height:100vh;display:flex;flex-direction:column;min-height:0}</style><div class="piano-app"><div id="root"></div></div>`);
 await page.evaluate(value=>{window.__xml=value},xml);await page.addScriptTag({content:js});
 return{page,f,errors};
}
const SKIPPING={ default:'open' };
const armed=async(page)=>{await page.locator('.piano-exercise-run[data-armed="true"]').waitFor({timeout:15000});await quietListen(page);await page.waitForTimeout(600);};
const openPassage=async(page)=>{await page.locator('.piano-passage-path__token[data-target]').click({timeout:30000});await armed(page);};
const box=(page,sel)=>page.evaluate((s)=>{const el=document.querySelector(s);if(!el)return null;const b=el.getBoundingClientRect();return{x:b.x,y:b.y,w:b.width,h:b.height,right:b.right,bottom:b.bottom};},sel);
// The engraving's own box: the drawn music inside the score's paper.
const engraved=(page)=>page.evaluate(()=>{const paper=document.querySelector('.piano-exercise-run__score');const svg=paper?.querySelector('svg');if(!svg)return null;const b=svg.getBBox?null:null;let top=Infinity,bottom=-Infinity;for(const el of svg.querySelectorAll('path,rect,text,line,ellipse,circle')){const r=el.getBoundingClientRect();if(!r.height&&!r.width)continue;top=Math.min(top,r.top);bottom=Math.max(bottom,r.bottom);}const p=paper.getBoundingClientRect();return{top,bottom,height:bottom-top,paperTop:p.top,paperBottom:p.bottom,paperHeight:p.height};});

// The drill screen at the kiosk's 1280x800 (owner, 2026-11-29): the status line keeps the step and the piece's
// name whole while it has room (the prompt slot takes only what its content needs, up to its width), and a short
// engraving gets a card its own size instead of a tall empty one, the height it frees going to the keyboard.
describe.each([[1,'single-staff score'],[2,'two-staff score, one hand drilled (a long step name)']])('drill layout at 1280x800, %s', (staves, label) => {
 it(`${label}: header text is whole, the score card fits the music, the keyboard takes the rest`, async () => {
  xml = melody(staves);
  const {page,errors}=await open();
  try {
   await openPassage(page);
   await page.waitForTimeout(800);
   const slug=staves===1?'single':'grand';
   await page.screenshot({path:path.join(ARTIFACTS,`drill-${slug}${process.env.DRILL_LAYOUT_TAG||''}.png`)});
   // (2) the status line: nothing in the heading is cut while the line has room.
   // A part is cut when its text is wider than its box (a Range measures the text itself, which scrollWidth
   // does not reliably do under text-overflow).
   // Each part's natural width, measured on an off-screen copy with the same style (an ellipsis hides the
   // overflow from scrollWidth and Range alike).
   const heading=await page.evaluate(()=>[...document.querySelectorAll('.piano-learn-lab__heading > *')].map(el=>{const c=el.cloneNode(true);c.style.cssText='position:absolute;visibility:hidden;width:auto;max-width:none;overflow:visible;flex:none';el.parentElement.appendChild(c);const need=c.getBoundingClientRect().width;c.remove();const has=el.getBoundingClientRect().width;return{piece:el.classList.contains("piano-learn-lab__piece"),text:el.textContent,need:Math.round(need*10)/10,has:Math.round(has*10)/10,cut:need>has+0.5};}));
   const line={room:await page.evaluate(()=>document.querySelector('.piano-learn-lab__heading').getBoundingClientRect().width),need:heading.reduce((s,h)=>s+h.need,0)};
   if (process.env.DRILL_LAYOUT_DEBUG) console.log('HEADING',JSON.stringify({line,heading}));
   expect(heading.map(h=>h.text).join(' ')).toContain('Samsung Washing Machine Jingle');
   // The step and the bars are never what gives way; the piece's name may, and only when the line is full.
   expect(heading.filter(h=>h.cut&&!h.piece)).toEqual([]);
   if (line.need < line.room - 40) expect(heading.filter(h=>h.cut)).toEqual([]);
   // (3) the score card is the music plus headroom, not the whole row.
   const music=await engraved(page);
   const keys=await box(page,'.piano-exercise-run__keys');
   const rail=await box(page,'.piano-learn-lab__rail');
   expect(music).not.toBeNull();
   expect(music.paperHeight - music.height).toBeLessThan(160);
   if (keys) {
    // the keyboard gets the height the paper does not need, up to its cap, and stays above the rail.
    expect(keys.h).toBeGreaterThan(140);
    expect(keys.bottom).toBeLessThanOrEqual(rail.y + 1);
   }
   expect(errors).toEqual([]);
  } finally { await page.close(); }
 }, 120000);
});
