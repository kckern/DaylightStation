import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import CardLadderProgram from "./CardLadderProgram.jsx";
const state = vi.hoisted(() => ({ listener: null, connected: true, progress: null, get: vi.fn(), print: vi.fn(), review: vi.fn() }));
vi.mock("../../../../../../../frontend/src/hooks/useWebSocket.js", () => ({
 useWebSocketStatus: () => ({ connected: state.connected }),
 useWebSocketSubscription: (topic, callback) => { state.listener = callback; },
}));
vi.mock("../../../schoolApi.js", () => ({ schoolApi: { practiceAssessment: state.get, printPracticeAssessment: state.print, reviewPracticeAssessment: state.review } }));
vi.mock("./CardLadderStage.jsx", () => ({ default: ({children}) => <div>{children}</div> }));
const descriptor = { userId:'learner', deckId:'deck' };
const api = { open:vi.fn(async()=>({ok:true,data:{sittingId:'s',item:{id:'summary-1',type:'summary',source:'practice',words:[]},progress:{}}})), close:vi.fn(async()=>({ok:true})) };
const ready = {unitId:'unit', stage:'quiz_issued', totalQuestions:2,resolvedQuestionIds:[]};
const emit = (extra={}) => act(()=>state.listener?.({event:'assessment-changed',learnerId:'learner',unitId:'unit',...extra}));
beforeEach(()=>{ state.connected=true; state.progress=ready; state.print.mockReset(); state.review.mockReset(); state.get.mockReset().mockImplementation(async()=>({ok:true,data:state.progress})); });
it('shows pending print and restores the action after a transport failure', async () => {
 state.progress = {...ready, stage: 'quiz_ready'};
 let reject;
 state.print.mockReturnValueOnce(new Promise((resolve, fail) => { reject = fail; }));
 render(<CardLadderProgram descriptor={descriptor} api={api} />);
 const print = await screen.findByRole('button', {name: 'Print quiz'});
 print.focus();
 fireEvent.click(print);
 const pending = screen.getByRole('button', {name: 'Printing…'});
 expect(pending).toBe(print);
 expect(pending).toHaveFocus();
 expect(pending).toHaveAttribute('aria-disabled', 'true');
 await act(async () => reject(new Error('Connection lost')));
 expect(screen.getByText('Couldn’t send your quiz to the printer.')).toHaveAttribute('role', 'alert');
 expect(screen.getByRole('button', {name: 'Try printing again'})).toBeEnabled();
});

it('uses screen actions for printer errors and confirms successful submission', async () => {
 state.progress = {...ready, stage: 'quiz_ready'};
 state.print.mockResolvedValueOnce({ok:true,data:{status:'print_failed',message:'Scan the ticket below to try again.'}})
   .mockImplementationOnce(async () => { state.progress = ready; return {ok:true,data:{status:'issued',message:'Printing your sheet.'}}; });
 render(<CardLadderProgram descriptor={descriptor} api={api} />);
 fireEvent.click(await screen.findByRole('button', {name:'Print quiz'}));
 expect(await screen.findByText('The printer didn’t answer.')).toHaveAttribute('role','alert');
 expect(screen.queryByText(/scan the ticket/i)).toBeNull();
 const retry = screen.getByRole('button', {name:'Try printing again'});
 retry.focus();
 fireEvent.click(retry);
 expect((await screen.findByText('Sent to printer')).closest('[role=status]')).toHaveTextContent('Check the printer and complete your paper quiz.');
 await waitFor(() => expect(screen.getByRole('heading', {name:'Lesson assessment'})).toHaveFocus());
 expect(screen.getByRole('button', { name: 'Reprint quiz' })).not.toHaveAttribute('aria-disabled');
});

