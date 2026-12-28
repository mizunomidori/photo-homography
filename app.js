"use strict";
/* 油絵写真仕上げ (photo-homography)
   ブラウザ内処理のみ。学習済みAIモデル・AI推論API・外部送信は使わない。
   自動四隅検出・特徴点追い込みは古典的画像処理（Sobel / Harris / パッチ照合 / RANSAC）。
   HEIC読み込みは必要時のみ、ハッシュ検証した libheif (WASM) をCDNから読み込む。画像自体は送信しない。 */
const $=id=>document.getElementById(id);
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const lerp=(a,b,t)=>a+(b-a)*t;
const MAX_IMAGE_PIXELS=40_000_000;
const MAX_COMPOSITE_PIXELS=80_000_000;
const MAX_COMPOSITE_EDGE=1600;

/* ---------- 線形代数・射影変換 ---------- */
function solveLinear(A,b){const n=b.length,M=A.map((r,i)=>[...r,b[i]]);
  for(let c=0;c<n;c++){let p=c;for(let r=c+1;r<n;r++)if(Math.abs(M[r][c])>Math.abs(M[p][c]))p=r;
    if(Math.abs(M[p][c])<1e-12)return null;[M[c],M[p]]=[M[p],M[c]];
    const d=M[c][c];for(let j=c;j<=n;j++)M[c][j]/=d;
    for(let r=0;r<n;r++){if(r===c)continue;const f=M[r][c];if(f)for(let j=c;j<=n;j++)M[r][j]-=f*M[c][j];}}
  return M.map(r=>r[n]);}
/* src4点 -> dst4点 のホモグラフィ (3x3, h[8]=1) */
function homography(src,dst){const A=[],b=[];
  for(let i=0;i<4;i++){const{x,y}=src[i],{x:u,y:v}=dst[i];
    A.push([x,y,1,0,0,0,-u*x,-u*y]);b.push(u);
    A.push([0,0,0,x,y,1,-v*x,-v*y]);b.push(v);}
  const h=solveLinear(A,b);return h?[...h,1]:null;}
function applyH(h,x,y){const w=h[6]*x+h[7]*y+h[8];return{x:(h[0]*x+h[1]*y+h[2])/w,y:(h[3]*x+h[4]*y+h[5])/w};}
function invertH(h){const[a,b,c,d,e,f,g,i,j]=h;
  const A=e*j-f*i,B=c*i-b*j,C=b*f-c*e,D=f*g-d*j,E=a*j-c*g,F=c*d-a*f,G=d*i-e*g,H=b*g-a*i,I=a*e-b*d;
  const det=a*A+b*D+c*G;if(!det)return null;
  return[A/det,B/det,C/det,D/det,E/det,F/det,G/det,H/det,I/det];}
/* srcCanvas を quad(正規化座標4点) -> dstRect(px) へ射影変換して out に描く */
function warpQuad(srcCanvas,quad,dstRect,out,fill){
  const sw=srcCanvas.width,sh=srcCanvas.height;
  const srcPts=quad.map(p=>({x:p.x*sw,y:p.y*sh}));
  const dstPts=[{x:dstRect.x,y:dstRect.y},{x:dstRect.x+dstRect.w,y:dstRect.y},
                {x:dstRect.x+dstRect.w,y:dstRect.y+dstRect.h},{x:dstRect.x,y:dstRect.y+dstRect.h}];
  const H=homography(srcPts,dstPts);if(!H)return false;
  const inv=invertH(H);if(!inv)return false;
  const sctx=srcCanvas.getContext("2d",{willReadFrequently:true});
  const sd=sctx.getImageData(0,0,sw,sh).data;
  const octx=out.getContext("2d",{willReadFrequently:true});
  const ow=out.width,oh=out.height,img=octx.createImageData(ow,oh),od=img.data;
  const fr=fill?parseInt(fill.slice(1,3),16):0,fg=fill?parseInt(fill.slice(3,5),16):0,fb=fill?parseInt(fill.slice(5,7),16):0;
  for(let y=0;y<oh;y++)for(let x=0;x<ow;x++){
    const p=applyH(inv,x+0.5,y+0.5),o=(y*ow+x)*4;
    if(p.x<0||p.y<0||p.x>sw-1||p.y>sh-1){od[o]=fr;od[o+1]=fg;od[o+2]=fb;od[o+3]=255;continue;}
    const x0=Math.floor(p.x),y0=Math.floor(p.y),fx=p.x-x0,fy=p.y-y0;
    const x1=Math.min(sw-1,x0+1),y1=Math.min(sh-1,y0+1);
    for(let c=0;c<3;c++){
      const v00=sd[(y0*sw+x0)*4+c],v10=sd[(y0*sw+x1)*4+c],v01=sd[(y1*sw+x0)*4+c],v11=sd[(y1*sw+x1)*4+c];
      od[o+c]=lerp(lerp(v00,v10,fx),lerp(v01,v11,fx),fy);}
    od[o+3]=255;}
  octx.putImageData(img,0,0);return true;}
function quadAspect(quad,sw,sh){const p=quad.map(q=>({x:q.x*sw,y:q.y*sh}));
  const d=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
  const w=(d(p[0],p[1])+d(p[3],p[2]))/2,h=(d(p[0],p[3])+d(p[1],p[2]))/2;
  return h>0?w/h:1;}
function defaultCorners(){return[{x:.08,y:.08},{x:.92,y:.08},{x:.92,y:.92},{x:.08,y:.92}];}

/* ---------- 画像読み込み ---------- */
function canvasFromBitmap(bmp){
  if(bmp.width*bmp.height>MAX_IMAGE_PIXELS){bmp.close?.();throw new Error("画像が大きすぎます（最大4000万画素）。");}
  try{const c=document.createElement("canvas");
    c.width=bmp.width;c.height=bmp.height;c.getContext("2d").drawImage(bmp,0,0);return c;}
  finally{bmp.close?.();}}
async function decodeNative(file){
  let bmp;
  try{bmp=await createImageBitmap(file,{imageOrientation:"from-image"});}
  catch(e){try{bmp=await createImageBitmap(file);}catch(e2){return null;}}
  return canvasFromBitmap(bmp);}
