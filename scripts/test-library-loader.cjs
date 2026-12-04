'use strict';
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const html=fs.readFileSync('index.html','utf8');
const source=html.slice(html.indexOf('var ctLibraryLoads='),html.indexOf('function loadXLSX(){'));
assert(source.includes('function ctLoadWordZip'));
async function run(){
  const requests=[];
  const context={window:{},document:{createElement(){return {remove(){this.removed=true;}}},head:{appendChild(s){requests.push(s);}}}};
  vm.createContext(context);vm.runInContext(source,context);
  const one=context.ctLoadXlsx(),two=context.ctLoadXlsx();
  assert.equal(one,two);assert.equal(requests.length,1);
  requests[0].onerror();assert.equal(requests.length,2);assert(requests[0].removed);
  context.window.XLSX={read(){}};requests[1].onload();
  assert.equal(await one,context.window.XLSX);assert.equal(await context.ctLoadXlsx(),context.window.XLSX);assert.equal(requests.length,2);
  const zip=context.ctLoadWordZip();assert.equal(requests.length,3);assert.equal(requests[2].src,'./assets/jszip-3.10.1.min.js');
  requests[2].onerror();await assert.rejects(zip,/Could not load JSZip/);
  const retry=context.ctLoadWordZip();assert.equal(requests.length,4);
  context.window.JSZip=function(){};requests[3].onload();assert.equal(await retry,context.window.JSZip);
  console.log('Shared library regression passed: concurrent request deduplication, fallback, cached reuse, lazy Word load and failure retry.');
}
run().catch(e=>{console.error(e);process.exitCode=1;});
