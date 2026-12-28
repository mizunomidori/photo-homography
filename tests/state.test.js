import assert from "node:assert/strict";
import test from "node:test";
import {canAddCompositeImage,createCompositeState,invalidateCompositeState} from "../src/composite-state.js";
import {createRequestToken} from "../src/request-token.js";

test("superseded single-image requests cannot overwrite the latest result",()=>{
  const requests=createRequestToken();
  const first=requests.next(),second=requests.next();
  assert.equal(requests.isCurrent(first),false);
  assert.equal(requests.isCurrent(second),true);
});

test("invalidating composite inputs clears cached output and advances its version",()=>{
  const comp=createCompositeState();
  const result={},warped=[{},{}];
  comp.result=result;comp.warped=warped;
  assert.equal(invalidateCompositeState(comp),true);
  assert.equal(comp.result,null);
  assert.deepEqual(comp.warped,[]);
  assert.equal(comp.version,1);
  assert.equal(invalidateCompositeState(comp),false);
  assert.equal(comp.version,2);
});

test("composite image limits enforce both eight files and the aggregate pixel ceiling",()=>{
  const eight=Array.from({length:8},()=>({canvas:{width:1,height:1}}));
  assert.equal(canAddCompositeImage(eight,{width:1,height:1}),false);
  const underLimit=[{canvas:{width:40_000_000,height:1}},{canvas:{width:40_000_000,height:1}}];
  assert.equal(canAddCompositeImage(underLimit,{width:1,height:1}),false);
  assert.equal(canAddCompositeImage([{canvas:{width:40_000_000,height:1}}],{width:40_000_000,height:1}),true);
});
