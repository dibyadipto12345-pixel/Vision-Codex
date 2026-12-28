/* Offline printable HTML / Markdown review reports. No server or external library. */
(function (root,factory) {
  const api=factory();
  if(typeof module==="object"&&module.exports)module.exports=api;
  if(root)root.VCReport=api;
})(typeof globalThis!=="undefined"?globalThis:this,function(){
  "use strict";
  const severity=["CRITICAL","HIGH","MEDIUM","LOW","PERF","SUGGESTION"];
  const str=x=>x==null?"":String(x);
  const escapeHTML=x=>str(x).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const safeName=x=>(str(x).replace(/\.[^.]+$/,"").replace(/[^a-z0-9_-]+/gi,"-")
    .replace(/^-+|-+$/g,"").slice(0,55)||"review");
  const bbox=raw=>Array.isArray(raw)&&raw.length===4&&raw.every(n=>
    typeof n==="number"&&Number.isFinite(n)&&n>=0&&n<=1000)
    &&raw[2]>raw[0]&&raw[3]>raw[1]?raw:null;
  function normalize(review){
    if(!review||typeof review!=="object")throw Error("No report to export");
    const findings=(Array.isArray(review.findings_data)?review.findings_data:
      Array.isArray(review.findings)?review.findings:[])
      .filter(f=>f&&severity.includes(f.severity))
      .map(f=>({severity:f.severity,title:str(f.title),explanation:str(f.explanation),
        recommendation:str(f.recommendation),bbox:bbox(f.bbox)}));
    const count=Number.isSafeInteger(review.findings)?review.findings:findings.length;
    return {filename:str(review.filename)||"Untitled image",
      mode:str(review.mode)||"review",summary:str(review.summary),
      timestamp:str(review.timestamp)||new Date().toISOString(),findings,
      reportedCount:Math.max(count,findings.length),generated_code:str(review.generated_code)};
  }
  function buildMarkdown(review){
    const r=normalize(review);
    const lines=["# Vision Codex — AI Review Report","",
      "Artifact: "+r.filename,"Mode: "+r.mode,"Reviewed: "+r.timestamp,
      "Findings: "+r.reportedCount,"","## Summary","",r.summary||"No summary provided.","",
      "## Findings",""];
    if(!r.findings.length)lines.push(r.reportedCount?"Detailed findings were not stored.":"No findings recorded.","");
    r.findings.forEach((f,i)=>{
      lines.push("### "+(i+1)+". ["+f.severity+"] "+f.title,"",f.explanation||"No explanation provided.","");
      if(f.recommendation)lines.push("Recommendation: "+f.recommendation,"");
      if(f.bbox)lines.push("Approximate image region (0–1000): "+f.bbox.join(", "),"");
    });
    if(r.generated_code){
      const matches=r.generated_code.match(new RegExp(String.fromCharCode(96)+"+","g"))||[];
      const longest=Math.max(3,...matches.map(s=>s.length+1));
      const fence=String.fromCharCode(96).repeat(longest);
      lines.push("## Generated React code","",fence+"jsx",r.generated_code,fence,"");
    }
    lines.push("---","","AI-generated analysis. Verify findings and estimated locations.");
    return lines.join("\n");
  }
  function buildHTML(review){
    const r=normalize(review), e=escapeHTML;
    const cards=r.findings.map((f,i)=>
      '<article class="finding"><header><span class="sev">'+e(f.severity)+'</span><strong>'+
      (i+1)+'. '+e(f.title)+'</strong></header><p>'+e(f.explanation)+'</p>'+
      (f.recommendation?'<p><b>Recommendation:</b> '+e(f.recommendation)+'</p>':'')+
      (f.bbox?'<small>Approximate image region: '+f.bbox.join(", ")+' (0–1000)</small>':'')+
      '</article>').join("");
    return '<!doctype html><html lang="en"><head><meta charset="utf-8">'+
      '<meta name="viewport" content="width=device-width,initial-scale=1">'+
      '<title>Vision Codex Review — '+e(r.filename)+'</title><style>'+
      ':root{color-scheme:light}*{box-sizing:border-box}body{font:15px/1.6 system-ui,sans-serif;max-width:900px;margin:0 auto;padding:42px 26px;color:#162039;background:#fff}'+
      'h1{font-size:28px;margin:0 0 4px;color:#083b65}h2{font-size:20px;margin:28px 0 10px}'+
      '.meta{color:#54627a;font-size:13px}.summary{padding:18px;background:#ecf7fc;border-radius:9px}'+
      '.finding{border:1px solid #d8e0ec;border-left:4px solid #328db5;border-radius:8px;padding:13px 18px;margin:14px 0;break-inside:avoid}'+
      '.finding header{display:flex;gap:12px;align-items:center;flex-wrap:wrap}.sev{font-weight:bold;font-size:11px;color:#c34316}'+
      'pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f3f6fa;padding:18px;border-radius:9px;font:12px/1.5 ui-monospace,monospace}'+
      'footer{font-size:12px;color:#66718b;margin-top:32px}@media print{body{padding:0}.finding{break-inside:avoid}h2{break-after:avoid}}'+
      '</style></head><body><h1>VISION CODEX / REVIEW REPORT</h1><p class="meta">Artifact: '+
      e(r.filename)+' · Mode: '+e(r.mode)+' · Date: '+e(r.timestamp)+
      ' · Findings: '+r.reportedCount+'</p><h2>Summary</h2><p class="summary">'+
      e(r.summary||"No summary provided.")+'</p><h2>Findings</h2>'+
      (cards||(r.reportedCount?"<p>Detailed findings were not stored.</p>":"<p>No findings recorded.</p>"))+
      (r.generated_code?'<h2>Generated React code</h2><pre>'+e(r.generated_code)+'</pre>':'')+
      '<footer>AI-generated analysis. Verify findings and estimated locations. To create a PDF, open this HTML report and choose Print → Save as PDF.</footer></body></html>';
  }
  function saveFile(content,filename,mime){
    const url=URL.createObjectURL(new Blob([content],{type:mime}));
    const a=document.createElement("a");a.href=url;a.download=filename;
    document.body.appendChild(a);a.click();a.remove();
    setTimeout(()=>URL.revokeObjectURL(url),1500);
  }
  function download(review,format="html"){
    const name="vision-codex-"+safeName(normalize(review).filename);
    if(format==="md")saveFile(buildMarkdown(review),name+".md","text/markdown;charset=utf-8");
    else saveFile(buildHTML(review),name+".html","text/html;charset=utf-8");
  }
  function printPreview(review){
    const url=URL.createObjectURL(new Blob([buildHTML(review)],{type:"text/html;charset=utf-8"}));
    const win=window.open(url,"_blank");
    setTimeout(()=>URL.revokeObjectURL(url),60000);
    return Boolean(win);
  }
  return {normalize,buildMarkdown,buildHTML,download,printPreview,safeName,bbox};
});