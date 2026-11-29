// @vitest-environment daylight-dom
import { it,expect,vi,afterEach } from 'vitest';
import { renderHook,act } from '@testing-library/react';
import { createSelectorInputRouter } from '../../lib/selectorInputRouter.js';
import { useSkylineController } from './useSkylineController.js';
afterEach(()=>vi.useRealTimers());
it('captures physical controls, keeps rider locked, and releases on unmount',()=>{
 const router=createSelectorInputRouter(),onEffect=vi.fn();
 const ctx={selectorInputRouter:router,riderSelectors:[{id:'pad',equipment:'bike',buttons:{'1_single':'child','2_long':'dad'}}],users:[{id:'child',name:'Child'},{id:'dad',name:'Dad'}],equipment:[{id:'bike',cadence:7}],getDisplayName:id=>({displayName:id}),fitnessSessionInstance:{getEquipmentCadence:()=>({rpm:0,connected:true,ts:Date.now()})}};
 const {result,unmount}=renderHook(()=>useSkylineController({ctx,courses:[{id:'one',name:'One'}],access:{unlocked:true},saveState:{status:'idle'},onEffect}));
 expect(result.current.state.riders.find(r=>r.id==='child').avatarSrc).toMatch(/\/api\/v1\/static\/img\/users\/child$/);
 act(()=>router.route({selectorId:'pad',equipmentId:'bike',action:'1_single',userId:'child'}));
 expect(result.current.state.riderId).toBe('child');expect(result.current.state.phase).toBe('flights');
 act(()=>router.route({selectorId:'pad',equipmentId:'bike',action:'2_single',userId:'someone-else'}));
 expect(result.current.state.riderId).toBe('child');
 expect(onEffect.mock.calls.filter(([e])=>e.type==='assign-rider')).toHaveLength(1);
 unmount();expect(router.route({selectorId:'pad',equipmentId:'bike',action:'1_single'})).toBe(false);
});
it('uses configured long identities and does not require double press for other riders',()=>{
 const router=createSelectorInputRouter(),ctx={selectorInputRouter:router,riderSelectors:[{id:'pad',equipment:'bike',buttons:{'1_single':'child','2_long':'dad'}}],users:[{id:'child'},{id:'dad'}],equipment:[{id:'bike',cadence:7}]};
 const {result}=renderHook(()=>useSkylineController({ctx,courses:[{id:'one'}],access:{unlocked:true},onEffect:vi.fn()}));
 act(()=>router.route({selectorId:'pad',equipmentId:'bike',action:'2_long',userId:'dad'}));
 expect(result.current.state.riderId).toBe('dad');
 act(()=>result.current.dispatch({type:'PRESS',position:3}));
 act(()=>router.route({selectorId:'pad',equipmentId:'bike',action:'4_long'}));
 expect(result.current.state.phase).toBe('roster');
});
it('releases a replaced controller and offers identity again instead of silently reassigning',()=>{
 const router=createSelectorInputRouter(),onEffect=vi.fn();
 let ctx={selectorInputRouter:router,riderSelectors:[{id:'pad',equipment:'bike',buttons:{'1_single':'child'}}],users:[{id:'child'}],equipment:[{id:'bike',cadence:7}]};
 const {result,rerender}=renderHook(()=>useSkylineController({ctx,courses:[{id:'one'}],access:{unlocked:true},onEffect}));
 act(()=>router.route({selectorId:'pad',equipmentId:'bike',action:'1_single',userId:'child'}));
 ctx={...ctx,riderSelectors:[{id:'replacement',equipment:'bike',buttons:{'1_single':'child'}}]};rerender();
 expect(result.current.state.phase).toBe('identity');
 expect(router.route({selectorId:'pad',equipmentId:'bike',action:'1_single',userId:'child'})).toBe(false);
});
it('captures the physical pad after touch identity or touch Other riders',()=>{
 const router=createSelectorInputRouter(),ctx={selectorInputRouter:router,riderSelectors:[{id:'pad',equipment:'bike',buttons:{'1_single':'child','2_single':'dad'}}],users:[{id:'child'},{id:'dad'}],equipment:[{id:'bike',cadence:7}]};
 const {result}=renderHook(()=>useSkylineController({ctx,courses:[{id:'one'}],access:{unlocked:true},onEffect:vi.fn()}));
 act(()=>result.current.dispatch({type:'PRESS',position:1,gesture:'single',source:'touch'}));
 expect(result.current.state.riderId).toBe('child');
 let consumed;act(()=>{consumed=router.route({selectorId:'pad',equipmentId:'bike',action:'2_single',userId:'dad'})});
 expect(consumed).toBe(true);expect(result.current.state.riderId).toBe('child');
 act(()=>result.current.dispatch({type:'PRESS',position:3,source:'touch'}));
 act(()=>result.current.dispatch({type:'PRESS',position:4,gesture:'long',source:'touch'}));
 act(()=>{consumed=router.route({selectorId:'pad',equipmentId:'bike',action:'2_single',userId:'dad'})});
 expect(consumed).toBe(true);expect(result.current.state.rosterIndex).toBe(1);
});
it('cannot open the menu between a measured zero and the next animation frame',()=>{
 const onEffect=vi.fn(),ctx={users:[],fitnessSessionInstance:{getEquipmentCadence:()=>({rpm:0,connected:true,ts:Date.now()})}};
 const {result}=renderHook(()=>useSkylineController({ctx,courses:[],access:{unlocked:true},onEffect}));
 act(()=>result.current.dispatch({type:'CONFIG_CHANGED',config:{phase:'flight',equipmentId:'bike',flight:{phase:'playing',inputReady:true,stalled:false}}}));
 act(()=>result.current.dispatch({type:'PRESS',position:4,gesture:'long',source:'rider-button'}));
 expect(result.current.state.phase).toBe('stall');
 expect(onEffect.mock.calls.some(([e])=>e.type==='pause')).toBe(false);
});
it('words a card hint as a sentence, only for a specific hold or double press',()=>{
 const ctx={selectorInputRouter:createSelectorInputRouter(),riderSelectors:[{id:'pad',equipment:'bike',buttons:{'1_single':'child','1_long':'dad','2_single':'kid','2_double':'gran','3_single':'pal'}}],users:[{id:'child'},{id:'dad',group_label:'Grown-up'},{id:'kid'},{id:'gran',name:'Gran'},{id:'pal'}],equipment:[{id:'bike',cadence:7}]};
 const {result}=renderHook(()=>useSkylineController({ctx,courses:[{id:'one'}],access:{unlocked:true},onEffect:vi.fn()}));
 const hint=id=>result.current.state.riders.find(r=>r.id===id).gestureHint;
 expect(hint('child')).toBe('Hold for Grown-up');
 expect(hint('kid')).toBe('Double-press for Gran');
 expect(hint('pal')).toBe('');
});