function isHeic(file){return /\.hei[cf]$/i.test(file.name)||/image\/hei[cf]/.test(file.type||"");}
let libheifPromise=null;
async function loadLibheif(){
  if(!libheifPromise)libheifPromise=(async()=>{
    const url="https://cdn.jsdelivr.net/npm/libheif-js@1.19.8/libheif-wasm/libheif-bundle.mjs";
    const response=await fetch(url,{credentials:"omit"});
    if(!response.ok)throw new Error("HEIC復号ライブラリを取得できませんでした（HTTP "+response.status+"）。");
    const source=await response.arrayBuffer();
    const digest=await crypto.subtle.digest("SHA-256",source);
    const hash=btoa(String.fromCharCode(...new Uint8Array(digest)));
    if(hash!=="g2Piet1sWHsg8YP7dGpYP5fyjoZB8SlVoaVQw4pPmWk=")
      throw new Error("HEIC復号ライブラリの整合性を確認できませんでした。");
    const moduleUrl=URL.createObjectURL(new Blob([source],{type:"text/javascript"}));
    try{
      const mod=await import(moduleUrl);
      let lib=mod.default||mod;
      if(typeof lib==="function"&&!lib.HeifDecoder)lib=await lib();
      return lib;
    }finally{URL.revokeObjectURL(moduleUrl);}})().catch(e=>{libheifPromise=null;throw e;});
  return libheifPromise;}
/* HEIC内の全画像を返す: [{canvas,width,height,primary}]。主画像判定は失敗しうるので防御的に。 */
async function decodeHeicAll(file){
  const lib=await loadLibheif();
  const buf=new Uint8Array(await file.arrayBuffer());
  const images=new lib.HeifDecoder().decode(buf);
  const out=[];
  for(const im of images){
    const w=im.get_width(),h=im.get_height();
    if(w*h>MAX_IMAGE_PIXELS)throw new Error("HEIC画像が大きすぎます（最大4000万画素）。");
    let primary=false;
    try{primary=!!(im.handle!==undefined&&lib.heif_image_handle_is_primary_image&&lib.heif_image_handle_is_primary_image(im.handle));}catch(e){}
    if(!primary){try{primary=!!im.is_primary();}catch(e){}}
    const canvas=await new Promise(res=>{
      im.display({data:new Uint8ClampedArray(w*h*4),width:w,height:h},d=>{
        if(!d){res(null);return;}
        const c=document.createElement("canvas");c.width=w;c.height=h;
        c.getContext("2d").putImageData(new ImageData(d.data,w,h),0,0);res(c);});});
    if(canvas)out.push({canvas,width:w,height:h,primary});}
  if(out.length&&!out.some(o=>o.primary))out[0].primary=true;
  return out;}
/* 1ファイル -> {canvas, heicImages?} 。HEICで複数画像なら選択UI用に全件返す */
async function loadImageFile(file){
  if(isHeic(file)){
    const native=await decodeNative(file);
    /* ネイティブで読めても、複数画像の内訳を見せるため libheif を試す。失敗したらネイティブ単体 */
    try{const all=await decodeHeicAll(file);
      if(all.length>1)return{canvas:(all.find(a=>a.primary)||all[0]).canvas,heicImages:all};
      if(all.length===1)return{canvas:all[0].canvas};}
    catch(e){if(native)return{canvas:native};throw e;}
    if(native)return{canvas:native};
    throw new Error("HEICを読み込めませんでした");}
  const c=await decodeNative(file);
  if(!c)throw new Error("画像を読み込めませんでした: "+file.name);
  return{canvas:c};}

/* ---------- 自動四隅検出（Sobelエッジの極値） ---------- */
function autoDetectCorners(canvas){
  const W=320,H=Math.max(1,Math.round(320*canvas.height/canvas.width));
  const t=document.createElement("canvas");t.width=W;t.height=H;
  const ctx=t.getContext("2d",{willReadFrequently:true});ctx.drawImage(canvas,0,0,W,H);
  const d=ctx.getImageData(0,0,W,H).data,gray=new Float32Array(W*H);
  for(let i=0;i<W*H;i++)gray[i]=.299*d[i*4]+.587*d[i*4+1]+.114*d[i*4+2];
  const mag=new Float32Array(W*H);let max=0;
  for(let y=1;y<H-1;y++)for(let x=1;x<W-1;x++){
    const gx=-gray[(y-1)*W+x-1]-2*gray[y*W+x-1]-gray[(y+1)*W+x-1]+gray[(y-1)*W+x+1]+2*gray[y*W+x+1]+gray[(y+1)*W+x+1];
    const gy=-gray[(y-1)*W+x-1]-2*gray[(y-1)*W+x]-gray[(y-1)*W+x+1]+gray[(y+1)*W+x-1]+2*gray[(y+1)*W+x]+gray[(y+1)*W+x+1];
    const m=Math.hypot(gx,gy);mag[y*W+x]=m;if(m>max)max=m;}
  const th=max*0.35,pts=[];
  for(let y=2;y<H-2;y++)for(let x=2;x<W-2;x++)if(mag[y*W+x]>th)pts.push({x,y});
  if(pts.length<40)return null;
  const pick=fn=>pts.reduce((a,p)=>fn(p)<fn(a)?p:a,pts[0]);
  const tl=pick(p=>p.x+p.y),br=pick(p=>-(p.x+p.y)),tr=pick(p=>-(p.x-p.y)),bl=pick(p=>p.x-p.y);
  const norm=p=>({x:clamp(p.x/W,.01,.99),y:clamp(p.y/H,.01,.99)});
  const quad=[norm(tl),norm(tr),norm(br),norm(bl)];
  /* 面積が小さすぎ／大きすぎなら失敗扱い */
  let area=0;for(let i=0;i<4;i++){const a=quad[i],b=quad[(i+1)%4];area+=a.x*b.y-b.x*a.y;}
  area=Math.abs(area/2);
  return(area>0.08&&area<0.98)?quad:null;}

/* ---------- 色調整 ---------- */
const ADJUST_DEFS=[
  ["brightness","明るさ",-100,100,0],["contrast","コントラスト",-100,100,0],
  ["saturation","彩度",-100,100,0],["temperature","色温度",-100,100,0],
  ["black","黒レベル",-100,100,0],["sharpness","シャープネス",0,100,0],
  ["rotation","回転（度）",-10,10,0],["tilt","傾き（水平シアー）",-10,10,0]];
