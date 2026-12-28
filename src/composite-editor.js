import {clamp,defaultCorners,quadAspect} from "./math.js";
import {autoDetectCorners,MAX_COMPOSITE_EDGE,MAX_IMAGE_PIXELS,resizeCanvas,warpQuad,loadImageFile} from "./image-processing.js";
import {refineAlignment,warpByHomography} from "./alignment.js";
import {createSamplePhotos} from "./samples.js";
import {canAddCompositeImage,createCompositeState,invalidateCompositeState} from "./composite-state.js";
import {createHistory} from "./history.js";

const $=id=>document.getElementById(id);

export function createCompositeEditor({setSingleSource,setSingleStatus,switchTab}){
  const comp=createCompositeState();
  let compLoadQueue=Promise.resolve();
  let nextHistoryId=0;
  function captureHistoryState(){
    return{
      items:comp.items.map(item=>({
        corners:item.corners.map(({x,y})=>({x,y})),dx:item.dx,dy:item.dy
      })),
      method:$("compMethod").value
    };}
  const history=createHistory(captureHistoryState());
  function updateHistoryButtons(){
    $("compHistoryControls").hidden=comp.items.length===0;
    $("compUndo").disabled=!history.canUndo;$("compRedo").disabled=!history.canRedo;}
  function recordHistory(key=null){
    history.record(captureHistoryState(),key);updateHistoryButtons();}
  function applyHistoryState(snapshot){
    const previous=captureHistoryState();
    const alignmentsChanged=JSON.stringify(previous.items)!==JSON.stringify(snapshot.items);
    const methodChanged=previous.method!==snapshot.method;
    comp.items.forEach((item,index)=>{
      item.corners=snapshot.items[index].corners.map(({x,y})=>({x,y}));
      item.dx=snapshot.items[index].dx;item.dy=snapshot.items[index].dy;});
    $("compMethod").value=snapshot.method;
    if(alignmentsChanged)invalidateComposite();
    renderCompItems();
    if(!alignmentsChanged&&methodChanged&&comp.warped.length){
      comp.result=compositeCanvases(comp.warped,$("compMethod").value);showCompPreview();}
    updateHistoryButtons();}
  function undo(){
    const snapshot=history.undo();if(!snapshot)return false;
    applyHistoryState(snapshot);return true;}
  function redo(){
    const snapshot=history.redo();if(!snapshot)return false;
    applyHistoryState(snapshot);return true;}

  function invalidateComposite(){
    if(!invalidateCompositeState(comp))return;
    $("sendToFinish").hidden=true;$("compPreview").hidden=true;
    $("compStatus").textContent="合成条件が変更されました。再合成してください。";}
  function addCompItem(canvas,name){
    if(!canAddCompositeImage(comp.items,canvas))return false;
    invalidateComposite();
    const item={historyId:++nextHistoryId,canvas,name,corners:autoDetectCorners(canvas)||defaultCorners(),dx:0,dy:0,resultText:""};
    comp.items.push(item);renderCompItems();history.reset(captureHistoryState());updateHistoryButtons();return true;}
  function renderCompItems(){
    const wrap=$("compItems");wrap.innerHTML="";
    comp.items.forEach((item,idx)=>{
      const div=document.createElement("div");div.className="comp-item";
      div.innerHTML="<h3></h3>"+
        "<div class='comp-stage'><canvas></canvas><canvas class='ov'></canvas></div>"+
        "<div class='fine'><label>手動微調整 X <span></span><input type='range' min='-20' max='20' step='1'></label>"+
        "<label>手動微調整 Y <span></span><input type='range' min='-20' max='20' step='1'></label></div>"+
        "<p class='note result'></p><button class='btn text remove'>この写真を外す</button>";
      div.querySelector("h3").textContent=(idx+1)+"枚目"+(idx===0?"（基準）":"")+"："+item.name;
      const base=div.querySelector("canvas"),ov=div.querySelector(".ov");
      const display=resizeCanvas(item.canvas,MAX_COMPOSITE_EDGE);
      base.width=display.width;base.height=display.height;
      base.getContext("2d").drawImage(display,0,0);
      const drawOv=()=>{
        ov.width=display.width;ov.height=display.height;
        const ctx=ov.getContext("2d"),pts=item.corners.map(p=>({x:p.x*ov.width,y:p.y*ov.height}));
        ctx.strokeStyle="#cfbcff";ctx.lineWidth=Math.max(2,ov.width/400);
        ctx.beginPath();pts.forEach((p,i)=>i?ctx.lineTo(p.x,p.y):ctx.moveTo(p.x,p.y));ctx.closePath();ctx.stroke();
        const r=Math.max(12,ov.width/45);
        pts.forEach(p=>{ctx.beginPath();ctx.arc(p.x,p.y,r,0,7);ctx.fillStyle="rgba(103,80,164,.85)";ctx.fill();
          ctx.lineWidth=3;ctx.strokeStyle="#fff";ctx.stroke();});};
      drawOv();
      let drag=-1;
      ov.addEventListener("pointerdown",e=>{
        const r=ov.getBoundingClientRect(),x=(e.clientX-r.left)/r.width,y=(e.clientY-r.top)/r.height;
        let best=1e9;item.corners.forEach((c,i)=>{const d=Math.hypot(c.x-x,c.y-y);if(d<best){best=d;drag=i;}});
        if(best>0.18)drag=-1;else ov.setPointerCapture(e.pointerId);});
      ov.addEventListener("pointermove",e=>{
        if(drag<0)return;const r=ov.getBoundingClientRect();
        item.corners[drag]={x:clamp((e.clientX-r.left)/r.width,0,1),y:clamp((e.clientY-r.top)/r.height,0,1)};
        invalidateComposite();recordHistory("corners:"+item.historyId);drawOv();});
      const endDrag=()=>{drag=-1;history.endCoalescing();};
      ov.addEventListener("pointerup",endDrag);ov.addEventListener("pointercancel",endDrag);
      const sliders=div.querySelectorAll("input[type=range]");
      sliders[0].value=item.dx;sliders[0].previousElementSibling.textContent=item.dx+"px";
      sliders[1].value=item.dy;sliders[1].previousElementSibling.textContent=item.dy+"px";
      [["dx",sliders[0]],["dy",sliders[1]]].forEach(([axis,input])=>{
        input.oninput=e=>{
          item[axis]=+e.target.value;e.target.previousElementSibling.textContent=item[axis]+"px";
          invalidateComposite();recordHistory("offset:"+item.historyId+":"+axis);};
        ["pointerup","pointercancel","change","keyup","blur"].forEach(event=>
          input.addEventListener(event,()=>history.endCoalescing()));});
      div.querySelector(".result").textContent=item.resultText;
      div.querySelector(".remove").onclick=()=>{
        invalidateComposite();comp.items.splice(idx,1);renderCompItems();
        history.reset(captureHistoryState());updateHistoryButtons();};
      wrap.append(div);});
    $("compControls").hidden=comp.items.length<2;
    $("runComposite").hidden=comp.items.length<2;}
  function handleCompFiles(files){
    const list=[...files];
    compLoadQueue=compLoadQueue.then(()=>processCompFiles(list));
    return compLoadQueue;}
  async function processCompFiles(list){
    $("compStatus").textContent="読み込み中…";
    let skipped=0;
    for(const f of list){
      if(comp.items.length>=8){skipped++;continue;}
      try{
        const{canvas}=await loadImageFile(f);
        if(!addCompItem(canvas,f.name)){
          skipped++;$("compStatus").textContent=f.name+" は合計画素数の上限を超えるため追加できません。";}
      }catch(e){skipped++;$("compStatus").textContent=f.name+" を読み込めませんでした："+e.message;}}
    $("compStatus").textContent=comp.items.length+"枚読み込み済み。"+
      (skipped?" "+skipped+"枚は上限または読み込みエラーのため追加できませんでした。":"")+
      "各写真の四隅を合わせて「追い込んで合成する」を押してください。";}
  function compositeCanvases(canvases,method){
    const W=canvases[0].width,H=canvases[0].height;
    const datas=canvases.map(c=>c.getContext("2d",{willReadFrequently:true}).getImageData(0,0,W,H).data);
    const out=document.createElement("canvas");out.width=W;out.height=H;
    const octx=out.getContext("2d",{willReadFrequently:true});
    const img=octx.createImageData(W,H),od=img.data,n=datas.length;
    for(let i=0;i<W*H;i++){
      for(let c=0;c<3;c++){
        const vals=datas.map(d=>d[i*4+c]).sort((a,b)=>a-b);
        let v;
        if(method==="mean")v=vals.reduce((s,x)=>s+x,0)/n;
        else if(method==="dark")v=vals[Math.floor((n-1)*0.25)];
        else v=vals[Math.floor(n/2)];
        od[i*4+c]=v;}
      od[i*4+3]=255;}
    octx.putImageData(img,0,0);return out;}
  function showCompPreview(){
    if(!comp.result)return;
    const mode=$("compViewMode").value,pv=$("compPreview");pv.hidden=false;
    pv.width=comp.result.width;pv.height=comp.result.height;
    const ctx=pv.getContext("2d");
    if(mode==="result")ctx.drawImage(comp.result,0,0);
    else if(mode==="overlay"){ctx.globalAlpha=1;ctx.drawImage(comp.warped[0],0,0);
      ctx.globalAlpha=0.5;comp.warped.slice(1).forEach(c=>ctx.drawImage(c,0,0));ctx.globalAlpha=1;}
    else{
      const W=pv.width,H=pv.height;
      const a=comp.warped[0].getContext("2d",{willReadFrequently:true}).getImageData(0,0,W,H).data;
      const b=comp.warped[1].getContext("2d",{willReadFrequently:true}).getImageData(0,0,W,H).data;
      const img=ctx.createImageData(W,H);
      for(let i=0;i<a.length;i+=4){for(let c=0;c<3;c++)img.data[i+c]=clamp(Math.abs(a[i+c]-b[i+c])*3,0,255);img.data[i+3]=255;}
      ctx.putImageData(img,0,0);}}
  function runComposite(){
    if(comp.items.length<2)return;
    invalidateComposite();
    const version=comp.version;
    $("compStatus").textContent="位置合わせと合成中…";
    setTimeout(()=>{
      if(version!==comp.version)return;
      try{
        const ref=comp.items[0];
        const aspect=quadAspect(ref.corners,ref.canvas.width,ref.canvas.height);
        const W=1000,H=Math.round(1000/aspect);
        if(!Number.isFinite(H)||H<1||W*H>MAX_IMAGE_PIXELS)
          throw new Error("四隅の比率が極端なため合成できません。四隅を確認してください。");
        const warped=comp.items.map(item=>{
          const c=document.createElement("canvas");c.width=W;c.height=H;
          const source=resizeCanvas(item.canvas,MAX_COMPOSITE_EDGE);
          warpQuad(source,item.corners,{x:0,y:0,w:W,h:H},c,"#000000");
          if(item.dx||item.dy){const t=document.createElement("canvas");t.width=W;t.height=H;
            const tc=t.getContext("2d");tc.fillStyle="#000";tc.fillRect(0,0,W,H);
            tc.drawImage(c,item.dx*(W/720),item.dy*(W/720));return t;}
          return c;});
        comp.items.forEach((item,i)=>{
          if(i===0){item.resultText="基準写真";return;}
          const r=refineAlignment(warped[0],warped[i]);
          if(r){warped[i]=warpByHomography(warped[i],r.H,W,H);
            item.resultText="特徴点"+r.points+"点、ずれ "+r.before.toFixed(1)+"px → "+r.after.toFixed(1)+"px（長辺720px換算）";}
          else item.resultText="特徴点で追い込めなかったため、四隅のみで合成しました（模様の少ない絵では起こります）";});
        comp.warped=warped;
        comp.result=compositeCanvases(warped,$("compMethod").value);
        renderCompItems();showCompPreview();
        $("sendToFinish").hidden=false;
        $("compStatus").textContent="合成できました。表示切替で重ね・差分も確認できます。";
      }catch(e){invalidateComposite();$("compStatus").textContent="合成できませんでした："+(e.message||"予期しないエラー");}
    },30);}
  function sendCompositeToFinish(){
    if(!comp.result||!comp.items.length)return;
    const ref=comp.items[0];
    const base=document.createElement("canvas");base.width=ref.canvas.width;base.height=ref.canvas.height;
    const ctx=base.getContext("2d");ctx.drawImage(ref.canvas,0,0);
    const pts=ref.corners.map(p=>({x:p.x*base.width,y:p.y*base.height}));
    const minX=Math.min(...pts.map(p=>p.x)),minY=Math.min(...pts.map(p=>p.y));
    const maxX=Math.max(...pts.map(p=>p.x)),maxY=Math.max(...pts.map(p=>p.y));
    ctx.save();ctx.beginPath();pts.forEach((p,i)=>i?ctx.lineTo(p.x,p.y):ctx.moveTo(p.x,p.y));ctx.closePath();ctx.clip();
    ctx.drawImage(comp.result,minX,minY,maxX-minX,maxY-minY);ctx.restore();
    setSingleSource(base);switchTab(false);
    setSingleStatus("合成結果を仕上げへ渡しました。背景は基準写真（1枚目）のもので、背景部分はテカリ抑制の対象外です。");}
  function makeSamples(){
    invalidateComposite();
    comp.items=createSamplePhotos().map(item=>({...item,historyId:++nextHistoryId}));
    renderCompItems();
    history.reset(captureHistoryState());updateHistoryButtons();
    $("compStatus").textContent="サンプル3枚を用意しました。四隅は少しずらしてあります。「追い込んで合成する」を押してください。";}

  $("compInput").onchange=e=>handleCompFiles(e.target.files);
  $("compUndo").onclick=undo;$("compRedo").onclick=redo;
  $("sampleBtn").onclick=makeSamples;
  $("runComposite").onclick=runComposite;
  $("sendToFinish").onclick=sendCompositeToFinish;
  $("compViewMode").onchange=showCompPreview;
  $("compMethod").onchange=()=>{
    recordHistory();
    if(comp.warped.length){comp.result=compositeCanvases(comp.warped,$("compMethod").value);showCompPreview();}};

  updateHistoryButtons();
  return{
    handleCompFiles,undo,redo,
    canUndo(){return history.canUndo;},
    canRedo(){return history.canRedo;}
  };}
