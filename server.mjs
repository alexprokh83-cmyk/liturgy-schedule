import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {dirname,join} from 'node:path';
const root=dirname(fileURLToPath(import.meta.url));
const files={'/':'index.html','/index.html':'index.html','/app.mjs':'app.mjs',
  '/core.mjs':'core.mjs','/config.mjs':'config.mjs','/style.css':'style.css','/seed.json':'seed.json',
  '/vendor/supabase-js.mjs':'vendor/supabase-js.mjs',
  '/vendor/html2canvas.mjs':'vendor/html2canvas.mjs',
  '/vendor/docx.mjs':'vendor/docx.mjs',
  '/assets/gerb.webp':'assets/gerb.webp','/assets/gerb-256.webp':'assets/gerb-256.webp',
  '/assets/gerb-64.png':'assets/gerb-64.png','/assets/gerb-192.png':'assets/gerb-192.png'};
const mime={html:'text/html; charset=utf-8',mjs:'text/javascript; charset=utf-8',
  css:'text/css; charset=utf-8',json:'application/json; charset=utf-8',
  webp:'image/webp',png:'image/png'};
const port=Number(process.env.PORT||5173);
createServer(async(req,res)=>{
  const file=files[new URL(req.url,'http://localhost').pathname];
  if(!file){res.writeHead(404);res.end('Not found');return;}
  try{const body=await readFile(join(root,file));res.writeHead(200,{'Content-Type':mime[file.split('.').at(-1)]});res.end(body);}
  catch{res.writeHead(500);res.end('File unavailable');}
}).listen(port,'127.0.0.1',()=>console.log('http://127.0.0.1:'+port));
