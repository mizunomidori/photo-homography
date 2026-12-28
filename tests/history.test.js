import assert from "node:assert/strict";
import test from "node:test";
import {createHistory} from "../src/history.js";

test("history supports undo, redo, and discards the redo branch after a new edit",()=>{
  const history=createHistory({value:0});
  history.record({value:1});
  history.record({value:2});
  assert.deepEqual(history.undo(),{value:1});
  assert.deepEqual(history.redo(),{value:2});
  assert.deepEqual(history.undo(),{value:1});
  history.record({value:3});
  assert.equal(history.canRedo,false);
  assert.deepEqual(history.undo(),{value:1});
});

test("history enforces its snapshot bound",()=>{
  const history=createHistory({value:0},{limit:3});
  history.record({value:1});
  history.record({value:2});
  history.record({value:3});
  assert.deepEqual(history.undo(),{value:2});
  assert.deepEqual(history.undo(),{value:1});
  assert.equal(history.undo(),null);
});

test("coalesced edits replace one history step until the interaction ends",()=>{
  const history=createHistory({value:0});
  history.record({value:1},"slider");
  history.record({value:2},"slider");
  history.record({value:3},"slider");
  assert.deepEqual(history.undo(),{value:0});
  assert.equal(history.canUndo,false);
  history.record({value:4},"slider");
  history.endCoalescing();
  history.record({value:5},"slider");
  assert.deepEqual(history.undo(),{value:4});
});

test("history snapshots are copied on input and output",()=>{
  const original={points:[{x:0,y:0}]};
  const history=createHistory(original);
  original.points[0].x=4;
  history.record({points:[{x:1,y:1}]});
  const undone=history.undo();
  undone.points[0].x=8;
  assert.deepEqual(history.redo(),{points:[{x:1,y:1}]});
});
