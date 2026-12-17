// The development container receives credentials on stdin. Keep them out of
// the project mount, CLI arguments, launch URL, and the model configuration.
import {readFileSync,writeFileSync,openSync,existsSync,closeSync} from 'node:fs'
import {spawn} from 'node:child_process'
import {networkInterfaces} from 'node:os'
const cfg={}
for(const line of readFileSync(0,'utf8').split(/\r?\n/)){
 const entry=line.match(/^\s*(base_url|key|model_name)\s*=\s*(.*?)\s*$/)
 if(entry)cfg[entry[1]]=entry[2].replace(/^(['"])(.*)\1$/,'$2')
}
if(!cfg.key||!cfg.model_name||!cfg.base_url)throw Error('请在 .key 填写 base_url、key 和 model_name')
const gateway=new URL(cfg.base_url)
if(gateway.protocol!=='https:'||gateway.username||gateway.password||gateway.search||gateway.hash)throw Error('需要不带凭据的 HTTPS 地址')
if(gateway.pathname==='/')gateway.pathname='/v1'
const model=cfg.model_name
const providers={grove:{api:'openai-completions',apiKeyEnv:'GROVE_MODEL_KEY',baseURL:gateway.href.replace(/\/$/,''),models:[{id:model,contextWindow:131072,maxTokens:8192}],compat:{thinkingFormat:'deepseek'}}}
const patch=[{id:'llm-pi-ai',config:{providers}},{id:'agent-default-model',config:{provider:'grove',model}}]
const base='/tmp/grove-web'
process.umask(0o077)
if(existsSync(base+'.pid')){
 const pid=Number(readFileSync(base+'.pid','utf8'))
 if(existsSync(`/proc/${pid}/cmdline`)&&readFileSync(`/proc/${pid}/cmdline`,'utf8').includes(base+'.yml'))throw Error('Grove 已运行，请使用 dev.sh open 或 restart')
}
writeFileSync(base+'.yml',JSON.stringify(patch))
const address=Object.values(networkInterfaces()).flat().find(addr=>!addr.internal&&addr.family==='IPv4').address
const log=openSync(base+'.log','w',0o600)
const child=spawn('dsh',['web','--patch',base+'.yml','--no-open','--host',address,'--port','17465','--trusted-host','127.0.0.1:17465','--public-url','http://127.0.0.1:17465/'],{env:{...process.env,GROVE_MODEL_KEY:cfg.key},cwd:'/projects/example',stdio:['ignore',log,log],detached:true})
closeSync(log)
child.on('error',()=>{console.error('未能运行 dsh，请检查容器环境');process.exitCode=1})
if(child.pid){writeFileSync(base+'.pid',String(child.pid));child.unref()}
