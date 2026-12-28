import {MAX_COMPOSITE_PIXELS} from "./image-processing.js";

export function createCompositeState(){return{items:[],result:null,warped:[],version:0};}

export function invalidateCompositeState(comp){
  const hadResult=Boolean(comp.result||comp.warped.length);
  comp.version++;
  comp.result=null;comp.warped=[];
  return hadResult;}

export function canAddCompositeImage(items,canvas){
  if(items.length>=8)return false;
  const pixels=items.reduce((sum,item)=>sum+item.canvas.width*item.canvas.height,0)+canvas.width*canvas.height;
  return pixels<=MAX_COMPOSITE_PIXELS;}
