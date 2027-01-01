// Optional single-user loopback server. No CORS, request logs, key readback or automatic persistence.
import {createServer} from "node:http";
import {defaults} from "../api-settings.js";
import {homedir} from "node:os";
import {join} from "node:path";
import {randomUUID} from "node:crypto";
import {readFile,writeFile,rename,unlink} from "node:fs/promises";
import {pathToFileURL} from "node:url";
import {safePacket, explanations, selectReview} from "../copilot.js";

const host="127.0.0.1:8787";
const types={html:"text/html",js:"text/javascript",css:"text/css",py:"text/plain",png:"image/png",
  svg:"image/svg+xml",webp:"image/webp",woff:"font/woff",woff2:"font/woff2"};

const environment=key=>({provider:"openai",...defaults.openai,model:process.env.OPENAI_MODEL || defaults.openai.model,key,environment:!!key});

function configuration(data,current) {
  const {provider,model}=data;
  if (!Object.hasOwn(defaults,provider) || typeof model!=="string" || !/^[a-zA-Z0-9_.:/-]{1,160}$/.test(model)) throw Error();
  const url=new URL(provider==="custom"?data.base:defaults[provider].base);
  if (url.protocol!=="https:" || url.username || url.password || url.search || url.hash) throw Error();
  const base=url.href.replace(/\/+$/,"");
  const reuse=!data.key && current.provider===provider && current.base===base;
  const key=reuse?current.key:data.key;
  if (typeof key!=="string" || !/^[!-~]{1,2048}$/.test(key)) throw Error();
  const env=reuse && current.environment;
  if (env && data.remember && data.action==="save") throw Error();
  return {provider,base,model,key,remember:data.remember===true,environment:!!env};
}

export async function prioritize(packet,key,request=fetch,config=environment(key)) {
  const test=packet===null;
  if (!key || (!test && !safePacket(packet))) throw Error("Unavailable");
  const lines=test?[["","Connection test"]]:explanations(packet);
  const instructions=test?'Return the JSON object {"ids":[0]} only.':
    'Prioritize one to three distinct applicable statements in explanatory order for an EEG researcher. Address the selected goal and task, documented decisions and failed checks. Never infer diagnoses or scores. Return JSON {"ids":[0]} with the selected zero-based indices.';
  const input=test?"Connection test":JSON.stringify({summary:packet,statements:lines.map(l=>l[1])});
  const openAI=config.provider==="openai";
  const body=openAI?{model:config.model,store:false,instructions,input,
    text:{format:{type:"json_schema",name:"priorities",strict:true,schema:{
      type:"object",properties:{ids:{type:"array",items:{type:"integer"}}},required:["ids"],additionalProperties:false
    }}}
  }:{model:config.model,messages:[{role:"system",content:instructions},{role:"user",content:input}],response_format:{type:"json_object"}};
  const result=await request(config.base+(openAI?"/responses":"/chat/completions"),{
    method:"POST",redirect:"error",signal:AbortSignal.timeout(25000),
    headers:{"Content-Type":"application/json",Authorization:"Bearer "+key},body:JSON.stringify(body)
  });
  if (!result.ok) throw Error("Provider error");
  const data=await result.json();
  const text=openAI?data.output.find(o=>o.type==="message").content.find(c=>c.type==="output_text").text:data.choices[0].message.content;
  const {ids}=JSON.parse(text);
  selectReview(ids,lines,true);
  return {ids};
}

export function server(key,request,file,saved) {
  let config=saved?configuration(saved,{}):environment(key);
  let version=randomUUID(),saving=false;
  const info=()=>({provider:config.provider,base:config.base,model:config.model,ready:!!config.key,remember:!!config.remember,version});
  async function settings(data) {
    const clear=data?.action==="clear";
    if (!clear && !["save","test"].includes(data?.action)) return 400;
    let next;
    try {next=clear?environment(null):configuration(data,config);} catch {return 400;}
    if (data.action==="test") return prioritize(null,next.key,request,next);
    if (saving) return 409;
    saving=true;
    try {
      if (next.remember) {
        const temp=file+"."+randomUUID();
        await writeFile(temp,JSON.stringify(next),{flag:"wx",mode:0o600});
        try {await rename(temp,file);} catch (e) {await unlink(temp);throw e;}
      } else if (file) {
        try {await unlink(file);} catch (e) {if(e.code!=="ENOENT") throw e;}
      }
      config=next;
      version=randomUUID();
      return info();
    } finally {saving=false;}
  }
  return createServer(async(req,res)=>{
    const fail=n=>{res.writeHead(n);res.end();};
    res.setHeader("Cache-Control","no-store");
    res.setHeader("X-Content-Type-Options","nosniff");
    res.setHeader("X-Frame-Options","DENY");
    if (req.headers.host!==host) return fail(403);
    const edit=req.url==="/api/settings";
    if (edit || req.url==="/api/copilot") {
      if (!edit && !config.key) return fail(503);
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
        if (!edit && !safePacket(packet)) return fail(400);
      } catch {return fail(400);}
      try {
        if (req.headers["x-nc-version"]!==version) return fail(409);
        const reply=edit?await settings(packet):await prioritize(packet,config.key,request,config);
        if (typeof reply==="number") return fail(reply);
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
      if (file==="index.html") content=content.toString().replace("<head>",'<head><meta name="nc-copilot" content="'+encodeURIComponent(JSON.stringify(info()))+'">');
      res.writeHead(200,{"Content-Type":types[file.split(".").pop()]});
      res.end(content);
    } catch {fail(404);}
  });
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const path=join(homedir(),".neuroclean-api.json");
  let saved;
  try {saved=JSON.parse(await readFile(path,"utf8"));}
  catch(e) {if (e.code!=="ENOENT") throw Error("Cannot read local API settings");}
  server(process.env.OPENAI_API_KEY,fetch,path,saved).listen(8787,"127.0.0.1",()=>console.log("http://"+host));
}
