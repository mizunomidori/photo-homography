function clone(value){
  if(Array.isArray(value))return value.map(clone);
  if(value&&typeof value==="object")
    return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,clone(item)]));
  return value;}

function equal(a,b){return JSON.stringify(a)===JSON.stringify(b);}

export function createHistory(initialSnapshot,{limit=50}={}){
  if(!Number.isInteger(limit)||limit<1)throw new RangeError("History limit must be a positive integer.");
  let snapshots=[clone(initialSnapshot)],index=0,coalescingKey=null;
  function record(snapshot,key=null){
    const next=clone(snapshot),changed=!equal(snapshots[index],next);
    if(changed){
      if(key!==null&&key===coalescingKey)snapshots[index]=next;
      else{
        snapshots=snapshots.slice(0,index+1);
        snapshots.push(next);index++;
        if(snapshots.length>limit){snapshots.shift();index--;}}
    }
    coalescingKey=key;
    return changed;}
  function undo(){
    if(index===0)return null;
    index--;coalescingKey=null;return clone(snapshots[index]);}
  function redo(){
    if(index>=snapshots.length-1)return null;
    index++;coalescingKey=null;return clone(snapshots[index]);}
  return{
    record,undo,redo,
    reset(snapshot){snapshots=[clone(snapshot)];index=0;coalescingKey=null;},
    endCoalescing(){coalescingKey=null;},
    get canUndo(){return index>0;},
    get canRedo(){return index<snapshots.length-1;}
  };}
