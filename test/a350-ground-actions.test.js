'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {A350GroundActions}=require('../src/core/a350-ground-actions');
function rig(){
  let now=10000,s=null,writes=[],enabled=false;
  const title='iniBuilds A350-900 V2';
  const sim={enableA350GroundLights:(e,t)=>enabled=e===7&&t===title,disableA350GroundLights:()=>{enabled=false;},
    getA350LightStatus:e=>enabled&&e===7?s:null,setA350Light:(e,k,v)=>{writes.push([e,k,v]);return true;}};
  const c=new A350GroundActions(sim,{clock:()=>now});
  const sample=(patch={})=>{now+=250;s={epoch:7,title,t:now,requestAt:now,sequence:now,nav:false,onGround:true,parkBrake:true,eng1:false,eng2:false,gs:0,ias:0,agl:0,...patch};c.tick();};
  const stable=(p={})=>{sample(p);sample(p);sample(p);};
  return {c,sim,sample,stable,writes,title,advance:ms=>{now+=ms;c.tick();}};
}
test('Only explicit A350 authorization, stable ground context and supported NAV event may dispatch',()=>{
  const {c,sample,stable,writes,title}=rig();
  assert.equal(c.test('nav',true),false);assert.equal(c.enable(8,title),false);
  assert(c.enable(7,title));sample();assert.equal(c.test('nav',true),false);stable();
  assert.equal(c.test('logo',true),false);assert.equal(c.test('nav','true'),false);assert.equal(c.test('nav',false),false);
  assert(c.test('nav',true));assert.deepEqual(writes,[[7,'nav',true]]);
  assert.equal(c.test('nav',true),false);assert.equal(c.confirmVisual(true),false);
});
test('Two distinct post-send readings and explicit visual confirmation; one-click preparation never sends duplicate',()=>{
  const {c,sample,stable,writes,title}=rig();c.enable(7,title);stable();assert(c.test('nav',true));
  sample({nav:true});assert.equal(c.snapshot().visual,null);c.tick();assert.equal(c.snapshot().visual,null);
  sample({nav:true});assert(c.snapshot().visual);assert.equal(c.snapshot().validated.nav,undefined);
  assert(c.confirmVisual(true));assert(c.snapshot().validated.nav.on);
  assert(c.prepare());assert.equal(writes.length,1); // already ON, skip
  assert(c.test('nav',false));sample({nav:false});sample({nav:false});assert(c.confirmVisual(true));
  assert(c.prepare());assert.deepEqual(writes,[[7,'nav',true],[7,'nav',false],[7,'nav',true]]);
  sample({nav:true});sample({nav:true});assert.equal(c.snapshot().automatic,false);assert.equal(writes.length,3);
  sample({nav:false});assert.equal(writes.length,3,'no automatic retry/countermand');
});
test('Timeout and stale/unsafe identity reset, no retry and no phantom qualification',()=>{
  const {c,sample,stable,writes,title,advance}=rig();c.enable(7,title);stable();c.test('nav',true);
  for(let i=0;i<20;i++)sample({nav:false});assert.equal(c.snapshot().enabled,false);assert.equal(writes.length,1);assert.equal(c.snapshot().validated.nav,undefined);
  assert(c.enable(7,title));stable({nav:false});c.test('nav',true);sample({nav:true,parkBrake:false});assert.equal(c.snapshot().enabled,false);
  assert.equal(c.confirmVisual(true),false);assert.equal(writes.length,2);
  assert(c.enable(7,title));stable();advance(2000);assert.equal(c.snapshot().enabled,false);
});
test('Unknown/contradictory readback, moving or airborne never authorize writes; confirmation rejection clears qualification',()=>{
  const {c,sample,stable,writes,title}=rig();c.enable(7,title);stable({nav:null});assert.equal(c.test('nav',true),false);
  sample({gs:3});assert.equal(c.snapshot().enabled,false);c.enable(7,title);stable({nav:false});c.test('nav',true);
  sample({nav:true});sample({nav:true});assert(c.confirmVisual(false));assert.equal(c.prepare(),false);
  c.reset();assert.equal(c.test('nav',false),false);assert.equal(writes.length,1);
});
