import {mkdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {dirname,join,resolve} from 'node:path';
import {build} from 'esbuild';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');

export async function buildVendor(){
  const output=join(root,'vendor','supabase-js.mjs');
  await mkdir(dirname(output),{recursive:true});
  await build({
    entryPoints:[join(root,'node_modules','@supabase','supabase-js','dist','index.mjs')],
    bundle:true,format:'esm',minify:true,target:'es2020',legalComments:'none',
    banner:{js:'/* @supabase/supabase-js, MIT License. Bundled for the browser. */'},
    outfile:output
  });
  console.log('Vendor updated: '+output);
  const html2canvasOutput=join(root,'vendor','html2canvas.mjs');
  await build({
    entryPoints:[join(root,'node_modules','html2canvas','dist','html2canvas.esm.js')],
    bundle:true,format:'esm',minify:true,target:'es2020',legalComments:'none',
    banner:{js:'/* html2canvas, MIT License. Bundled for browser image export. */'},
    outfile:html2canvasOutput
  });
  console.log('Vendor updated: '+html2canvasOutput);
  const docxOutput=join(root,'vendor','docx.mjs');
  await build({
    entryPoints:[join(root,'node_modules','docx','dist','index.mjs')],
    bundle:true,format:'esm',minify:true,target:'es2020',legalComments:'none',
    banner:{js:'/* docx, MIT License. Bundled for browser Word export. */'},
    outfile:docxOutput
  });
  console.log('Vendor updated: '+docxOutput);
  return output;
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))await buildVendor();
