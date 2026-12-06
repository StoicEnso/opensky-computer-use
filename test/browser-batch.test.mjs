import test from 'node:test';
import assert from 'node:assert/strict';
import {runBatch,validateBatch} from '../assets/browser-extension/batch.mjs';
import {snapshotDelta,snapshotView} from '../assets/browser-extension/snapshots.mjs';

test('batch stops on an ambiguous next target or an unverified effect without replay',async()=>{
  const state=(...elements)=>({snapshot_id:'snapshot',elements,text:''});
  const field=value=>({element_id:'e1',name:'Field',role:'textbox',value});
  const button={element_id:'e2',name:'Go',role:'button'};
  const steps=[
    {action:'fill',target:{name:'Field'},value:'new',expect:{name:'Field',value:'new'}},
    {action:'click',target:{name:'Go'},expect:{text:'Done'}}
  ];
  assert.equal(validateBatch(steps),true);
  assert.equal(validateBatch([{...steps[0],action:'upload'}]),false);
  assert.equal(validateBatch([{...steps[0],expect:{name:'Field'}}]),false);
  for(const ambiguous of [true,false]){
    const observations=[state(field(''),button),state(field('new'),button,...(ambiguous?[button]:[])),state(field('new'),button)];
    const calls=[];
    const result=await runBatch({steps,observe:async()=>observations.shift(),check(){},
      act:async(step,token,id)=>{calls.push([step.action,token,id]);return {ok:true};}});
    assert.equal(result.confirmed,1);
    assert.equal(result.error_code,ambiguous?'batch_target_unresolved':'batch_unverified');
    assert.deepEqual(calls,ambiguous?[['fill','snapshot','e1']]:[['fill','snapshot','e1'],['click','snapshot','e2']]);
  }
});

test('a truncated readback cannot confirm a batch mutation', async () => {
  const element = {element_id: 'field', name: 'Field', role: 'textbox', value: ''};
  const observations = [
    {snapshot_id: 'before', elements: [element], text: ''},
    {snapshot_id: 'after', elements: [{...element, value: 'new'}], text: '', truncated: true}
  ];
  const result = await runBatch({
    steps: [{action: 'fill', target: {name: 'Field'}, value: 'new', expect: {name: 'Field', value: 'new'}}],
    observe: async () => observations.shift(),
    act: async () => ({ok: true}),
    check() {}
  });
  assert.equal(result.error_code, 'batch_unverified');
  assert.deepEqual(result.steps, [{index: 0, effect: 'unverified'}]);
});

test('delta keeps only changed live elements, removed ids and new order',()=>{
  const element=(id,value)=>({element_id:id,role:'textbox',name:id,value,visible:true,frame:[0,0,1,1]});
  const before=snapshotView({text:'same',elements:[element('e1','a'),element('e2','b')]},'compact');
  const after=snapshotView({text:'same',elements:[element('e3','c'),element('e1','z')]},'compact');
  const delta=snapshotDelta(before,after);
  assert.deepEqual(delta.elements,after.elements);
  assert.deepEqual(delta.removed_ids,['e2']);
  assert.deepEqual(delta.element_order,['e3','e1']);
  assert.equal(delta.text,undefined);
  assert.equal('frame' in after.elements[0],false);
});
