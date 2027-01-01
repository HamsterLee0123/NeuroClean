// Optional single-user loopback server. No CORS, request logs, browser keys or persistence.
import {createServer} from "node:http";
import {readFile} from "node:fs/promises";
import {pathToFileURL} from "node:url";
import {safePacket, explanations, selectReview} from "../copilot.js";

const host="127.0.0.1:8787";
const types={html:"text/html",js:"text/javascript",css:"text/css",py:"text/plain",png:"image/png",
  svg:"image/svg+xml",webp:"image/webp",woff:"font/woff",woff2:"font/woff2"};

export async function prioritize(packet,key,request=fetch) {
  if (!key || !safePacket(packet)) throw Error("Unavailable");
  const lines=explanations(packet);
  const result=await request("https://api.openai.com/v1/responses",{
    method:"POST",redirect:"error",signal:AbortSignal.timeout(25000),
    headers:{"Content-Type":"application/json",Authorization:"Bearer "+key},
    body:JSON.stringify({
      model:process.env.OPENAI_MODEL || "gpt-4.1-mini",store:false,
      instructions:"Prioritize up to three distinct applicable statements in explanatory order for an EEG researcher. Address the selected goal and task. For an event prioritize the documented decision and actual failed checks. For a report prioritize limitations. Never infer diagnoses, causality or preservation scores. Return only zero-based indices.",
      input:JSON.stringify({summary:packet,statements:lines.map(l=>l[1])}),
      text:{format:{type:"json_schema",name:"priorities",strict:true,schema:{
        type:"object",properties:{ids:{type:"array",items:{type:"integer"}}},required:["ids"],additionalProperties:false
      }}}
    })
  });
  if (!result.ok) throw Error("Provider error");
  const data=await result.json();
  const message=data.output.find(o=>o.type==="message");
  const {ids}=JSON.parse(message.content.find(c=>c.type==="output_text").text);
  selectReview(ids,lines,true);
  return {ids};
}

export function server(key,request) {
  return createServer(async(req,res)=>{
    const fail=n=>{res.writeHead(n);res.end();};
    res.setHeader("Cache-Control","no-store");
    res.setHeader("X-Content-Type-Options","nosniff");
    res.setHeader("X-Frame-Options","DENY");
    if (req.headers.host!==host) return fail(403);
    if (req.url==="/api/copilot") {
      if (!key) return fail(503);
      if (req.method!=="POST" || req.headers.origin!=="http://"+host ||
          req.headers["content-type"]!=="application/json") return fail(403);
      let packet;
      try {
        let body="";
        for await (const chunk of req) {
          body+=chunk;
          if (body.length>16384) return fail(413);
        }
        packet=JSON.parse(body);
        if (!safePacket(packet)) return fail(400);
      } catch {return fail(400);}
      try {
        const reply=await prioritize(packet,key,request);
        res.writeHead(200,{"Content-Type":"application/json"});
        res.end(JSON.stringify(reply));
      } catch {fail(502);}
      return;
    }
    const path=req.url.split("?")[0];
    const file=path==="/" ? "index.html" : path.slice(1);
    if (req.method!=="GET" || !/^(?:index\.html|styles\.css|mne-engine\.py|(?:model\/)?[\w-]+\.js|assets\/[\w.-]+\.(?:woff2?|webp|svg|png|js))$/.test(file)) return fail(404);
    try {
      let content=await readFile(new URL("../"+file,import.meta.url));
      if (file==="index.html" && key) content=content.toString().replace("<head>",'<head><meta name="nc-copilot" content="enabled">');
      res.writeHead(200,{"Content-Type":types[file.split(".").pop()]});
      res.end(content);
    } catch {fail(404);}
  });
}

if (import.meta.url===pathToFileURL(process.argv[1]).href) {
  server(process.env.OPENAI_API_KEY).listen(8787,"127.0.0.1",()=>console.log("http://"+host,
    process.env.OPENAI_API_KEY ? "Optional LLM enabled" : "Local analysis only"));
}
