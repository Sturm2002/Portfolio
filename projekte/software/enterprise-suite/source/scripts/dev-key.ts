import {generateKeyPair, exportPKCS8, exportSPKI} from 'jose';
import {mkdir, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
const dir=process.env.DEV_KEY_DIR ?? '.local/keys';
await mkdir(dir,{recursive:true});
const keys=await generateKeyPair('RS256',{extractable:true});
await writeFile(join(dir,'private.pem'),await exportPKCS8(keys.privateKey),{flag:'wx',mode:0o600});
await writeFile(join(dir,'public.pem'),await exportSPKI(keys.publicKey),{flag:'wx'});
console.log(`Development-only keys: ${dir}`);
