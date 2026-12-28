import {applyH,clamp,homography,invertH,lerp} from "./math.js";
import {withTimeout} from "./async-utils.js";

export const MAX_IMAGE_PIXELS=40_000_000;
export const MAX_COMPOSITE_PIXELS=80_000_000;
export const MAX_COMPOSITE_EDGE=1600;
// HEICは主画像＋深度・ゲインマップ・サムネイル等の補助画像を含む。
// iPhoneの通常撮影は数枚程度なので、枚数16・合計8000万画素
// （複数枚合成の合計画素上限と同じ）あれば通常利用を壊さない。
export const MAX_HEIC_IMAGES=16;
export const MAX_HEIC_TOTAL_PIXELS=MAX_COMPOSITE_PIXELS;

export function assertHeicLimits(dimensions){
  if(!Array.isArray(dimensions))throw new TypeError("HEIC画像一覧が不正です。");
  if(dimensions.length>MAX_HEIC_IMAGES)
    throw new Error("HEIC内の画像が多すぎます（"+dimensions.length+"枚、上限"+MAX_HEIC_IMAGES+"枚）。");
  let total=0;
  for(const{width,height}of dimensions){
    if(!Number.isFinite(width)||!Number.isFinite(height)||width<=0||height<=0)
      throw new Error("HEIC画像の寸法が不正です。");
    assertImageDimensions(width,height,MAX_IMAGE_PIXELS,"HEIC画像");
    total+=width*height;
    if(total>MAX_HEIC_TOTAL_PIXELS)
      throw new Error("HEIC内の画像の合計が大きすぎます（上限8000万画素）。");}
  return total;}

export function assertImageDimensions(width,height,maxPixels=MAX_IMAGE_PIXELS,label="画像"){
  if(width*height>maxPixels)throw new Error(label+"が大きすぎます（最大4000万画素）。");}

export function canvasToBlob(canvas,type,quality){
  return new Promise((resolve,reject)=>{
    try{canvas.toBlob(blob=>{
      if(blob)resolve(blob);
      else reject(new Error("画像をエンコードできませんでした。サイズを小さくして再試行してください."));
    },type,quality);}catch(e){reject(e);}});}