const adjust={};ADJUST_DEFS.forEach(d=>adjust[d[0]]=d[4]);
function applyAdjust(canvas){
  const w=canvas.width,h=canvas.height,ctx=canvas.getContext("2d",{willReadFrequently:true});
  const img=ctx.getImageData(0,0,w,h),d=img.data;
  const br=adjust.brightness*1.2,ct=1+adjust.contrast/100,sa=1+adjust.saturation/100,
        tp=adjust.temperature*0.6,bl=adjust.black;
  for(let i=0;i<d.length;i+=4){
    let r=d[i],g=d[i+1],b=d[i+2];
    r+=tp;b-=tp;
    r=(r-128)*ct+128+br;g=(g-128)*ct+128+br;b=(b-128)*ct+128+br;
    if(bl>0){const f=1-bl/200;r*=f;g*=f;b*=f;}
    else if(bl<0){const f=-bl/200;r+= (255-r)*f*.5;g+=(255-g)*f*.5;b+=(255-b)*f*.5;}
    const gray=.299*r+.587*g+.114*b;
    d[i]=clamp(gray+(r-gray)*sa,0,255);d[i+1]=clamp(gray+(g-gray)*sa,0,255);d[i+2]=clamp(gray+(b-gray)*sa,0,255);}
  ctx.putImageData(img,0,0);
  if(adjust.sharpness>0){ /* アンシャープマスク簡易版 */
    const src=ctx.getImageData(0,0,w,h),sd=src.data,out=ctx.createImageData(w,h),od=out.data;
    const k=adjust.sharpness/100*0.8;
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){const o=(y*w+x)*4;
      for(let c=0;c<3;c++){let blur=0,n=0;
        for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){
          const xx=clamp(x+dx,0,w-1),yy=clamp(y+dy,0,h-1);blur+=sd[(yy*w+xx)*4+c];n++;}
        od[o+c]=clamp(sd[o+c]+(sd[o+c]-blur/n)*k*2,0,255);}
      od[o+3]=255;}
    ctx.putImageData(out,0,0);}
  if(adjust.rotation||adjust.tilt){
    const t=document.createElement("canvas");t.width=w;t.height=h;
    const tc=t.getContext("2d");tc.fillStyle=$("fillColor").value;tc.fillRect(0,0,w,h);
    tc.translate(w/2,h/2);tc.rotate(adjust.rotation*Math.PI/180);
    tc.transform(1,0,Math.tan(adjust.tilt*Math.PI/180),1,0,0);
    const s=1/(1+Math.abs(adjust.rotation)*0.012+Math.abs(adjust.tilt)*0.012);
    tc.scale(s,s);tc.drawImage(canvas,-w/2,-h/2);
    ctx.clearRect(0,0,w,h);ctx.drawImage(t,0,0);}
  return canvas;}
function autoAdjustValues(canvas){
  const t=document.createElement("canvas");t.width=160;t.height=Math.max(1,Math.round(160*canvas.height/canvas.width));
  const ctx=t.getContext("2d",{willReadFrequently:true});ctx.drawImage(canvas,0,0,t.width,t.height);
  const d=ctx.getImageData(0,0,t.width,t.height).data;
  let sum=0,sum2=0,n=0;const hist=new Array(256).fill(0);
  for(let i=0;i<d.length;i+=16){const g=.299*d[i]+.587*d[i+1]+.114*d[i+2];sum+=g;sum2+=g*g;n++;hist[Math.round(g)]++;}
  const mean=sum/n,sd=Math.sqrt(Math.max(0,sum2/n-mean*mean));
  adjust.brightness=Math.round(clamp((128-mean)/1.2,-40,40));
  adjust.contrast=Math.round(clamp((55-sd)*0.9,-30,45));
  let lo=0,acc=0;while(lo<255&&acc<n*0.01)acc+=hist[lo++];
  adjust.black=Math.round(clamp(lo*0.7,0,40));
  syncAdjustUI();}

/* ---------- 1枚仕上げ ---------- */
const state={source:null,corners:defaultCorners(),preset:"custom",fileBase:"painting",compare:false};
let singleLoadRequest=0;
function paintingAspect(){return state.source?quadAspect(state.corners,state.source.width,state.source.height):1;}
function targetAspect(){
  if(state.preset==="ig45")return 0.8;
  if(state.preset==="ig11")return 1;
  if(state.preset==="ig191")return 1080/565;
  if(state.preset==="x")return paintingAspect();
  const v=$("aspectSel").value;
  return v==="painting"?paintingAspect():parseFloat(v);}
function renderOutput(longEdge,source=state.source){
  const src=source;if(!src)return null;
  const aspect=targetAspect();
  let W,H;
  if(state.preset==="ig45"){W=1080;H=1350;}
  else if(state.preset==="ig11"){W=1080;H=1080;}
  else if(state.preset==="ig191"){W=1080;H=565;}
  else{const le=longEdge||1080;
    if(aspect>=1){W=le;H=Math.round(le/aspect);}else{H=le;W=Math.round(le*aspect);}}
  const out=document.createElement("canvas");out.width=W;out.height=H;
  const fill=$("fillColor").value;
  const m=parseFloat($("marginRange").value)/100;
  const inner={x:W*m,y:H*m,w:W*(1-2*m),h:H*(1-2*m)};
  const keepBg=document.querySelector('input[name=bgMode]:checked').value==="keep";
  if(keepBg&&m>0){
    /* 絵の四隅を重心から外側へ広げた quad を、inner を同じ比率で広げた矩形へ写す。
       壁・床も一緒に正対補正され、写っていない範囲は塗りつぶし色になる。 */
    const cx=state.corners.reduce((s,p)=>s+p.x,0)/4,cy=state.corners.reduce((s,p)=>s+p.y,0)/4;
    const k=1/(1-2*m);
    const expanded=state.corners.map(p=>({x:cx+(p.x-cx)*k,y:cy+(p.y-cy)*k}));
    const ex=m/(1-2*m);
    const rect={x:inner.x-inner.w*ex,y:inner.y-inner.h*ex,w:inner.w*(1+2*ex),h:inner.h*(1+2*ex)};
    warpQuad(src,expanded,rect,out,fill);
  }else{
    const octx=out.getContext("2d");octx.fillStyle=fill;octx.fillRect(0,0,W,H);
    const tmp=document.createElement("canvas");tmp.width=W;tmp.height=H;
    warpQuad(src,state.corners,inner,tmp,fill);
    /* inner の外は塗りつぶしのまま、内側だけ合成 */
    octx.save();octx.beginPath();octx.rect(inner.x,inner.y,inner.w,inner.h);octx.clip();
    octx.drawImage(tmp,0,0);octx.restore();}
  return applyAdjust(out);}
