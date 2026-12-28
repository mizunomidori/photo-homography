import {lerp} from "./math.js";

export function createSamplePhotos(){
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
  return cornerSets.map((corners,i)=>{
    const photo=document.createElement("canvas");photo.width=W;photo.height=H;
    const ctx=photo.getContext("2d");ctx.fillStyle="#cfc8bd";ctx.fillRect(0,0,W,H);
    ctx.fillStyle="#b7ae9f";ctx.fillRect(0,H*0.82,W,H*0.18);
    const pts=corners.map(q=>({x:q.x*W,y:q.y*H}));
    const minX=Math.min(...pts.map(q=>q.x)),minY=Math.min(...pts.map(q=>q.y));
    const maxX=Math.max(...pts.map(q=>q.x)),maxY=Math.max(...pts.map(q=>q.y));
    ctx.save();ctx.beginPath();pts.forEach((q,j)=>j?ctx.lineTo(q.x,q.y):ctx.moveTo(q.x,q.y));ctx.closePath();ctx.clip();
    ctx.drawImage(painting,minX,minY,maxX-minX,maxY-minY);
    const gx=lerp(minX,maxX,glarePos[i][0]),gy=lerp(minY,maxY,glarePos[i][1]);
    const rg=ctx.createRadialGradient(gx,gy,10,gx,gy,190);
    rg.addColorStop(0,"rgba(255,255,255,.95)");rg.addColorStop(1,"rgba(255,255,255,0)");
    ctx.fillStyle=rg;ctx.fillRect(minX,minY,maxX-minX,maxY-minY);ctx.restore();
    return{canvas:photo,name:"サンプル"+(i+1),corners:corners.map(q=>({...q})),dx:0,dy:0,resultText:""};});}
