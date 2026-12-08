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
await page.route('https://fixture.test/**',r=>r.fulfill({contentType:r.request().url().includes('shared-relationship-history')?'application/javascript':'text/html',body:r.request().url().includes('shared-relationship-history')?'window.SharedRelationshipHistory={visible:e=>e,watch:()=>{}}':fs.readFileSync(require('node:path').resolve(__dirname,'../../partner-directory.html'),'utf8')}));
await page.route('https://*.supabase.co/**',r=>{const headers={'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'GET,POST,OPTIONS','content-type':'application/json'};if(r.request().method()==='OPTIONS')return r.fulfill({status:204,headers});const url=r.request().url();const body=url.includes('relationship_history')?{agent_name:'REED, ALEXIS',events:[]}:url.includes('partner_directory?')?data:url.includes('agent_assignments')?data.map(x=>({...x,agent_name:x.name})):data.map(x=>({...x,agent_name:x.name,email:mismatched&&x.name==="REED, ALEXIS"?"other@example.com":x.email}));return r.fulfill({status:200,headers,body:JSON.stringify(body)})});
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
await page.fill('#search','6143128308');assert.deepEqual(await names(),['Alexis Reed']);
await page.fill('#search','');await page.getByRole('button',{name:'Osgood 3'}).click();assert.equal((await names()).length,3);
await page.selectOption('#sort','name-desc');const download=page.waitForEvent('download');await page.click('#exportcsv');const d=await download;const path=await d.path();const csv=fs.readFileSync(path,'utf8');assert(csv.includes('"Alexis Reed","A","Osgood","Nyny","(614) 312-8308","alexis@example.com"'));assert(csv.indexOf('Brooke Myers')<csv.indexOf('Alexis Reed'));assert(!csv.includes('Bob McCarthy'));
await page.getByRole('button',{name:'Relationship history for Alexis Reed'}).click();await page.locator('#partnerhistorydialog').waitFor({state:'visible'});await page.click('#closepartnerhistory');
await page.click('#manage');assert.equal(await page.locator('#cards .actions button').count(),3);
await page.locator('#cards .actions button').last().click();assert.equal(await page.locator('input[name="phone"]').inputValue(),'(614) 312-8308');await page.click('#cancel');
assert.equal(await page.locator('#reviewissues').isVisible(),false);mismatched=true;await page.click('#refresh');await page.getByRole('button',{name:'Review 1 contact'}).waitFor();assert.equal(await page.locator('#status').isVisible(),false);await page.click('#reviewissues');assert.equal(await page.locator('#cards article').count(),1);assert.match(await page.locator('#cards .identity-flag').getAttribute('title'),/Email differs/);mismatched=false;await page.click('#refresh');await page.locator('#reviewissues').waitFor({state:'hidden'});assert.equal(await page.locator('#cards article').count(),5);await page.click('#manage');
assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'page overflows '+width);
assert.deepEqual(errors,[]);console.log('PASS '+width+'px');await page.close();
}};