it('blocks stale assessment actions and preserves the print outcome after a failed refresh', async () => {
 state.progress = {...ready, stage: 'quiz_ready'};
 state.get.mockResolvedValueOnce({ok:false,status:503});
 state.print.mockImplementationOnce(async () => {
   state.progress = ready;
   state.get.mockResolvedValueOnce({ok:false,status:503});
   return {ok:true,data:{status:'issued'}};
 });
 render(<CardLadderProgram descriptor={descriptor} api={api} />);
 fireEvent.click(await screen.findByRole('button', {name:'Check assessment again'}));
 fireEvent.click(await screen.findByRole('button', {name:'Print quiz'}));
 expect(await screen.findByRole('button', {name:'Check assessment again'})).toBeEnabled();
 expect(screen.getByText('Sent to printer')).toBeInTheDocument();
 expect(screen.queryByRole('button', {name:/^(Print|Reprint) quiz$/})).toBeNull();
 fireEvent.click(screen.getByRole('button', {name:'Check assessment again'}));
 expect(await screen.findByRole('button', {name:'Reprint quiz'})).toBeEnabled();
 expect(state.print).toHaveBeenCalledTimes(1);
});

it('keeps missed-skill feedback visible until the focused review opens, and closes an unused sitting', async () => {
 state.progress = {...ready, stage: 'review', feedback: [{ questionId: 'one', explanation: 'Revisit the example.' }]};
 const seed = { item: { id: 'seed', type: 'copy', word: { term: '오래' } }, progress: {} };
 const close = vi.fn(async () => ({ok:true}));
 const open = vi.fn().mockResolvedValueOnce({ok:true,data:{...seed,sittingId:'unused'}})
   .mockResolvedValueOnce({ok:true,data:{...seed,sittingId:'review'}});
 let reject;
 state.review.mockReturnValueOnce(new Promise((_, fail) => { reject = fail; }))
   .mockResolvedValueOnce({ok:true,data:{item:{id:'focused',type:'copy',word:{term:'오늘'}},progress:{phase:'course-review',doneToday:true}}});
 render(<CardLadderProgram descriptor={descriptor} api={{open,close}} />);
 fireEvent.click(await screen.findByRole('button', {name:'Review missed skills'}));
 expect(await screen.findByText('Opening missed-skills review…')).toBeInTheDocument();
 expect(screen.getByText('Revisit the example.')).toBeInTheDocument();
 expect(screen.queryByText('오래')).toBeNull();
 await waitFor(() => expect(state.review).toHaveBeenCalled());
 await act(async () => reject(new Error('Connection lost')));
 const retry = await screen.findByRole('button', {name:'Retry missed-skills review'});
 expect(retry).toBeEnabled();
 expect(close).toHaveBeenCalledWith('unused', {userId:'learner',reason:'leave'});
 fireEvent.click(retry);
 expect(await screen.findByText('오늘')).toBeInTheDocument();
 expect(state.review).toHaveBeenLastCalledWith({learnerId:'learner',unitId:'unit',sittingId:'review'});
});
it.each([false,true])('updates the same mounted screen after fail, pass and correction (started=%s)',async(started)=>{
 render(<CardLadderProgram descriptor={descriptor} api={api}/>);
 await screen.findByText(/waiting to be graded/);
 if(started) { fireEvent.click(screen.getByRole('button',{name:/start/i})); await waitFor(()=>expect(api.open).toHaveBeenCalled()); }
 state.progress={...ready,stage:'review',feedback:[{questionId:'q',explanation:'Read the missed skill.'}]}; emit();
 expect(await screen.findByText('Read the missed skill.')).toBeInTheDocument();
 expect(screen.getByRole('button',{name:'Review missed skills'})).toBeInTheDocument();
 state.progress={...ready,stage:'completed'}; emit(); expect(await screen.findByText('Lesson complete')).toBeInTheDocument();
 state.progress={...ready,stage:'review'}; emit(); expect(await screen.findByRole('button',{name:'Review missed skills'})).toBeInTheDocument();
});
it('keeps assessment actions off an active card and restores them at a sitting boundary', async () => {
 const localApi = {
   ...api,
   open: vi.fn(async () => ({ ok: true, data: {
     sittingId: 's', item: { id: 'listen', type: 'listen', assets: {} }, progress: {},
   } })),
 };
 render(<CardLadderProgram descriptor={descriptor} api={localApi} />);
 expect(await screen.findByRole('button', { name: 'Reprint quiz' })).toBeInTheDocument();
 fireEvent.click(screen.getByRole('button', { name: 'Start cards' }));
 await waitFor(() => expect(screen.queryByRole('button', { name: 'Reprint quiz' })).toBeNull());
 expect(screen.getByText(/waiting to be graded/)).toHaveAttribute('role', 'status');
});
it('ignores unrelated events and recovers on reconnect and focus',async()=>{
 const view=render(<CardLadderProgram descriptor={descriptor} api={api}/>); await screen.findByText(/waiting to be graded/);
 emit({learnerId:'other'}); emit({unitId:'other'}); expect(state.get).toHaveBeenCalledTimes(1);
 state.progress={...ready,stage:'completed'}; state.connected=false; view.rerender(<CardLadderProgram descriptor={descriptor} api={api}/>);
 state.connected=true; view.rerender(<CardLadderProgram descriptor={descriptor} api={api}/>); expect(await screen.findByText('Lesson complete')).toBeInTheDocument();
 state.progress={...ready,stage:'review'}; fireEvent.focus(window); expect(await screen.findByRole('button',{name:'Review missed skills'})).toBeInTheDocument();
 state.progress={...ready,stage:'completed'}; fireEvent(document,new Event('visibilitychange')); expect(await screen.findByText('Lesson complete')).toBeInTheDocument();
});
it.each([{deckId:'new'}, {userId:'new'}])('discards stale responses after an identity switch (%j) and coalesces invalidations',async(change)=>{
 let resolve; state.get.mockImplementationOnce(()=>new Promise(r=>{resolve=r;}));
 const view=render(<CardLadderProgram descriptor={descriptor} api={api}/>);
 emit(); emit(); expect(state.get).toHaveBeenCalledTimes(1);
 state.progress={...ready,stage:'completed'};
 view.rerender(<CardLadderProgram descriptor={{...descriptor,...change}} api={api}/>);
 expect(await screen.findByText('Lesson complete')).toBeInTheDocument();
 await act(async()=>resolve({ok:true,data:ready})); expect(screen.queryByText(/waiting to be graded/)).not.toBeInTheDocument();
});
it('does not fetch assessments in test mode even after events and focus',()=>{
 render(<CardLadderProgram descriptor={{...descriptor,test:true}} api={api}/>); emit(); fireEvent.focus(window); expect(state.get).not.toHaveBeenCalled();
});
it('refreshes when the item ID changes with the same type and source',async()=>{
 const localApi={...api,respond:vi.fn(async()=>({ok:true,data:{item:{id:'summary-2',type:'summary',source:'practice'},progress:{}}}))};
 // A quiz ready to print holds the summary (it otherwise closes itself, 2026-11-20).
 state.progress={...ready,stage:'quiz_ready'};
 render(<CardLadderProgram descriptor={descriptor} api={localApi}/>);
 fireEvent.click(screen.getByRole('button',{name:/start/i})); await screen.findByRole('button',{name:/Practise more/i});
 await screen.findByText(/ready to print/);
 state.progress={...ready,stage:'completed'};
 fireEvent.click(screen.getByRole('button',{name:/Practise more/i}));
 expect(await screen.findByText('Lesson complete')).toBeInTheDocument();
});
it('ignores a response arriving after unmount',async()=>{
 let resolve; state.get.mockImplementationOnce(()=>new Promise(r=>{resolve=r;}));
 const view=render(<CardLadderProgram descriptor={descriptor} api={api}/>); view.unmount();
 await act(async()=>resolve({ok:true,data:{...ready,stage:'completed'}}));
 expect(screen.queryByText('Lesson complete')).not.toBeInTheDocument();
});