let previewTimer=null;
function schedulePreview(){clearTimeout(previewTimer);previewTimer=setTimeout(updatePreview,60);}
function updatePreview(){
  if(!state.source)return;
  const source=resizeCanvas(state.source,MAX_COMPOSITE_EDGE);
  const out=state.compare?source:renderOutput(900,source);
  const pv=$("previewCanvas");pv.width=out.width;pv.height=out.height;
  pv.getContext("2d").drawImage(out,0,0);
  const le=exportLongEdge();
  $("exportInfo").textContent="書き出しサイズ目安：長辺 "+le+"px / "+$("formatSel").value.toUpperCase()+
    (state.preset!=="custom"?" / プリセット "+state.preset:"");}
function exportLongEdge(){
  if(state.preset==="x")return 1600;
  if(state.preset.startsWith("ig"))return 1080;
  const v=parseInt($("sizeSel").value,10);
  if(v>0)return v;
  return Math.max(state.source.width,state.source.height);}
function resizeCanvas(source,maxEdge){
  const scale=Math.min(1,maxEdge/Math.max(source.width,source.height));
  if(scale===1)return source;
  const canvas=document.createElement("canvas");
  canvas.width=Math.max(1,Math.round(source.width*scale));
  canvas.height=Math.max(1,Math.round(source.height*scale));
  const ctx=canvas.getContext("2d");
  ctx.imageSmoothingQuality="high";
  ctx.drawImage(source,0,0,canvas.width,canvas.height);
  return canvas;}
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
  const display=resizeCanvas(canvas,MAX_COMPOSITE_EDGE);
  const sc=$("sourceCanvas");sc.width=display.width;sc.height=display.height;
  sc.getContext("2d").drawImage(display,0,0);
  $("cornerCard").hidden=false;$("finishCard").hidden=false;$("exportCard").hidden=false;
  drawOverlay();schedulePreview();}
async function handleSingleFile(file){
  const request=++singleLoadRequest;
  $("singleStatus").textContent="読み込み中…";
  try{
    const{canvas,heicImages}=await loadImageFile(file);
    if(request!==singleLoadRequest)return;
    state.fileBase=file.name.replace(/\.[^.]+$/,"")||"painting";
    if(heicImages&&heicImages.length>1)showHeicPanel(heicImages);
    else $("heicPanel").hidden=true;
    const detected=autoDetectCorners(canvas);
    state.corners=detected||defaultCorners();
    setSource(canvas);
    $("singleStatus").textContent=file.name+"（"+canvas.width+"×"+canvas.height+"）を読み込みました。"+
      (detected?"四隅を自動検出しました（目安）。":"四隅は手で合わせてください。");
  }catch(e){if(request===singleLoadRequest)$("singleStatus").textContent="読み込めませんでした："+e.message;}}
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

/* 四隅ドラッグ＋拡大鏡 */
(function(){
  const ov=$("overlayCanvas");let dragIdx=-1;
  const pos=e=>{const r=ov.getBoundingClientRect();
    return{x:clamp((e.clientX-r.left)/r.width,0,1),y:clamp((e.clientY-r.top)/r.height,0,1),rect:r};};
  ov.addEventListener("pointerdown",e=>{
    if(!state.source)return;const p=pos(e);
    let best=1e9;state.corners.forEach((c,i)=>{const d=Math.hypot(c.x-p.x,(c.y-p.y)*state.source.height/state.source.width);
      if(d<best){best=d;dragIdx=i;}});
    if(best>0.18){dragIdx=-1;return;}
    ov.setPointerCapture(e.pointerId);move(e);});
  function move(e){
    if(dragIdx<0)return;const p=pos(e);
    state.corners[dragIdx]={x:p.x,y:p.y};drawOverlay();schedulePreview();
    const mag=$("magnifier");mag.hidden=false;
    const stage=$("stage").getBoundingClientRect();
    mag.style.left=clamp(e.clientX-stage.left-70,0,stage.width-140)+"px";
    mag.style.top=clamp(e.clientY-stage.top-160,0,stage.height-140)+"px";
    const mc=mag.getContext("2d"),src=state.source,zoom=140/ (src.width*0.08);
    mc.fillStyle="#000";mc.fillRect(0,0,140,140);
    mc.drawImage(src,p.x*src.width-70/zoom,p.y*src.height-70/zoom,140/zoom,140/zoom,0,0,140,140);
    mc.strokeStyle="#cfbcff";mc.beginPath();mc.moveTo(70,0);mc.lineTo(70,140);mc.moveTo(0,70);mc.lineTo(140,70);mc.stroke();}
  ov.addEventListener("pointermove",move);
  const end=()=>{dragIdx=-1;$("magnifier").hidden=true;};
  ov.addEventListener("pointerup",end);ov.addEventListener("pointercancel",end);
})();

/* ---------- メタデータ除去して書き出し ---------- */
function stripJpegMetadata(bytes){
  if(bytes[0]!==0xFF||bytes[1]!==0xD8)return bytes;
  const out=[0xFF,0xD8];let i=2;
  while(i<bytes.length-1){
    if(bytes[i]!==0xFF){out.push(bytes[i++]);continue;}
    const marker=bytes[i+1];
    if(marker===0xDA){for(;i<bytes.length;i++)out.push(bytes[i]);break;} /* SOS以降はそのまま */
    if(marker===0xD9){out.push(0xFF,0xD9);break;}
    const len=(bytes[i+2]<<8)|bytes[i+3];
    const drop=(marker>=0xE1&&marker<=0xEF)||marker===0xFE; /* APP1-APP15, COM */
    if(!drop)for(let j=0;j<len+2;j++)out.push(bytes[i+j]);
    i+=len+2;}
  return new Uint8Array(out);}
function stripPngMetadata(bytes){
  const sig=[137,80,78,71,13,10,26,10];
  if(!sig.every((v,i)=>bytes[i]===v))return bytes;
  const drop=new Set(["eXIf","tEXt","iTXt","zTXt","tIME"]);
  const out=[...sig];let i=8;
  while(i<bytes.length){
    const len=(bytes[i]<<24)|(bytes[i+1]<<16)|(bytes[i+2]<<8)|bytes[i+3];
    const type=String.fromCharCode(bytes[i+4],bytes[i+5],bytes[i+6],bytes[i+7]);
    if(!drop.has(type))for(let j=0;j<len+12;j++)out.push(bytes[i+j]);
    i+=len+12;if(type==="IEND")break;}
  return new Uint8Array(out);}
