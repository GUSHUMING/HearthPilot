import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {ensureRankedWorkarea} from '../src/ranked-workarea.mjs';

function fixture(overrides={}){
  const before={ok:true,width:1366,height:768,originX:277,originY:167,handle:984592,monitor:1,dpi:96,
    frame:{left:269,right:1651,top:136,bottom:943},work:{left:0,right:1920,top:0,bottom:904},...overrides};
  const calls=[];
  const win={
    rankedArea:async()=>before,rankedMenu:async()=>({ready:true}),
    fitRanked:async(area,x,y)=>{
      calls.push('move');
      const dx=x-area.frame.left,dy=y-area.frame.top;
      return {...area,originX:area.originX+dx,originY:area.originY+dy,
        frame:{left:x,top:y,right:area.frame.right+dx,bottom:area.frame.bottom+dy}};
    },
    rankedHits:async(area,points,radius)=>{
      calls.push('hits');
      assert.equal(radius,3);
      for(let i=0;i<points.length;i+=2){
        const x=area.originX+points[i],y=area.originY+points[i+1];
        assert.ok(x-radius>=area.work.left&&x+radius<area.work.right);
        assert.ok(y-radius>=area.work.top&&y+radius<area.work.bottom);
      }
      return {blocked:-1};
    }
  };
  return {win,calls,before};
}

test('E394: preserve client size while moving the frame off the taskbar and testing the entire click range',async()=>{
  const {win,calls}=fixture();
  await assert.rejects(ensureRankedWorkarea(win),/ranked_workarea_outside/);
  assert.deepEqual(calls,[]);
  const {after,before,moved,handSlots,checked,pixels}=await ensureRankedWorkarea(win,{allowMove:true});
  assert.equal(moved,true);
  assert.equal(before.originY+739,906);
  assert.ok(after.originY+739+3<904);
  assert.deepEqual([after.width,after.height],[1366,768]);
  assert.equal(handSlots,55);
  assert.equal(checked,81); // Includes the friendly deck for Tradeable.
  assert.equal(pixels,3969);
  assert.deepEqual(calls,['move','hits']);
});

test('mixed DPI, negative monitor origin and a left taskbar stay on the original monitor',async()=>{
  const {win}=fixture({originX:-1902,originY:-760,dpi:144,monitor:123,
    frame:{left:-1910,top:-791,right:-528,bottom:16},work:{left:-1800,top:-960,right:0,bottom:64}});
  const {after}=await ensureRankedWorkarea(win,{allowMove:true});
  assert.ok(after.frame.left>=-1800&&after.frame.right<0);
  assert.equal(after.dpi,144);
  const result=await ensureRankedWorkarea({...win,rankedArea:async()=>after});
  assert.equal(result.moved,false);
});

test('reject unknown screens, insufficient space, monitor changes and overlays without touching input',async()=>{
  const {win,calls}=fixture();
  const run=w=>ensureRankedWorkarea(w,{allowMove:true});
  await assert.rejects(run({...win,rankedMenu:async()=>({ready:false})}),/requires_menu/);
  await assert.rejects(run(fixture({work:{left:0,top:0,right:1366,bottom:768}}).win),/too_small/);
  assert.deepEqual(calls,[]);
  for(const change of [{monitor:2},{handle:222},{dpi:120},{width:1365}]){
    await assert.rejects(run({...win,fitRanked:async(...args)=>({...await win.fitRanked(...args),...change})}),/ranked_workarea_changed/);
  }
  await assert.rejects(run({...win,rankedHits:async()=>({blocked:36})}),/occluded_36/);
  await assert.rejects(run({...win,rankedHits:async()=>{throw Error('client_geometry_changed_before_input')}}),/ranked_workarea_client_geometry/);
});

test('Windows PowerShell can compile the monitor interop and checks stale frames without window or mouse I/O',
  {skip:process.platform!=='win32'},()=>{
    const file=fileURLToPath(new URL('../src/input-worker.ps1',import.meta.url));
    const script=`
      $ErrorActionPreference='Stop'
      $raw=Get-Content -LiteralPath $env:TEST_WORKER_FILE -Raw
      $def=$raw.Substring(0,$raw.IndexOf('[void][Hs]::SetProcessDPIAware()'))
      . ([scriptblock]::Create($def))
      $info=New-Object Hs+MONITORINFO
      if([Runtime.InteropServices.Marshal]::SizeOf($info) -ne 40){throw 'MONITORINFO length'}
      $errors=$null
      $ast=[Management.Automation.Language.Parser]::ParseFile($env:TEST_WORKER_FILE,[ref]$null,[ref]$errors)
      if($errors){throw 'invalid worker'}
      foreach($name in 'Assert-RankedArea','Assert-ClientFrame'){
        $func=$ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name},$true)
        . ([ScriptBlock]::Create($func.Extent.Text))
      }
      $g=@{ok=$true;handle=3;width=1920;height=1080;monitor=1;originX=-1800;originY=0;dpi=144;
        work=@{left=-1920;top=-80;bottom=1200;right=100};frame=@{left=-1800;top=-40;right=120;bottom=1080}}
      $expected=$g|ConvertTo-Json -Depth 5|ConvertFrom-Json
      Assert-RankedArea $expected $g
      $g.work.top=-70
      try{Assert-RankedArea $expected $g;throw 'stale accepted'}catch{if($_.Exception.Message -ne 'ranked_workarea_changed'){throw}}
      exit 0
    `;
    execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{
      windowsHide:true,env:{...process.env,TEST_WORKER_FILE:file}});
  });
