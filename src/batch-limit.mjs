const hourMs=3600000;

export function batchLimit(input,now=Date.now()){
  if(!input||typeof input!=='object'||Array.isArray(input))return null;
  if(Object.hasOwn(input,'count')===Object.hasOwn(input,'hours'))return null;
  if(Object.hasOwn(input,'count'))
    return Number.isInteger(input.count)&&input.count>=1&&input.count<=100?{count:input.count}:null;
  if(!Number.isFinite(input.hours)||input.hours<=0)return null;
  const ms=Math.round(input.hours*hourMs);
  if(!Number.isSafeInteger(ms)||ms<1||!Number.isFinite(new Date(now+ms).getTime()))return null;
  return {hours:input.hours};
}

export function batchDeadline(hours,now=Date.now()){
  return now+Math.round(hours*hourMs);
}

export function queueStopReason(deadline,stopping,now=Date.now()){
  if(stopping)return 'user_stop';
  return deadline!==null&&now>=deadline?'time_limit_reached':null;
}

export function normalBatchEnd(reason){
  return ['game_limit_reached','time_limit_reached','user_stop','win_limit_reached'].includes(reason);
}
