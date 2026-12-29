import {readFile,mkdir,open,rename,unlink} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import path from 'node:path';

export function fileBucket(root){
  const target=key=>{
    if(typeof key!=='string'||/^(?:results\/[a-zA-Z0-9-]+|(?:photo-v2|video)\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.json$/.exec(key)?.[0]!==key)throw new Error('invalid_storage_key');
    return path.join(root,key);
  };
  return {
    async put(key,value,_meta){
      const file=target(key),directory=path.dirname(file);
      await mkdir(directory,{recursive:true,mode:0o700});
      const temporary=path.join(directory,`.${path.basename(file)}.${randomUUID()}.tmp`);
      let handle,created=false;
      try{
        // 独占创建私有临时文件；原结果在全部写入并落盘前保持原样。
        handle=await open(temporary,'wx',0o600);
        created=true;
        await handle.writeFile(value);
        await handle.sync();
        await handle.close();
        handle=null;
        await rename(temporary,file);
        created=false;
      }finally{
        // 失败时只清理本次创建的临时文件，绝不删除或截断原结果。
        try{if(handle)await handle.close()}
        finally{if(created)await unlink(temporary).catch(error=>{if(error.code!=='ENOENT')throw error})}
      }
    },
    async delete(key){
      if (typeof key!=='string' || !key.startsWith('photo-v2/')) throw new Error('invalid_storage_key');
      try { await unlink(target(key)); }
      catch(error){ if(error.code!=='ENOENT') throw error; }
    },
    async get(key){
      try{const value=await readFile(target(key),'utf8');return {text:async()=>value}}
      catch(error){if(error.code==='ENOENT')return null;throw error}
    }
  };
}
