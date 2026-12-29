import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {dirname,join,normalize} from 'node:path';

const root=join(dirname(fileURLToPath(import.meta.url)),'cloud-site');
const mime={html:'text/html; charset=utf-8',mjs:'text/javascript; charset=utf-8',
  css:'text/css; charset=utf-8',json:'application/json; charset=utf-8',txt:'text/plain; charset=utf-8',
  svg:'image/svg+xml',webp:'image/webp',png:'image/png'};
const port=Number(process.env.PORT||4173);
createServer(async(req,res)=>{
  const pathname=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
  let file=pathname==='/'?'index.html':pathname.replace(/^\/+/,'');
  file=normalize(file);
  if(file.startsWith('..')){res.writeHead(400);res.end('Bad request');return;}
  try{
    const body=await readFile(join(root,file));
    res.writeHead(200,{'Content-Type':mime[file.split('.').at(-1)]||'application/octet-stream','Cache-Control':'no-store'});
    res.end(body);
  }catch{
    if(!file.includes('.')){
      try{const body=await readFile(join(root,'index.html'));res.writeHead(200,{'Content-Type':mime.html});res.end(body);return;}catch{}
    }
    res.writeHead(404,{'Content-Type':'text/plain; charset=utf-8'});res.end('Not found');
  }
}).listen(port,'127.0.0.1',()=>console.log('http://127.0.0.1:'+port+' (облачная сборка)'));
