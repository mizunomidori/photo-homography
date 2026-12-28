import assert from "node:assert/strict";
import test from "node:test";
import {applyH,homography,invertH,scaleHomographyToOutput} from "../src/math.js";

test("homography maps all four source corners to the destination quad",()=>{
  const source=[{x:0,y:0},{x:2,y:0},{x:2,y:1},{x:0,y:1}];
  const target=[{x:10,y:20},{x:30,y:20},{x:30,y:50},{x:10,y:50}];
  const H=homography(source,target);
  assert.ok(H);
  source.forEach((point,index)=>{
    const mapped=applyH(H,point.x,point.y);
    assert.ok(Math.hypot(mapped.x-target[index].x,mapped.y-target[index].y)<1e-9);
  });
});

test("singular transforms are not inverted",()=>{
  assert.equal(invertH([1,2,3,2,4,6,0,0,0]),null);
});

test("homography scaling preserves anisotropic output coordinates",()=>{
  const H=[1.02,0.03,5,-0.02,0.98,7,0.0001,-0.0002,1];
  const outputWidth=1000,outputHeight=625,grayHeight=Math.round(720*outputHeight/outputWidth);
  const sx=outputWidth/720,sy=outputHeight/grayHeight;
  const scaled=scaleHomographyToOutput(H,outputWidth,outputHeight);
  for(const [x,y] of [[120,180],[500,350]]){
    const gray=applyH(H,x,y);
    const actual=applyH(scaled,x*sx,y*sy);
    assert.ok(Math.hypot(actual.x-gray.x*sx,actual.y-gray.y*sy)<1e-9);
  }
});
