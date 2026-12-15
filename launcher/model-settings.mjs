import {execFile} from 'node:child_process';
import {readFile,rename} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chatEndpoint} from '../src/model-client.mjs';

export const settingsFile=fileURLToPath(new URL('../.local/launcher/model.json',import.meta.url));
export const defaultSettings=null;

export function pendingModelFile(id,active=settingsFile){
  if(typeof id!=='string'||!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id))
    throw Object.assign(Error('模型设置请求编号无效。'),{code:400});
  return join(dirname(active),'pending-'+id+'.json');
}

export async function activateModel(id,active=settingsFile){
  const file=pendingModelFile(id,active);
  await modelSettingsReader(file,{allowDefault:false})();
  await rename(file,active);
  return {ok:true};
}

// The launcher seals the key for this Windows user and this specific base URL.
// Only ciphertext enters the helper's stdin. Its output goes straight into the request header.
const decryptCommand=[
  "$ErrorActionPreference='Stop'",
  'Add-Type -AssemblyName System.Security',
  '$p=[Console]::In.ReadToEnd()|ConvertFrom-Json',
  '$b=[Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($p.cipher),[Text.Encoding]::UTF8.GetBytes($p.baseURL),[Security.Cryptography.DataProtectionScope]::CurrentUser)',
  '[Console]::Out.Write([Convert]::ToBase64String($b))'
].join(';');

function decrypt(cipher,baseURL){
  return new Promise((resolve,reject)=>{
    const child=execFile('powershell.exe',['-NoProfile','-NonInteractive','-Command',decryptCommand],
      {windowsHide:true,timeout:5000,maxBuffer:32768},(error,stdout)=>{
        if(error)return reject(Error('无法解开此 Windows 账户的 API 密钥，请在启动器重新输入。'));
        resolve(Buffer.from(stdout,'base64').toString('utf8'));
      });
    child.stdin.on('error',()=>{});
    child.stdin.end(JSON.stringify({cipher,baseURL}));
  });
}

export function modelSettingsReader(file=settingsFile,{unseal=decrypt,allowDefault=true}={}){
  let previous,settings;
  return async()=>{
    let raw;
    try{raw=await readFile(file,'utf8')}catch(e){
      if(e.code==='ENOENT'&&allowDefault){previous=undefined;settings=undefined;return defaultSettings}
      throw e;
    }
    if(previous===raw)return settings;
    let data;
    try{data=JSON.parse(raw.replace(/^\uFEFF/,''))}catch{throw Error('启动器模型配置文件格式错误。')}
    if(allowDefault&&data?.provider==='ollama')return null;
    if(data?.provider!=='openai'||typeof data.model!=='string'||!data.model.trim()||
      data.model.length>256||/[\u0000-\u001f\u007f]/.test(data.model))throw Error('请在启动器选择服务并填写模型 ID。');
    let next={provider:data.provider,model:data.model.trim()};
    if(data.provider==='openai'){
      if(typeof data.baseURL!=='string'||data.baseURL.length>2048)throw Error('请填写 API 基础地址。');
      const url=chatEndpoint(data.baseURL).href;
      if(typeof data.cipher!=='string'||data.cipher.length>24000)throw Error('API 密钥格式错误。');
      const apiKey=data.cipher?await unseal(data.cipher,data.baseURL):'';
      if(/[^\x21-\x7e]/.test(apiKey))throw Error('API 密钥含有无效字元。');
      next={...next,url,apiKey};
    }
    previous=raw;settings=next;
    return next;
  };
}
