import {rename} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';

export async function renameWithRetry(from,to,{move=rename,wait=delay,platform=process.platform}={}){
  for(let attempt=0;;attempt++){
    try{await move(from,to);return}
    catch(error){
      if(platform!=='win32'||!['EPERM','EBUSY','EACCES'].includes(error.code)||attempt>=8)throw error;
      await wait(15*(attempt+1));
    }
  }
}