async function downloadExport(){
  const button=$("downloadBtn"),status=$("exportStatus");
  button.disabled=true;button.setAttribute("aria-busy","true");status.textContent="書き出し中…";
  let objectUrl;
  try{
    const format=$("formatSel").value;
    const out=renderOutput(exportLongEdge());if(!out)throw new Error("先に画像を読み込んでください。");
    const blob=await new Promise(resolve=>out.toBlob(resolve,"image/"+format,0.92));
    if(!blob)throw new Error("画像をエンコードできませんでした。サイズを小さくして再試行してください。");
    let bytes=new Uint8Array(await blob.arrayBuffer());
    bytes=format==="jpeg"?stripJpegMetadata(bytes):stripPngMetadata(bytes);
    const suffix=state.preset==="custom"?"_finished":"_"+state.preset;
    const a=document.createElement("a");
    objectUrl=URL.createObjectURL(new Blob([bytes],{type:"image/"+format}));
    a.href=objectUrl;
    a.download=state.fileBase+suffix+"."+(format==="jpeg"?"jpg":"png");
    a.click();status.textContent="画像を書き出しました。";
  }catch(e){status.textContent="書き出せませんでした："+(e.message||"予期しないエラー");}
  finally{
    if(objectUrl)setTimeout(()=>URL.revokeObjectURL(objectUrl),4000);
    button.disabled=false;button.removeAttribute("aria-busy");}}

/* ---------- 特徴点追い込み（Harris + 正規化パッチ照合 + RANSAC） ---------- */
function toGray(canvas,W){
  const H=Math.max(1,Math.round(W*canvas.height/canvas.width));
  const t=document.createElement("canvas");t.width=W;t.height=H;
  const ctx=t.getContext("2d",{willReadFrequently:true});ctx.drawImage(canvas,0,0,W,H);
  const d=ctx.getImageData(0,0,W,H).data,g=new Float32Array(W*H);
  for(let i=0;i<W*H;i++)g[i]=.299*d[i*4]+.587*d[i*4+1]+.114*d[i*4+2];
  return{g,W,H};}
function harrisCorners(gray,W,H,maxPts){
  const Ix=new Float32Array(W*H),Iy=new Float32Array(W*H);
  for(let y=1;y<H-1;y++)for(let x=1;x<W-1;x++){
    Ix[y*W+x]=(gray[y*W+x+1]-gray[y*W+x-1])/2;
    Iy[y*W+x]=(gray[(y+1)*W+x]-gray[(y-1)*W+x])/2;}
  const R=new Float32Array(W*H);let max=0;
  for(let y=2;y<H-2;y++)for(let x=2;x<W-2;x++){
    let sxx=0,syy=0,sxy=0;
    for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){
      const i=(y+dy)*W+x+dx;sxx+=Ix[i]*Ix[i];syy+=Iy[i]*Iy[i];sxy+=Ix[i]*Iy[i];}
    const det=sxx*syy-sxy*sxy,tr=sxx+syy,r=det-0.04*tr*tr;
    R[y*W+x]=r;if(r>max)max=r;}
  const th=max*0.01,pts=[];
  for(let y=8;y<H-8;y++)for(let x=8;x<W-8;x++){
    const r=R[y*W+x];if(r<th)continue;
    let isMax=true;
    for(let dy=-2;dy<=2&&isMax;dy++)for(let dx=-2;dx<=2;dx++)
      if(R[(y+dy)*W+x+dx]>r){isMax=false;break;}
    if(isMax)pts.push({x,y,r});}
  pts.sort((a,b)=>b.r-a.r);
  return pts.slice(0,maxPts||300);}
function patchDesc(gray,W,x,y){
  const r=5,desc=[];let mean=0;
  for(let dy=-r;dy<=r;dy++)for(let dx=-r;dx<=r;dx++){const v=gray[(y+dy)*W+x+dx];desc.push(v);mean+=v;}
  mean/=desc.length;let sd=0;desc.forEach(v=>sd+=(v-mean)*(v-mean));sd=Math.sqrt(sd/desc.length)||1;
  return desc.map(v=>(v-mean)/sd);}
function matchPatches(refGray,refW,refPts,imgGray,imgW,imgPts){
  const refDesc=refPts.map(p=>patchDesc(refGray,refW,p.x,p.y));
  const imgDesc=imgPts.map(p=>patchDesc(imgGray,imgW,p.x,p.y));
  const dist=(a,b)=>{let s=0;for(let i=0;i<a.length;i++){const d=a[i]-b[i];s+=d*d;}return Math.sqrt(s);};
  const matches=[];
  imgPts.forEach((p,i)=>{
    let best=1e18,second=1e18,bestJ=-1;
    /* 初期合わせ後なので、対応候補は近傍60px以内に限る（繰り返し模様の誤対応を減らす） */
    refDesc.forEach((rd,j)=>{
      if(Math.hypot(p.x-refPts[j].x,p.y-refPts[j].y)>=60)return;
      const d=dist(imgDesc[i],rd);
      if(d<best){second=best;best=d;bestJ=j;}else if(d<second)second=d;});
    if(bestJ>=0&&best<second*0.9)
      matches.push({from:p,to:refPts[bestJ]});});
  return matches;}
function estimateHomographyDLT(pairs){
  /* pairs>=4: 最小二乗（正規方程式） */
  const n=8,AtA=Array.from({length:n},()=>new Array(n).fill(0)),Atb=new Array(n).fill(0);
  pairs.forEach(({from,to})=>{
    const{x,y}=from,{x:u,y:v}=to;
    const rows=[[[x,y,1,0,0,0,-u*x,-u*y],u],[[0,0,0,x,y,1,-v*x,-v*y],v]];
    rows.forEach(([row,rhs])=>{
      for(let i=0;i<n;i++){Atb[i]+=row[i]*rhs;for(let j=0;j<n;j++)AtA[i][j]+=row[i]*row[j];}});});
  const h=solveLinear(AtA,Atb);return h?[...h,1]:null;}
