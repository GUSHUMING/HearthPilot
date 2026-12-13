import test from 'node:test';
import assert from 'node:assert/strict';
import {guestRecoveryAction,recoveryAction,validateReceipt} from '../scripts/guard-priest-trial.mjs';
import {queueStopReason} from '../src/batch-limit.mjs';

const tag='ranked-2000-02-10T18-57-00-270Z',until=1797123600000,deck='1000000001';
const info={tag,deadline:until+223,queueUntil:until,selection:deck,model:'priest-shadow-0.2.0+E389',
  first:'priest-shadow',offline:true,stability:2};
const end={tag,deadline:info.deadline,phase:'stopped',stopReason:'automatic_recovery_failed'};

test('an overnight guard binds to one verified offline priest launch and to the absolute cutoff',()=>{
  assert.equal(validateReceipt(info,until,deck),info);
  for(const changed of [{offline:false},{first:'warrior-control'},{queueUntil:until+223},{selection:'random'}])
    assert.throws(()=>validateReceipt({...info,...changed},until,deck));
  assert.equal(queueStopReason(info.queueUntil,false,until),'time_limit_reached');
  assert.equal(recoveryAction(info,end,false,until),'exit');
});
test('only retry failures of this batch, never manual stop, a changed batch or an unsafe deck',()=>{
  const action=change=>recoveryAction(info,{...end,...change},false,until-60000);
  assert.equal(action({}),'recover');
  assert.equal(action({stopReason:'repeated_disconnects'}),'recover');
  for(const stopReason of ['user_stop','settlement_pending','deck_selection_mismatch','six_consecutive_losses','time_limit_reached'])
    assert.equal(action({stopReason}),'exit');
  assert.equal(action({tag:'different'}),'exit');
  assert.equal(action({deadline:until+500}),'exit');
  assert.equal(action({phase:'playing'}),'wait');
  assert.equal(recoveryAction(info,{...end,phase:'between_games'},true,until-60000),'recover');
});

test('a busy guest without a batch tag cannot be identified as a different runner',()=>{
  const busy={isolated:true,running:true};
  assert.equal(guestRecoveryAction(info,end,busy),'retry');
  assert.equal(guestRecoveryAction(info,end,{...busy,batch:{tag}}),'retry');
  assert.equal(guestRecoveryAction(info,{...end,phase:'playing'},busy),'wait');
  assert.equal(guestRecoveryAction(info,end,{...busy,batch:{tag:'another-batch'}}),'replaced');
  assert.equal(guestRecoveryAction(info,end,{isolated:true,running:false}),'recover');
});
