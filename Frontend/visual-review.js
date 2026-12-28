/* Calculate visually grounded annotation locations for rendered contain-fit images. */
(function(root,factory){
  const api=factory();
  if(typeof module==="object"&&module.exports)module.exports=api;
  if(root)root.VCVisual=factory();
})(typeof globalThis!=="undefined"?globalThis:this,function(){
  "use strict";
  function validBox(box){
    return Array.isArray(box)&&box.length===4&&box.every(n=>
      typeof n==="number"&&Number.isFinite(n)&&n>=0&&n<=1000)
      &&box[2]>box[0]&&box[3]>box[1]?box:null;
  }
  function placement(bbox, width, height, naturalWidth, naturalHeight){
    const b=validBox(bbox);
    if(!b||![width,height,naturalWidth,naturalHeight].every(n=>Number.isFinite(n)&&n>0))
      return null;
    const scale=Math.min(width/naturalWidth,height/naturalHeight);
    const displayWidth=naturalWidth*scale, displayHeight=naturalHeight*scale;
    const padX=(width-displayWidth)/2, padY=(height-displayHeight)/2;
    return {
      left:padX+b[0]/1000*displayWidth,
      top:padY+b[1]/1000*displayHeight,
      width:(b[2]-b[0])/1000*displayWidth,
      height:(b[3]-b[1])/1000*displayHeight
    };
  }
  function summary(findings){
    const items=Array.isArray(findings)?findings:[];
    const critical=items.filter(f=>f.severity==="CRITICAL").length;
    const high=items.filter(f=>f.severity==="HIGH").length;
    const annotated=items.filter(f=>validBox(f.bbox)).length;
    return {total:items.length,critical,high,annotated};
  }
  return {validBox,placement,summary};
});