export function warpQuad(srcCanvas,quad,dstRect,out,fill){
  const sw=srcCanvas.width,sh=srcCanvas.height;
  const srcPts=quad.map(p=>({x:p.x*sw,y:p.y*sh}));
  const dstPts=[{x:dstRect.x,y:dstRect.y},{x:dstRect.x+dstRect.w,y:dstRect.y},
                {x:dstRect.x+dstRect.w,y:dstRect.y+dstRect.h},{x:dstRect.x,y:dstRect.y+dstRect.h}];
  const H=homography(srcPts,dstPts);if(!H)return false;
  const inv=invertH(H);if(!inv)return false;
  const sd=srcCanvas.getContext("2d",{willReadFrequently:true}).getImageData(0,0,sw,sh).data;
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

export function canvasFromBitmap(bmp){
  try{assertImageDimensions(bmp.width,bmp.height);}
  catch(e){bmp.close?.();throw e;}
  try{const c=document.createElement("canvas");
    c.width=bmp.width;c.height=bmp.height;c.getContext("2d").drawImage(bmp,0,0);return c;}
  finally{bmp.close?.();}}

export async function decodeNative(file){
  let bmp;
  try{bmp=await createImageBitmap(file,{imageOrientation:"from-image"});}
  catch(e){try{bmp=await createImageBitmap(file);}catch(e2){return null;}}
  return canvasFromBitmap(bmp);}

export function isHeic(file){return /\.hei[cf]$/i.test(file.name)||/image\/hei[cf]/.test(file.type||"");}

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

async function decodeHeicAll(file){
  const lib=await loadLibheif();
  const buf=new Uint8Array(await file.arrayBuffer());
  const images=new lib.HeifDecoder().decode(buf);
  // 復号してCanvasを保持する前に、枚数と合計画素数を確認する
  assertHeicLimits(images.map(im=>({width:im.get_width(),height:im.get_height()})));
  const out=[];
  for(const im of images){
    const w=im.get_width(),h=im.get_height();
    let primary=false;
    try{primary=!!(im.handle!==undefined&&lib.heif_image_handle_is_primary_image&&lib.heif_image_handle_is_primary_image(im.handle));}catch(e){}
    if(!primary){try{primary=!!im.is_primary();}catch(e){}}
    const display=new Promise((resolve,reject)=>{
      im.display({data:new Uint8ClampedArray(w*h*4),width:w,height:h},d=>{
        try{
          if(!d){resolve(null);return;}
          const c=document.createElement("canvas");c.width=w;c.height=h;
          c.getContext("2d").putImageData(new ImageData(d.data,w,h),0,0);resolve(c);
        }catch(e){reject(e);}});});
    const canvas=await withTimeout(display,30_000,"HEIC復号がタイムアウトしました。");
    if(canvas)out.push({canvas,width:w,height:h,primary});}
  if(out.length&&!out.some(o=>o.primary))out[0].primary=true;
  return out;}

export async function loadImageFile(file){
  if(isHeic(file)){
    const native=await decodeNative(file);
    try{const all=await decodeHeicAll(file);
      if(all.length>1)return{canvas:(all.find(a=>a.primary)||all[0]).canvas,heicImages:all};
      if(all.length===1)return{canvas:all[0].canvas};}
    catch(e){
      if(native)return{canvas:native,warning:"HEIC内の全画像は読み込めなかったため、主画像のみ表示しています（"+e.message+"）"};
      throw e;}
    if(native)return{canvas:native};
    throw new Error("HEICを読み込めませんでした");}
  const c=await decodeNative(file);
  if(!c)throw new Error("画像を読み込めませんでした: "+file.name);
  return{canvas:c};}

export function autoDetectCorners(canvas){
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
  let area=0;for(let i=0;i<4;i++){const a=quad[i],b=quad[(i+1)%4];area+=a.x*b.y-b.x*a.y;}
  area=Math.abs(area/2);
  return(area>0.08&&area<0.98)?quad:null;}

export const ADJUST_DEFS=[
  ["brightness","明るさ",-100,100,0],["contrast","コントラスト",-100,100,0],
  ["saturation","彩度",-100,100,0],["temperature","色温度",-100,100,0],
  ["black","黒レベル",-100,100,0],["sharpness","シャープネス",0,100,0],
  ["rotation","回転（度）",-10,10,0],["tilt","傾き（水平シアー）",-10,10,0]];

export function createAdjustments(){return Object.fromEntries(ADJUST_DEFS.map(def=>[def[0],def[4]]));}

export function applyAdjust(canvas,adjust,fillColor){
  const w=canvas.width,h=canvas.height,ctx=canvas.getContext("2d",{willReadFrequently:true});
  const img=ctx.getImageData(0,0,w,h),d=img.data;
  const br=adjust.brightness*1.2,ct=1+adjust.contrast/100,sa=1+adjust.saturation/100,
        tp=adjust.temperature*0.6,bl=adjust.black;
  for(let i=0;i<d.length;i+=4){
    let r=d[i],g=d[i+1],b=d[i+2];
    r+=tp;b-=tp;
    r=(r-128)*ct+128+br;g=(g-128)*ct+128+br;b=(b-128)*ct+128+br;
    if(bl>0){const f=1-bl/200;r*=f;g*=f;b*=f;}
    else if(bl<0){const f=-bl/200;r+=(255-r)*f*.5;g+=(255-g)*f*.5;b+=(255-b)*f*.5;}
    const gray=.299*r+.587*g+.114*b;
    d[i]=clamp(gray+(r-gray)*sa,0,255);d[i+1]=clamp(gray+(g-gray)*sa,0,255);d[i+2]=clamp(gray+(b-gray)*sa,0,255);}
  ctx.putImageData(img,0,0);
  if(adjust.sharpness>0){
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
    const tc=t.getContext("2d");tc.fillStyle=fillColor;tc.fillRect(0,0,w,h);
    tc.translate(w/2,h/2);tc.rotate(adjust.rotation*Math.PI/180);
    tc.transform(1,0,Math.tan(adjust.tilt*Math.PI/180),1,0,0);
    const s=1/(1+Math.abs(adjust.rotation)*0.012+Math.abs(adjust.tilt)*0.012);
    tc.scale(s,s);tc.drawImage(canvas,-w/2,-h/2);
    ctx.clearRect(0,0,w,h);ctx.drawImage(t,0,0);}
  return canvas;}

export function autoAdjustValues(canvas,adjust){
  const t=document.createElement("canvas");t.width=160;t.height=Math.max(1,Math.round(160*canvas.height/canvas.width));
  const ctx=t.getContext("2d",{willReadFrequently:true});ctx.drawImage(canvas,0,0,t.width,t.height);
  const d=ctx.getImageData(0,0,t.width,t.height).data;
  let sum=0,sum2=0,n=0;const hist=new Array(256).fill(0);
  for(let i=0;i<d.length;i+=16){const g=.299*d[i]+.587*d[i+1]+.114*d[i+2];sum+=g;sum2+=g*g;n++;hist[Math.round(g)]++;}
  const mean=sum/n,sd=Math.sqrt(Math.max(0,sum2/n-mean*mean));
  adjust.brightness=Math.round(clamp((128-mean)/1.2,-40,40));
  adjust.contrast=Math.round(clamp((55-sd)*0.9,-30,45));
  let lo=0,acc=0;while(lo<255&&acc<n*0.01)acc+=hist[lo++];
  adjust.black=Math.round(clamp(lo*0.7,0,40));}

export function estimateWhiteBalanceFromPixels(rgba){
  if(rgba.length%4!==0)throw new RangeError("RGBA画素データの長さが不正です。");
  let red=0,blue=0,samples=0,clipped=0,transparent=0;
  for(let i=0;i<rgba.length;i+=4){
    const r=rgba[i],g=rgba[i+1],b=rgba[i+2];
    if(rgba[i+3]<128){transparent++;continue;}
    if(r<=5||g<=5||b<=5||r>=250||g>=250||b>=250){clipped++;continue;}
    red+=r;blue+=b;samples++;}
  return{
    temperature:samples?clamp(Math.round((blue/samples-red/samples)/1.2),-100,100):null,
    samples,clipped,transparent
  };}

export function sampleWhiteBalance(canvas,x,y,radius=4){
  if(!Number.isInteger(radius)||radius<0)throw new RangeError("サンプル半径が不正です。");
  const width=canvas.width,height=canvas.height;
  if(!width||!height)throw new Error("画像を読み込んでください。");
  const cx=clamp(Math.round(x),0,width-1),cy=clamp(Math.round(y),0,height-1);
  const left=Math.max(0,cx-radius),top=Math.max(0,cy-radius);
  const right=Math.min(width-1,cx+radius),bottom=Math.min(height-1,cy+radius);
  const data=canvas.getContext("2d",{willReadFrequently:true})
    .getImageData(left,top,right-left+1,bottom-top+1).data;
  return estimateWhiteBalanceFromPixels(data);}

export function resizeCanvas(source,maxEdge){
  const scale=Math.min(1,maxEdge/Math.max(source.width,source.height));
  if(scale===1)return source;
  const canvas=document.createElement("canvas");
  canvas.width=Math.max(1,Math.round(source.width*scale));
  canvas.height=Math.max(1,Math.round(source.height*scale));
  const ctx=canvas.getContext("2d");
  ctx.imageSmoothingQuality="high";
  ctx.drawImage(source,0,0,canvas.width,canvas.height);
  return canvas;}

export function stripJpegMetadata(bytes){
  if(bytes[0]!==0xFF||bytes[1]!==0xD8)return bytes;
  const out=[0xFF,0xD8];let i=2;
  while(i<bytes.length-1){
    if(bytes[i]!==0xFF){out.push(bytes[i++]);continue;}
    const marker=bytes[i+1];
    if(marker===0xDA){for(;i<bytes.length;i++)out.push(bytes[i]);break;}
    if(marker===0xD9){out.push(0xFF,0xD9);break;}
    const len=(bytes[i+2]<<8)|bytes[i+3];
    const drop=(marker>=0xE1&&marker<=0xEF)||marker===0xFE;
    if(!drop)for(let j=0;j<len+2;j++)out.push(bytes[i+j]);
    i+=len+2;}
  return new Uint8Array(out);}

export function stripPngMetadata(bytes){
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
