import { Rig, sleep } from './t3-rig/lib/rig.mjs';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import assert from 'node:assert/strict';
const rig=new Rig('answered');
const ask="Confirm the yearly price, send Dana's message and top up the phone credit.";
const reply="Why ask me to top up the credit? It is Lee's job.";
try {
  await rig.up({reader:false,dusk:'.'});
  await rig.ready();
  const client=await rig.client('studio');
  const threadId=await rig.thread('studio',{title:'Yearly price',text:'Review the price and credit.',steps:[{say:'NEEDS YOU\nNeeds operator: '+ask+'\nDefault: Wait. Nothing was sent.'}]});
  const cards=async()=> (await rig.dusk('/api/snapshot')).cards.filter(c=>c.threadId?.includes(threadId));
  const wait=async test=>{for(let i=0;i<90;i++){if(await test())return;await sleep(750)}throw Error('Timed out')};
  await wait(async()=> (await cards()).some(c=>c.status==='open'));
  const firstId=(await cards()).find(c=>c.status==='open').askMessageId;
  await rig.message('studio',threadId,reply,{steps:[{say:'Lee owns the credit from now on.'}]});
  for(let i=0;i<45;i++){
    rig.script('studio',threadId,[{say:'Routine check '+i+' complete.'}]);
    await client.command({type:'message.dispatch',threadId,messageId:'scheduled-task-message:'+randomUUID(),text:'Check the service. '+i,attachments:[],createdBy:'user',creationSource:'web',dispatchMode:{type:'start_immediately'}});
    await rig.settled('studio',threadId,i+2);
  }
  console.log('45 scheduled checks', (await cards()).map(c=>[c.status,c.resolutionReason]));
  const {Conversation}=await import('../server/dist/t3-host/conversation.js');
  const {projection,threadPart}=await import('../server/dist/t3-host/types.js');
  const {askQuestion}=await import('../server/dist/asks/question.js');
  const conversationReader=new Conversation({
    newest:async()=>projection.parse(await client.call('orchestration.getThreadProjection',{threadId,fields:['messages','runs','runtimeRequests'],omitCheckpointFiles:true})),
    part:async cursor=>{
      const query=new URLSearchParams(cursor===null?{compactTurnItems:'1',compactItemBodies:'1'}:{cursor,view:'conversation'});
      const res=await fetch(client.origin+'/api/orchestration/threads/'+encodeURIComponent(threadId)+'/'+(cursor===null?'bounded':'history')+'?'+query,{headers:{authorization:'Bearer '+client.token}});
      return threadPart.parse(await res.json())
    }
  });
  const id=firstId;
  const start=performance.now();
  const page=await conversationReader.forReading(24,id);
  const msgs=page.messages.map(m=>({id:m.id,runId:m.runId,by:m.role==='assistant'?'agent':m.createdBy==='user'&&!m.byProgram?'person':'other',at:m.createdAt,text:m.text}));
  console.log('read',msgs.length,Math.round(performance.now()-start),'ms',msgs[0].text.slice(-40),msgs.at(-1).text.slice(-34));
  const q=askQuestion(msgs,id,[{ask}]);
  const file=rig.agentDir('laptop')+'/checked.jsonl';
  const provider=await rig.plan('laptop','Price plan',{used:10,week:10});
  rig.script('laptop',null,[{say:'{}'}],ask,true);
  fs.writeFileSync(rig.agentDir('laptop')+'/test.txt',q.prompt);
  await rig.exec('laptop',['sh','-c','node /rig/codex.mjs exec < /rig-agent/test.txt']);
  const seen=fs.readFileSync(file,'utf8').trim().split('\n').map(JSON.parse).find(q=>q.includes('yearly price'));
  const {conversation}=JSON.parse(seen.slice(seen.lastIndexOf('\n')+1));
  console.log('messages',conversation.length, 'checks',conversation.filter(c=>c.by==='other').length);
  assert(conversation.length<=20);
  for(const [by,words] of [['agent',ask],['person',reply],['agent','Lee owns the credit'],['agent','Routine check 44']]) assert(conversation.some(c=>c.by===by && c.text.replace(/\n\d+\| /g,' ').includes(words)),words);
  console.log('Linked plan saw the question, the reply, its run ending and the latest check.');
}finally{await rig.down()}
