import assert from "node:assert/strict";
import test from "node:test";
import {
  assertHeicLimits,assertImageDimensions,canvasFromBitmap,MAX_HEIC_IMAGES,canvasToBlob,estimateWhiteBalanceFromPixels,isHeic,sampleWhiteBalance,
  stripJpegMetadata,stripPngMetadata
} from "../src/image-processing.js";
import {withTimeout} from "../src/async-utils.js";

test("image pixel limit accepts the boundary and rejects larger images",()=>{
  assert.doesNotThrow(()=>assertImageDimensions(4000,10000));
  assert.throws(()=>assertImageDimensions(4001,10000),/4000万画素/);
});

test("decoded bitmap is closed after drawing and when the size limit rejects it",()=>{
  const originalDocument=globalThis.document;
  globalThis.document={createElement:()=>({width:0,height:0,getContext:()=>({drawImage(){}})})};
  try{
    let closed=0;
    const canvas=canvasFromBitmap({width:2,height:2,close(){closed++;}});
    assert.equal(canvas.width,2);
    assert.equal(closed,1);
    assert.throws(()=>canvasFromBitmap({width:4001,height:10000,close(){closed++;}}),/4000万画素/);
    assert.equal(closed,2);
  }finally{
    if(originalDocument===undefined)delete globalThis.document;
    else globalThis.document=originalDocument;
  }
});

test("decoded bitmap is closed when drawing throws",()=>{
  const originalDocument=globalThis.document;
  globalThis.document={createElement:()=>({getContext:()=>({drawImage(){throw new Error("draw failed");}})})};
  let closed=0;
  try{
    assert.throws(()=>canvasFromBitmap({width:2,height:2,close(){closed++;}}),/draw failed/);
    assert.equal(closed,1);
  }finally{
    if(originalDocument===undefined)delete globalThis.document;
    else globalThis.document=originalDocument;
  }
});

test("canvas encoding surfaces null and synchronous failures",async()=>{
  await assert.rejects(canvasToBlob({toBlob:callback=>callback(null)}),/エンコードできませんでした/);
  await assert.rejects(canvasToBlob({toBlob:()=>{throw new Error("encoder failed");}}),/encoder failed/);
  const blob={type:"image/png"};
  assert.equal(await canvasToBlob({toBlob:callback=>callback(blob)}),blob);
});

test("HEIC display callbacks that never return time out",async()=>{
  await assert.rejects(withTimeout(new Promise(()=>{}),5,"HEIC復号がタイムアウトしました。"),/タイムアウト/);
});

test("HEIC detection accepts filename and MIME variants",()=>{
  assert.equal(isHeic({name:"photo.HEIC",type:""}),true);
  assert.equal(isHeic({name:"photo",type:"image/heif"}),true);
  assert.equal(isHeic({name:"photo.jpg",type:"image/jpeg"}),false);
});

test("white balance ignores clipped and transparent samples",()=>{
  const rgba=Uint8ClampedArray.from([
    160,150,140,255,160,150,140,255,
    255,255,255,255,4,50,50,255,120,120,120,0
  ]);
  assert.deepEqual(estimateWhiteBalanceFromPixels(rgba),{
    temperature:-17,samples:2,clipped:2,transparent:1
  });
});

test("white balance warns when every sampled pixel is clipped",()=>{
  assert.deepEqual(estimateWhiteBalanceFromPixels(Uint8ClampedArray.from([
    255,255,255,255,2,2,2,255
  ])),{temperature:null,samples:0,clipped:2,transparent:0});
});

test("white balance samples only the small area around the clicked source point",()=>{
  let requested;
  const canvas={
    width:20,height:30,
    getContext:()=>({getImageData:(x,y,width,height)=>{
      requested={x,y,width,height};
      return{data:Uint8ClampedArray.from(Array(width*height).fill([150,150,150,255]).flat())};
    }})
  };
  const result=sampleWhiteBalance(canvas,10,12);
  assert.deepEqual(requested,{x:6,y:8,width:9,height:9});
  assert.deepEqual(result,{temperature:0,samples:81,clipped:0,transparent:0});
});

test("JPEG metadata segments are removed while image data is retained",()=>{
  const bytes=Uint8Array.from([
    0xff,0xd8,
    0xff,0xe1,0x00,0x04,0x11,0x22,
    0xff,0xe0,0x00,0x04,0x33,0x44,
    0xff,0xda,0x00,0x02,0x55,0xff,0xd9
  ]);
  const stripped=stripJpegMetadata(bytes);
  assert.equal(stripped.includes(0xe1),false);
  assert.equal(stripped.includes(0xe0),true);
  assert.equal(stripped.at(-2),0xff);
  assert.equal(stripped.at(-1),0xd9);
});

test("PNG text and EXIF metadata chunks are removed",()=>{
  const chunk=(type,payload=[])=>[
    0,0,0,payload.length,...type.split("").map(c=>c.charCodeAt(0)),...payload,0,0,0,0
  ];
  const bytes=Uint8Array.from([
    137,80,78,71,13,10,26,10,
    ...chunk("IHDR"),...chunk("eXIf",[1,2]),...chunk("tEXt",[3]),...chunk("IDAT",[4,5]),...chunk("IEND")
  ]);
  const stripped=stripPngMetadata(bytes);
  const chunkNames=[];
  for(let offset=8;offset<stripped.length;){
    const length=(stripped[offset]<<24)|(stripped[offset+1]<<16)|(stripped[offset+2]<<8)|stripped[offset+3];
    chunkNames.push(String.fromCharCode(...stripped.slice(offset+4,offset+8)));
    offset+=length+12;
  }
  assert.deepEqual(chunkNames,["IHDR","IDAT","IEND"]);
});

test("HEIC limits reject excessive image counts and total pixels before decoding",()=>{
  assert.equal(assertHeicLimits([{width:4032,height:3024},{width:1008,height:756}]),4032*3024+1008*756);
  assert.throws(()=>assertHeicLimits(Array.from({length:MAX_HEIC_IMAGES+1},()=>({width:100,height:100}))),/多すぎます/);
  assert.throws(()=>assertHeicLimits([{width:8000,height:5000},{width:8000,height:5000},{width:100,height:100}]),/合計が大きすぎます/);
  assert.throws(()=>assertHeicLimits([{width:0,height:100}]),/寸法が不正/);
});
