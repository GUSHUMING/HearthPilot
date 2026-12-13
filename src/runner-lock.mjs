import {link,open,rename,stat,unlink} from 'node:fs/promises';

function processExists(pid){
  try{process.kill(pid,0);return true}
  catch(error){if(error.code==='ESRCH')return false;throw error}
}

const sameFile=(left,right)=>left.dev===right.dev&&left.ino===right.ino;

export async function acquireRunnerLock(path,{archive,alive=processExists}={}){
  let lease;
  try{lease=await open(path,'wx')}
  catch(error){
    if(error.code!=='EEXIST'||!archive)throw error;
    const old=await open(path,'r');
    let identity,pid;
    try{
      identity=await old.stat({bigint:true});
      pid=Number((await old.readFile('utf8')).trim());
    }finally{await old.close()}
    if(!Number.isSafeInteger(pid)||pid<=0||await alive(pid))throw error;

    // One contender may move this dead owner's marker. Others must retry.
    const claim=path+'.stale-'+identity.ino;
    await link(path,claim);
    try{
      const current=await stat(path,{bigint:true});
      if(!sameFile(current,identity))throw error;
      await rename(path,archive);
      lease=await open(path,'wx');
    }finally{await unlink(claim).catch(()=>{})}
  }
  try{await lease.writeFile(String(process.pid))}
  finally{await lease.close()}
}
