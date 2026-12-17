import {existsSync,readFileSync} from 'node:fs'
import {setTimeout as delay} from 'node:timers/promises'
const prefix='/tmp/grove-web'
const pid=Number(existsSync(prefix+'.pid')&&readFileSync(prefix+'.pid','utf8'))
function running(){
 try{return pid>1&&readFileSync(`/proc/${pid}/cmdline`,'utf8').includes(prefix+'.yml')}catch{return false}
}
const action=process.argv[2]
if(action==='stop'){
 if(running())process.kill(pid,'SIGTERM')
 for(let n=0;n<75&&running();n++)await delay(200)
 if(running())throw Error('DSH 正在关闭，请稍后再试')
}else if(action==='status'){
 console.log(running()?'Grove 正在运行，使用 ./dev.sh open 打开':'Grove 已停止')
 if(!running())process.exitCode=1
}else{
 for(let n=0;n<100&&running();n++){
  const url=readFileSync(prefix+'.log','utf8').match(/http:\/\/127\.0\.0\.1:17465\/\?[^\s]+/)?.[0]
  if(url){if(action==='open')process.stdout.write(url);else console.log('Grove 已就绪，使用 ./dev.sh open 打开');process.exit(0)}
  await delay(200)
 }
 console.error('DSH 未就绪。容器内的 /tmp/grove-web.log 包含私有启动链接，请勿分享。');process.exitCode=1
}