function median(arr){if(!arr.length)return 0;const s=[...arr].sort((a,b)=>a-b);
  return s[Math.floor(s.length/2)];}
function refineAlignment(refCanvas,imgCanvas){
  /* 戻り値 {H, points, before, after} 座標系は長辺720換算。失敗時 null */
  const W=720;
  const ref=toGray(refCanvas,W),img=toGray(imgCanvas,W);
  const refPts=harrisCorners(ref.g,ref.W,ref.H,300);
  const imgPts=harrisCorners(img.g,img.W,img.H,300);
  if(refPts.length<12||imgPts.length<12)return null;
  const matches=matchPatches(ref.g,ref.W,refPts,img.g,img.W,imgPts);
  if(matches.length<12)return null;
  const before=median(matches.map(m=>Math.hypot(m.from.x-m.to.x,m.from.y-m.to.y)));
  let best=null;
  for(let iter=0;iter<300;iter++){
    const sample=[];const used=new Set();
    while(sample.length<4){const i=Math.floor(Math.random()*matches.length);
      if(!used.has(i)){used.add(i);sample.push(matches[i]);}}
    const H=homography(sample.map(m=>m.from),sample.map(m=>m.to));if(!H)continue;
    const inliers=matches.filter(m=>{const p=applyH(H,m.from.x,m.from.y);
      return Math.hypot(p.x-m.to.x,p.y-m.to.y)<2.5;});
    if(!best||inliers.length>best.inliers.length)best={H,inliers};}
  if(!best||best.inliers.length<10)return null;
  const H=estimateHomographyDLT(best.inliers)||best.H;
  const after=median(best.inliers.map(m=>{const p=applyH(H,m.from.x,m.from.y);
    return Math.hypot(p.x-m.to.x,p.y-m.to.y);}));
  if(after>3||after>before+0.5)return null;
  return{H,points:best.inliers.length,before,after,scale:W};}
function warpByHomography(srcCanvas,H,outW,outH){
  /* H は長辺720換算座標系。実寸へスケール変換して適用 */
  const grayHeight=Math.max(1,Math.round(720*outH/outW));
  const sx=outW/720,sy=outH/grayHeight;
  const Hs=[H[0],H[1]*sx/sy,H[2]*sx,H[3]*sy/sx,H[4],H[5]*sy,H[6]/sx,H[7]/sy,H[8]];
  const inv=invertH(Hs);if(!inv)return srcCanvas;
  const out=document.createElement("canvas");out.width=outW;out.height=outH;
  const sd=srcCanvas.getContext("2d",{willReadFrequently:true}).getImageData(0,0,srcCanvas.width,srcCanvas.height).data;
  const octx=out.getContext("2d",{willReadFrequently:true});
  const img=octx.createImageData(outW,outH),od=img.data,sw=srcCanvas.width,sh=srcCanvas.height;
  for(let y=0;y<outH;y++)for(let x=0;x<outW;x++){
    const p=applyH(inv,x+0.5,y+0.5),o=(y*outW+x)*4;
    if(p.x<0||p.y<0||p.x>sw-1||p.y>sh-1){od[o+3]=255;continue;}
    const x0=Math.floor(p.x),y0=Math.floor(p.y),fx=p.x-x0,fy=p.y-y0;
    const x1=Math.min(sw-1,x0+1),y1=Math.min(sh-1,y0+1);
    for(let c=0;c<3;c++){
      const v00=sd[(y0*sw+x0)*4+c],v10=sd[(y0*sw+x1)*4+c],v01=sd[(y1*sw+x0)*4+c],v11=sd[(y1*sw+x1)*4+c];
      od[o+c]=lerp(lerp(v00,v10,fx),lerp(v01,v11,fx),fy);}
    od[o+3]=255;}
  octx.putImageData(img,0,0);return out;}

/* ---------- 複数枚合成 ---------- */
const comp={items:[],result:null,warped:[]};
function invalidateComposite(){
  const hadResult=Boolean(comp.result||comp.warped.length);
  comp.version=(comp.version||0)+1;
  comp.result=null;comp.warped=[];
  if(!hadResult)return;
  $("sendToFinish").hidden=true;$("compPreview").hidden=true;
  $("compStatus").textContent="合成条件が変更されました。再合成してください。";}
function addCompItem(canvas,name){
  if(comp.items.length>=8)return;
  const pixels=comp.items.reduce((sum,item)=>sum+item.canvas.width*item.canvas.height,0)+canvas.width*canvas.height;
  if(pixels>MAX_COMPOSITE_PIXELS)return false;
  invalidateComposite();
  const item={canvas,name,corners:autoDetectCorners(canvas)||defaultCorners(),dx:0,dy:0,resultText:""};
  comp.items.push(item);renderCompItems();return true;}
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
    const drawOv=()=>{ov.width=display.width;ov.height=display.height;
      const ctx=ov.getContext("2d");const pts=item.corners.map(p=>({x:p.x*ov.width,y:p.y*ov.height}));
      ctx.strokeStyle="#cfbcff";ctx.lineWidth=Math.max(2,ov.width/400);
      ctx.beginPath();pts.forEach((p,i)=>i?ctx.lineTo(p.x,p.y):ctx.moveTo(p.x,p.y));ctx.closePath();ctx.stroke();
      const r=Math.max(12,ov.width/45);
      pts.forEach(p=>{ctx.beginPath();ctx.arc(p.x,p.y,r,0,7);ctx.fillStyle="rgba(103,80,164,.85)";ctx.fill();
        ctx.lineWidth=3;ctx.strokeStyle="#fff";ctx.stroke();});};
    drawOv();
    let drag=-1;
    ov.addEventListener("pointerdown",e=>{const r=ov.getBoundingClientRect();
      const x=(e.clientX-r.left)/r.width,y=(e.clientY-r.top)/r.height;
      let best=1e9;item.corners.forEach((c,i)=>{const d=Math.hypot(c.x-x,c.y-y);if(d<best){best=d;drag=i;}});
      if(best>0.18)drag=-1;else ov.setPointerCapture(e.pointerId);});
    ov.addEventListener("pointermove",e=>{if(drag<0)return;const r=ov.getBoundingClientRect();
      item.corners[drag]={x:clamp((e.clientX-r.left)/r.width,0,1),y:clamp((e.clientY-r.top)/r.height,0,1)};invalidateComposite();drawOv();});
    ov.addEventListener("pointerup",()=>drag=-1);
    const sliders=div.querySelectorAll("input[type=range]");
    sliders[0].value=item.dx;sliders[0].previousElementSibling.textContent=item.dx+"px";
    sliders[1].value=item.dy;sliders[1].previousElementSibling.textContent=item.dy+"px";
    sliders[0].oninput=e=>{item.dx=+e.target.value;e.target.previousElementSibling.textContent=item.dx+"px";invalidateComposite();};
    sliders[1].oninput=e=>{item.dy=+e.target.value;e.target.previousElementSibling.textContent=item.dy+"px";invalidateComposite();};
    div.querySelector(".result").textContent=item.resultText;
    div.querySelector(".remove").onclick=()=>{invalidateComposite();comp.items.splice(idx,1);renderCompItems();};
    wrap.append(div);});
  $("compControls").hidden=comp.items.length<2;
  $("runComposite").hidden=comp.items.length<2;}
