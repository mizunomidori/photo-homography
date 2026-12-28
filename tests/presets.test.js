import assert from "node:assert/strict";
import test from "node:test";
import {
  createPreset,loadPresetCollection,normalizePreset,parsePresetJson,PRESET_STORAGE_KEY,
  serializePreset,storePresetCollection,upsertPreset
} from "../src/presets.js";

const settings={
  adjustments:{brightness:34,temperature:-12.5},
  corners:[{x:0.1,y:0.1},{x:0.9,y:0.1},{x:0.9,y:0.9},{x:0.1,y:0.9}],
  preset:"custom",aspect:"1.5",margin:8,background:"keep",fill:"#111111",size:"1600",format:"png"
};

test("preset JSON round-trips settings without image data",()=>{
  const preset=createPreset("Oil painting",settings);
  const decoded=parsePresetJson(serializePreset(preset))[0];
  assert.deepEqual(decoded,preset);
  assert.equal("canvas" in decoded,false);
  assert.equal("image" in decoded.settings,false);
});

test("preset validation clamps numbers and defaults malformed options safely",()=>{
  const preset=normalizePreset({
    schemaVersion:1,name:"Imported",canvas:{width:1000},
    settings:{
      adjustments:{brightness:999,contrast:"bad",rotation:8.76},
      corners:[{x:-1,y:2},{x:0.9,y:0.1},{x:0.9,y:0.9},{x:0.1,y:0.9}],
      preset:"invalid",aspect:"not-an-option",margin:80,
      background:"transparent",fill:"#ff0000",size:"999",format:"gif"
    }
  });
  assert.equal(preset.schemaVersion,1);
  assert.equal(preset.settings.adjustments.brightness,100);
  assert.equal(preset.settings.adjustments.contrast,0);
  assert.equal(preset.settings.adjustments.rotation,8.8);
  assert.deepEqual(preset.settings.corners[0],{x:0,y:1});
  assert.equal(preset.settings.preset,"custom");
  assert.equal(preset.settings.aspect,"painting");
  assert.equal(preset.settings.margin,25);
  assert.equal(preset.settings.background,"fill");
  assert.equal(preset.settings.fill,"#ffffff");
  assert.equal(preset.settings.size,"1080");
  assert.equal(preset.settings.format,"jpeg");
});

test("legacy version-zero and unversioned presets migrate to the current schema",()=>{
  const migrated=normalizePreset({
    version:0,name:"Legacy",adjustments:{brightness:20},margin:6
  });
  assert.equal(migrated.schemaVersion,1);
  assert.equal(migrated.settings.adjustments.brightness,20);
  assert.equal(migrated.settings.margin,6);
  assert.equal(migrated.settings.corners,null);
  assert.equal(normalizePreset({name:"Older"}).schemaVersion,1);
});

test("unsupported versions and malformed JSON are rejected explicitly",()=>{
  assert.throws(()=>normalizePreset({schemaVersion:99}),/未対応/);
  assert.throws(()=>parsePresetJson("{"),SyntaxError);
  assert.throws(()=>parsePresetJson("[]"),/プリセットがありません/);
});

test("preset collections persist locally and replace duplicate names",()=>{
  const values=new Map();
  const storage={
    getItem:key=>values.get(key)??null,
    setItem:(key,value)=>values.set(key,value)
  };
  const initial=createPreset("Portrait",settings);
  storePresetCollection([initial],storage);
  assert.deepEqual(loadPresetCollection(storage),[initial]);
  const updated=upsertPreset([initial],createPreset("portrait",{...settings,margin:12}));
  assert.equal(updated.length,1);
  assert.equal(updated[0].settings.margin,12);
  assert.equal(values.has(PRESET_STORAGE_KEY),true);
});

test("preset import rejects oversized files and excessive counts as a whole",()=>{
  const many=Array.from({length:201},(_,i)=>({name:"p"+i}));
  assert.throws(()=>parsePresetJson(JSON.stringify(many)),/多すぎます/);
  assert.throws(()=>parsePresetJson(" ".repeat(1024*1024+1)),/大きすぎます/);
  assert.equal(parsePresetJson(JSON.stringify(many.slice(0,200))).length,200);
});

test("stored preset collections enforce the same count limit",()=>{
  const many=Array.from({length:201},(_,i)=>createPreset("p"+i,settings));
  assert.throws(()=>storePresetCollection(many,{getItem:()=>null,setItem(){}}),/多すぎます/);
  const storage={getItem:()=>JSON.stringify(many),setItem(){}};
  assert.throws(()=>loadPresetCollection(storage),/多すぎます/);
});

test("extreme or self-intersecting preset corners are dropped, other settings kept",()=>{
  const thin=normalizePreset({schemaVersion:1,name:"Thin",settings:{
    margin:10,corners:[{x:0,y:0.5},{x:1,y:0.5},{x:1,y:0.5001},{x:0,y:0.5001}]}});
  assert.equal(thin.settings.corners,null);
  assert.equal(thin.settings.margin,10);
  const bowtie=normalizePreset({schemaVersion:1,name:"Bowtie",settings:{
    corners:[{x:0.1,y:0.1},{x:0.9,y:0.9},{x:0.9,y:0.1},{x:0.1,y:0.9}]}});
  assert.equal(bowtie.settings.corners,null);
  const tiny=normalizePreset({schemaVersion:1,name:"Tiny",settings:{
    corners:[{x:0.5,y:0.5},{x:0.51,y:0.5},{x:0.51,y:0.51},{x:0.5,y:0.51}]}});
  assert.equal(tiny.settings.corners,null);
});
