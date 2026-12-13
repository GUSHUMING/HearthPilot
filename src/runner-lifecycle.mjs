if(process.connected){
  process.once('disconnect',()=>process.exit(1));
  process.channel.unref();
}
