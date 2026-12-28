import {isHeic} from "./image-processing.js";
import {createCompositeEditor} from "./composite-editor.js";
import {createSingleEditor} from "./single-editor.js";

const $=id=>document.getElementById(id);

function switchTab(composite){
  $("singleView").hidden=composite;$("compositeView").hidden=!composite;
  $("tabSingle").classList.toggle("active",!composite);
  $("tabComposite").classList.toggle("active",composite);}

const single=createSingleEditor();
const composite=createCompositeEditor({
  setSingleSource:canvas=>single.setSource(canvas),
  setSingleStatus:message=>single.setStatus(message),
  switchTab
});

$("tabSingle").onclick=()=>switchTab(false);
$("tabComposite").onclick=()=>switchTab(true);

window.addEventListener("keydown",event=>{
  if(!(event.ctrlKey||event.metaKey)||event.altKey)return;
  const key=event.key.toLowerCase();
  const redo=key==="y"||(key==="z"&&event.shiftKey);
  if(key!=="z"&&key!=="y")return;
  const target=event.target,tag=target?.tagName?.toLowerCase();
  if(target?.isContentEditable||tag==="textarea")return;
  if(tag==="input"&&!["range","checkbox","radio","button"].includes(target.type))return;
  event.preventDefault();
  const editor=$("compositeView").hidden?single:composite;
  if(redo)editor.redo();else editor.undo();
});

let dragDepth=0;
window.addEventListener("dragenter",e=>{e.preventDefault();dragDepth++;$("dragOverlay").hidden=false;});
window.addEventListener("dragleave",e=>{dragDepth--;if(dragDepth<=0)$("dragOverlay").hidden=true;});
window.addEventListener("dragover",e=>e.preventDefault());
window.addEventListener("drop",e=>{
  e.preventDefault();dragDepth=0;$("dragOverlay").hidden=true;
  const files=[...e.dataTransfer.files].filter(f=>f.type.startsWith("image/")||isHeic(f));
  if(!files.length)return;
  if(files.length>1||!$("compositeView").hidden){switchTab(true);composite.handleCompFiles(files);}
  else single.handleSingleFile(files[0]);});
window.addEventListener("paste",e=>{
  const files=[...(e.clipboardData||{}).files||[]].filter(f=>f.type.startsWith("image/")||isHeic(f));
  if(!files.length)return;
  if(files.length>1||!$("compositeView").hidden){switchTab(true);composite.handleCompFiles(files);}
  else single.handleSingleFile(files[0]);});
