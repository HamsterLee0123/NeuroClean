import {readFileSync} from 'node:fs';
import {block} from './guard.mjs';
const {names,fs,masks}=JSON.parse(process.argv[2]);
const data=readFileSync(0), values=new Float32Array(data.buffer,data.byteOffset,data.length/4);
const reports=[];
let p=0;
for(const oracle of masks){
  const channels=names.map(()=>values.slice(p,p+=8*fs));
  const {out,meta}=await block(channels,fs,names,oracle);
  reports.push({...meta,methods:Object.keys(out)});
  for(const y of Object.values(out)) process.stdout.write(Buffer.from(y.buffer,y.byteOffset,y.byteLength));
}
console.error(JSON.stringify(reports));
