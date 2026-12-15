import {once} from 'node:events';
import {randomInt} from 'node:crypto';

// Some Windows dynamic port ranges include ports that fetch rejects before connecting.
export async function listenForTest(server){
  for(let i=0;i<10;i++){
    server.listen(randomInt(20000,49000),'127.0.0.1');
    try{await once(server,'listening');return}
    catch(error){if(!['EADDRINUSE','EACCES'].includes(error.code)||i===9)throw error}
  }
}
