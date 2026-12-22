'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs');
const data=[
{name:'REED, ALEXIS',lp:'Osgood',rm:'Nyny',level:'A',phone:'614-312-8308',email:'ALEXIS@EXAMPLE.COM',archived:false},
{name:'brian zinn',lp:'Osgood',rm:'Nyny',level:'B',phone:'(724) 880-5364',email:'brian@example.com',archived:false},
{name:'Brooke Myers',lp:'Osgood',rm:'Amanda',level:'C',phone:'',email:'Brooke@Example.com',archived:false},
{name:'bob MCCARTHY',lp:'Said',rm:'Amanda',level:'Channel',phone:'+1 614 123 4567 x123',email:'',archived:false},
{name:'Rockford Homes',lp:'Gavin',rm:'Amanda',level:'Builder',phone:'6141234567',email:'bob@example.com',archived:false},
{name:'Archived Agent',lp:'Gavin',rm:'Amanda',level:'A',phone:'6141234567',email:'bob@example.com',archived:true}
];
module.exports=async function checkDirectory(browser){
for(const width of [1440,1000,850,390,320]){
const page=await browser.newPage({viewport:{width,height:900},acceptDownloads:true});const errors=[];let mismatched=false;page.on('pageerror',e=>errors.push(e.message));
await page.route('https://fixture.test/**',r=>r.fulfill({contentType:r.request().url().includes('shared-relationship-history')?'application/javascript':'text/html',body:r.request().url().includes('shared-relationship-history')?fs.readFileSync(require('node:path').resolve(__dirname,'../../ui/shared-relationship-history.js'),'utf8'):fs.readFileSync(require('node:path').resolve(__dirname,'../../partner-directory.html'),'utf8')}));
await page.route('https://fixture.test/ui/team-gate.js*',r=>r.fulfill({contentType:'application/javascript',body:fs.readFileSync(require('node:path').resolve(__dirname,'../../ui/team-gate.js'),'utf8')}));
await page.route('https://*.supabase.co/**',r=>{const headers={'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'GET,POST,OPTIONS','content-type':'application/json'};if(r.request().method()==='OPTIONS')return r.fulfill({status:204,headers});const url=r.request().url();const body=url.includes('relationship_history')?{agent_name:'REED, ALEXIS',events:[{id:'note-1',date:'2026-12-07',role:'Director',author:'Nyny',type:'Portfolio review',summary:'Strong relationship.',intelligence:'Power BI (Dec 7, rolling 12 months): 13 leads · 4 closings · Level A. Last lead: Nov 30, 2026. Last closing: Dec 4, 2026.\nGrowth opportunity: Build on positive feedback.',recommendation:'- Thank the partner.\nConversation focus: Active buyers.'}]}:url.includes('partner_directory?')?data:url.includes('agent_assignments')?data.map(x=>({...x,agent_name:x.name})):data.map(x=>({...x,agent_name:x.name,email:mismatched&&x.name==="REED, ALEXIS"?"other@example.com":x.email}));return r.fulfill({status:200,headers,body:JSON.stringify(body)})});
await page.goto('https://fixture.test/');await page.locator('#cards article').first().waitFor();
await page.locator("#status").waitFor({state:"hidden"});
const names=()=>page.locator('#cards article h2').allTextContents();
assert.deepEqual(await names(),['Alexis Reed','Bob McCarthy','Brian Zinn','Brooke Myers','Rockford Homes']);
assert.equal(await page.locator('a[href^="sms:"]').count(),0);
assert.equal(await page.locator('#cards article').first().locator('.phone').innerText(),'(614) 312-8308');
assert.equal(await page.locator('#cards article').first().locator('.email').innerText(),'alexis@example.com');
await page.selectOption('#sort','level-asc');assert.deepEqual(await names(),['Bob McCarthy','Alexis Reed','Brian Zinn','Brooke Myers','Rockford Homes']);
await page.selectOption('#sort','level-desc');assert.deepEqual(await names(),['Brooke Myers','Brian Zinn','Alexis Reed','Bob McCarthy','Rockford Homes']);
await page.selectOption('#sort','last-name');assert.deepEqual(await names(),['Rockford Homes','Bob McCarthy','Brooke Myers','Alexis Reed','Brian Zinn']);
await page.selectOption('#contactfilter','missing');assert.deepEqual(await names(),['Bob McCarthy','Brooke Myers']);
await page.click('#clearfilters');assert.equal((await names()).length,5);
await page.selectOption('#lpfilter','Unassigned');assert.equal((await names()).length,0);await page.selectOption('#lpfilter','Said');assert.deepEqual(await names(),['Bob McCarthy']);await page.click('#clearfilters');await page.fill('#search','6143128308');assert.deepEqual(await names(),['Alexis Reed']);
await page.fill('#search','');await page.getByRole('button',{name:'Osgood 3'}).click();assert.equal((await names()).length,3);assert.equal(await page.locator('#lpfilter').inputValue(),'Osgood');
await page.selectOption('#sort','name-desc');const download=page.waitForEvent('download');await page.click('#exportcsv');const d=await download;const path=await d.path();const csv=fs.readFileSync(path,'utf8');assert(csv.includes('"Alexis Reed","A","Osgood","Nyny","(614) 312-8308","alexis@example.com"'));assert(csv.indexOf('Brooke Myers')<csv.indexOf('Alexis Reed'));assert(!csv.includes('Bob McCarthy'));
await page.getByRole('button',{name:'Relationship history for Alexis Reed'}).click();await page.locator('#partnerhistorydialog').waitFor({state:'visible'});await page.locator('.production-number').first().waitFor();assert.deepEqual(await page.locator('.production-number').allTextContents(),['13','4']);assert.deepEqual(await page.locator('.production-date').allTextContents(),['Last lead: 11/30/26','Last closing: 12/4/26']);assert.equal(await page.locator('.production-level').innerText(),'Level A');assert(await page.locator('#partnerhistorybody').innerText().then(s=>s.includes('Build on positive feedback.')&&s.includes('Active buyers.')));assert(await page.locator('#partnerhistorydialog').evaluate(el=>el.scrollWidth<=el.clientWidth+1));await page.click('#closepartnerhistory');
await page.click('#manage');assert.equal(await page.locator('#cards .actions button').count(),3);
await page.locator('#cards .actions button').last().click();assert.equal(await page.locator('input[name="phone"]').inputValue(),'(614) 312-8308');await page.click('#cancel');
assert.equal(await page.locator('#reviewissues').isVisible(),false);mismatched=true;await page.click('#refresh');await page.getByRole('button',{name:'Review 1 contact'}).waitFor();assert.equal(await page.locator('#status').isVisible(),false);await page.click('#reviewissues');assert.equal(await page.locator('#cards article').count(),1);assert.match(await page.locator('#cards .identity-flag').getAttribute('title'),/Email differs/);mismatched=false;await page.click('#refresh');await page.locator('#reviewissues').waitFor({state:'hidden'});assert.equal(await page.locator('#cards article').count(),5);await page.click('#manage');
assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'page overflows '+width);
assert.deepEqual(errors,[]);console.log('PASS '+width+'px');await page.close();
}};
