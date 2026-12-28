import {clamp,clampAspect,defaultCorners,quadAspect} from "./math.js";
import {
  ADJUST_DEFS,applyAdjust,autoAdjustValues,autoDetectCorners,createAdjustments,
  canvasToBlob,loadImageFile,resizeCanvas,sampleWhiteBalance,stripJpegMetadata,stripPngMetadata,warpQuad,
  MAX_COMPOSITE_EDGE
} from "./image-processing.js";
import {createHistory} from "./history.js";
import {
  createPreset,loadPresetCollection,MAX_PRESET_COUNT,MAX_PRESET_IMPORT_BYTES,parsePresetJson,
  serializePreset,storePresetCollection,upsertPreset
} from "./presets.js";
import {createRequestToken} from "./request-token.js";

const $=id=>document.getElementById(id);

export function createSingleEditor(){
  const state={source:null,corners:defaultCorners(),preset:"custom",fileBase:"painting",compare:false};
  const adjust=createAdjustments(),sliderEls={};
  const singleLoadRequest=createRequestToken();
  let previewTimer=null,whiteBalancePicking=false;
  let savedPresets=[];
  try{savedPresets=loadPresetCollection();}
  catch(error){$("presetStatus").textContent="保存済みプリセットを読み込めませんでした："+error.message;}

  function captureHistoryState(){
    return{
      corners:state.corners.map(({x,y})=>({x,y})),adjust:{...adjust},preset:state.preset,
      aspect:$("aspectSel").value,margin:$("marginRange").value,
      background:document.querySelector('input[name=bgMode]:checked').value,
      fill:$("fillColor").value,size:$("sizeSel").value,format:$("formatSel").value
    };}
  const history=createHistory(captureHistoryState());
  function updateHistoryButtons(){
    $("singleUndo").disabled=!history.canUndo;$("singleRedo").disabled=!history.canRedo;}
  function recordHistory(key=null){
    history.record(captureHistoryState(),key);updateHistoryButtons();}
  function applyHistoryState(snapshot){
    state.corners=snapshot.corners.map(({x,y})=>({x,y}));
    Object.assign(adjust,snapshot.adjust);state.preset=snapshot.preset;
    $("aspectSel").value=snapshot.aspect;$("marginRange").value=snapshot.margin;
    $("marginVal").textContent=snapshot.margin+"%";
    document.querySelectorAll('input[name=bgMode]').forEach(input=>input.checked=input.value===snapshot.background);
    $("fillColor").value=snapshot.fill;$("sizeSel").value=snapshot.size;$("formatSel").value=snapshot.format;
    document.querySelectorAll("#presetChips .chipbtn").forEach(button=>
      button.classList.toggle("active",button.dataset.preset===state.preset));
    syncAdjustUI();drawOverlay();schedulePreview();updateHistoryButtons();}
  function undo(){
    const snapshot=history.undo();if(!snapshot)return false;
    applyHistoryState(snapshot);return true;}
  function redo(){
    const snapshot=history.redo();if(!snapshot)return false;
    applyHistoryState(snapshot);return true;}
  function capturePresetSettings(){
    return{
      adjustments:{...adjust},corners:state.corners.map(({x,y})=>({x,y})),
      preset:state.preset,aspect:$("aspectSel").value,margin:parseFloat($("marginRange").value),
      background:document.querySelector('input[name=bgMode]:checked').value,
      fill:$("fillColor").value,size:$("sizeSel").value,format:$("formatSel").value
    };}
  function selectedPreset(){
    return savedPresets.find(preset=>preset.name===$("presetSelect").value)||null;}
  function refreshPresetOptions(selectedName=""){
    const select=$("presetSelect");select.replaceChildren();
    const placeholder=document.createElement("option");
    placeholder.value="";placeholder.textContent="保存済みプリセットを選択";select.append(placeholder);
    savedPresets.forEach(preset=>{
      const option=document.createElement("option");
      option.value=preset.name;option.textContent=preset.name;select.append(option);});
    select.value=savedPresets.some(preset=>preset.name===selectedName)?selectedName:"";
    const hasSelection=Boolean(selectedPreset());
    $("applyPreset").disabled=!hasSelection;
    $("exportPreset").disabled=!hasSelection;
    $("deletePreset").disabled=!hasSelection;}
  function persistPresets(next,selectedName,message){
    try{
      savedPresets=storePresetCollection(next);
      refreshPresetOptions(selectedName);
      $("presetStatus").textContent=message;
      return true;
    }catch(error){$("presetStatus").textContent="プリセットを保存できませんでした："+error.message;return false;}}
  function applyPreset(preset){
    const settings=preset.settings;
    Object.assign(adjust,settings.adjustments);
    if(settings.corners)state.corners=settings.corners.map(({x,y})=>({x,y}));
    state.preset=settings.preset;
    $("aspectSel").value=settings.aspect;$("marginRange").value=settings.margin;
    $("marginVal").textContent=settings.margin+"%";
    document.querySelectorAll('input[name=bgMode]').forEach(input=>input.checked=input.value===settings.background);
    $("fillColor").value=settings.fill;$("sizeSel").value=settings.size;$("formatSel").value=settings.format;
    document.querySelectorAll("#presetChips .chipbtn").forEach(button=>
      button.classList.toggle("active",button.dataset.preset===state.preset));
    syncAdjustUI();drawOverlay();history.endCoalescing();recordHistory();schedulePreview();
    $("presetStatus").textContent="「"+preset.name+"」を適用しました。各設定は引き続き編集できます。";}
  function saveCurrentPreset(){
    try{
      const preset=createPreset($("presetName").value,capturePresetSettings());
      const next=upsertPreset(savedPresets,preset);
      persistPresets(next,preset.name,"「"+preset.name+"」をこのブラウザーに保存しました。");
    }catch(error){$("presetStatus").textContent="プリセットを保存できませんでした："+error.message;}}
  function exportSelectedPreset(){
    const preset=selectedPreset();if(!preset)return;
    let url;
    try{
      const blob=new Blob([serializePreset(preset)],{type:"application/json"});
      url=URL.createObjectURL(blob);
      const link=document.createElement("a");link.href=url;link.download="adjustment-preset.json";link.click();
      $("presetStatus").textContent="「"+preset.name+"」をJSONで書き出しました。";
    }catch(error){$("presetStatus").textContent="JSONを書き出せませんでした："+error.message;}
    finally{if(url)setTimeout(()=>URL.revokeObjectURL(url),4000);}}
  async function importPresetFile(file){
    try{
      if(file.size>MAX_PRESET_IMPORT_BYTES)
        throw new Error("ファイルが大きすぎます（上限1MB）。全体を読み込んでいません。");
      const imported=parsePresetJson(await file.text());
      const next=imported.reduce(upsertPreset,savedPresets);
      if(next.length>MAX_PRESET_COUNT)
        throw new Error("読み込むとプリセットが上限"+MAX_PRESET_COUNT+"件を超えます。全体を読み込んでいません。");
      if(persistPresets(next,imported[0].name,imported.length+"件のプリセットを読み込みました。"))
        $("presetName").value=imported[0].name;
    }catch(error){$("presetStatus").textContent="JSONを読み込めませんでした："+error.message;}}

  function paintingAspect(){return state.source?quadAspect(state.corners,state.source.width,state.source.height):1;}
  function targetAspect(){
    if(state.preset==="ig45")return 0.8;
    if(state.preset==="ig11")return 1;
    if(state.preset==="ig191")return 1080/565;
    if(state.preset==="x")return paintingAspect();
    const v=$("aspectSel").value;
    return clampAspect(v==="painting"?paintingAspect():parseFloat(v));}
  function renderOutput(longEdge,source=state.source){
    if(!source)return null;
    const aspect=clampAspect(targetAspect());
    let W,H;
    if(state.preset==="ig45"){W=1080;H=1350;}
    else if(state.preset==="ig11"){W=1080;H=1080;}
    else if(state.preset==="ig191"){W=1080;H=565;}
    else{const le=Math.max(1,longEdge||1080);
      if(aspect>=1){W=le;H=Math.max(1,Math.round(le/aspect));}
      else{H=le;W=Math.max(1,Math.round(le*aspect));}}
    const out=document.createElement("canvas");out.width=W;out.height=H;
    const fill=$("fillColor").value;
    const m=parseFloat($("marginRange").value)/100;
    const inner={x:W*m,y:H*m,w:W*(1-2*m),h:H*(1-2*m)};
    const keepBg=document.querySelector('input[name=bgMode]:checked').value==="keep";
    if(keepBg&&m>0){
      const cx=state.corners.reduce((s,p)=>s+p.x,0)/4,cy=state.corners.reduce((s,p)=>s+p.y,0)/4;
      const k=1/(1-2*m);
      const expanded=state.corners.map(p=>({x:cx+(p.x-cx)*k,y:cy+(p.y-cy)*k}));
      const ex=m/(1-2*m);
      const rect={x:inner.x-inner.w*ex,y:inner.y-inner.h*ex,w:inner.w*(1+2*ex),h:inner.h*(1+2*ex)};
      warpQuad(source,expanded,rect,out,fill);
    }else{
      const octx=out.getContext("2d");octx.fillStyle=fill;octx.fillRect(0,0,W,H);
      const tmp=document.createElement("canvas");tmp.width=W;tmp.height=H;
      warpQuad(source,state.corners,inner,tmp,fill);
      octx.save();octx.beginPath();octx.rect(inner.x,inner.y,inner.w,inner.h);octx.clip();
      octx.drawImage(tmp,0,0);octx.restore();}
    return applyAdjust(out,adjust,fill);}
  function schedulePreview(){clearTimeout(previewTimer);previewTimer=setTimeout(updatePreview,60);}
  function exportLongEdge(){
    if(state.preset==="x")return 1600;
    if(state.preset.startsWith("ig"))return 1080;
    const v=parseInt($("sizeSel").value,10);
    if(v>0)return v;
    return Math.max(state.source.width,state.source.height);}
  function updatePreview(){
    if(!state.source)return;
    try{
      const source=resizeCanvas(state.source,MAX_COMPOSITE_EDGE);
      const out=state.compare?source:renderOutput(900,source);
      if(!out||!out.width||!out.height)throw new Error("プレビューを描画できませんでした。四隅を確認してください。");
      const pv=$("previewCanvas");pv.width=out.width;pv.height=out.height;
      pv.getContext("2d").drawImage(out,0,0);
      const le=exportLongEdge();
      $("exportInfo").textContent="書き出しサイズ目安：長辺 "+le+"px / "+$("formatSel").value.toUpperCase()+
        (state.preset!=="custom"?" / プリセット "+state.preset:"");
    }catch(error){
      $("exportInfo").textContent="プレビューを表示できませんでした："+(error.message||"予期しないエラー")+
        " 四隅をリセットするかUndoで戻してください。";}}
  function drawOverlay(){
    const ov=$("overlayCanvas"),src=state.source;if(!src)return;
    const display=resizeCanvas(src,MAX_COMPOSITE_EDGE);
    ov.width=display.width;ov.height=display.height;
    const ctx=ov.getContext("2d");ctx.clearRect(0,0,ov.width,ov.height);
    const pts=state.corners.map(p=>({x:p.x*ov.width,y:p.y*ov.height}));
    ctx.strokeStyle="#cfbcff";ctx.lineWidth=Math.max(2,ov.width/400);
    ctx.beginPath();pts.forEach((p,i)=>i?ctx.lineTo(p.x,p.y):ctx.moveTo(p.x,p.y));ctx.closePath();ctx.stroke();
    const r=Math.max(12,ov.width/45);
    pts.forEach(p=>{ctx.beginPath();ctx.arc(p.x,p.y,r,0,7);ctx.fillStyle="rgba(103,80,164,.85)";ctx.fill();
      ctx.lineWidth=3;ctx.strokeStyle="#fff";ctx.stroke();});}
  function setSource(canvas,base){
    state.source=canvas;if(base)state.fileBase=base;
    history.reset(captureHistoryState());updateHistoryButtons();
    whiteBalancePicking=false;
    $("whiteBalancePicker").setAttribute("aria-pressed","false");
    $("overlayCanvas").style.cursor="";
    const display=resizeCanvas(canvas,MAX_COMPOSITE_EDGE);
    const sc=$("sourceCanvas");sc.width=display.width;sc.height=display.height;
    sc.getContext("2d").drawImage(display,0,0);
    $("cornerCard").hidden=false;$("finishCard").hidden=false;$("exportCard").hidden=false;
    drawOverlay();schedulePreview();}
  async function handleSingleFile(file){
    const request=singleLoadRequest.next();
    $("singleStatus").textContent="読み込み中…";
    try{
      const{canvas,heicImages,warning}=await loadImageFile(file);
      if(!singleLoadRequest.isCurrent(request))return;
      state.fileBase=file.name.replace(/\.[^.]+$/,"")||"painting";
      if(heicImages&&heicImages.length>1)showHeicPanel(heicImages);
      else $("heicPanel").hidden=true;
      const detected=autoDetectCorners(canvas);
      state.corners=detected||defaultCorners();
      setSource(canvas);
      $("singleStatus").textContent=file.name+"（"+canvas.width+"×"+canvas.height+"）を読み込みました。"+
        (detected?"四隅を自動検出しました（目安）。":"四隅は手で合わせてください。")+
        (warning?" "+warning:"");
    }catch(e){if(singleLoadRequest.isCurrent(request))$("singleStatus").textContent="読み込めませんでした："+e.message;}}
  function showHeicPanel(images){
    const panel=$("heicPanel");panel.hidden=false;
    const primary=images.filter(i=>i.primary).length,aux=images.length-primary;
    panel.innerHTML="<strong>HEIC内の画像：主画像 "+primary+"枚 / 補助画像 "+aux+"枚</strong>"+
      "<label class='radio'><input type='checkbox' id='heicAuxToggle'> 補助画像も含める</label>"+
      "<div class='thumbs'></div><p class='note'>使う画像をタップしてください。補助画像は深度マップやサムネイルの場合があります。</p>";
    const thumbs=panel.querySelector(".thumbs");
    const render=()=>{
      thumbs.innerHTML="";
      const includeAux=panel.querySelector("#heicAuxToggle").checked;
      images.forEach((im,idx)=>{
        if(!im.primary&&!includeAux)return;
        const fig=document.createElement("figure");
        const img=document.createElement("img");
        img.src=im.canvas.toDataURL("image/jpeg",0.7);
        img.alt=(im.primary?"主画像":"補助画像")+" "+(idx+1);
        if(im.canvas===state.source)img.classList.add("selected");
        img.onclick=()=>{state.corners=autoDetectCorners(im.canvas)||defaultCorners();setSource(im.canvas);render();};
        const cap=document.createElement("figcaption");
        cap.textContent=(im.primary?"主画像":"補助画像")+" "+im.width+"×"+im.height;
        fig.append(img,cap);thumbs.append(fig);});};
    panel.querySelector("#heicAuxToggle").onchange=render;render();}

  function setupCornerDragging(){
    const ov=$("overlayCanvas");let dragIdx=-1;
    const pos=e=>{const r=ov.getBoundingClientRect();
      return{x:clamp((e.clientX-r.left)/r.width,0,1),y:clamp((e.clientY-r.top)/r.height,0,1)};};
    ov.addEventListener("pointerdown",e=>{
      if(!state.source)return;const p=pos(e);
      if(whiteBalancePicking){
        whiteBalancePicking=false;
        ov.style.cursor="";
        $("whiteBalancePicker").setAttribute("aria-pressed","false");
        try{
          const sample=sampleWhiteBalance(state.source,p.x*state.source.width,p.y*state.source.height);
          if(!sample.samples){
            $("whiteBalanceStatus").textContent="補正できませんでした。有効な画素がありません。白飛び/黒つぶれの少ない部分を選んでください。";
            return;}
          adjust.temperature=sample.temperature;syncAdjustUI();recordHistory();schedulePreview();
          const warnings=[];
          if(sample.clipped)warnings.push("白飛び/黒つぶれの画素 "+sample.clipped+" 個を除外");
          if(sample.transparent)warnings.push("透明画素 "+sample.transparent+" 個を除外");
          $("whiteBalanceStatus").textContent="色温度を "+adjust.temperature+" に設定しました（有効 "+sample.samples+" 画素）。"+
            (warnings.length?" "+warnings.join("、")+"。":"");
        }catch(error){$("whiteBalanceStatus").textContent="色温度を推定できませんでした："+error.message;}
        return;}
      let best=1e9;state.corners.forEach((c,i)=>{const d=Math.hypot(c.x-p.x,(c.y-p.y)*state.source.height/state.source.width);
        if(d<best){best=d;dragIdx=i;}});
      if(best>0.18){dragIdx=-1;return;}
      ov.setPointerCapture(e.pointerId);move(e);});
    function move(e){
      if(dragIdx<0)return;const p=pos(e);
      state.corners[dragIdx]=p;recordHistory("corners");drawOverlay();schedulePreview();
      const mag=$("magnifier");mag.hidden=false;
      const stage=$("stage").getBoundingClientRect();
      mag.style.left=clamp(e.clientX-stage.left-70,0,stage.width-140)+"px";
      mag.style.top=clamp(e.clientY-stage.top-160,0,stage.height-140)+"px";
      const mc=mag.getContext("2d"),src=state.source,zoom=140/(src.width*0.08);
      mc.fillStyle="#000";mc.fillRect(0,0,140,140);
      mc.drawImage(src,p.x*src.width-70/zoom,p.y*src.height-70/zoom,140/zoom,140/zoom,0,0,140,140);
      mc.strokeStyle="#cfbcff";mc.beginPath();mc.moveTo(70,0);mc.lineTo(70,140);mc.moveTo(0,70);mc.lineTo(140,70);mc.stroke();}
    ov.addEventListener("pointermove",move);
    const end=()=>{dragIdx=-1;history.endCoalescing();$("magnifier").hidden=true;};
    ov.addEventListener("pointerup",end);ov.addEventListener("pointercancel",end);}

  function syncAdjustUI(){Object.keys(sliderEls).forEach(k=>{
    sliderEls[k].input.value=adjust[k];sliderEls[k].label.textContent=adjust[k];});}
  function setPreset(name){
    state.preset=name;
    document.querySelectorAll("#presetChips .chipbtn").forEach(b=>b.classList.toggle("active",b.dataset.preset===name));
    if(name==="x"){$("sizeSel").value="1600";$("formatSel").value="jpeg";}
    if(name.startsWith("ig"))$("formatSel").value="jpeg";
    recordHistory();schedulePreview();}
  async function downloadExport(){
    const button=$("downloadBtn"),status=$("exportStatus");
    button.disabled=true;button.setAttribute("aria-busy","true");status.textContent="書き出し中…";
    let objectUrl;
    try{
      const format=$("formatSel").value;
      const out=renderOutput(exportLongEdge());if(!out)throw new Error("先に画像を読み込んでください。");
      const blob=await canvasToBlob(out,"image/"+format,0.92);
      let bytes=new Uint8Array(await blob.arrayBuffer());
      bytes=format==="jpeg"?stripJpegMetadata(bytes):stripPngMetadata(bytes);
      const suffix=state.preset==="custom"?"_finished":"_"+state.preset;
      const a=document.createElement("a");
      objectUrl=URL.createObjectURL(new Blob([bytes],{type:"image/"+format}));
      a.href=objectUrl;a.download=state.fileBase+suffix+"."+(format==="jpeg"?"jpg":"png");
      a.click();status.textContent="画像を書き出しました。";
    }catch(e){status.textContent="書き出せませんでした："+(e.message||"予期しないエラー");}
    finally{
      if(objectUrl)setTimeout(()=>URL.revokeObjectURL(objectUrl),4000);
      button.disabled=false;button.removeAttribute("aria-busy");}}

  $("fileInput").onchange=e=>{if(e.target.files[0])handleSingleFile(e.target.files[0]);};
  $("singleUndo").onclick=undo;$("singleRedo").onclick=redo;
  $("autoDetect").onclick=()=>{if(!state.source)return;
    const q=autoDetectCorners(state.source);
    if(q){state.corners=q;recordHistory();drawOverlay();schedulePreview();$("singleStatus").textContent="四隅を自動検出しました（目安）。ずれている角は手で直してください。";}
    else $("singleStatus").textContent="自動検出できませんでした。四隅を手で合わせてください。";};
  $("resetCorners").onclick=()=>{state.corners=defaultCorners();recordHistory();drawOverlay();schedulePreview();};
  $("whiteBalancePicker").setAttribute("aria-pressed","false");
  $("whiteBalancePicker").onclick=()=>{
    whiteBalancePicking=!whiteBalancePicking;
    $("whiteBalancePicker").setAttribute("aria-pressed",String(whiteBalancePicking));
    $("overlayCanvas").style.cursor=whiteBalancePicking?"crosshair":"";
    $("whiteBalanceStatus").textContent=whiteBalancePicking
      ?"画像上の白または灰色の無彩色部分をクリックしてください。白飛び/黒つぶれの画素は除外されます。"
      :"色温度ピッカーを解除しました。";};
  ADJUST_DEFS.forEach(([key,label,min,max])=>{
    const lab=document.createElement("label");lab.innerHTML=label+" <span>0</span>";
    const input=document.createElement("input");
    input.type="range";input.min=min;input.max=max;input.step=key==="rotation"||key==="tilt"?0.1:1;input.value=0;
    input.oninput=()=>{adjust[key]=parseFloat(input.value);lab.querySelector("span").textContent=input.value;
      recordHistory("adjust:"+key);schedulePreview();};
    ["pointerup","pointercancel","change","keyup","blur"].forEach(event=>
      input.addEventListener(event,()=>history.endCoalescing()));
    lab.append(input);$("adjustSliders").append(lab);sliderEls[key]={input,label:lab.querySelector("span")};});
  $("autoAdjust").onclick=()=>{if(state.source){
    const source=resizeCanvas(state.source,MAX_COMPOSITE_EDGE);
    autoAdjustValues(renderOutput(600,source)||source,adjust);syncAdjustUI();recordHistory();schedulePreview();}};
  $("resetAdjust").onclick=()=>{ADJUST_DEFS.forEach(d=>adjust[d[0]]=d[4]);syncAdjustUI();recordHistory();schedulePreview();};
  $("compareToggle").onchange=e=>{state.compare=e.target.checked;updatePreview();};
  $("previewCanvas").addEventListener("pointerdown",()=>{if(state.source){state.compare=true;updatePreview();}});
  $("previewCanvas").addEventListener("pointerup",()=>{state.compare=$("compareToggle").checked;updatePreview();});
  ["aspectSel","fillColor","sizeSel","formatSel"].forEach(id=>$(id).onchange=()=>{
    if(id==="aspectSel"&&state.preset!=="custom"){setPreset("custom");return;}
    recordHistory();schedulePreview();});
  $("marginRange").oninput=e=>{$("marginVal").textContent=e.target.value+"%";recordHistory("margin");schedulePreview();};
  ["pointerup","pointercancel","change","keyup","blur"].forEach(event=>
    $("marginRange").addEventListener(event,()=>history.endCoalescing()));
  document.querySelectorAll('input[name=bgMode]').forEach(r=>r.onchange=()=>{recordHistory();schedulePreview();});
  document.querySelectorAll("#presetChips .chipbtn").forEach(b=>b.onclick=()=>setPreset(b.dataset.preset));
  $("presetSelect").onchange=()=>{
    const preset=selectedPreset();
    if(preset)$("presetName").value=preset.name;
    refreshPresetOptions(preset?.name||"");};
  $("savePreset").onclick=saveCurrentPreset;
  $("applyPreset").onclick=()=>{const preset=selectedPreset();if(preset)applyPreset(preset);};
  $("exportPreset").onclick=exportSelectedPreset;
  $("importPresetButton").onclick=()=>$("importPresetFile").click();
  $("importPresetFile").onchange=async e=>{
    const file=e.target.files[0];
    if(file)await importPresetFile(file);
    e.target.value="";};
  $("deletePreset").onclick=()=>{
    const preset=selectedPreset();if(!preset)return;
    persistPresets(savedPresets.filter(item=>item.name!==preset.name),"","「"+preset.name+"」を削除しました。");};
  $("downloadBtn").onclick=downloadExport;
  refreshPresetOptions();
  setupCornerDragging();
  updateHistoryButtons();

  return{
    setSource,
    handleSingleFile,
    setStatus(message){$("singleStatus").textContent=message;},
    undo,redo,
    canUndo(){return history.canUndo;},
    canRedo(){return history.canRedo;}
  };}
