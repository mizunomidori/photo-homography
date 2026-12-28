import {applyH,estimateHomographyDLT,homography,invertH,lerp,median} from "./math.js";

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
    refDesc.forEach((rd,j)=>{
      if(Math.hypot(p.x-refPts[j].x,p.y-refPts[j].y)>=60)return;
      const d=dist(imgDesc[i],rd);
      if(d<best){second=best;best=d;bestJ=j;}else if(d<second)second=d;});
    if(bestJ>=0&&best<second*0.9)
      matches.push({from:p,to:refPts[bestJ]});});
  return matches;}

export function refineAlignment(refCanvas,imgCanvas){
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

export function warpByHomography(srcCanvas,H,outW,outH){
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
