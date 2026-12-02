// The wrong-note hint (Stage 7, owner 2026-12-01) in real Chromium at the kiosk's 1280x800, through the real
// ScorePlayer -> LearnCoach -> LearnLab -> ExerciseRun -> ScorePassage path, on a hands-together "Join the hands" step:
//  1. A wrong key played while holding a right one lights the answer at full strength; lifting the wrong key
//     (still holding the right one), and then lifting everything, keeps it lit. The held right key is green,
//     the wrong key red only while it is down, and the played-note ghost is on by default.
//  2. Completing the chord clears the hint and the cursor moves on.
//  3. The Silver check ("Play it on your own") draws no lit key, no ghost and no label at any wrong count.
// Only hardware, roster/config, logging, and HTTP are replaced (as in LearnTies.journey).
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
const ARTIFACTS = path.join(ROOT, '.superpowers/2026-12-01-wrong-note-hint');
const SCORE_ID = 'files:wrong-note-hint.musicxml';
const ATTR2 = '<attributes><divisions>2</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves><clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef></attributes>';
const q = (step, octave, staff) => `<note><pitch><step>${step}</step><octave>${octave}</octave></pitch><duration>2</duration><voice>${staff}</voice><type>quarter</type><staff>${staff}</staff></note>`;
const STEPS = ['C', 'D', 'E', 'F'];
const xml = `<?xml version="1.0"?><score-partwise version="3.1"><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1">${[1, 2].map((m) => `<measure number="${m}">${m === 1 ? ATTR2 : ''}${STEPS.map((s) => q(s, 4, 1)).join('')}<backup><duration>8</duration></backup>${STEPS.map((s) => q(s, 3, 2)).join('')}</measure>`).join('')}</part></score-partwise>`;
const stubs = [
 // The ceremony curtain reads the game registry only for the game gate; its lazy games are not part of Learn.
 [/browser\/gameRegistry\.js$/, `export const getGameEntry=()=>null;`],
 [/lib\/logging\/Logger\.js$/, `const L={}; for(const level of ['info','warn','error','debug','sampled']) L[level]=(event,data)=>{ (window.__logs??=[]).push({level,event,data,at:Date.now()}); }; L.child=()=>L; export default ()=>L; export const getLogger=()=>L;`],
 [/PianoKiosk\/PianoConfig\.jsx$/, `const config={ timezone:'America/Los_Angeles', keyboard:{startNote:21,endNote:108}, sheetmusic:{ defaultMode:'learn', learn:{ skipping:{ default:'open' }, certification:{ testOutFirst:false } } } }; export const usePianoKioskConfig=()=>({config}); export const usePianoKioskConfigOptional=()=>({config});`],
 [/PianoKiosk\/PianoUserContext\.jsx$/, `import {useSyncExternalStore} from 'react'; let user='learner4'; const subs=new Set(); const sub=f=>{subs.add(f);return()=>subs.delete(f)}; window.__profile=id=>{user=id;for(const f of subs)f()}; export const usePianoUser=()=>({currentUser:useSyncExternalStore(sub,()=>user,()=>user)});`],
 [/PianoKiosk\/PianoMidiContext\.jsx$/, `import {useSyncExternalStore} from 'react'; import {flushSync} from 'react-dom'; let notes=new Map();const subs=new Set(),events=new Set();const sub=f=>{subs.add(f);return()=>subs.delete(f)}; const midi={connected:true,subscribe:f=>{events.add(f);return()=>events.delete(f)},subscribeRaw:()=>()=>{},pressNote:()=>{},releaseNote:()=>{},sendNoteAt:(note)=>{(window.__audio??=[]).push(note)},sendNoteOffAt:()=>{},sendPanic:()=>{}}; window.__hold=midis=>{const now=Date.now();const before=notes;flushSync(()=>{notes=new Map(midis.map(m=>[m,before.get(m)??{timestamp:now,velocity:80}]));for(const f of subs)f();});for(const midi of midis) if(!before.has(midi))for(const f of events)f({type:'note_on',note:midi,velocity:80,timeStamp:performance.now()});};export const usePianoMidi=()=>midi;export const usePianoMidiOptional=()=>midi;export const usePianoMidiNotes=()=>({activeNotes:useSyncExternalStore(sub,()=>notes,()=>notes),noteHistory:[],sustainPedal:false});`],
 [/PianoKiosk\/PianoBreadcrumbContext\.jsx$/, `export const usePianoBreadcrumb=()=>{};`],
 [/PianoKiosk\/usePianoPlayback\.js$/, `export const usePianoPlayback=()=>({setPlaying:()=>{}});`],
 [/PianoKiosk\/useReloadGuard\.js$/, `export default ()=>{};`],
 [/SheetMusic\/useMetronomeClick\.js$/, `export const useMetronomeClick=()=>{}; export default useMetronomeClick;`],
 [/lib\/api\.mjs$/, `export const DaylightAPI=(url,body={},method='GET')=>window.__request({url,body,method});export const DaylightAPIText=async()=>window.__xml;export const DaylightMediaPath=p=>p;export const DaylightImagePath=p=>p;export const ContentDisplayUrl=p=>p;export const DaylightHostPath=()=>'';export const DaylightStatusCheck=async()=>({});export const DaylightWebsocketSubscribe=()=>{};export const DaylightWebsocketUnsubscribe=()=>{};export const normalizeImageUrl=u=>u;`],
];
let browser, js, css;
beforeAll(async () => {
 const sheets = new Set(); const esbuild = require('esbuild');
 const bundle = await esbuild.build({ stdin:{ contents:`import React from 'react';import{createRoot}from'react-dom/client';import{MemoryRouter}from'react-router-dom';import ScorePlayer from './ScorePlayer.jsx';window.__mount=()=>{window.__root?.unmount();window.__root=createRoot(document.getElementById('root'));window.__root.render(<MemoryRouter><ScorePlayer score={{id:${JSON.stringify(SCORE_ID)},title:'Coach journey',musicXml:window.__xml}}/></MemoryRouter>);};window.__mount();`, resolveDir: HERE, loader:'jsx' }, bundle:true,write:false,format:'iife',nodePaths:[path.resolve(HERE,'../../../../../../../frontend/node_modules')],jsx:'automatic',loader:{'.js':'jsx','.jsx':'jsx'},define:{'process.env.NODE_ENV':'"production"','import.meta.env':'{"MODE":"production","DEV":false,"PROD":true}'},logLevel:'silent', plugins:[{name:'io-only',setup(build){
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
async function open(viewport={width:1280,height:800}){
 const f=pianoCoachFixture(); f.pieceNotes=[]; const service=new PianoLearnCoachService({...f,skipping:SKIPPING,pieceLog:{note:(entry)=>{f.pieceNotes.push(entry);return entry;}}});const page=await browser.newPage({viewport});const errors=[];page.on('pageerror',e=>errors.push(e.message));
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
 await page.setContent(`<style>${css}html,body{margin:0}#root{height:calc(100vh - 70px);display:flex;flex-direction:column;min-height:0}</style><div class="piano-app"><header style="height:70px"></header><div id="root"></div></div>`);
 await page.evaluate(value=>{window.__xml=value},xml);await page.addScriptTag({content:js});
 return{page,f,errors};
}
const SKIPPING={ default:'open' };
const keys=(page,cls)=>page.locator(`.piano-exercise-run .piano-key.${cls}`).evaluateAll(list=>list.map(k=>Number(k.dataset.note)).sort((a,b)=>a-b));
const ghosts=(page)=>page.locator('.piano-score-passage .piano-note-ghost').count();
const hold=async(page,midis)=>{await page.evaluate((m)=>window.__hold(m),midis);await page.waitForTimeout(250);};
const pick=async(page,name)=>{
 await page.locator('button.drill-cluster').and(page.getByRole('button',{name,exact:true})).click();
 await page.locator('.piano-learn-lab__heading strong').filter({hasText:name}).waitFor();
 await page.locator('.piano-exercise-run[data-armed="true"]').waitFor({timeout:15000});await quietListen(page);await page.waitForTimeout(800);
};
const opened=async(page)=>{await page.locator('.piano-passage-path__token[data-target]').click({timeout:30000});await page.locator('.piano-exercise-run[data-armed="true"]').waitFor({timeout:15000});await quietListen(page);await page.waitForTimeout(600);};
const C4=60,D4=62,E4=64,C3=48,D3=50,DS3=51;

describe('the wrong-note hint stays until the answer is played',()=>{
 it('a together-hands step: hands moving keep the hint; the chord clears it',async()=>{
  const{page,errors}=await open();try{
   await opened(page);
   await pick(page,'Join the hands');
   // Nothing lit before a mistake (after-wrong, the default).
   expect(await keys(page,'target')).toEqual([]);
   // The first chord arms the take; D4 + D3 is owed.
   await hold(page,[C4,C3]);await hold(page,[]);
   await page.waitForFunction(()=>document.querySelector('.piano-exercise-run')?.dataset.displayedCursor==='1',null,{timeout:5000});
   expect(await keys(page,'target')).toEqual([]);
   // Hold the right-hand D, then add a wrong left-hand key (D#3).
   await hold(page,[D4]);
   await hold(page,[D4,DS3]);
   expect(await keys(page,'target')).toEqual([D3]);
   expect(await keys(page,'correct')).toEqual([D4]);
   expect(await keys(page,'wrong')).toEqual([DS3]);
   expect(await page.locator('.piano-exercise-run .piano-keyboard.target-dim').count()).toBe(0);
   expect(await ghosts(page)).toBe(1);
   await page.screenshot({path:path.join(ARTIFACTS,'1-wrong-while-holding.png')});
   // Lift the wrong key, still holding D4: the answer stays lit, the red goes.
   await hold(page,[D4]);
   expect(await keys(page,'target')).toEqual([D3]);
   expect(await keys(page,'wrong')).toEqual([]);
   expect(await keys(page,'correct')).toEqual([D4]);
   await page.screenshot({path:path.join(ARTIFACTS,'2-wrong-lifted.png')});
   // Lift everything: the whole chord is lit, at full strength: a saturated blue fill, not the pale reading tint.
   await hold(page,[]);
   expect(await keys(page,'target')).toEqual([D3,D4]);
   expect(await page.locator('.piano-exercise-run .piano-keyboard.target-dim').count()).toBe(0);
   expect(await page.locator(`.piano-exercise-run .piano-key[data-note="${D3}"]`).evaluate(el=>getComputedStyle(el).backgroundColor)).toBe('rgb(31, 143, 255)');
   await page.screenshot({path:path.join(ARTIFACTS,'2b-all-lifted.png')});
   // Put the right hand back first (the matcher calls this a partial chord): still lit, D4 green.
   await hold(page,[D4]);
   expect(await keys(page,'target')).toEqual([D3]);
   expect(await keys(page,'correct')).toEqual([D4]);
   // Play the chord: the hint clears and the cursor moves on.
   await hold(page,[D4,D3]);
   await page.waitForFunction(()=>document.querySelector('.piano-exercise-run')?.dataset.displayedCursor==='2',null,{timeout:5000});
   expect(await keys(page,'target')).toEqual([]);
   expect(await ghosts(page)).toBe(0);
   await hold(page,[]);
   await page.screenshot({path:path.join(ARTIFACTS,'3-chord-played.png')});
   expect(errors).toEqual([]);
  }finally{await page.close();}
 },120000);

 it('the Silver check shows no lit key, no ghost and no label, however many wrong keys',async()=>{
  const{page,errors}=await open();try{
   await opened(page);
   await pick(page,'Play it on your own');
   await hold(page,[C4,C3]);await hold(page,[]);
   await page.waitForFunction(()=>document.querySelector('.piano-exercise-run')?.dataset.displayedCursor==='1',null,{timeout:5000});
   for(const wrong of [DS3,E4,DS3+2,DS3+3,DS3-2,DS3-3,DS3+4]){await hold(page,[D4,wrong]);await hold(page,[]);}
   expect(await keys(page,'target')).toEqual([]);
   expect(await keys(page,'correct')).toEqual([]);
   expect(await ghosts(page)).toBe(0);
   expect(await page.locator('.piano-exercise-run .piano-key__hint').count()).toBe(0);
   await page.screenshot({path:path.join(ARTIFACTS,'4-silver-check.png')});
   expect(errors).toEqual([]);
  }finally{await page.close();}
 },120000);
});
