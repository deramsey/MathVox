
const {chromium}=require(process.env.USERPROFILE+'/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright-core');
const dir='.stage-tmp/mathvox-guide', base='https://math-vox.vercel.app/';
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.LOCALAPPDATA+'/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-win64/chrome-headless-shell.exe'});
 try{
 const c=await browser.newContext({viewport:{width:1280,height:950},deviceScaleFactor:1.5,colorScheme:'light',permissions:['clipboard-read','clipboard-write']});
 const p=await c.newPage();
 p.on('pageerror',e=>console.log('PAGE ERROR',e.message));
 const go=async(path='')=>{await p.goto(base+path,{waitUntil:'networkidle'});await p.evaluate(()=>document.fonts.ready);};
 const L=s=>p.locator(s);
 const snap=async(n,s)=>{const path=dir+'/'+n+'.png'; if(s)await L(s).first().screenshot({path,animations:'disabled',timeout:10000});else await p.screenshot({path,animations:'disabled'});console.log('captured',n);};
 const click=async s=>L(s).first().click();
 const eq=async v=>{await click('#tab-latex');await L('#latex-input').fill(v);await click('#convert');await p.waitForTimeout(550);};
 const choose=async v=>{await click('label.dest:has(input[value="'+v+'"])');await p.waitForTimeout(650);};
 const report=async(n,s)=>{console.log(n,await L(s).allTextContents());};

 await go();
 await eq('\\frac{x+1}{2}');await choose('svg');
 await L('#svg-size').selectOption('150');
 await L('#svg-colors').selectOption({label:'Black on cream'});
 await p.waitForTimeout(600);await snap('24-image-config','#copy >> xpath=../..');
 await click('#tab-draw');
 const canvas=L('#panel-draw canvas');await canvas.scrollIntoViewIfNeeded();const b=await canvas.boundingBox();
 let x=b.x+b.width*.46,y=b.y+b.height*.27;
 await p.mouse.move(x+6,y+12);await p.mouse.down();
 for(const [dx,dy] of [[14,2],[29,0],[43,8],[47,20],[39,34],[22,48],[3,65],[50,65]])await p.mouse.move(x+dx,y+dy,{steps:5});
 await p.mouse.up();
 await L('#draw-insert:enabled').waitFor({timeout:55000});await snap('16-draw','#panel-draw');
 console.log('recognition latex',await L('#panel-draw').innerText());
 await go('whole-page.html');
 const sample='<h2>Practice with functions</h2>\n<p>Evaluate $f(x)$ at $x=3$.</p>\n<p>Then simplify the fraction:</p>\n$$\\frac{x+1}{2}$$';
 await L('#page-input').fill(sample);await click('#find-equations');await L('.eq-item').first().waitFor();await p.waitForTimeout(600);
 await click('.eq-edit summary');await L('.eq-edit input').first().fill('(1,3)');await click('.eq-edit button');await p.waitForTimeout(600);
 await snap('25-page-meaning','.eq-item');
 await click('details:has(#page-output) > summary');
 await snap('26-page-code','#wp-step3 >> xpath=..');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