let compLoadQueue=Promise.resolve();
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
      if(!addCompItem(canvas,f.name)){skipped++;$("compStatus").textContent=f.name+" は合計画素数の上限を超えるため追加できません。";}
    }catch(e){skipped++;$("compStatus").textContent=f.name+" を読み込めませんでした："+e.message;}}
  $("compStatus").textContent=comp.items.length+"枚読み込み済み。"+
    (skipped?" "+skipped+"枚は上限または読み込みエラーのため追加できませんでした。":"")+
    "各写真の四隅を合わせて「追い込んで合成する」を押してください。";}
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
  else{ /* 差分: 基準と2枚目の絶対差を増幅 */
    const W=pv.width,H=pv.height;
    const a=comp.warped[0].getContext("2d",{willReadFrequently:true}).getImageData(0,0,W,H).data;
    const b=comp.warped[1].getContext("2d",{willReadFrequently:true}).getImageData(0,0,W,H).data;
    const img=ctx.createImageData(W,H);
    for(let i=0;i<a.length;i+=4){for(let c=0;c<3;c++)img.data[i+c]=clamp(Math.abs(a[i+c]-b[i+c])*3,0,255);img.data[i+3]=255;}
    ctx.putImageData(img,0,0);}}
function sendCompositeToFinish(){
  if(!comp.result||!comp.items.length)return;
  /* 基準写真の背景を残せるよう、合成結果を基準写真の四隅位置へ貼り戻した画像を渡す */
  const ref=comp.items[0];
  const base=document.createElement("canvas");base.width=ref.canvas.width;base.height=ref.canvas.height;
  const ctx=base.getContext("2d");ctx.drawImage(ref.canvas,0,0);
  const pts=ref.corners.map(p=>({x:p.x*base.width,y:p.y*base.height}));
  const minX=Math.min(...pts.map(p=>p.x)),minY=Math.min(...pts.map(p=>p.y));
  const maxX=Math.max(...pts.map(p=>p.x)),maxY=Math.max(...pts.map(p=>p.y));
  ctx.save();ctx.beginPath();pts.forEach((p,i)=>i?ctx.lineTo(p.x,p.y):ctx.moveTo(p.x,p.y));ctx.closePath();ctx.clip();
  ctx.drawImage(comp.result,minX,minY,maxX-minX,maxY-minY);ctx.restore();
  state.corners=ref.corners.map(p=>({...p}));
  setSource(base,state.fileBase||"composite");
  switchTab(false);
  $("singleStatus").textContent="合成結果を仕上げへ渡しました。背景は基準写真（1枚目）のもので、テカリ抑制の対象外です。";}

/* サンプル3枚：テカリ位置が違い、四隅も少しずれている合成画像 */
function makeSamples(){
  const W=900,H=700;
  const painting=document.createElement("canvas");painting.width=640;painting.height=480;
  const p=painting.getContext("2d");
  const grad=p.createLinearGradient(0,0,0,480);grad.addColorStop(0,"#3a2f4a");grad.addColorStop(1,"#17121f");
  p.fillStyle=grad;p.fillRect(0,0,640,480);
  for(let i=0;i<2600;i++){p.fillStyle="rgba("+(120+Math.random()*120|0)+","+(90+Math.random()*80|0)+","+(140+Math.random()*100|0)+",.25)";
    p.fillRect(Math.random()*640,Math.random()*480,3,3);}
  p.fillStyle="#e8dcc8";p.beginPath();p.ellipse(320,300,150,110,-0.4,0,7);p.fill();
  p.fillStyle="#cbb894";p.beginPath();p.ellipse(430,210,90,60,0.5,0,7);p.fill();
  p.strokeStyle="#8a6f4d";p.lineWidth=6;
  for(let i=0;i<7;i++){p.beginPath();p.moveTo(180+i*40,430);p.quadraticCurveTo(300,240,470-i*25,120+i*18);p.stroke();}
  p.fillStyle="#5a4632";p.font="bold 42px sans-serif";p.fillText("Sample",36,64);
  const glarePos=[[.3,.35],[.62,.55],[.45,.75]];
  const cornerSets=[
    [{x:.14,y:.15},{x:.87,y:.12},{x:.89,y:.86},{x:.12,y:.88}],
    [{x:.16,y:.13},{x:.85,y:.16},{x:.87,y:.88},{x:.14,y:.85}],
    [{x:.13,y:.17},{x:.88,y:.14},{x:.86,y:.84},{x:.15,y:.87}]];
  comp.items=[];invalidateComposite();
  cornerSets.forEach((corners,i)=>{
    const photo=document.createElement("canvas");photo.width=W;photo.height=H;
    const ctx=photo.getContext("2d");ctx.fillStyle="#cfc8bd";ctx.fillRect(0,0,W,H);
    ctx.fillStyle="#b7ae9f";ctx.fillRect(0,H*0.82,W,H*0.18);
    const tmp=document.createElement("canvas");tmp.width=W;tmp.height=H;
    /* 絵を四隅位置へ射影変換して貼る（逆向きワープの流用） */
    const invCorners=[{x:0,y:0},{x:1,y:0},{x:1,y:1},{x:0,y:1}];
    const rect={x:0,y:0,w:W,h:H};
    /* warpQuadはquad->rectなので、絵全体をphoto座標の四隅矩形へ写す代わりに
       四隅を含む矩形へ描いてから台形クリップする簡易法を使う */
    const pts=corners.map(q=>({x:q.x*W,y:q.y*H}));
    const minX=Math.min(...pts.map(q=>q.x)),minY=Math.min(...pts.map(q=>q.y));
    const maxX=Math.max(...pts.map(q=>q.x)),maxY=Math.max(...pts.map(q=>q.y));
    ctx.save();ctx.beginPath();pts.forEach((q,j)=>j?ctx.lineTo(q.x,q.y):ctx.moveTo(q.x,q.y));ctx.closePath();ctx.clip();
    ctx.drawImage(painting,minX,minY,maxX-minX,maxY-minY);
    const gx=lerp(minX,maxX,glarePos[i][0]),gy=lerp(minY,maxY,glarePos[i][1]);
    const rg=ctx.createRadialGradient(gx,gy,10,gx,gy,190);
    rg.addColorStop(0,"rgba(255,255,255,.95)");rg.addColorStop(1,"rgba(255,255,255,0)");
    ctx.fillStyle=rg;ctx.fillRect(minX,minY,maxX-minX,maxY-minY);
    ctx.restore();
    comp.items.push({canvas:photo,name:"サンプル"+(i+1),corners:corners.map(q=>({...q})),dx:0,dy:0,resultText:""});});
  renderCompItems();
  $("compStatus").textContent="サンプル3枚を用意しました。四隅は少しずらしてあります。「追い込んで合成する」を押してください。";}

