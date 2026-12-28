export const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
export const lerp=(a,b,t)=>a+(b-a)*t;

export function solveLinear(A,b){const n=b.length,M=A.map((r,i)=>[...r,b[i]]);
  for(let c=0;c<n;c++){let p=c;for(let r=c+1;r<n;r++)if(Math.abs(M[r][c])>Math.abs(M[p][c]))p=r;
    if(Math.abs(M[p][c])<1e-12)return null;[M[c],M[p]]=[M[p],M[c]];
    const d=M[c][c];for(let j=c;j<=n;j++)M[c][j]/=d;
    for(let r=0;r<n;r++){if(r===c)continue;const f=M[r][c];if(f)for(let j=c;j<=n;j++)M[r][j]-=f*M[c][j];}}
  return M.map(r=>r[n]);}

export function homography(src,dst){const A=[],b=[];
  for(let i=0;i<4;i++){const{x,y}=src[i],{x:u,y:v}=dst[i];
    A.push([x,y,1,0,0,0,-u*x,-u*y]);b.push(u);
    A.push([0,0,0,x,y,1,-v*x,-v*y]);b.push(v);}
  const h=solveLinear(A,b);return h?[...h,1]:null;}

export function applyH(h,x,y){const w=h[6]*x+h[7]*y+h[8];
  return{x:(h[0]*x+h[1]*y+h[2])/w,y:(h[3]*x+h[4]*y+h[5])/w};}

export function invertH(h){const[a,b,c,d,e,f,g,i,j]=h;
  const A=e*j-f*i,B=c*i-b*j,C=b*f-c*e,D=f*g-d*j,E=a*j-c*g,F=c*d-a*f,G=d*i-e*g,H=b*g-a*i,I=a*e-b*d;
  const det=a*A+b*D+c*G;if(!det)return null;
  return[A/det,B/det,C/det,D/det,E/det,F/det,G/det,H/det,I/det];}

export function scaleHomographyToOutput(h,outW,outH){
  const grayHeight=Math.max(1,Math.round(720*outH/outW));
  const sx=outW/720,sy=outH/grayHeight;
  return[h[0],h[1]*sx/sy,h[2]*sx,h[3]*sy/sx,h[4],h[5]*sy,h[6]/sx,h[7]/sy,h[8]];}

export function quadAspect(quad,sw,sh){const p=quad.map(q=>({x:q.x*sw,y:q.y*sh}));
  const d=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
  const w=(d(p[0],p[1])+d(p[3],p[2]))/2,h=(d(p[0],p[3])+d(p[1],p[2]))/2;
  return h>0?w/h:1;}

export function defaultCorners(){return[{x:.08,y:.08},{x:.92,y:.08},{x:.92,y:.92},{x:.08,y:.92}];}

// 四隅が描画に耐える四角形か（正規化座標前提）。極端に細い・小さい・自己交差する
// 四角形は、比率が発散して出力サイズが0や巨大になるため弾く。
export const MIN_QUAD_EDGE=0.005;
export const MIN_QUAD_AREA=0.0005;
function segmentsIntersect(a,b,c,d){
  const cross=(p,q,r)=>(q.x-p.x)*(r.y-p.y)-(q.y-p.y)*(r.x-p.x);
  const d1=cross(c,d,a),d2=cross(c,d,b),d3=cross(a,b,c),d4=cross(a,b,d);
  return((d1>0&&d2<0)||(d1<0&&d2>0))&&((d3>0&&d4<0)||(d3<0&&d4>0));}
export function isValidQuad(points){
  if(!Array.isArray(points)||points.length!==4)return false;
  for(const p of points)if(!p||!Number.isFinite(p.x)||!Number.isFinite(p.y))return false;
  let area=0;
  for(let i=0;i<4;i++){
    const a=points[i],b=points[(i+1)%4];
    if(Math.hypot(a.x-b.x,a.y-b.y)<MIN_QUAD_EDGE)return false;
    area+=a.x*b.y-b.x*a.y;}
  if(Math.abs(area/2)<MIN_QUAD_AREA)return false;
  if(segmentsIntersect(points[0],points[1],points[2],points[3]))return false;
  if(segmentsIntersect(points[1],points[2],points[3],points[0]))return false;
  return true;}

// 出力比率の上限・下限。絵画の比率として現実的な範囲を大きく超えたら丸める。
export const MIN_OUTPUT_ASPECT=1/20;
export const MAX_OUTPUT_ASPECT=20;
export function clampAspect(aspect){
  return Number.isFinite(aspect)&&aspect>0?clamp(aspect,MIN_OUTPUT_ASPECT,MAX_OUTPUT_ASPECT):1;}

export function estimateHomographyDLT(pairs){
  const n=8,AtA=Array.from({length:n},()=>new Array(n).fill(0)),Atb=new Array(n).fill(0);
  pairs.forEach(({from,to})=>{
    const{x,y}=from,{x:u,y:v}=to;
    const rows=[[[x,y,1,0,0,0,-u*x,-u*y],u],[[0,0,0,x,y,1,-v*x,-v*y],v]];
    rows.forEach(([row,rhs])=>{
      for(let i=0;i<n;i++){Atb[i]+=row[i]*rhs;for(let j=0;j<n;j++)AtA[i][j]+=row[i]*row[j];}});});
  const h=solveLinear(AtA,Atb);return h?[...h,1]:null;}

export function median(arr){if(!arr.length)return 0;const s=[...arr].sort((a,b)=>a-b);
  return s[Math.floor(s.length/2)];}
