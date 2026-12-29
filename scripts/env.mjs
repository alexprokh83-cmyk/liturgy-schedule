import {existsSync,readFileSync} from 'node:fs';
import {join} from 'node:path';

// Minimal .env reader (UTF-8, comments, optional quotes). Real process env wins.
export function loadEnvironment(root){
  const values={};
  const file=join(root,'.env');
  if(existsSync(file)){
    const text=readFileSync(file,'utf8').replace(/^\uFEFF/,'');
    for(const rawLine of text.split(/\r?\n/)){
      const line=rawLine.trim();
      if(!line||line.startsWith('#'))continue;
      const match=/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
      if(!match)continue;
      let value=match[2].trim();
      if((value.startsWith('"')&&value.endsWith('"'))||(value.startsWith("'")&&value.endsWith("'"))){
        value=value.slice(1,-1);
      }else{
        value=value.replace(/\s+#.*$/,'');
      }
      values[match[1]]=value.replace(/\\n/g,'\n');
    }
  }
  return {...values,...process.env};
}