/* ---------- UI配線 ---------- */
function switchTab(composite){
  $("singleView").hidden=composite;$("compositeView").hidden=!composite;
  $("tabSingle").classList.toggle("active",!composite);
  $("tabComposite").classList.toggle("active",composite);}
$("tabSingle").onclick=()=>switchTab(false);
$("tabComposite").onclick=()=>switchTab(true);
$("fileInput").onchange=e=>{if(e.target.files[0])handleSingleFile(e.target.files[0]);};
$("compInput").onchange=e=>handleCompFiles(e.target.files);
$("sampleBtn").onclick=makeSamples;
$("runComposite").onclick=runComposite;
$("sendToFinish").onclick=sendCompositeToFinish;
$("compViewMode").onchange=showCompPreview;
$("compMethod").onchange=()=>{if(comp.warped.length){comp.result=compositeCanvases(comp.warped,$("compMethod").value);showCompPreview();}};
$("autoDetect").onclick=()=>{if(!state.source)return;
  const q=autoDetectCorners(state.source);
  if(q){state.corners=q;drawOverlay();schedulePreview();$("singleStatus").textContent="四隅を自動検出しました（目安）。ずれている角は手で直してください。";}
  else $("singleStatus").textContent="自動検出できませんでした。四隅を手で合わせてください。";};
$("resetCorners").onclick=()=>{state.corners=defaultCorners();drawOverlay();schedulePreview();};
/* 調整スライダー生成 */
const sliderEls={};
ADJUST_DEFS.forEach(([key,label,min,max])=>{
  const lab=document.createElement("label");
  lab.innerHTML=label+" <span>0</span>";
  const input=document.createElement("input");
  input.type="range";input.min=min;input.max=max;input.step=key==="rotation"||key==="tilt"?0.1:1;input.value=0;
  input.oninput=()=>{adjust[key]=parseFloat(input.value);lab.querySelector("span").textContent=input.value;schedulePreview();};
  lab.append(input);$("adjustSliders").append(lab);sliderEls[key]={input,label:lab.querySelector("span")};});
function syncAdjustUI(){Object.keys(sliderEls).forEach(k=>{
  sliderEls[k].input.value=adjust[k];sliderEls[k].label.textContent=adjust[k];});}
$("autoAdjust").onclick=()=>{if(state.source){const source=resizeCanvas(state.source,MAX_COMPOSITE_EDGE);autoAdjustValues(renderOutput(600,source)||source);schedulePreview();}};
$("resetAdjust").onclick=()=>{ADJUST_DEFS.forEach(d=>adjust[d[0]]=d[4]);syncAdjustUI();schedulePreview();};
$("compareToggle").onchange=e=>{state.compare=e.target.checked;updatePreview();};
$("previewCanvas").addEventListener("pointerdown",()=>{if(state.source){state.compare=true;updatePreview();}});
$("previewCanvas").addEventListener("pointerup",()=>{state.compare=$("compareToggle").checked;updatePreview();});
["aspectSel","fillColor","sizeSel","formatSel"].forEach(id=>$(id).onchange=()=>{
  if(id==="aspectSel"&&state.preset!=="custom")setPreset("custom");schedulePreview();});
$("marginRange").oninput=e=>{$("marginVal").textContent=e.target.value+"%";schedulePreview();};
document.querySelectorAll('input[name=bgMode]').forEach(r=>r.onchange=schedulePreview);
function setPreset(name){
  state.preset=name;
  document.querySelectorAll("#presetChips .chipbtn").forEach(b=>b.classList.toggle("active",b.dataset.preset===name));
  if(name==="x"){$("sizeSel").value="1600";$("formatSel").value="jpeg";}
  if(name.startsWith("ig")){$("formatSel").value="jpeg";}
  schedulePreview();}
document.querySelectorAll("#presetChips .chipbtn").forEach(b=>b.onclick=()=>setPreset(b.dataset.preset));
$("downloadBtn").onclick=downloadExport;
/* ドラッグ＆ドロップ（全画面）・貼り付け */
let dragDepth=0;
window.addEventListener("dragenter",e=>{e.preventDefault();dragDepth++;$("dragOverlay").hidden=false;});
window.addEventListener("dragleave",e=>{dragDepth--;if(dragDepth<=0)$("dragOverlay").hidden=true;});
window.addEventListener("dragover",e=>e.preventDefault());
window.addEventListener("drop",e=>{
  e.preventDefault();dragDepth=0;$("dragOverlay").hidden=true;
  const files=[...e.dataTransfer.files].filter(f=>f.type.startsWith("image/")||isHeic(f));
  if(!files.length)return;
  if(files.length>1||!$("compositeView").hidden){switchTab(true);handleCompFiles(files);}
  else handleSingleFile(files[0]);});
window.addEventListener("paste",e=>{
  const files=[...(e.clipboardData||{}).files||[]].filter(f=>f.type.startsWith("image/")||isHeic(f));
  if(!files.length)return;
  if(files.length>1||!$("compositeView").hidden){switchTab(true);handleCompFiles(files);}
  else handleSingleFile(files[0]);});
