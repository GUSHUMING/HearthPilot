import {resolveGuest} from '../dashboard/server.mjs';

try {
  const state=process.env.LUSHI_VMWARE_STATE;
  const guest = await resolveGuest({LUSHI_VMWARE_STATE:state});
  if (!guest) throw Error(state?'未发现本机炉石虚拟机。':'未发现本机炉石沙盒。');
  await guest('/launch-game', {request: process.argv[2]});
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
