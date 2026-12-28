import {clamp,isValidQuad} from "./math.js";
import {ADJUST_DEFS} from "./image-processing.js";

export const PRESET_SCHEMA_VERSION=1;
export const PRESET_STORAGE_KEY="photo-homography-adjustment-presets";
// 悪意あるJSONや壊れた保存データで固まらないための上限。
// 正規化済みプリセット1件は約300バイトなので、200件でも約60KB。
// インポートファイルは空白や整形込みでも1MBあれば十分に収まる。
export const MAX_PRESET_COUNT=200;
export const MAX_PRESET_IMPORT_BYTES=1024*1024;

const PRESETS={
  preset:["custom","x","ig45","ig11","ig191"],
  aspect:["painting","1","0.8","1.91","1.5","0.6667"],
  background:["fill","keep"],
  fill:["#ffffff","#111111","#f5efe3"],
  size:["1080","1600","2160","0"],
  format:["jpeg","png"]
};

function isRecord(value){return value!==null&&typeof value==="object"&&!Array.isArray(value);}
function numericValue(value,fallback){
  if(typeof value!=="number"&&typeof value!=="string")return fallback;
  const parsed=Number(value);
  return Number.isFinite(parsed)?parsed:fallback;}
function validCornerPoints(value){
  if(!Array.isArray(value)||value.length!==4)return null;
  const points=[];
  for(const point of value){
    if(!isRecord(point)||!Number.isFinite(point.x)||!Number.isFinite(point.y))return null;
    points.push({x:clamp(point.x,0,1),y:clamp(point.y,0,1)});}
  // 極端に細い・小さい・自己交差する四隅は使わず、他の設定だけ適用する
  return isValidQuad(points)?points:null;}

function normalizeSettings(input){
  const source=isRecord(input)?input:{};
  const adjustments=isRecord(source.adjustments)?source.adjustments:
    isRecord(source.adjust)?source.adjust:{};
  const normalizedAdjustments=Object.fromEntries(ADJUST_DEFS.map(([key,,min,max,initial])=>{
    const step=key==="rotation"||key==="tilt"?0.1:1;
    const value=clamp(numericValue(adjustments[key],initial),min,max);
    return[key,Math.round(value/step)*step];}));
  const settings={adjustments:normalizedAdjustments};
  for(const key of ["preset","aspect","background","fill","size","format"])
    settings[key]=PRESETS[key].includes(source[key])?source[key]:PRESETS[key][0];
  const margin=clamp(numericValue(source.margin,4),0,25);
  settings.margin=Math.round(margin*2)/2;
  settings.corners=validCornerPoints(source.corners);
  return settings;}

export function normalizePreset(input){
  if(!isRecord(input))throw new TypeError("プリセットはJSONオブジェクトである必要があります。");
  const version=input.schemaVersion??input.version??0;
  if(!Number.isInteger(version)||version<0||version>PRESET_SCHEMA_VERSION)
    throw new Error("未対応のプリセット形式です（schemaVersion "+version+"）。");
  const source=version===1?input.settings:input.settings??input;
  const name=typeof input.name==="string"&&input.name.trim()
    ?input.name.trim().slice(0,60):"読み込みプリセット";
  return{
    schemaVersion:PRESET_SCHEMA_VERSION,
    name,
    settings:normalizeSettings(source)
  };}

export function createPreset(name,settings){
  if(typeof name!=="string"||!name.trim())throw new Error("プリセット名を入力してください。");
  return normalizePreset({schemaVersion:PRESET_SCHEMA_VERSION,name:name.trim(),settings});}

export function parsePresetJson(text){
  if(typeof text!=="string")throw new TypeError("プリセットJSONは文字列である必要があります。");
  if(new TextEncoder().encode(text).length>MAX_PRESET_IMPORT_BYTES)
    throw new Error("プリセットJSONが大きすぎます（上限1MB）。");
  const parsed=JSON.parse(text);
  const entries=Array.isArray(parsed)?parsed:[parsed];
  if(!entries.length)throw new Error("JSONにプリセットがありません。");
  if(entries.length>MAX_PRESET_COUNT)
    throw new Error("プリセットが多すぎます（"+entries.length+"件、上限"+MAX_PRESET_COUNT+"件）。全体を読み込んでいません。");
  return entries.map(normalizePreset);}

export function serializePreset(preset){
  return JSON.stringify(normalizePreset(preset),null,2);}

export function upsertPreset(presets,preset){
  const normalized=normalizePreset(preset);
  const index=presets.findIndex(item=>item.name.toLocaleLowerCase()===normalized.name.toLocaleLowerCase());
  if(index<0)return[...presets,normalized];
  return presets.map((item,itemIndex)=>itemIndex===index?normalized:item);}

function requireStorage(storage){
  if(!storage)throw new Error("このブラウザーではローカル保存を利用できません。");
  return storage;}

export function loadPresetCollection(storage=globalThis.localStorage){
  const raw=requireStorage(storage).getItem(PRESET_STORAGE_KEY);
  if(raw===null)return[];
  if(raw.length>MAX_PRESET_IMPORT_BYTES)
    throw new Error("保存済みプリセットが大きすぎます（上限1MB）。");
  const parsed=JSON.parse(raw);
  if(!Array.isArray(parsed))throw new Error("保存済みプリセットの形式が不正です。");
  if(parsed.length>MAX_PRESET_COUNT)
    throw new Error("保存済みプリセットが多すぎます（"+parsed.length+"件、上限"+MAX_PRESET_COUNT+"件）。");
  return parsed.map(normalizePreset).reduce(upsertPreset,[]);}

export function storePresetCollection(presets,storage=globalThis.localStorage){
  if(!Array.isArray(presets)||presets.length>MAX_PRESET_COUNT)
    throw new Error("プリセットが多すぎます（上限"+MAX_PRESET_COUNT+"件）。保存していません。");
  const normalized=presets.map(normalizePreset);
  requireStorage(storage).setItem(PRESET_STORAGE_KEY,JSON.stringify(normalized));
  return normalized;}
